-- Phase 2 ONLY: Phase 1 must already be committed.
-- Do not run against production until the runbook's write pause is active.
-- Execute the complete file in one SQL Editor run.
-- A single outer DO statement makes the entire cutover atomic even when the
-- editor executes separate top-level statements in separate transactions.
do $phase2_atomic$
begin
execute $phase2_sql$
set local lock_timeout = '5s';
set local statement_timeout = '120s';

-- The separately installed DB pause remains active after this transaction.
do $$ begin
  if not exists (select 1 from public.post_topics_cutover_control where singleton and paused) then
    raise exception 'Install/activate the Phase 2 write pause first';
  end if;
  if to_regclass('public.post_topics') is null then raise exception 'Phase 1 is required'; end if;
  if to_regclass('public.phase2_topic_hidden_archive') is not null then raise exception 'Phase 2 archive already exists; inspect before rerunning'; end if;
end; $$;

lock table public.profiles, public.topics, public.posts, public.post_topics,
  public.comments, public.replies, public.post_images, public.comment_images,
  public.post_helpful, public.comment_helpful, public.topic_views, public.post_views,
  public.post_detail_views, public.search_events, public.search_result_clicks
  in share row exclusive mode;

-- Baselines: migration must not modify Posts, children, images, logs or activity.
create temp table phase2_preserved_rows on commit drop as
select 'posts'::text as kind, id, to_jsonb(p) as value from public.posts p
union all select 'comments', id, to_jsonb(c) from public.comments c
union all select 'replies', id, to_jsonb(r) from public.replies r;
create temp table phase2_activity on commit drop as select id, last_activity_at from public.topics;
create temp table phase2_related_baseline(kind text primary key, rows jsonb) on commit drop;
do $$ declare tbl text; begin
  foreach tbl in array array['post_images','comment_images','post_helpful','comment_helpful',
    'post_revisions','comment_revisions','reply_revisions','topic_views','post_views',
    'post_detail_views','search_events','search_result_clicks'] loop
    execute format('insert into phase2_related_baseline select %L, coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text), ''[]''::jsonb) from public.%I x', tbl, tbl);
  end loop;
end; $$;

-- 1. Legacy is authoritative until this final reconciliation completes.
-- Remove stale shadow links, then copy all current links, including inactive data.
delete from public.post_topics pt where not exists (
  select 1 from public.posts p where p.id = pt.post_id and p.topic_id = pt.topic_id
);
insert into public.post_topics(post_id, topic_id, created_by)
  select id, topic_id, null from public.posts where topic_id is not null
  on conflict (post_id, topic_id) do nothing;
do $$ begin
  if exists (select id, topic_id from public.posts where topic_id is not null
      except select post_id, topic_id from public.post_topics)
    or exists (select post_id, topic_id from public.post_topics
      except select id, topic_id from public.posts where topic_id is not null) then
    raise exception 'Final synchronization mismatch';
  end if;
  if exists (select 1 from public.post_topics group by post_id, topic_id having count(*) > 1) then
    raise exception 'Duplicate Post Topic associations';
  end if;
  if exists (select 1 from public.post_topics pt
    left join public.posts p on p.id = pt.post_id
    left join public.topics t on t.id = pt.topic_id
    left join public.profiles pr on pr.id = pt.created_by
    where p.id is null or t.id is null or (pt.created_by is not null and pr.id is null)) then
    raise exception 'Orphan Post Topic associations';
  end if;
end; $$;

-- 2. Only the three reviewed hidden-only Topics may be converted automatically.
do $$ begin
  if (select count(*) from public.topics where hidden_at is not null) <> 3
    or exists (select 1 from public.topics where hidden_at is not null and (
      id not in ('a2fb3cd2-79bf-4273-9c1c-a7016db2e8c2'::uuid,
        'd862653c-9955-46a5-b5cf-b6a8490248f9'::uuid,
        '6faa0613-7357-4af9-8cc9-65b75ea52284'::uuid)
      or deleted_at is not null or hidden_by is null)) then
    raise exception 'Hidden Topic review has changed; stop and review';
  end if;
