-- 新しいSupabaseプロジェクトのSQL Editorで実行してください。
-- 既に旧プロトタイプのスキーマを実行済みの場合は、データを残したまま移行するSQLを別途用意します。

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null check (char_length(display_name) between 1 and 30),
  role text not null default 'user' check (role in ('user', 'member', 'admin')),
  created_at timestamptz not null default now()
);
create table public.topics (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(title) between 1 and 100),
  description text check (char_length(description) <= 280),
  author_id uuid not null default auth.uid() references public.profiles(id),
  created_at timestamptz not null default now(),
  last_activity_at timestamptz not null default now(),
  deleted_at timestamptz,
  deleted_by uuid references public.profiles(id),
  hidden_at timestamptz,
  hidden_by uuid references public.profiles(id),
  hidden_reason text,
  check ((deleted_at is null) = (deleted_by is null)),
  check ((hidden_at is null) = (hidden_by is null))
);
create table public.posts (
  id uuid primary key default gen_random_uuid(),
  topic_id uuid references public.topics(id) on delete cascade,
  author_id uuid not null default auth.uid() references public.profiles(id),
  body text not null check (char_length(body) between 1 and 5000),
  created_at timestamptz not null default now(),
  updated_at timestamptz,
  deleted_at timestamptz,
  deleted_by uuid references public.profiles(id),
  hidden_at timestamptz,
  hidden_by uuid references public.profiles(id),
  hidden_reason text,
  check ((deleted_at is null) = (deleted_by is null)),
  check ((hidden_at is null) = (hidden_by is null))
);
create table public.comments (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.posts(id) on delete cascade,
  author_id uuid not null default auth.uid() references public.profiles(id),
  body text not null check (char_length(body) between 1 and 2000),
  created_at timestamptz not null default now(),
  updated_at timestamptz,
  deleted_at timestamptz,
  deleted_by uuid references public.profiles(id),
  hidden_at timestamptz,
  hidden_by uuid references public.profiles(id),
  hidden_reason text,
  check ((deleted_at is null) = (deleted_by is null)),
  check ((hidden_at is null) = (hidden_by is null))
);
create table public.post_images (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.posts(id) on delete cascade,
  storage_path text not null unique,
  created_at timestamptz not null default now()
);
create table public.post_helpful (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.posts(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (post_id, user_id)
);
create table public.comment_helpful (
  id uuid primary key default gen_random_uuid(),
  comment_id uuid not null references public.comments(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (comment_id, user_id)
);
create table public.post_revisions (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.posts(id) on delete cascade,
  editor_id uuid not null references public.profiles(id),
  body text not null,
  created_at timestamptz not null default now()
);
create table public.comment_revisions (
  id uuid primary key default gen_random_uuid(),
  comment_id uuid not null references public.comments(id) on delete cascade,
  editor_id uuid not null references public.profiles(id),
  body text not null,
  created_at timestamptz not null default now()
);
create table public.search_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  query text not null check (char_length(trim(query)) > 0),
  result_count integer not null check (result_count >= 0),
  searched_at timestamptz not null default now()
);
create table public.search_result_clicks (
  id uuid primary key default gen_random_uuid(),
  search_event_id uuid not null references public.search_events(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  target_type text not null check (target_type in ('topic', 'post', 'comment')),
  target_id uuid not null,
  clicked_at timestamptz not null default now()
);
create table public.topic_views (
  id uuid primary key default gen_random_uuid(),
  topic_id uuid not null references public.topics(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  viewed_at timestamptz not null default now()
);
create table public.post_views (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.posts(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  viewed_at timestamptz not null default now()
);

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, coalesce(nullif(trim(new.raw_user_meta_data ->> 'display_name'), ''), split_part(new.email, '@', 1)));
  return new;
end;
$$;
create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin');
$$;
create or replace function public.can_moderate()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role in ('member', 'admin'));
$$;
revoke all on function public.can_moderate() from public, anon;
grant execute on function public.can_moderate() to authenticated;

create or replace function public.prevent_ownership_change()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.author_id is distinct from old.author_id then raise exception 'author_id cannot be changed'; end if;
  return new;
end;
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
revoke all on function public.set_post_topic(uuid, uuid) from public, anon;
grant execute on function public.set_post_topic(uuid, uuid) to authenticated;

create or replace function public.prevent_comment_relationship_change()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.author_id is distinct from old.author_id or new.post_id is distinct from old.post_id then raise exception 'comment ownership and post cannot be changed'; end if;
  return new;
end;
$$;
create or replace function public.update_topic_content(p_topic_id uuid, p_title text, p_description text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.topics where id = p_topic_id and deleted_at is null and hidden_at is null and (author_id = auth.uid() or public.is_admin())) then raise exception 'not authorized'; end if;
  update public.topics set title = p_title, description = p_description where id = p_topic_id;
end;
$$;
create or replace function public.soft_delete_topic(p_topic_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not authorized'; end if;
  update public.topics set deleted_at = now(), deleted_by = auth.uid() where id = p_topic_id and deleted_at is null;
end;
$$;
create or replace function public.soft_delete_post(p_post_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.posts where id = p_post_id and deleted_at is null and (author_id = auth.uid() or public.is_admin())) then raise exception 'not authorized'; end if;
  update public.posts set deleted_at = now(), deleted_by = auth.uid() where id = p_post_id;
end;
$$;
create or replace function public.soft_delete_comment(p_comment_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.comments where id = p_comment_id and deleted_at is null and (author_id = auth.uid() or public.is_admin())) then raise exception 'not authorized'; end if;
  update public.comments set deleted_at = now(), deleted_by = auth.uid() where id = p_comment_id;
end;
$$;
create or replace function public.set_topic_hidden(p_topic_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not authorized'; end if;
  update public.topics set hidden_at = now(), hidden_by = auth.uid(), hidden_reason = nullif(trim(p_reason), '') where id = p_topic_id and hidden_at is null;
end;
$$;
create or replace function public.set_post_hidden(p_post_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not public.can_moderate() then raise exception 'not authorized'; end if;
  update public.posts set hidden_at = now(), hidden_by = auth.uid(), hidden_reason = nullif(trim(p_reason), '') where id = p_post_id and hidden_at is null and (public.is_admin() or (deleted_at is null and (topic_id is null or exists (select 1 from public.topics t where t.id = topic_id and t.deleted_at is null and t.hidden_at is null))));
end;
$$;
create or replace function public.set_comment_hidden(p_comment_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not public.can_moderate() then raise exception 'not authorized'; end if;
  update public.comments set hidden_at = now(), hidden_by = auth.uid(), hidden_reason = nullif(trim(p_reason), '') where id = p_comment_id and hidden_at is null and (public.is_admin() or (deleted_at is null and exists (select 1 from public.posts p where p.id = post_id and p.deleted_at is null and (p.topic_id is null or exists (select 1 from public.topics t where t.id = p.topic_id and t.deleted_at is null and t.hidden_at is null)))));
end;
$$;
create or replace function public.clear_topic_hidden(p_topic_id uuid)
returns void language plpgsql security definer set search_path = public as $$ begin if not public.is_admin() then raise exception 'not authorized'; end if; update public.topics set hidden_at = null, hidden_by = null, hidden_reason = null where id = p_topic_id; end; $$;
create or replace function public.clear_post_hidden(p_post_id uuid)
returns void language plpgsql security definer set search_path = public as $$ begin if auth.uid() is null or not public.can_moderate() then raise exception 'not authorized'; end if; update public.posts set hidden_at = null, hidden_by = null, hidden_reason = null where id = p_post_id and (public.is_admin() or (deleted_at is null and (topic_id is null or exists (select 1 from public.topics t where t.id = topic_id and t.deleted_at is null and t.hidden_at is null)))); end; $$;
create or replace function public.clear_comment_hidden(p_comment_id uuid)
returns void language plpgsql security definer set search_path = public as $$ begin if auth.uid() is null or not public.can_moderate() then raise exception 'not authorized'; end if; update public.comments set hidden_at = null, hidden_by = null, hidden_reason = null where id = p_comment_id and (public.is_admin() or (deleted_at is null and exists (select 1 from public.posts p where p.id = post_id and p.deleted_at is null and (p.topic_id is null or exists (select 1 from public.topics t where t.id = p.topic_id and t.deleted_at is null and t.hidden_at is null))))); end; $$;
create or replace function public.update_post_with_revision(p_post_id uuid, p_body text)
returns void language plpgsql security definer set search_path = public as $$
declare previous_body text;
begin
  select body into previous_body from public.posts where id = p_post_id;
  if not found then raise exception 'post not found'; end if;
  if not exists (select 1 from public.posts where id = p_post_id and deleted_at is null and hidden_at is null and (author_id = auth.uid() or public.is_admin())) then raise exception 'not authorized'; end if;
  if previous_body is distinct from p_body then
    insert into public.post_revisions (post_id, editor_id, body) values (p_post_id, auth.uid(), previous_body);
    update public.posts set body = p_body, updated_at = now() where id = p_post_id;
  end if;
end;
$$;
create or replace function public.update_comment_with_revision(p_comment_id uuid, p_body text)
returns void language plpgsql security definer set search_path = public as $$
declare previous_body text;
begin
  select body into previous_body from public.comments where id = p_comment_id;
  if not found then raise exception 'comment not found'; end if;
  if not exists (select 1 from public.comments where id = p_comment_id and deleted_at is null and hidden_at is null and (author_id = auth.uid() or public.is_admin())) then raise exception 'not authorized'; end if;
  if previous_body is distinct from p_body then
    insert into public.comment_revisions (comment_id, editor_id, body) values (p_comment_id, auth.uid(), previous_body);
    update public.comments set body = p_body, updated_at = now() where id = p_comment_id;
  end if;
end;
$$;
revoke all on function public.update_post_with_revision(uuid, text) from public;
revoke all on function public.update_comment_with_revision(uuid, text) from public;
grant execute on function public.update_post_with_revision(uuid, text) to authenticated;
grant execute on function public.update_comment_with_revision(uuid, text) to authenticated;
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
revoke all on function public.get_topic_posts_for_display(uuid) from public;
grant execute on function public.get_topic_posts_for_display(uuid) to authenticated;
revoke all on function public.update_topic_content(uuid, text, text), public.soft_delete_topic(uuid), public.soft_delete_post(uuid), public.soft_delete_comment(uuid), public.set_topic_hidden(uuid, text), public.set_post_hidden(uuid, text), public.set_comment_hidden(uuid, text), public.clear_topic_hidden(uuid), public.clear_post_hidden(uuid), public.clear_comment_hidden(uuid) from public;
grant execute on function public.update_topic_content(uuid, text, text), public.soft_delete_topic(uuid), public.soft_delete_post(uuid), public.soft_delete_comment(uuid), public.set_topic_hidden(uuid, text), public.set_post_hidden(uuid, text), public.set_comment_hidden(uuid, text), public.clear_topic_hidden(uuid), public.clear_post_hidden(uuid), public.clear_comment_hidden(uuid) to authenticated;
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
revoke all on function public.get_post_for_display(uuid) from public, anon;
grant execute on function public.get_post_for_display(uuid) to authenticated;

create or replace function public.record_topic_view(p_topic_id uuid)
returns integer language plpgsql security definer set search_path = public as $$
declare total_count integer;
begin
  if auth.uid() is null or not exists (select 1 from public.topics where id = p_topic_id and (public.is_admin() or (deleted_at is null and hidden_at is null))) then raise exception 'not authorized'; end if;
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
  if auth.uid() is null or not exists (select 1 from public.posts p where p.id = p_post_id and (public.is_admin() or (p.deleted_at is null and (p.hidden_at is null or public.can_moderate()) and (p.topic_id is null or exists (select 1 from public.topics t where t.id = p.topic_id and t.deleted_at is null and t.hidden_at is null))))) then raise exception 'not authorized'; end if;
  perform pg_advisory_xact_lock(hashtext(p_post_id::text || auth.uid()::text));
  if not exists (select 1 from public.post_views where post_id = p_post_id and user_id = auth.uid() and viewed_at >= now() - interval '1 minute') then insert into public.post_views (post_id, user_id) values (p_post_id, auth.uid()); end if;
  select count(*) into total_count from public.post_views where post_id = p_post_id;
  return total_count;
end;
$$;
create or replace function public.get_topic_view_counts(p_topic_ids uuid[])
returns table(topic_id uuid, view_count bigint) language sql security definer set search_path = public as $$ select topic_id, count(*) from public.topic_views where topic_id = any(p_topic_ids) group by topic_id; $$;
create or replace function public.get_post_view_counts(p_post_ids uuid[])
returns table(post_id uuid, view_count bigint)
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'not authorized'; end if;
  return query
  select p.id, count(v.id)
  from public.posts p left join public.topics t on t.id = p.topic_id
  left join public.post_views v on v.post_id = p.id
  where p.id = any(p_post_ids) and (
    public.is_admin() or (
      p.deleted_at is null and (p.hidden_at is null or public.can_moderate())
      and (p.topic_id is null or (t.deleted_at is null and t.hidden_at is null))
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
    (select count(*) from public.topics where deleted_at is null and hidden_at is null),
    (select count(*) from public.posts post left join public.topics topic on topic.id = post.topic_id where post.deleted_at is null and post.hidden_at is null and (post.topic_id is null or (topic.deleted_at is null and topic.hidden_at is null))),
    (select count(*) from public.comments comment join public.posts post on post.id = comment.post_id left join public.topics topic on topic.id = post.topic_id where comment.deleted_at is null and comment.hidden_at is null and post.deleted_at is null and post.hidden_at is null and (post.topic_id is null or (topic.deleted_at is null and topic.hidden_at is null))),
    (select count(*) from public.post_helpful) + (select count(*) from public.comment_helpful),
    (select count(*) from public.topic_views),
    (select count(*) from public.post_views),
    (select count(*) from public.search_events);
end;
$$;
revoke all on function public.record_topic_view(uuid), public.record_post_view(uuid), public.get_topic_view_counts(uuid[]), public.get_post_view_counts(uuid[]), public.get_public_stats() from public;
grant execute on function public.record_topic_view(uuid), public.record_post_view(uuid), public.get_topic_view_counts(uuid[]), public.get_post_view_counts(uuid[]), public.get_public_stats() to authenticated;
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
create or replace function public.touch_topic_activity_from_comment()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  update public.topics set last_activity_at = now()
  where id = (select topic_id from public.posts where id = new.post_id);
  return new;
end;
$$;
create trigger on_auth_user_created after insert on auth.users for each row execute procedure public.handle_new_user();
create trigger topics_keep_author before update on public.topics for each row execute procedure public.prevent_ownership_change();
create trigger posts_keep_relationship before update on public.posts for each row execute procedure public.prevent_post_relationship_change();
create trigger comments_keep_relationship before update on public.comments for each row execute procedure public.prevent_comment_relationship_change();
create trigger posts_update_topic_activity after insert or update of topic_id on public.posts for each row execute procedure public.touch_topic_activity_from_post();
create trigger comments_update_topic_activity after insert on public.comments for each row execute procedure public.touch_topic_activity_from_comment();

alter table public.profiles enable row level security;
alter table public.topics enable row level security;
alter table public.posts enable row level security;
alter table public.comments enable row level security;
alter table public.post_images enable row level security;
alter table public.post_helpful enable row level security;
alter table public.comment_helpful enable row level security;
alter table public.post_revisions enable row level security;
alter table public.comment_revisions enable row level security;
alter table public.search_events enable row level security;
alter table public.search_result_clicks enable row level security;
alter table public.topic_views enable row level security;
alter table public.post_views enable row level security;
create policy "Authenticated users read profiles" on public.profiles for select to authenticated using (true);
create policy "Users read active topics and admins read all topics" on public.topics for select to authenticated using (public.is_admin() or (deleted_at is null and hidden_at is null));
create policy "Authenticated users create topics" on public.topics for insert to authenticated with check (author_id = auth.uid());
create policy "Users read active posts and admins read all posts" on public.posts for select to authenticated using (public.is_admin() or (deleted_at is null and (hidden_at is null or public.can_moderate()) and (topic_id is null or exists (select 1 from public.topics where id = topic_id and deleted_at is null and hidden_at is null))));
create policy "Authenticated users create posts with optional topic" on public.posts for insert to authenticated with check (author_id = auth.uid() and deleted_at is null and hidden_at is null and (topic_id is null or exists (select 1 from public.topics where id = topic_id and deleted_at is null and hidden_at is null)));
create policy "Users read active comments and admins read all comments" on public.comments for select to authenticated using (public.is_admin() or (deleted_at is null and (hidden_at is null or public.can_moderate()) and exists (select 1 from public.posts where id = post_id and deleted_at is null and (hidden_at is null or public.can_moderate()))));
create policy "Authenticated users create comments on active posts" on public.comments for insert to authenticated with check (author_id = auth.uid() and exists (select 1 from public.posts where id = post_id and deleted_at is null and hidden_at is null));
create policy "Users read images of active posts and admins read all images" on public.post_images for select to authenticated using (public.is_admin() or exists (select 1 from public.posts where id = post_id and deleted_at is null and (hidden_at is null or public.can_moderate())));
create policy "Post authors add image records" on public.post_images for insert to authenticated with check (exists (select 1 from public.posts where id = post_id and deleted_at is null and hidden_at is null and author_id = auth.uid()));
create policy "Admins add image records" on public.post_images for insert to authenticated with check (public.is_admin());
create policy "Post authors and admins delete image records" on public.post_images for delete to authenticated using (exists (select 1 from public.posts where id = post_id and deleted_at is null and hidden_at is null and (author_id = auth.uid() or public.is_admin())));
create policy "Users read helpful for active posts and admins read all" on public.post_helpful for select to authenticated using (public.is_admin() or exists (select 1 from public.posts where id = post_id and deleted_at is null and hidden_at is null));
create policy "Users add post helpful" on public.post_helpful for insert to authenticated with check (user_id = auth.uid() and exists (select 1 from public.posts where id = post_id and deleted_at is null and hidden_at is null));
create policy "Users remove their own post helpful" on public.post_helpful for delete to authenticated using (user_id = auth.uid());
create policy "Users read helpful for active comments and admins read all" on public.comment_helpful for select to authenticated using (public.is_admin() or exists (select 1 from public.comments where id = comment_id and deleted_at is null and hidden_at is null));
create policy "Users add comment helpful" on public.comment_helpful for insert to authenticated with check (user_id = auth.uid() and exists (select 1 from public.comments where id = comment_id and deleted_at is null and hidden_at is null));
create policy "Users remove their own comment helpful" on public.comment_helpful for delete to authenticated using (user_id = auth.uid());
create policy "Users read their own search events" on public.search_events for select to authenticated using (user_id = auth.uid());
create policy "Users create their own search events" on public.search_events for insert to authenticated with check (user_id = auth.uid());
create policy "Users create their own search result clicks" on public.search_result_clicks for insert to authenticated with check (user_id = auth.uid() and exists (select 1 from public.search_events where id = search_event_id and user_id = auth.uid()));
create policy "Admins read post revisions" on public.post_revisions for select to authenticated using (public.is_admin());
create policy "Admins read comment revisions" on public.comment_revisions for select to authenticated using (public.is_admin());

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('post-images', 'post-images', false, 31457280, array['image/webp'])
on conflict (id) do update set public = false, file_size_limit = 31457280, allowed_mime_types = array['image/webp'];
create policy "Users read images of active posts and admins read all images" on storage.objects for select to authenticated using (bucket_id = 'post-images' and (public.is_admin() or exists (select 1 from public.post_images image join public.posts post on post.id = image.post_id where image.storage_path = name and post.deleted_at is null and (post.hidden_at is null or public.can_moderate()))));
create policy "Users upload their own post images" on storage.objects for insert to authenticated with check (bucket_id = 'post-images' and (storage.foldername(name))[1] = (select auth.uid()::text) and storage.extension(name) = 'webp');
create policy "Owners and admins delete post images" on storage.objects for delete to authenticated using (bucket_id = 'post-images' and (owner_id = (select auth.uid()::text) or public.is_admin()));

create index posts_topic_created_at_idx on public.posts (topic_id, created_at);
create index topics_last_activity_at_idx on public.topics (last_activity_at desc);
create index comments_post_created_at_idx on public.comments (post_id, created_at);
create index post_images_post_id_idx on public.post_images (post_id);
create index post_helpful_post_id_idx on public.post_helpful (post_id);
create index comment_helpful_comment_id_idx on public.comment_helpful (comment_id);
create index post_revisions_post_id_created_at_idx on public.post_revisions (post_id, created_at);
create index comment_revisions_comment_id_created_at_idx on public.comment_revisions (comment_id, created_at);
create index search_events_searched_at_idx on public.search_events (searched_at);
create index search_events_user_searched_at_idx on public.search_events (user_id, searched_at);
create index search_events_query_idx on public.search_events (query);
create index search_result_clicks_event_id_idx on public.search_result_clicks (search_event_id);
create index search_result_clicks_clicked_at_idx on public.search_result_clicks (clicked_at);
create index search_result_clicks_target_idx on public.search_result_clicks (target_type, target_id);
create index topic_views_topic_user_viewed_at_idx on public.topic_views (topic_id, user_id, viewed_at);
create index topic_views_topic_id_idx on public.topic_views (topic_id);
create index post_views_post_user_viewed_at_idx on public.post_views (post_id, user_id, viewed_at);
create index post_views_post_id_idx on public.post_views (post_id);

-- Comment Replies (three levels only).
-- Apply after 20261014_member_moderation_and_post_detail.sql.
-- Run the whole file in Supabase SQL Editor. Existing content is not rewritten.

create table public.replies (
  id uuid primary key default gen_random_uuid(),
  comment_id uuid not null references public.comments(id) on delete cascade,
  author_id uuid not null default auth.uid() references public.profiles(id),
  body text not null check (char_length(body) between 1 and 2000),
  created_at timestamptz not null default now(),
  updated_at timestamptz,
  deleted_at timestamptz,
  deleted_by uuid references public.profiles(id),
  hidden_at timestamptz,
  hidden_by uuid references public.profiles(id),
  hidden_reason text,
  check ((deleted_at is null) = (deleted_by is null)),
  check ((hidden_at is null) = (hidden_by is null)),
  check (hidden_at is not null or hidden_reason is null)
);
create table public.reply_revisions (
  id uuid primary key default gen_random_uuid(),
  reply_id uuid not null references public.replies(id) on delete cascade,
  editor_id uuid not null references public.profiles(id),
  body text not null,
  created_at timestamptz not null default now()
);
create index replies_comment_created_id_idx on public.replies (comment_id, created_at, id);
create index reply_revisions_reply_created_idx on public.reply_revisions (reply_id, created_at);
alter table public.replies enable row level security;
alter table public.reply_revisions enable row level security;
revoke all on public.replies, public.reply_revisions from public, anon, authenticated;
grant select on public.replies, public.reply_revisions to authenticated;

-- Definer helper intentionally bypasses Comment RLS: a hidden Comment's active
-- Replies remain readable, without exposing that Comment's body or author.
create or replace function public.reply_parent_available(p_comment_id uuid, p_active boolean default false)
returns boolean language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and exists (
    select 1 from public.comments c join public.posts p on p.id = c.post_id
    left join public.topics t on t.id = p.topic_id
    where c.id = p_comment_id and (
      (not p_active and public.is_admin()) or (
        c.deleted_at is null and p.deleted_at is null
        and (p.topic_id is null or (t.deleted_at is null and t.hidden_at is null))
        and (p.hidden_at is null or (not p_active and public.can_moderate()))
        and (not p_active or c.hidden_at is null)
      )
    )
  );
$$;
create policy "Users read active replies and admins read all" on public.replies
for select to authenticated using (
  public.reply_parent_available(comment_id)
  and (public.is_admin() or (deleted_at is null and (hidden_at is null or public.can_moderate())))
);
create policy "Admins read reply revisions" on public.reply_revisions
for select to authenticated using (public.is_admin());

create or replace function public.prevent_reply_relationship_change()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.author_id is distinct from old.author_id or new.comment_id is distinct from old.comment_id then
    raise exception 'reply ownership and parent cannot be changed';
  end if;
  return new;
end;
$$;
create trigger replies_keep_relationship before update on public.replies
for each row execute function public.prevent_reply_relationship_change();

create or replace function public.touch_topic_activity_from_reply()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  update public.topics set last_activity_at = now()
  where id = (select p.topic_id from public.comments c join public.posts p on p.id = c.post_id where c.id = new.comment_id);
  return new;
end;
$$;
create trigger replies_update_topic_activity after insert on public.replies
for each row execute function public.touch_topic_activity_from_reply();

create or replace function public.create_reply(p_comment_id uuid, p_body text)
returns uuid language plpgsql security definer set search_path = public as $$
declare reply_id uuid;
begin
  -- Hold parent rows while checking their active state and inserting.
  perform 1 from public.comments c join public.posts p on p.id = c.post_id
    where c.id = p_comment_id for share of c, p;
  if not public.reply_parent_available(p_comment_id, true) then raise exception 'not authorized'; end if;
  if char_length(trim(p_body)) not between 1 and 2000 or p_body is null then raise exception 'invalid reply body'; end if;
  insert into public.replies (comment_id, author_id, body) values (p_comment_id, auth.uid(), trim(p_body)) returning id into reply_id;
  return reply_id;
end;
$$;

create or replace function public.update_reply_with_revision(p_reply_id uuid, p_body text)
returns void language plpgsql security definer set search_path = public as $$
declare previous public.replies%rowtype;
begin
  select * into previous from public.replies where id = p_reply_id for update;
  if not found then raise exception 'reply not found'; end if;
  if auth.uid() is null or not (previous.author_id = auth.uid() or public.is_admin())
    or previous.deleted_at is not null or previous.hidden_at is not null
    or not public.reply_parent_available(previous.comment_id, true) then raise exception 'not authorized'; end if;
  if p_body is null or char_length(trim(p_body)) not between 1 and 2000 then raise exception 'invalid reply body'; end if;
  if previous.body is distinct from trim(p_body) then
    insert into public.reply_revisions (reply_id, editor_id, body) values (p_reply_id, auth.uid(), previous.body);
    update public.replies set body = trim(p_body), updated_at = now() where id = p_reply_id;
  end if;
end;
$$;

-- Mutations must not operate under deleted/hidden Posts or Topics, even for
-- moderators. A hidden Comment may still contain independently moderated Replies.
create or replace function public.reply_parent_mutable(p_comment_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and exists (
    select 1 from public.comments c join public.posts p on p.id = c.post_id
    left join public.topics t on t.id = p.topic_id
    where c.id = p_comment_id and c.deleted_at is null
      and p.deleted_at is null and p.hidden_at is null
      and (p.topic_id is null or (t.deleted_at is null and t.hidden_at is null))
  );
$$;

create or replace function public.soft_delete_reply(p_reply_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare previous public.replies%rowtype;
begin
  select * into previous from public.replies where id = p_reply_id for update;
  if not found or auth.uid() is null then raise exception 'not authorized'; end if;
  if not (previous.author_id = auth.uid() or public.is_admin())
    or not public.reply_parent_mutable(previous.comment_id) then raise exception 'not authorized'; end if;
  if previous.deleted_at is null then
    update public.replies set deleted_at = now(), deleted_by = auth.uid() where id = p_reply_id;
  end if;
end;
$$;

-- Internal implementation; only the two granted wrappers can be called by clients.
create or replace function public.change_reply_hidden(p_reply_id uuid, p_hidden boolean, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare previous public.replies%rowtype;
begin
  select * into previous from public.replies where id = p_reply_id for update;
  if not found or auth.uid() is null or not public.can_moderate() then raise exception 'not authorized'; end if;
  if previous.deleted_at is not null or not public.reply_parent_mutable(previous.comment_id) then raise exception 'not authorized'; end if;
  if p_hidden then
    if previous.hidden_at is null then
      update public.replies set hidden_at = now(), hidden_by = auth.uid(), hidden_reason = nullif(trim(p_reason), '') where id = p_reply_id;
    end if;
  else
    update public.replies set hidden_at = null, hidden_by = null, hidden_reason = null where id = p_reply_id;
  end if;
end;
$$;
create or replace function public.set_reply_hidden(p_reply_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
begin perform public.change_reply_hidden(p_reply_id, true, p_reason); end;
$$;
create or replace function public.clear_reply_hidden(p_reply_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin perform public.change_reply_hidden(p_reply_id, false, null); end;
$$;

-- One request for every Reply in a Post; ordinary users receive sanitized hidden rows.
create or replace function public.get_post_replies_for_display(p_post_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare result jsonb;
begin
  if auth.uid() is null then raise exception 'not authorized'; end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', r.id, 'comment_id', r.comment_id,
    'author_id', case when public.can_moderate() or r.hidden_at is null then r.author_id else null end,
    'body', case when public.can_moderate() or r.hidden_at is null then r.body else null end,
    'created_at', r.created_at, 'updated_at', r.updated_at,
    'is_deleted', r.deleted_at is not null, 'is_hidden', r.hidden_at is not null,
    'profiles', case when public.can_moderate() or r.hidden_at is null then jsonb_build_object('id', profile.id, 'display_name', profile.display_name, 'role', profile.role) else null end
  ) order by r.created_at asc, r.id asc), '[]'::jsonb) into result
  from public.replies r join public.comments c on c.id = r.comment_id
  join public.profiles profile on profile.id = r.author_id
  where c.post_id = p_post_id and public.reply_parent_available(c.id)
    and (public.is_admin() or r.deleted_at is null);
  return result;
end;
$$;

-- Public-facing conversation count, identical for every role.
-- Inactive Comments and their Replies do not count, even if the Replies remain displayed.
create or replace function public.get_conversation_counts(p_post_ids uuid[])
returns table(post_id uuid, conversation_count bigint)
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'not authorized'; end if;
  return query
  with available_posts as (
    select p.id from public.posts p left join public.topics t on t.id = p.topic_id
    where p.id = any(p_post_ids) and p.deleted_at is null and p.hidden_at is null
      and (p.topic_id is null or (t.deleted_at is null and t.hidden_at is null))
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

revoke all on function public.reply_parent_available(uuid, boolean), public.create_reply(uuid, text), public.update_reply_with_revision(uuid, text), public.soft_delete_reply(uuid), public.change_reply_hidden(uuid, boolean, text), public.set_reply_hidden(uuid, text), public.clear_reply_hidden(uuid), public.get_post_replies_for_display(uuid), public.get_conversation_counts(uuid[]) from public, anon, authenticated;
grant execute on function public.reply_parent_available(uuid, boolean), public.create_reply(uuid, text), public.update_reply_with_revision(uuid, text), public.soft_delete_reply(uuid), public.set_reply_hidden(uuid, text), public.clear_reply_hidden(uuid), public.get_post_replies_for_display(uuid), public.get_conversation_counts(uuid[]) to authenticated;
revoke all on function public.prevent_reply_relationship_change(), public.touch_topic_activity_from_reply() from public, anon, authenticated;
revoke all on function public.reply_parent_mutable(uuid) from public, anon, authenticated;

-- Independent Post detail view events (not impressions).
-- Apply to the existing ShareBoard database with member moderation helpers.
-- Run the complete transaction in SQL Editor. Does not alter post_views or existing logs.

create table public.post_detail_views (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.posts(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  viewed_at timestamptz not null default now()
);
create index post_detail_views_post_user_viewed_idx
  on public.post_detail_views (post_id, user_id, viewed_at desc);
create index post_detail_views_post_id_idx on public.post_detail_views (post_id);

alter table public.post_detail_views enable row level security;
-- No browser role can read raw events or write them directly, including app admins.
-- Trusted DB administration can analyze/aggregate the retained records separately.
revoke all on public.post_detail_views from public, anon, authenticated;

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
        and (p.topic_id is null or exists (
          select 1 from public.topics t where t.id = p.topic_id and t.deleted_at is null and t.hidden_at is null
        ))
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
revoke all on function public.record_post_detail_view(uuid) from public, anon, authenticated;
grant execute on function public.record_post_detail_view(uuid) to authenticated;

create or replace function public.get_post_internal_view_counts(p_post_ids uuid[])
returns table(post_id uuid, impression_count bigint, detail_view_count bigint)
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not public.can_moderate() then raise exception 'not authorized'; end if;
  return query
  with available_posts as (
    select p.id from public.posts p left join public.topics t on t.id = p.topic_id
    where p.id = any(p_post_ids) and (
      public.is_admin() or (p.deleted_at is null and (p.topic_id is null or (t.deleted_at is null and t.hidden_at is null)))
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
revoke all on function public.get_post_internal_view_counts(uuid[]) from public, anon, authenticated;
grant execute on function public.get_post_internal_view_counts(uuid[]) to authenticated;

-- Comment attachments (same private bucket and optimization as Post images).
create table public.comment_images (
  id uuid primary key default gen_random_uuid(),
  comment_id uuid not null references public.comments(id) on delete cascade,
  storage_path text not null unique,
  created_at timestamptz not null default now()
);
create index comment_images_comment_id_idx on public.comment_images(comment_id);
alter table public.comment_images enable row level security;
revoke all on public.comment_images from public, anon, authenticated;
grant select on public.comment_images to authenticated;
create policy "Read visible comment images" on public.comment_images
for select to authenticated using (
  public.is_admin() or exists (
    select 1 from public.comments c join public.posts p on p.id = c.post_id
      left join public.topics t on t.id = p.topic_id
    where c.id = comment_id and c.deleted_at is null
      and (c.hidden_at is null or public.can_moderate())
      and p.deleted_at is null and (p.hidden_at is null or public.can_moderate())
      and (p.topic_id is null or (t.deleted_at is null and t.hidden_at is null))
  )
);
create policy "Read visible comment image objects" on storage.objects
for select to authenticated using (
  bucket_id = 'post-images' and exists (
    select 1 from public.comment_images image where image.storage_path = name
  )
);

create or replace function public.create_comment_with_images(p_post_id uuid, p_body text, p_storage_paths text[] default '{}')
returns uuid language plpgsql security definer set search_path = public as $$
declare
  viewer uuid := auth.uid();
  new_comment_id uuid;
  paths text[] := coalesce(p_storage_paths, '{}'::text[]);
  path text;
begin
  if viewer is null then raise exception 'not authorized'; end if;
  if p_body is null or char_length(trim(p_body)) not between 1 and 2000 then raise exception 'invalid body'; end if;
  if cardinality(paths) > 4 then raise exception 'too many images'; end if;
  -- Lock the parent while validating it; never post into unavailable content.
  perform 1 from public.posts p where p.id = p_post_id and p.deleted_at is null and p.hidden_at is null
    and (p.topic_id is null or exists (
      select 1 from public.topics t where t.id = p.topic_id and t.deleted_at is null and t.hidden_at is null
    )) for share;
  if not found then raise exception 'not authorized'; end if;
  foreach path in array paths loop
    if path is null or path not like viewer::text || '/comments/%.webp'
      or not exists (
        select 1 from storage.objects o where o.bucket_id = 'post-images'
          and o.name = path and o.owner_id = viewer::text
      ) then raise exception 'invalid image'; end if;
  end loop;
  insert into public.comments(post_id, author_id, body) values(p_post_id, viewer, trim(p_body))
    returning id into new_comment_id;
  insert into public.comment_images(comment_id, storage_path)
    select new_comment_id, unnest(paths);
  return new_comment_id;
end;
$$;
revoke all on function public.create_comment_with_images(uuid, text, text[]) from public, anon, authenticated;
grant execute on function public.create_comment_with_images(uuid, text, text[]) to authenticated;
