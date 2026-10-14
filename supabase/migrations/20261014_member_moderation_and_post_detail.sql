-- Requires the existing logical-deletion and optional-Topic migrations.
-- Does not update profiles.role or existing content.
begin;

do $$
begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'profiles' and column_name = 'role' and data_type = 'text') then
    raise exception 'profiles.role must use the existing text schema; inspect the live role constraint before applying';
  end if;
  if not exists (
    select 1 from pg_constraint where conrelid = 'public.profiles'::regclass and contype = 'c'
      and pg_get_constraintdef(oid) like '%role%'
      and pg_get_constraintdef(oid) like '%''user''%'
      and pg_get_constraintdef(oid) like '%''member''%'
      and pg_get_constraintdef(oid) like '%''admin''%'
  ) then
    raise exception 'profiles.role CHECK must allow user/member/admin; inspect the live schema before applying';
  end if;
end;
$$;

create or replace function public.can_moderate()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role in ('member', 'admin'));
$$;

create or replace function public.prevent_post_relationship_change()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.author_id is distinct from old.author_id then raise exception 'post ownership cannot be changed'; end if;
  if new.topic_id is distinct from old.topic_id and not public.can_moderate() then raise exception 'only members and admins can change post topic'; end if;
  return new;
end;
$$;

create or replace function public.set_post_topic(p_post_id uuid, p_topic_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not public.can_moderate() then raise exception 'not authorized'; end if;
  if p_topic_id is not null and not exists (select 1 from public.topics where id = p_topic_id and deleted_at is null and hidden_at is null) then raise exception 'topic not available'; end if;
  update public.posts set topic_id = p_topic_id where id = p_post_id and deleted_at is null and hidden_at is null and (public.is_admin() or topic_id is null or exists (select 1 from public.topics t where t.id = topic_id and t.deleted_at is null and t.hidden_at is null));
  if not found then raise exception 'post not available'; end if;
end;
$$;

create or replace function public.set_post_hidden(p_post_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not public.can_moderate() then raise exception 'not authorized'; end if;
  update public.posts set hidden_at = now(), hidden_by = auth.uid(), hidden_reason = nullif(trim(p_reason), '') where id = p_post_id and hidden_at is null and (public.is_admin() or (deleted_at is null and (topic_id is null or exists (select 1 from public.topics t where t.id = topic_id and t.deleted_at is null and t.hidden_at is null))));
end;
$$;

create or replace function public.clear_post_hidden(p_post_id uuid)
returns void language plpgsql security definer set search_path = public as $$ begin if auth.uid() is null or not public.can_moderate() then raise exception 'not authorized'; end if; update public.posts set hidden_at = null, hidden_by = null, hidden_reason = null where id = p_post_id and (public.is_admin() or (deleted_at is null and (topic_id is null or exists (select 1 from public.topics t where t.id = topic_id and t.deleted_at is null and t.hidden_at is null)))); end; $$;

create or replace function public.set_comment_hidden(p_comment_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not public.can_moderate() then raise exception 'not authorized'; end if;
  update public.comments set hidden_at = now(), hidden_by = auth.uid(), hidden_reason = nullif(trim(p_reason), '') where id = p_comment_id and hidden_at is null and (public.is_admin() or (deleted_at is null and exists (select 1 from public.posts p where p.id = post_id and p.deleted_at is null and (p.topic_id is null or exists (select 1 from public.topics t where t.id = p.topic_id and t.deleted_at is null and t.hidden_at is null)))));
end;
$$;

create or replace function public.clear_comment_hidden(p_comment_id uuid)
returns void language plpgsql security definer set search_path = public as $$ begin if auth.uid() is null or not public.can_moderate() then raise exception 'not authorized'; end if; update public.comments set hidden_at = null, hidden_by = null, hidden_reason = null where id = p_comment_id and (public.is_admin() or (deleted_at is null and exists (select 1 from public.posts p where p.id = post_id and p.deleted_at is null and (p.topic_id is null or exists (select 1 from public.topics t where t.id = p.topic_id and t.deleted_at is null and t.hidden_at is null))))); end; $$;

create or replace function public.get_post_for_display(p_post_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare result jsonb;
begin
  if auth.uid() is null or not exists (
    select 1 from public.posts p where p.id = p_post_id and (
      public.is_admin() or (p.deleted_at is null and (
        p.topic_id is null or exists (select 1 from public.topics t where t.id = p.topic_id and t.deleted_at is null and t.hidden_at is null)
      ))
    )
  ) then raise exception 'not authorized'; end if;
  select coalesce(jsonb_agg(post_row order by (post_row ->> 'created_at') desc), '[]'::jsonb) into result
  from (
    select jsonb_build_object(
      'id', p.id, 'topic_id', p.topic_id,
      'author_id', case when public.can_moderate() or p.hidden_at is null then p.author_id else null end,
      'body', case when public.can_moderate() or p.hidden_at is null then p.body else 'この投稿は運営者により非表示になっています。' end,
      'created_at', p.created_at, 'updated_at', p.updated_at,
      'is_hidden', p.hidden_at is not null, 'is_deleted', p.deleted_at is not null,
      'profiles', case when public.can_moderate() or p.hidden_at is null then jsonb_build_object('id', profile.id, 'display_name', profile.display_name, 'role', profile.role) else null end,
      'topics', case when topic.id is null then null else jsonb_build_object('id', topic.id, 'title', topic.title, 'deleted_at', topic.deleted_at, 'hidden_at', topic.hidden_at) end,
      'post_images', case when public.can_moderate() or p.hidden_at is null then coalesce((select jsonb_agg(jsonb_build_object('id', image.id, 'storage_path', image.storage_path)) from public.post_images image where image.post_id = p.id), '[]'::jsonb) else '[]'::jsonb end,
      'comments', case when not public.can_moderate() and p.hidden_at is not null then '[]'::jsonb else coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'post_id', c.post_id, 'author_id', case when public.can_moderate() or c.hidden_at is null then c.author_id else null end, 'body', case when public.can_moderate() or c.hidden_at is null then c.body else 'このコメントは運営者により非表示になっています。' end, 'created_at', c.created_at, 'updated_at', c.updated_at, 'is_hidden', c.hidden_at is not null, 'is_deleted', c.deleted_at is not null, 'profiles', case when public.can_moderate() or c.hidden_at is null then jsonb_build_object('id', cp.id, 'display_name', cp.display_name, 'role', cp.role) else null end) order by c.created_at desc) from public.comments c join public.profiles cp on cp.id = c.author_id where c.post_id = p.id and (public.is_admin() or c.deleted_at is null)), '[]'::jsonb) end
    ) as post_row
    from public.posts p
    join public.profiles profile on profile.id = p.author_id
    left join public.topics topic on topic.id = p.topic_id
    where p.id = p_post_id and (public.is_admin() or (p.deleted_at is null and (p.topic_id is null or (topic.deleted_at is null and topic.hidden_at is null))))
  ) rows;
  return result -> 0;