end; $$;
create table public.phase2_topic_hidden_archive as
  select now() as archived_at, to_jsonb(t) as topic_before,
    coalesce((select jsonb_agg(to_jsonb(p) order by p.id) from public.posts p
      join public.post_topics pt on pt.post_id = p.id where pt.topic_id = t.id), '[]'::jsonb) as posts_before
  from public.topics t where t.hidden_at is not null;
alter table public.phase2_topic_hidden_archive enable row level security;
revoke all on public.phase2_topic_hidden_archive from public, anon, authenticated;
update public.topics set deleted_at = hidden_at, deleted_by = hidden_by,
  hidden_at = null, hidden_by = null, hidden_reason = null
  where hidden_at is not null;

-- 3. Remove the production-wide Topic UPDATE policy, not just the repo variant.
-- All mutations of these three tables are now through authenticated, checked RPCs.
do $$ declare r record; cols text; tbl text;
begin
  for r in select polname, polrelid::regclass as tbl from pg_policy
    where polrelid in ('public.topics'::regclass, 'public.posts'::regclass, 'public.post_topics'::regclass)
      and polcmd in ('w', 'd', '*') loop
    execute format('drop policy %I on %s', r.polname, r.tbl);
  end loop;
  foreach tbl in array array['topics','posts','post_topics'] loop
    execute format('revoke insert, update, delete, truncate on public.%I from public, anon, authenticated', tbl);
    select string_agg(quote_ident(attname), ', ') into cols from pg_attribute
      where attrelid = format('public.%I', tbl)::regclass and attnum > 0 and not attisdropped;
    execute format('revoke insert (%s), update (%s), references (%s) on public.%I from public, anon, authenticated', cols, cols, cols, tbl);
  end loop;
end; $$;
-- Topic creation remains available to every signed-in user.
grant insert (title, description) on public.topics to authenticated;

drop policy if exists "Authenticated users create posts with optional topic" on public.posts;
drop policy if exists "Users read active posts and admins read all posts" on public.posts;
create policy "Users read active posts and admins read all posts" on public.posts for select to authenticated
  using (public.is_admin() or (deleted_at is null and (hidden_at is null or public.can_moderate())));
drop policy if exists "Users read active topics and admins read all topics" on public.topics;
create policy "Users read active topics and admins read all topics" on public.topics for select to authenticated
  using (public.is_admin() or deleted_at is null);

-- No backfill-triggered activity: replace the old Post trigger only AFTER sync.
drop trigger if exists posts_update_topic_activity on public.posts;
drop function public.set_post_topic(uuid, uuid);
drop function public.set_topic_hidden(uuid, text);
drop function public.clear_topic_hidden(uuid);
drop function public.touch_topic_activity_from_post();
alter table public.posts drop constraint posts_topic_id_fkey;
-- topic_id is retained/frozen for Phase 3 inspection; there is no Topic FK.

