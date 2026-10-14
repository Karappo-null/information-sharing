-- Topic is optional. Existing topic_id values and related data are preserved.
begin;

alter table public.posts alter column topic_id drop not null;

create or replace function public.prevent_post_relationship_change()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.author_id is distinct from old.author_id then raise exception 'post ownership cannot be changed'; end if;
  if new.topic_id is distinct from old.topic_id and not public.is_admin() then raise exception 'only admins can change post topic'; end if;
  return new;
end;
$$;

create or replace function public.set_post_topic(p_post_id uuid, p_topic_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not public.is_admin() then raise exception 'not authorized'; end if;
  if p_topic_id is not null and not exists (select 1 from public.topics where id = p_topic_id and deleted_at is null and hidden_at is null) then raise exception 'topic not available'; end if;
  update public.posts set topic_id = p_topic_id where id = p_post_id and deleted_at is null and hidden_at is null;
  if not found then raise exception 'post not available'; end if;
end;
$$;
revoke all on function public.set_post_topic(uuid, uuid) from public, anon;
grant execute on function public.set_post_topic(uuid, uuid) to authenticated;


drop policy if exists "Users read active posts and admins read all posts" on public.posts;
create policy "Users read active posts and admins read all posts" on public.posts for select to authenticated using (public.is_admin() or (deleted_at is null and hidden_at is null and (topic_id is null or exists (select 1 from public.topics where id = topic_id and deleted_at is null and hidden_at is null))));
drop policy if exists "Authenticated users create posts in active topics" on public.posts;
drop policy if exists "Authenticated users create posts with optional topic" on public.posts;
create policy "Authenticated users create posts with optional topic" on public.posts for insert to authenticated with check (author_id = auth.uid() and deleted_at is null and hidden_at is null and (topic_id is null or exists (select 1 from public.topics where id = topic_id and deleted_at is null and hidden_at is null)));

create or replace function public.touch_topic_activity_from_post()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' then
    if new.topic_id is not distinct from old.topic_id then return new; end if;
  end if;
  if new.topic_id is not null then
    update public.topics set last_activity_at = now() where id = new.topic_id;
  end if;
  return new;
end;
$$;
drop trigger if exists posts_update_topic_activity on public.posts;
create trigger posts_update_topic_activity after insert or update of topic_id on public.posts
for each row execute function public.touch_topic_activity_from_post();

create or replace function public.get_post_for_display(p_post_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare result jsonb;
begin
  if auth.uid() is null or not exists (
    select 1 from public.posts p where p.id = p_post_id and (
      public.is_admin() or (p.deleted_at is null and p.hidden_at is null and (
        p.topic_id is null or exists (select 1 from public.topics t where t.id = p.topic_id and t.deleted_at is null and t.hidden_at is null)
      ))
    )
  ) then raise exception 'not authorized'; end if;
  select coalesce(jsonb_agg(post_row order by (post_row ->> 'created_at') desc), '[]'::jsonb) into result
  from (
    select jsonb_build_object(
      'id', p.id, 'topic_id', p.topic_id,
      'author_id', case when public.is_admin() or p.hidden_at is null then p.author_id else null end,
      'body', case when public.is_admin() or p.hidden_at is null then p.body else 'この投稿は運営者により非表示になっています。' end,
      'created_at', p.created_at, 'updated_at', p.updated_at,
      'is_hidden', p.hidden_at is not null, 'is_deleted', p.deleted_at is not null,
      'profiles', case when public.is_admin() or p.hidden_at is null then jsonb_build_object('id', profile.id, 'display_name', profile.display_name, 'role', profile.role) else null end,
      'topics', case when topic.id is null then null else jsonb_build_object('id', topic.id, 'title', topic.title) end,
      'post_images', case when public.is_admin() or p.hidden_at is null then coalesce((select jsonb_agg(jsonb_build_object('id', image.id, 'storage_path', image.storage_path)) from public.post_images image where image.post_id = p.id), '[]'::jsonb) else '[]'::jsonb end,
      'comments', case when not public.is_admin() and p.hidden_at is not null then '[]'::jsonb else coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'post_id', c.post_id, 'author_id', case when public.is_admin() or c.hidden_at is null then c.author_id else null end, 'body', case when public.is_admin() or c.hidden_at is null then c.body else 'このコメントは運営者により非表示になっています。' end, 'created_at', c.created_at, 'updated_at', c.updated_at, 'is_hidden', c.hidden_at is not null, 'is_deleted', c.deleted_at is not null, 'profiles', case when public.is_admin() or c.hidden_at is null then jsonb_build_object('id', cp.id, 'display_name', cp.display_name, 'role', cp.role) else null end) order by c.created_at desc) from public.comments c join public.profiles cp on cp.id = c.author_id where c.post_id = p.id and (public.is_admin() or c.deleted_at is null)), '[]'::jsonb) end
    ) as post_row
    from public.posts p
    join public.profiles profile on profile.id = p.author_id
    left join public.topics topic on topic.id = p.topic_id
    where p.id = p_post_id and (public.is_admin() or (p.deleted_at is null and p.hidden_at is null and (p.topic_id is null or (topic.deleted_at is null and topic.hidden_at is null))))
  ) rows;
  return result -> 0;