end;
$$;

create or replace function public.get_topic_posts_for_display(p_topic_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare result jsonb;
begin
  if auth.uid() is null or not exists (select 1 from public.topics where id = p_topic_id and (public.is_admin() or (deleted_at is null and hidden_at is null))) then raise exception 'not authorized'; end if;
  select coalesce(jsonb_agg(post_row order by (post_row ->> 'created_at') desc), '[]'::jsonb) into result
  from (
    select jsonb_build_object(
      'id', p.id, 'topic_id', p.topic_id,
      'author_id', case when public.can_moderate() or p.hidden_at is null then p.author_id else null end,
      'body', case when public.can_moderate() or p.hidden_at is null then p.body else 'この投稿は運営者により非表示になっています。' end,
      'created_at', p.created_at, 'updated_at', p.updated_at,
      'is_hidden', p.hidden_at is not null, 'is_deleted', p.deleted_at is not null,
      'profiles', case when public.can_moderate() or p.hidden_at is null then jsonb_build_object('id', profile.id, 'display_name', profile.display_name, 'role', profile.role) else null end,
      'topics', jsonb_build_object('id', topic.id, 'title', topic.title),
      'post_images', case when public.can_moderate() or p.hidden_at is null then coalesce((select jsonb_agg(jsonb_build_object('id', image.id, 'storage_path', image.storage_path)) from public.post_images image where image.post_id = p.id), '[]'::jsonb) else '[]'::jsonb end,
      'comments', case when not public.can_moderate() and p.hidden_at is not null then '[]'::jsonb else coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'post_id', c.post_id, 'author_id', case when public.can_moderate() or c.hidden_at is null then c.author_id else null end, 'body', case when public.can_moderate() or c.hidden_at is null then c.body else 'このコメントは運営者により非表示になっています。' end, 'created_at', c.created_at, 'updated_at', c.updated_at, 'is_hidden', c.hidden_at is not null, 'is_deleted', c.deleted_at is not null, 'profiles', case when public.can_moderate() or c.hidden_at is null then jsonb_build_object('id', cp.id, 'display_name', cp.display_name, 'role', cp.role) else null end) order by c.created_at desc) from public.comments c join public.profiles cp on cp.id = c.author_id where c.post_id = p.id and (public.is_admin() or c.deleted_at is null)), '[]'::jsonb) end
    ) as post_row
    from public.posts p
    join public.profiles profile on profile.id = p.author_id
    join public.topics topic on topic.id = p.topic_id
    where p.topic_id = p_topic_id and (public.is_admin() or p.deleted_at is null)
  ) rows;
  return result;