-- 4. Replace Topic-dependent functions; keep all existing non-Topic moderation rules.
create or replace function public.update_topic_content(p_topic_id uuid, p_title text, p_description text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'not authorized'; end if;
  update public.topics set title = p_title, description = p_description
    where id = p_topic_id and deleted_at is null and (author_id = auth.uid() or public.is_admin());
  if not found then raise exception 'not authorized'; end if;
end;
$$;

create or replace function public.set_post_hidden(p_post_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not public.can_moderate() then raise exception 'not authorized'; end if;
  update public.posts set hidden_at = now(), hidden_by = auth.uid(), hidden_reason = nullif(trim(p_reason), '') where id = p_post_id and hidden_at is null and (public.is_admin() or (deleted_at is null));
end;
$$;

create or replace function public.set_comment_hidden(p_comment_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not public.can_moderate() then raise exception 'not authorized'; end if;
  update public.comments set hidden_at = now(), hidden_by = auth.uid(), hidden_reason = nullif(trim(p_reason), '') where id = p_comment_id and hidden_at is null and (public.is_admin() or (deleted_at is null and exists (select 1 from public.posts p where p.id = post_id and p.deleted_at is null)));
end;
$$;

create or replace function public.clear_post_hidden(p_post_id uuid)
returns void language plpgsql security definer set search_path = public as $$ begin if auth.uid() is null or not public.can_moderate() then raise exception 'not authorized'; end if; update public.posts set hidden_at = null, hidden_by = null, hidden_reason = null where id = p_post_id and (public.is_admin() or (deleted_at is null)); end; $$;

create or replace function public.clear_comment_hidden(p_comment_id uuid)
returns void language plpgsql security definer set search_path = public as $$ begin if auth.uid() is null or not public.can_moderate() then raise exception 'not authorized'; end if; update public.comments set hidden_at = null, hidden_by = null, hidden_reason = null where id = p_comment_id and (public.is_admin() or (deleted_at is null and exists (select 1 from public.posts p where p.id = post_id and p.deleted_at is null))); end; $$;

create or replace function public.get_post_for_display(p_post_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare result jsonb;
begin
  if auth.uid() is null then raise exception 'not authorized'; end if;
  select jsonb_build_object(
    'id', p.id,
    'author_id', case when public.can_moderate() or p.hidden_at is null then p.author_id else null end,
    'body', case when public.can_moderate() or p.hidden_at is null then p.body else 'この投稿は運営者により非表示になっています。' end,
    'created_at', p.created_at, 'updated_at', p.updated_at,
    'is_hidden', p.hidden_at is not null, 'is_deleted', p.deleted_at is not null,
    'profiles', case when public.can_moderate() or p.hidden_at is null then jsonb_build_object('id', profile.id, 'display_name', profile.display_name, 'role', profile.role) else null end,
    'post_topics', coalesce((select jsonb_agg(jsonb_build_object('topic_id', t.id, 'topics', jsonb_build_object('id', t.id, 'title', t.title, 'deleted_at', t.deleted_at)) order by t.title, t.id)
      from public.post_topics pt join public.topics t on t.id = pt.topic_id
      where pt.post_id = p.id and (t.deleted_at is null or public.is_admin())), '[]'::jsonb),
    'post_images', case when public.can_moderate() or p.hidden_at is null then coalesce((select jsonb_agg(jsonb_build_object('id', image.id, 'storage_path', image.storage_path)) from public.post_images image where image.post_id = p.id), '[]'::jsonb) else '[]'::jsonb end,
    'comments', case when not public.can_moderate() and p.hidden_at is not null then '[]'::jsonb else coalesce((select jsonb_agg(jsonb_build_object(
      'id', c.id, 'post_id', c.post_id,
      'author_id', case when public.can_moderate() or c.hidden_at is null then c.author_id else null end,
      'body', case when public.can_moderate() or c.hidden_at is null then c.body else 'このコメントは運営者により非表示になっています。' end,
      'created_at', c.created_at, 'updated_at', c.updated_at,
      'is_hidden', c.hidden_at is not null, 'is_deleted', c.deleted_at is not null,
      'profiles', case when public.can_moderate() or c.hidden_at is null then jsonb_build_object('id', cp.id, 'display_name', cp.display_name, 'role', cp.role) else null end
    ) order by c.created_at desc) from public.comments c join public.profiles cp on cp.id = c.author_id
      where c.post_id = p.id and (public.is_admin() or c.deleted_at is null)), '[]'::jsonb) end
  ) into result from public.posts p join public.profiles profile on profile.id = p.author_id
    where p.id = p_post_id and (public.is_admin() or p.deleted_at is null);
  if result is null then raise exception 'post not available'; end if;
  return result;
end;
$$;

create or replace function public.record_topic_view(p_topic_id uuid)
returns integer language plpgsql security definer set search_path = public as $$
declare total_count integer;
begin
  if auth.uid() is null or not exists (select 1 from public.topics where id = p_topic_id and (public.is_admin() or (deleted_at is null))) then raise exception 'not authorized'; end if;
  perform pg_advisory_xact_lock(hashtext(p_topic_id::text || auth.uid()::text));
  if not exists (select 1 from public.topic_views where topic_id = p_topic_id and user_id = auth.uid() and viewed_at >= now() - interval '1 minute') then insert into public.topic_views (topic_id, user_id) values (p_topic_id, auth.uid()); end if;
  select count(*) into total_count from public.topic_views where topic_id = p_topic_id;
  return total_count;
end;
$$;

create or replace function public.record_post_view(p_post_id uuid)
returns integer language plpgsql security definer set search_path = public as $$
declare total_count integer;
begin
  if auth.uid() is null or not exists (select 1 from public.posts p where p.id = p_post_id and (public.is_admin() or (p.deleted_at is null and (p.hidden_at is null or public.can_moderate())))) then raise exception 'not authorized'; end if;
  perform pg_advisory_xact_lock(hashtext(p_post_id::text || auth.uid()::text));
  if not exists (select 1 from public.post_views where post_id = p_post_id and user_id = auth.uid() and viewed_at >= now() - interval '1 minute') then insert into public.post_views (post_id, user_id) values (p_post_id, auth.uid()); end if;
  select count(*) into total_count from public.post_views where post_id = p_post_id;
  return total_count;
end;
$$;

create or replace function public.get_post_view_counts(p_post_ids uuid[])
returns table(post_id uuid, view_count bigint)
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'not authorized'; end if;
  return query
  select p.id, count(v.id)
  from public.posts p
  left join public.post_views v on v.post_id = p.id
  where p.id = any(p_post_ids) and (
    public.is_admin() or (
      p.deleted_at is null and (p.hidden_at is null or public.can_moderate())

    )
  )
  group by p.id;
end;
$$;

create or replace function public.get_public_stats()
returns table(user_count bigint, topic_count bigint, post_count bigint, comment_count bigint, helpful_count bigint, topic_view_count bigint, post_view_count bigint, search_count bigint)
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'not authenticated'; end if;
  return query select
    (select count(*) from public.profiles),
    (select count(*) from public.topics where deleted_at is null),
    (select count(*) from public.posts post where post.deleted_at is null and post.hidden_at is null),
    (select count(*) from public.comments comment join public.posts post on post.id = comment.post_id where comment.deleted_at is null and comment.hidden_at is null and post.deleted_at is null and post.hidden_at is null),
    (select count(*) from public.post_helpful) + (select count(*) from public.comment_helpful),
    (select count(*) from public.topic_views),
    (select count(*) from public.post_views),
    (select count(*) from public.search_events);
end;
$$;

create or replace function public.reply_parent_available(p_comment_id uuid, p_active boolean default false)
returns boolean language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and exists (
    select 1 from public.comments c join public.posts p on p.id = c.post_id
    where c.id = p_comment_id and (
      (not p_active and public.is_admin()) or (
        c.deleted_at is null and p.deleted_at is null

        and (p.hidden_at is null or (not p_active and public.can_moderate()))
        and (not p_active or c.hidden_at is null)
      )
    )
  );
$$;

create or replace function public.reply_parent_mutable(p_comment_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and exists (
    select 1 from public.comments c join public.posts p on p.id = c.post_id
    where c.id = p_comment_id and c.deleted_at is null
      and p.deleted_at is null and p.hidden_at is null

  );
$$;

create or replace function public.get_conversation_counts(p_post_ids uuid[])
returns table(post_id uuid, conversation_count bigint)
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'not authorized'; end if;
  return query
  with available_posts as (
    select p.id from public.posts p
    where p.id = any(p_post_ids) and p.deleted_at is null and p.hidden_at is null

  ), conversations as (
    select c.post_id from public.comments c join available_posts p on p.id = c.post_id
    where c.deleted_at is null and c.hidden_at is null
    union all
    select c.post_id from public.replies r join public.comments c on c.id = r.comment_id
      join available_posts p on p.id = c.post_id
    where c.deleted_at is null and c.hidden_at is null and r.deleted_at is null and r.hidden_at is null
  ) select p.id, count(c.post_id) from available_posts p left join conversations c on c.post_id = p.id group by p.id;
end;
$$;

create or replace function public.record_post_detail_view(p_post_id uuid)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  viewer uuid := auth.uid();
  recorded_at timestamptz;
  dedup_window constant interval := interval '1 minute';
begin
  -- Same visibility scope as the existing record_post_view function.
  if viewer is null or not exists (
    select 1 from public.posts p where p.id = p_post_id and (
      public.is_admin() or (
        p.deleted_at is null and (p.hidden_at is null or public.can_moderate())

      )
    )
  ) then raise exception 'not authorized'; end if;

  -- Serialize concurrent visits for the same viewer/Post. Separate namespace
  -- from impression locks; hash collisions only cause extra serialization.
  perform pg_advisory_xact_lock(hashtext('post-detail:' || p_post_id::text || viewer::text));
  recorded_at := clock_timestamp();
  if exists (
    select 1 from public.post_detail_views v
    where v.post_id = p_post_id and v.user_id = viewer
      and v.viewed_at >= recorded_at - dedup_window
  ) then return false; end if;

  insert into public.post_detail_views (post_id, user_id, viewed_at)
    values (p_post_id, viewer, recorded_at);
  -- Do not return user IDs, timestamps or other raw log records.
  return true;
end;
$$;

create or replace function public.get_post_internal_view_counts(p_post_ids uuid[])
returns table(post_id uuid, impression_count bigint, detail_view_count bigint)
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not public.can_moderate() then raise exception 'not authorized'; end if;
  return query
  with available_posts as (
    select p.id from public.posts p
    where p.id = any(p_post_ids) and (
      public.is_admin() or (p.deleted_at is null)
    )
  ), impressions as (
    select v.post_id, count(*) as total from public.post_views v
      join available_posts p on p.id = v.post_id group by v.post_id
  ), details as (
    select v.post_id, count(*) as total from public.post_detail_views v
      join available_posts p on p.id = v.post_id group by v.post_id
  )
  select p.id, coalesce(i.total, 0::bigint), coalesce(d.total, 0::bigint)
    from available_posts p left join impressions i on i.post_id = p.id left join details d on d.post_id = p.id;
end;
$$;

create or replace function public.create_comment_with_images(p_post_id uuid, p_body text, p_storage_paths text[] default '{}')
returns uuid language plpgsql security definer set search_path = public as $$
declare
  viewer uuid := auth.uid();
  new_comment_id uuid;
  paths text[] := coalesce(p_storage_paths, '{}'::text[]);
  image_path text;
begin
  if viewer is null then raise exception 'not authorized'; end if;
  if p_body is null or char_length(trim(p_body)) not between 1 and 2000 then raise exception 'invalid body'; end if;
  if cardinality(paths) > 4 then raise exception 'too many images'; end if;
  -- Lock the parent while validating it; never post into unavailable content.
  perform 1 from public.posts p where p.id = p_post_id and p.deleted_at is null and p.hidden_at is null
    for share;
  if not found then raise exception 'not authorized'; end if;
  foreach image_path in array paths loop
    if image_path is null or image_path not like viewer::text || '/comments/%.webp'
      or not exists (
        select 1 from storage.objects o where o.bucket_id = 'post-images'
          and o.name = image_path and o.owner_id = viewer::text
      ) then raise exception 'invalid image'; end if;
  end loop;
  insert into public.comments(post_id, author_id, body) values(p_post_id, viewer, trim(p_body))
    returning id into new_comment_id;
  insert into public.comment_images(comment_id, storage_path)
    select new_comment_id, unnest(paths);
  return new_comment_id;
end;
$$;

create or replace function public.prevent_post_relationship_change()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.author_id is distinct from old.author_id then raise exception 'post ownership cannot be changed'; end if;
  -- Frozen until Phase 4. New associations must use post_topics.
  if new.topic_id is distinct from old.topic_id then raise exception 'legacy topic_id is frozen'; end if;
  return new;
end;
$$;

create or replace function public.get_topic_view_counts(p_topic_ids uuid[])
returns table(topic_id uuid, view_count bigint)
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'not authorized'; end if;
  return query select t.id, count(v.id) from public.topics t
    left join public.topic_views v on v.topic_id = t.id
    where t.id = any(p_topic_ids) and (t.deleted_at is null or public.is_admin())
    group by t.id;
end;
$$;

create or replace function public.get_topic_posts_for_display(p_topic_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare result jsonb;
begin
  if auth.uid() is null or not exists (select 1 from public.topics where id = p_topic_id and (deleted_at is null or public.is_admin())) then raise exception 'not authorized'; end if;
  select coalesce(jsonb_agg(public.get_post_for_display(p.id) order by p.created_at desc, p.id), '[]'::jsonb)
    into result from public.posts p
    where exists (select 1 from public.post_topics pt where pt.post_id = p.id and pt.topic_id = p_topic_id)
      and (public.is_admin() or p.deleted_at is null);
  return result;
end;
$$;

create or replace function public.set_post_topics(p_post_id uuid, p_topic_ids uuid[])
returns void language plpgsql security definer set search_path = public as $$
declare previous public.posts%rowtype; ids uuid[];
begin
  if auth.uid() is null then raise exception 'not authorized'; end if;
  select * into previous from public.posts where id = p_post_id for update;
  if not found then raise exception 'post not available'; end if;
  if previous.deleted_at is not null or previous.hidden_at is not null
    or not (previous.author_id = auth.uid() or public.can_moderate()) then raise exception 'not authorized'; end if;
  ids := array(select distinct x from unnest(coalesce(p_topic_ids, '{}'::uuid[])) x order by x);
  if array_position(ids, null) is not null then raise exception 'invalid topic'; end if;
  -- Lock selected Topics in a consistent order so deletion cannot race validation.
  perform 1 from public.topics where id = any(ids) order by id for share;
  if exists (select 1 from unnest(ids) x where not exists (
    select 1 from public.topics t where t.id = x and t.deleted_at is null
  )) then raise exception 'topic not available'; end if;
  delete from public.post_topics pt using public.topics t
    where pt.post_id = p_post_id and t.id = pt.topic_id and t.deleted_at is null
      and not (pt.topic_id = any(ids));
  insert into public.post_topics(post_id, topic_id, created_by)
    select p_post_id, x, auth.uid() from unnest(ids) x
    where not exists (select 1 from public.post_topics pt where pt.post_id = p_post_id and pt.topic_id = x);
end;
$$;

create or replace function public.create_post(p_body text, p_topic_ids uuid[] default '{}')
returns uuid language plpgsql security definer set search_path = public as $$
declare new_id uuid;
begin
  if auth.uid() is null then raise exception 'not authorized'; end if;
  if p_body is null or char_length(trim(p_body)) not between 1 and 5000 then raise exception 'invalid body'; end if;
  insert into public.posts(author_id, body) values(auth.uid(), trim(p_body)) returning id into new_id;
  perform public.set_post_topics(new_id, p_topic_ids);
  return new_id;
end;
$$;

create or replace function public.touch_topic_activity_from_link()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  update public.topics set last_activity_at = greatest(last_activity_at, now())
    where id = new.topic_id and deleted_at is null;
  return new;
end;
$$;

create or replace function public.touch_topic_activity_from_comment()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  update public.topics t set last_activity_at = greatest(t.last_activity_at, now())
    where t.deleted_at is null and exists (
      select 1 from public.post_topics pt where pt.topic_id = t.id and pt.post_id = new.post_id
    );
  return new;
end;
$$;

create or replace function public.touch_topic_activity_from_reply()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  update public.topics t set last_activity_at = greatest(t.last_activity_at, now())
    where t.deleted_at is null and exists (
      select 1 from public.post_topics pt join public.comments c on c.post_id = pt.post_id
      where pt.topic_id = t.id and c.id = new.comment_id
    );
  return new;
end;
$$;

-- Bridge reads respect Post status and Topic soft deletion; no direct writes.
drop policy if exists "Read visible comment images" on public.comment_images;
create policy "Read visible comment images" on public.comment_images for select to authenticated using (
  public.is_admin() or exists (
    select 1 from public.comments c join public.posts p on p.id = c.post_id
    where c.id = comment_id and c.deleted_at is null
      and (c.hidden_at is null or public.can_moderate())
      and p.deleted_at is null and (p.hidden_at is null or public.can_moderate())
  )
);
alter table public.post_topics enable row level security;
revoke all on public.post_topics from public, anon, authenticated;
grant select on public.post_topics to authenticated;
create policy "Read visible Post Topic associations" on public.post_topics
  for select to authenticated using (
    exists (select 1 from public.posts p where p.id = post_id)
    and exists (select 1 from public.topics t where t.id = topic_id)
  );
create trigger post_topics_update_activity after insert on public.post_topics
  for each row execute function public.touch_topic_activity_from_link();

-- Hidden Topic columns are retained only for compatibility/inspection, always NULL.
create or replace function public.reject_topic_hidden()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.hidden_at is not null or new.hidden_by is not null or new.hidden_reason is not null then
    raise exception 'Topic hiding is retired; use soft deletion';
  end if;
  return new;
end;
$$;
create trigger topics_reject_hidden before insert or update on public.topics
  for each row execute function public.reject_topic_hidden();

revoke all on function public.create_post(text, uuid[]), public.set_post_topics(uuid, uuid[]),
  public.get_topic_view_counts(uuid[]), public.update_topic_content(uuid, text, text),
  public.get_post_for_display(uuid), public.get_topic_posts_for_display(uuid)
  from public, anon, authenticated;
grant execute on function public.create_post(text, uuid[]), public.set_post_topics(uuid, uuid[]),
  public.get_topic_view_counts(uuid[]), public.update_topic_content(uuid, text, text),
  public.get_post_for_display(uuid), public.get_topic_posts_for_display(uuid) to authenticated;
revoke all on function public.touch_topic_activity_from_link(), public.reject_topic_hidden(),
  public.touch_topic_activity_from_comment(), public.touch_topic_activity_from_reply()
  from public, anon, authenticated;

-- Close direct UPDATE including explicit column grants (production drift).
do $$ declare cols text; tbl text; begin
  foreach tbl in array array['topics','posts'] loop
    execute format('revoke update, delete, truncate on public.%I from public, anon, authenticated', tbl);
    select string_agg(quote_ident(attname), ', ') into cols from pg_attribute
      where attrelid = format('public.%I', tbl)::regclass and attnum > 0 and not attisdropped;
    execute format('revoke update (%s) on public.%I from public, anon, authenticated', cols, tbl);
  end loop;
end; $$;
revoke insert on public.posts from public, anon, authenticated;
revoke insert on public.topics from public, anon, authenticated;
grant insert (title, description) on public.topics to authenticated;

-- 5. Assertions before commit; no data/moderation/activity loss is allowed.
do $$ declare audit_row record; current_rows jsonb; begin
  for audit_row in select * from phase2_related_baseline loop
    execute format('select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text), ''[]''::jsonb) from public.%I x', audit_row.kind) into current_rows;
    if current_rows is distinct from audit_row.rows then raise exception 'Related data changed: %', audit_row.kind; end if;
  end loop;
  if exists (
    select * from phase2_preserved_rows
    except (select 'posts'::text, id, to_jsonb(p) from public.posts p
      union all select 'comments', id, to_jsonb(c) from public.comments c
      union all select 'replies', id, to_jsonb(r) from public.replies r)
  ) or (select count(*) from phase2_preserved_rows) <>
    (select (select count(*) from public.posts) + (select count(*) from public.comments) + (select count(*) from public.replies)) then
    raise exception 'Content changed during migration';
  end if;
  if exists (select 1 from phase2_activity a full join public.topics t using(id)
    where a.last_activity_at is distinct from t.last_activity_at) then
    raise exception 'Activity changed during migration';
  end if;
  if exists (select 1 from public.topics where hidden_at is not null or hidden_by is not null or hidden_reason is not null) then
    raise exception 'Topic hidden state remains';
  end if;
  if has_any_column_privilege('authenticated', 'public.topics', 'UPDATE')
    or has_any_column_privilege('authenticated', 'public.post_topics', 'INSERT')
    or has_any_column_privilege('authenticated', 'public.post_topics', 'UPDATE')
    or has_table_privilege('authenticated', 'public.post_topics', 'DELETE') then
    raise exception 'Unexpected direct mutation privilege remains';
  end if;
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.prokind = 'f'
      and p.proname <> 'prevent_post_relationship_change'
      and pg_get_functiondef(p.oid) ~ '\m(p|post)\.topic_id\M') then
    raise exception 'A function still depends on legacy posts.topic_id';
  end if;
end; $$;
notify pgrst, 'reload schema';
$phase2_sql$;
end;
$phase2_atomic$;
-- Write pause is intentionally still active. Deploy/test before resume SQL.