end;
$$;
revoke all on function public.get_post_for_display(uuid) from public, anon;
grant execute on function public.get_post_for_display(uuid) to authenticated;

create or replace function public.record_post_view(p_post_id uuid)
returns integer language plpgsql security definer set search_path = public as $$
declare total_count integer;
begin
  if auth.uid() is null or not exists (select 1 from public.posts p where p.id = p_post_id and (public.is_admin() or (p.deleted_at is null and p.hidden_at is null and (p.topic_id is null or exists (select 1 from public.topics t where t.id = p.topic_id and t.deleted_at is null and t.hidden_at is null))))) then raise exception 'not authorized'; end if;
  perform pg_advisory_xact_lock(hashtext(p_post_id::text || auth.uid()::text));
  if not exists (select 1 from public.post_views where post_id = p_post_id and user_id = auth.uid() and viewed_at >= now() - interval '1 minute') then insert into public.post_views (post_id, user_id) values (p_post_id, auth.uid()); end if;
  select count(*) into total_count from public.post_views where post_id = p_post_id;
  return total_count;
end;
$$;

create or replace function public.get_public_stats()
returns table(user_count bigint, topic_count bigint, post_count bigint, comment_count bigint, helpful_count bigint, topic_view_count bigint, post_view_count bigint, search_count bigint)
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'not authenticated'; end if;
  return query select
    (select count(*) from public.profiles),
    (select count(*) from public.topics where deleted_at is null and hidden_at is null),
    (select count(*) from public.posts post left join public.topics topic on topic.id = post.topic_id where post.deleted_at is null and post.hidden_at is null and (post.topic_id is null or (topic.deleted_at is null and topic.hidden_at is null))),
    (select count(*) from public.comments comment join public.posts post on post.id = comment.post_id left join public.topics topic on topic.id = post.topic_id where comment.deleted_at is null and comment.hidden_at is null and post.deleted_at is null and post.hidden_at is null and (post.topic_id is null or (topic.deleted_at is null and topic.hidden_at is null))),
    (select count(*) from public.post_helpful) + (select count(*) from public.comment_helpful),
    (select count(*) from public.topic_views),
    (select count(*) from public.post_views),
    (select count(*) from public.search_events);
end;
$$;

-- Function replacements retain grants. Explicitly restrict new/updated RPCs.
revoke all on function public.get_public_stats(), public.record_post_view(uuid) from public, anon;
grant execute on function public.get_public_stats(), public.record_post_view(uuid) to authenticated;

commit;