end;
$$;

create or replace function public.record_post_view(p_post_id uuid)
returns integer language plpgsql security definer set search_path = public as $$
declare total_count integer;
begin
  if auth.uid() is null or not exists (select 1 from public.posts p where p.id = p_post_id and (public.is_admin() or (p.deleted_at is null and (p.hidden_at is null or public.can_moderate()) and (p.topic_id is null or exists (select 1 from public.topics t where t.id = p.topic_id and t.deleted_at is null and t.hidden_at is null))))) then raise exception 'not authorized'; end if;
  perform pg_advisory_xact_lock(hashtext(p_post_id::text || auth.uid()::text));
  if not exists (select 1 from public.post_views where post_id = p_post_id and user_id = auth.uid() and viewed_at >= now() - interval '1 minute') then insert into public.post_views (post_id, user_id) values (p_post_id, auth.uid()); end if;
  select count(*) into total_count from public.post_views where post_id = p_post_id;
  return total_count;
end;
$$;

drop policy if exists "Users read active posts and admins read all posts" on public.posts;
create policy "Users read active posts and admins read all posts" on public.posts for select to authenticated using (public.is_admin() or (deleted_at is null and (hidden_at is null or public.can_moderate()) and (topic_id is null or exists (select 1 from public.topics where id = topic_id and deleted_at is null and hidden_at is null))));
drop policy if exists "Users read active comments and admins read all comments" on public.comments;
create policy "Users read active comments and admins read all comments" on public.comments for select to authenticated using (public.is_admin() or (deleted_at is null and (hidden_at is null or public.can_moderate()) and exists (select 1 from public.posts where id = post_id and deleted_at is null and (hidden_at is null or public.can_moderate()))));
drop policy if exists "Users read images of active posts and admins read all images" on public.post_images;
create policy "Users read images of active posts and admins read all images" on public.post_images for select to authenticated using (public.is_admin() or exists (select 1 from public.posts where id = post_id and deleted_at is null and (hidden_at is null or public.can_moderate())));
drop policy if exists "Users read images of active posts and admins read all images" on storage.objects;
create policy "Users read images of active posts and admins read all images" on storage.objects for select to authenticated using (bucket_id = 'post-images' and (public.is_admin() or exists (select 1 from public.post_images image join public.posts post on post.id = image.post_id where image.storage_path = name and post.deleted_at is null and (post.hidden_at is null or public.can_moderate()))));

revoke all on function public.can_moderate(), public.set_post_topic(uuid, uuid), public.set_post_hidden(uuid, text), public.clear_post_hidden(uuid), public.set_comment_hidden(uuid, text), public.clear_comment_hidden(uuid), public.get_post_for_display(uuid), public.get_topic_posts_for_display(uuid), public.record_post_view(uuid) from public, anon;
grant execute on function public.can_moderate(), public.set_post_topic(uuid, uuid), public.set_post_hidden(uuid, text), public.clear_post_hidden(uuid), public.set_comment_hidden(uuid, text), public.clear_comment_hidden(uuid), public.get_post_for_display(uuid), public.get_topic_posts_for_display(uuid), public.record_post_view(uuid) to authenticated;

commit;
