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
  topic_id uuid, -- legacy migration evidence only; NOT compatibility/canonical data; do not use in new processing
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

comment on column public.posts.topic_id is
  'Legacy migration evidence only. post_topics is canonical. No new reads or writes; retained temporarily until a separate removal task.';

create table public.post_topics (
  post_id uuid not null references public.posts(id) on delete cascade,
  topic_id uuid not null references public.topics(id) on delete cascade,
  created_at timestamptz not null default now(),
  created_by uuid references public.profiles(id) on delete set null,
  primary key (post_id, topic_id)
);
create index post_topics_topic_post_idx on public.post_topics(topic_id, post_id);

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
-- The OLD/NEW legacy comparison below only rejects mutations; it never resolves
-- associations. Remove that comparison together with the legacy column in Phase 4.
create or replace function public.prevent_post_relationship_change()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.author_id is distinct from old.author_id then raise exception 'post ownership cannot be changed'; end if;
  -- Frozen until Phase 4. New associations must use post_topics.
  if new.topic_id is distinct from old.topic_id then raise exception 'legacy topic_id is frozen'; end if;
  return new;
end;
$$;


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
  if auth.uid() is null then raise exception 'not authorized'; end if;
  update public.topics set title = p_title, description = p_description
    where id = p_topic_id and deleted_at is null and (author_id = auth.uid() or public.is_admin());
  if not found then raise exception 'not authorized'; end if;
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
  if auth.uid() is null or not exists (select 1 from public.topics where id = p_topic_id and (deleted_at is null or public.is_admin())) then raise exception 'not authorized'; end if;
  select coalesce(jsonb_agg(public.get_post_for_display(p.id) order by p.created_at desc, p.id), '[]'::jsonb)
    into result from public.posts p
    where exists (select 1 from public.post_topics pt where pt.post_id = p.id and pt.topic_id = p_topic_id)
      and (public.is_admin() or p.deleted_at is null);
  return result;
end;
$$;
revoke all on function public.get_topic_posts_for_display(uuid) from public;
grant execute on function public.get_topic_posts_for_display(uuid) to authenticated;
revoke all on function public.update_topic_content(uuid, text, text), public.soft_delete_topic(uuid), public.soft_delete_post(uuid), public.soft_delete_comment(uuid), public.set_post_hidden(uuid, text), public.set_comment_hidden(uuid, text), public.clear_post_hidden(uuid), public.clear_comment_hidden(uuid) from public;
grant execute on function public.update_topic_content(uuid, text, text), public.soft_delete_topic(uuid), public.soft_delete_post(uuid), public.soft_delete_comment(uuid), public.set_post_hidden(uuid, text), public.set_comment_hidden(uuid, text), public.clear_post_hidden(uuid), public.clear_comment_hidden(uuid) to authenticated;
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
revoke all on function public.get_post_for_display(uuid) from public, anon;
grant execute on function public.get_post_for_display(uuid) to authenticated;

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
revoke all on function public.record_topic_view(uuid), public.record_post_view(uuid), public.get_topic_view_counts(uuid[]), public.get_post_view_counts(uuid[]), public.get_public_stats() from public;
grant execute on function public.record_topic_view(uuid), public.record_post_view(uuid), public.get_topic_view_counts(uuid[]), public.get_post_view_counts(uuid[]), public.get_public_stats() to authenticated;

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
create trigger on_auth_user_created after insert on auth.users for each row execute procedure public.handle_new_user();
create trigger topics_keep_author before update on public.topics for each row execute procedure public.prevent_ownership_change();
create trigger posts_keep_relationship before update on public.posts for each row execute procedure public.prevent_post_relationship_change();
create trigger comments_keep_relationship before update on public.comments for each row execute procedure public.prevent_comment_relationship_change();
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
create policy "Users read active topics and admins read all topics" on public.topics for select to authenticated using (public.is_admin() or deleted_at is null);
create policy "Authenticated users create topics" on public.topics for insert to authenticated with check (author_id = auth.uid());
create policy "Users read active posts and admins read all posts" on public.posts for select to authenticated using (public.is_admin() or (deleted_at is null and (hidden_at is null or public.can_moderate())));
create policy "Users read active comments and admins read all comments" on public.comments for select to authenticated using (public.is_admin() or (deleted_at is null and (hidden_at is null or public.can_moderate()) and exists (select 1 from public.posts where id = post_id and deleted_at is null and (hidden_at is null or public.can_moderate()))));
create policy "Authenticated users create comments on active posts" on public.comments for insert to authenticated with check (author_id = auth.uid() and exists (select 1 from public.posts where id = post_id and deleted_at is null and hidden_at is null));
create policy "Users read images of active posts and admins read all images" on public.post_images for select to authenticated using (public.is_admin() or exists (select 1 from public.posts where id = post_id and deleted_at is null and (hidden_at is null or public.can_moderate())));
create policy "Post authors add image records" on public.post_images for insert to authenticated with check (exists (select 1 from public.posts where id = post_id and deleted_at is null and hidden_at is null and author_id = auth.uid()));
create policy "Admins add image records" on public.post_images for insert to authenticated with check (public.is_admin() and exists (select 1 from public.posts where id = post_id and deleted_at is null and hidden_at is null));
create policy "Post authors and admins delete image records" on public.post_images for delete to authenticated using (exists (select 1 from public.posts where id = post_id and deleted_at is null and hidden_at is null and (author_id = auth.uid() or public.is_admin())));
create policy "Users read helpful for active posts and admins read all" on public.post_helpful for select to authenticated using (public.is_admin() or exists (select 1 from public.posts where id = post_id and deleted_at is null and hidden_at is null));
create policy "Users add post helpful" on public.post_helpful for insert to authenticated with check (user_id = auth.uid() and exists (select 1 from public.posts where id = post_id and deleted_at is null and hidden_at is null));
create policy "Users remove their own post helpful" on public.post_helpful for delete to authenticated using (user_id = auth.uid() and exists (select 1 from public.posts where id = post_id and deleted_at is null and hidden_at is null));
create policy "Users read helpful for active comments and admins read all" on public.comment_helpful for select to authenticated using (public.is_admin() or exists (select 1 from public.comments where id = comment_id and deleted_at is null and hidden_at is null));
create policy "Users add comment helpful" on public.comment_helpful for insert to authenticated with check (user_id = auth.uid() and exists (select 1 from public.comments where id = comment_id and deleted_at is null and hidden_at is null));
create policy "Users remove their own comment helpful" on public.comment_helpful for delete to authenticated using (user_id = auth.uid() and exists (select 1 from public.comments where id = comment_id and deleted_at is null and hidden_at is null));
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
create policy "Owners and admins delete post images" on storage.objects for delete to authenticated using (bucket_id = 'post-images' and exists (select 1 from public.post_images image join public.posts post on post.id = image.post_id where image.storage_path = name and post.deleted_at is null and post.hidden_at is null and (owner_id = (select auth.uid()::text) or public.is_admin())));

-- Legacy index retained with the audit column; no current query depends on it.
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
    where c.id = p_comment_id and (
      (not p_active and public.is_admin()) or (
        c.deleted_at is null and p.deleted_at is null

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
  update public.topics t set last_activity_at = greatest(t.last_activity_at, now())
    where t.deleted_at is null and exists (
      select 1 from public.post_topics pt join public.comments c on c.post_id = pt.post_id
      where pt.topic_id = t.id and c.id = new.comment_id
    );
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
    where c.id = p_comment_id and c.deleted_at is null
      and p.deleted_at is null and p.hidden_at is null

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
    where c.id = comment_id and c.deleted_at is null
      and (c.hidden_at is null or public.can_moderate())
      and p.deleted_at is null and (p.hidden_at is null or public.can_moderate())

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
revoke all on function public.create_comment_with_images(uuid, text, text[]) from public, anon, authenticated;
grant execute on function public.create_comment_with_images(uuid, text, text[]) to authenticated;

-- Post/Topic many-to-many RPCs and activity.
create or replace function public.set_post_topics(p_post_id uuid, p_topic_ids uuid[])
returns void language plpgsql security definer set search_path = public as $$
declare previous public.posts%rowtype; ids uuid[]; retained_count bigint;
begin
  if auth.uid() is null then raise exception 'not authorized'; end if;
  select * into previous from public.posts where id = p_post_id for update;
  if not found then raise exception 'post not available'; end if;
  if previous.deleted_at is not null or previous.hidden_at is not null
    or not (previous.author_id = auth.uid() or public.can_moderate()) then raise exception 'not authorized'; end if;
  ids := array(select distinct x from unnest(coalesce(p_topic_ids, '{}'::uuid[])) x order by x);
  if array_position(ids, null) is not null then raise exception 'invalid topic'; end if;
  -- Lock selected and existing Topics before evaluating the final retained set.
  -- FOR UPDATE avoids share-to-update lock upgrades in the activity trigger.
  perform 1 from public.topics t where t.id = any(ids) or exists (
    select 1 from public.post_topics pt where pt.post_id = p_post_id and pt.topic_id = t.id
  ) order by t.id for update;
  if exists (select 1 from unnest(ids) x where not exists (
    select 1 from public.topics t where t.id = x and t.deleted_at is null
  )) then raise exception 'topic not available'; end if;
  select count(*) into retained_count from public.post_topics pt
    join public.topics t on t.id = pt.topic_id
    where pt.post_id = p_post_id and t.deleted_at is not null;
  if cardinality(ids) + retained_count > 3 then
    raise exception using errcode = '23514', message = '関連トピックは最大3件まで設定できます';
  end if;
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
  -- Shared RPC deduplicates Topics and rejects a final total above three.
  insert into public.posts(author_id, body) values(auth.uid(), trim(p_body)) returning id into new_id;
  perform public.set_post_topics(new_id, p_topic_ids);
  return new_id;
end;
$$;

-- Owner/moderator-only editor state: deleted links consume capacity, but their
-- Topic IDs/titles are not exposed to ordinary users by this RPC.
create or replace function public.get_post_topic_edit_state(p_post_id uuid)
returns table(topic_ids uuid[], retained_topic_count bigint)
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not exists (
    select 1 from public.posts p where p.id = p_post_id
      and p.deleted_at is null and p.hidden_at is null
      and (p.author_id = auth.uid() or public.can_moderate())
  ) then raise exception 'not authorized'; end if;
  return query select
    coalesce(array_agg(pt.topic_id order by pt.topic_id) filter (where t.deleted_at is null), '{}'::uuid[]),
    count(*) filter (where t.deleted_at is not null)
    from public.post_topics pt join public.topics t on t.id = pt.topic_id
    where pt.post_id = p_post_id;
end;
$$;

-- Defense in depth for direct trusted writes as well as RPCs. The parent lock
-- serializes concurrent association inserts for the same Post.
create or replace function public.enforce_post_topic_limit()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' then
    if new.post_id is distinct from old.post_id or new.topic_id is distinct from old.topic_id then
      raise exception 'association keys cannot be changed; remove and add through set_post_topics';
    end if;
    return new;
  end if;
  perform 1 from public.posts where id = new.post_id for update;
  if not found then raise exception 'post not available'; end if;
  if not exists (select 1 from public.post_topics where post_id = new.post_id and topic_id = new.topic_id)
    and (select count(*) from public.post_topics where post_id = new.post_id) >= 3 then
    raise exception using errcode = '23514', message = '関連トピックは最大3件まで設定できます';
  end if;
  return new;
end;
$$;
create trigger post_topics_limit before insert or update of post_id, topic_id on public.post_topics
  for each row execute function public.enforce_post_topic_limit();
revoke all on function public.enforce_post_topic_limit() from public, anon, authenticated;
revoke all on function public.get_post_topic_edit_state(uuid) from public, anon, authenticated;
grant execute on function public.get_post_topic_edit_state(uuid) to authenticated;
create or replace function public.touch_topic_activity_from_link()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  update public.topics set last_activity_at = greatest(last_activity_at, now())
    where id = new.topic_id and deleted_at is null;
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

-- Post tags
create table public.tags (
  id uuid primary key default gen_random_uuid(),
  name text not null check (name = trim(name) and char_length(name) between 1 and 40),
  is_active boolean not null default true
);
create unique index tags_name_uidx on public.tags (lower(name));

create table public.post_tags (
  post_id uuid not null references public.posts(id) on delete cascade,
  tag_id uuid not null references public.tags(id) on delete restrict,
  slot smallint not null check (slot between 1 and 3),
  primary key (post_id, tag_id),
  unique (post_id, slot)
);
create index post_tags_tag_post_idx on public.post_tags (tag_id, post_id);

alter table public.tags enable row level security;
alter table public.post_tags enable row level security;
revoke all on public.tags, public.post_tags from public, anon, authenticated;
grant select on public.tags, public.post_tags to authenticated;
grant insert (name), update (name, is_active) on public.tags to authenticated;

create policy "Authenticated users read tags" on public.tags
  for select to authenticated using (true);
create policy "Admins create tags" on public.tags
  for insert to authenticated with check (public.is_admin());
create policy "Admins manage tags" on public.tags
  for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "Users read tags of readable posts" on public.post_tags
  for select to authenticated using (exists (
    select 1 from public.posts p where p.id = post_tags.post_id
  ));

create function public.set_post_tags(p_post_id uuid, p_tag_ids uuid[])
returns void language plpgsql security definer set search_path = '' as $$
declare
  target public.posts%rowtype;
  ids uuid[];
begin
  if auth.uid() is null then raise exception 'not authorized'; end if;
  select * into target from public.posts where id = p_post_id for update;
  if not found or target.deleted_at is not null or target.hidden_at is not null
    or not (target.author_id is not distinct from auth.uid() or public.can_moderate()) then
    raise exception 'not authorized';
  end if;

  ids := array(select distinct id from unnest(coalesce(p_tag_ids, '{}'::uuid[])) as tag(id) order by id);
  if array_position(ids, null) is not null then raise exception 'invalid tag'; end if;
  if cardinality(ids) > 3 then
    raise exception using errcode = '23514', message = 'タグは最大3件まで設定できます';
  end if;

  perform 1 from public.tags t where t.id = any(ids) order by t.id for share;
  if exists (
    select 1 from unnest(ids) as requested(id)
    where not exists (
      select 1 from public.tags t where t.id = requested.id and (
        t.is_active or exists (
          select 1 from public.post_tags pt where pt.post_id = p_post_id and pt.tag_id = t.id
        )
      )
    )
  ) then raise exception '選択したタグは利用できません'; end if;

  delete from public.post_tags where post_id = p_post_id;
  insert into public.post_tags(post_id, tag_id, slot)
    select p_post_id, id, position::smallint from unnest(ids) with ordinality as tag(id, position);
end;
$$;

create function public.create_post_with_tags(p_body text, p_topic_ids uuid[], p_tag_ids uuid[])
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  new_id uuid;
begin
  new_id := public.create_post(p_body, p_topic_ids);
  perform public.set_post_tags(new_id, p_tag_ids);
  return new_id;
end;
$$;

revoke all on function public.set_post_tags(uuid, uuid[]), public.create_post_with_tags(text, uuid[], uuid[])
  from public, anon, authenticated;
grant execute on function public.set_post_tags(uuid, uuid[]), public.create_post_with_tags(text, uuid[], uuid[])
  to authenticated;

notify pgrst, 'reload schema';

-- Tag catalog and five slots
alter table public.tags add column description text
  check (char_length(description) <= 280);
grant insert (description), update (description) on public.tags to authenticated;

alter table public.post_tags drop constraint post_tags_slot_check,
  add constraint post_tags_slot_check check (slot between 1 and 5);


create or replace function public.set_post_tags(p_post_id uuid, p_tag_ids uuid[])
returns void language plpgsql security definer set search_path = '' as $$
declare
  target public.posts%rowtype;
  ids uuid[];
begin
  if auth.uid() is null then raise exception 'not authorized'; end if;
  select * into target from public.posts where id = p_post_id for update;
  if not found or target.deleted_at is not null or target.hidden_at is not null
    or not (target.author_id is not distinct from auth.uid() or public.can_moderate()) then
    raise exception 'not authorized';
  end if;

  ids := array(select distinct id from unnest(coalesce(p_tag_ids, '{}'::uuid[])) as tag(id) order by id);
  if array_position(ids, null) is not null then raise exception 'invalid tag'; end if;
  if cardinality(ids) > 5 then
    raise exception using errcode = '23514', message = 'タグは最大5件まで設定できます';
  end if;

  perform 1 from public.tags t where t.id = any(ids) order by t.id for share;
  if exists (
    select 1 from unnest(ids) as requested(id)
    where not exists (
      select 1 from public.tags t where t.id = requested.id and (
        t.is_active or exists (
          select 1 from public.post_tags pt where pt.post_id = p_post_id and pt.tag_id = t.id
        )
      )
    )
  ) then raise exception '選択したタグは利用できません'; end if;

  delete from public.post_tags where post_id = p_post_id;
  insert into public.post_tags(post_id, tag_id, slot)
    select p_post_id, id, position::smallint from unnest(ids) with ordinality as tag(id, position);
end;
$$;

create function public.get_tag_post_counts()
returns table(tag_id uuid, post_count bigint)
language sql stable security invoker set search_path = '' as $$
  select pt.tag_id, count(*) from public.post_tags pt group by pt.tag_id;
$$;

revoke all on function public.get_tag_post_counts() from public, anon, authenticated;
grant execute on function public.get_tag_post_counts() to authenticated;

notify pgrst, 'reload schema';

-- Popular Posts by Helpful in the last 30 days
-- Aggregate Helpful before any classification joins so each Post is counted once.
create function public.get_popular_post_ids(p_limit integer default null)
returns table(post_id uuid, helpful_count bigint)
language plpgsql stable security invoker set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not authorized'; end if;
  if p_limit is not null and p_limit < 1 then raise exception 'invalid limit'; end if;
  return query
    select p.id, count(h.user_id)
    from public.posts p
    join public.post_helpful h on h.post_id = p.id
    where p.deleted_at is null and p.hidden_at is null
      and p.created_at >= now() - interval '30 days'
      and p.created_at <= now()
    group by p.id, p.created_at
    order by count(h.user_id) desc, p.created_at desc, p.id
    limit p_limit;
end;
$$;

revoke all on function public.get_popular_post_ids(integer) from public, anon, authenticated;
grant execute on function public.get_popular_post_ids(integer) to authenticated;

notify pgrst, 'reload schema';

-- Popular Topics, Tags and filtered Posts
-- Existing Tags did not store creation time. They receive the migration timestamp.
alter table public.tags add column if not exists created_at timestamptz not null default now();

create or replace function public.get_popular_related_post_ids(
  p_topic_id uuid default null, p_tag_id uuid default null, p_limit integer default null
)
returns table(post_id uuid, helpful_count bigint)
language plpgsql stable security invoker set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not authorized'; end if;
  if p_limit is not null and p_limit < 1 then raise exception 'invalid limit'; end if;
  return query
    select p.id, count(h.user_id)
    from public.posts p join public.post_helpful h on h.post_id = p.id
    where p.deleted_at is null and p.hidden_at is null
      and p.created_at between now() - interval '30 days' and now()
      and (p_topic_id is null or exists (
        select 1 from public.post_topics pt where pt.post_id = p.id and pt.topic_id = p_topic_id
      ))
      and (p_tag_id is null or exists (
        select 1 from public.post_tags pt where pt.post_id = p.id and pt.tag_id = p_tag_id
      ))
    group by p.id, p.created_at
    order by count(h.user_id) desc, p.created_at desc, p.id
    limit p_limit;
end;
$$;

create or replace function public.get_popular_post_ids(p_limit integer default null)
returns table(post_id uuid, helpful_count bigint)
language sql stable security invoker set search_path = '' as $$
  select * from public.get_popular_related_post_ids(null, null, p_limit);
$$;

create or replace function public.get_popular_classification_ids(p_kind text, p_limit integer default null)
returns table(id uuid, helpful_count bigint)
language plpgsql stable security invoker set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not authorized'; end if;
  if p_kind not in ('topic', 'tag') or p_kind is null then raise exception 'invalid kind'; end if;
  if p_limit is not null and p_limit < 1 then raise exception 'invalid limit'; end if;
  return query
    with scores as (
      select p.id, count(h.user_id) as helpful_count
      from public.posts p join public.post_helpful h on h.post_id = p.id
      where p.deleted_at is null and p.hidden_at is null
        and p.created_at between now() - interval '30 days' and now()
      group by p.id
    ), classified as (
      select t.id, t.created_at, s.helpful_count
      from public.topics t join public.post_topics pt on pt.topic_id = t.id
        join scores s on s.id = pt.post_id
      where p_kind = 'topic' and t.deleted_at is null
      union all
      select t.id, t.created_at, s.helpful_count
      from public.tags t join public.post_tags pt on pt.tag_id = t.id
        join scores s on s.id = pt.post_id
      where p_kind = 'tag'
    )
    select c.id, sum(c.helpful_count)::bigint
    from classified c group by c.id, c.created_at
    order by sum(c.helpful_count) desc, c.created_at desc, c.id
    limit p_limit;
end;
$$;

revoke all on function public.get_popular_post_ids(integer),
  public.get_popular_related_post_ids(uuid, uuid, integer),
  public.get_popular_classification_ids(text, integer) from public, anon, authenticated;
grant execute on function public.get_popular_post_ids(integer),
  public.get_popular_related_post_ids(uuid, uuid, integer),
  public.get_popular_classification_ids(text, integer) to authenticated;

notify pgrst, 'reload schema';

-- In-app notifications
create table public.notification_preferences (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  comments_enabled boolean not null default true,
  replies_enabled boolean not null default true
);
create table public.topic_subscriptions (
  user_id uuid not null references public.profiles(id) on delete cascade,
  topic_id uuid not null references public.topics(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key(user_id, topic_id)
);
create index topic_subscriptions_topic_idx on public.topic_subscriptions(topic_id, user_id);
create table public.tag_subscriptions (
  user_id uuid not null references public.profiles(id) on delete cascade,
  tag_id uuid not null references public.tags(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key(user_id, tag_id)
);
create index tag_subscriptions_tag_idx on public.tag_subscriptions(tag_id, user_id);
create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  kind text not null check (kind in ('post', 'comment', 'reply')),
  post_id uuid not null references public.posts(id) on delete cascade,
  comment_id uuid references public.comments(id) on delete cascade,
  reply_id uuid references public.replies(id) on delete cascade,
  created_at timestamptz not null default now(),
  read_at timestamptz,
  check (
    (kind = 'post' and comment_id is null and reply_id is null)
    or (kind = 'comment' and comment_id is not null and reply_id is null)
    or (kind = 'reply' and comment_id is not null and reply_id is not null)
  )
);
create unique index notifications_post_uidx on public.notifications(user_id, post_id) where kind = 'post';
create unique index notifications_comment_uidx on public.notifications(user_id, comment_id) where kind = 'comment';
create unique index notifications_reply_uidx on public.notifications(user_id, reply_id) where kind = 'reply';
create index notifications_user_date_idx on public.notifications(user_id, created_at desc, id desc);
create index notifications_unread_idx on public.notifications(user_id) where read_at is null;

alter table public.notification_preferences enable row level security;
alter table public.topic_subscriptions enable row level security;
alter table public.tag_subscriptions enable row level security;
alter table public.notifications enable row level security;
revoke all on public.notification_preferences, public.topic_subscriptions, public.tag_subscriptions, public.notifications
  from public, anon, authenticated;
grant select, insert on public.notification_preferences to authenticated;
grant update(comments_enabled, replies_enabled) on public.notification_preferences to authenticated;
grant select, insert, delete on public.topic_subscriptions, public.tag_subscriptions to authenticated;
grant select on public.notifications to authenticated;

create policy "Read own notification preferences" on public.notification_preferences for select to authenticated using (user_id = auth.uid());
create policy "Create own notification preferences" on public.notification_preferences for insert to authenticated with check (user_id = auth.uid());
create policy "Update own notification preferences" on public.notification_preferences for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "Read own topic subscriptions" on public.topic_subscriptions for select to authenticated using (user_id = auth.uid());
create policy "Subscribe to active topics" on public.topic_subscriptions for insert to authenticated with check (
  user_id = auth.uid() and exists(select 1 from public.topics t where t.id = topic_id and t.deleted_at is null)
);
create policy "Remove own topic subscriptions" on public.topic_subscriptions for delete to authenticated using (user_id = auth.uid());
create policy "Read own tag subscriptions" on public.tag_subscriptions for select to authenticated using (user_id = auth.uid());
create policy "Subscribe to active tags" on public.tag_subscriptions for insert to authenticated with check (
  user_id = auth.uid() and exists(select 1 from public.tags t where t.id = tag_id and t.is_active)
);
create policy "Remove own tag subscriptions" on public.tag_subscriptions for delete to authenticated using (user_id = auth.uid());
create policy "Read own notifications" on public.notifications for select to authenticated using (user_id = auth.uid());

create function public.notify_new_post()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  -- Deferred until commit: create_post_with_tags has finished both classifications.
  insert into public.notifications(user_id, kind, post_id)
  select followers.user_id, 'post', p.id
  from public.posts p cross join lateral (
    select s.user_id from public.topic_subscriptions s
      join public.post_topics pt on pt.topic_id = s.topic_id
      join public.topics t on t.id = pt.topic_id and t.deleted_at is null
      where pt.post_id = p.id
    union
    select s.user_id from public.tag_subscriptions s
      join public.post_tags pt on pt.tag_id = s.tag_id
      join public.tags t on t.id = pt.tag_id and t.is_active
      where pt.post_id = p.id
  ) followers
  where p.id = new.id and p.deleted_at is null and p.hidden_at is null
    and followers.user_id is distinct from p.author_id
  on conflict do nothing;
  return new;
end;
$$;
create constraint trigger posts_notify_followers after insert on public.posts
  deferrable initially deferred for each row execute function public.notify_new_post();

create function public.notify_new_conversation()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.deleted_at is not null or new.hidden_at is not null then return new; end if;
  if tg_table_name = 'comments' then
    insert into public.notifications(user_id, kind, post_id, comment_id)
    select p.author_id, 'comment', p.id, new.id
    from public.posts p left join public.notification_preferences pref on pref.user_id = p.author_id
    where p.id = new.post_id and p.author_id is not null
      and p.author_id is distinct from new.author_id and coalesce(pref.comments_enabled, true)
      and p.deleted_at is null and p.hidden_at is null
    on conflict do nothing;
  else
    insert into public.notifications(user_id, kind, post_id, comment_id, reply_id)
    select c.author_id, 'reply', p.id, c.id, new.id
    from public.comments c join public.posts p on p.id = c.post_id
      left join public.notification_preferences pref on pref.user_id = c.author_id
    where c.id = new.comment_id and c.author_id is not null
      and c.author_id is distinct from new.author_id and coalesce(pref.replies_enabled, true)
      and c.deleted_at is null and c.hidden_at is null and p.deleted_at is null and p.hidden_at is null
    on conflict do nothing;
  end if;
  return new;
end;
$$;
create trigger comments_notify_author after insert on public.comments
  for each row execute function public.notify_new_conversation();
create trigger replies_notify_author after insert on public.replies
  for each row execute function public.notify_new_conversation();
revoke all on function public.notify_new_post(), public.notify_new_conversation() from public, anon, authenticated;

create function public.list_notifications(
  p_before timestamptz default null, p_before_id uuid default null, p_limit integer default 30
)
returns table(id uuid, kind text, created_at timestamptz, read_at timestamptz, excerpt text, target_url text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not authorized'; end if;
  if p_limit is null or p_limit not between 1 and 100
    or ((p_before is null) <> (p_before_id is null)) then raise exception 'invalid pagination'; end if;
  return query
    with page as (
      select n.* from public.notifications n where n.user_id = auth.uid()
        and (p_before is null or (n.created_at, n.id) < (p_before, p_before_id))
      order by n.created_at desc, n.id desc limit p_limit
    ), targets as (
      select n.*,
        (p.deleted_at is null and p.hidden_at is null
          and (n.kind = 'post' or (c.deleted_at is null and c.hidden_at is null))
          and (n.kind <> 'reply' or (r.deleted_at is null and r.hidden_at is null))) as available,
        case n.kind when 'post' then p.body when 'comment' then c.body else r.body end as current_body
      from page n join public.posts p on p.id = n.post_id
        left join public.comments c on c.id = n.comment_id
        left join public.replies r on r.id = n.reply_id
    )
    select n.id, n.kind, n.created_at, n.read_at,
      case when n.available then left(n.current_body, 160) else null end,
      case when n.available then '/posts/' || n.post_id::text
        || case n.kind when 'comment' then '#comment-' || n.comment_id::text
          when 'reply' then '#reply-' || n.reply_id::text else '' end else null end
    from targets n order by n.created_at desc, n.id desc;
end;
$$;

create function public.get_unread_notification_count()
returns bigint language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not authorized'; end if;
  return (select count(*) from public.notifications where user_id = auth.uid() and read_at is null);
end;
$$;
create function public.mark_notification_read(p_notification_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not authorized'; end if;
  update public.notifications set read_at = coalesce(read_at, now())
    where id = p_notification_id and user_id = auth.uid();
end;
$$;
revoke all on function public.list_notifications(timestamptz, uuid, integer),
  public.get_unread_notification_count(), public.mark_notification_read(uuid) from public, anon, authenticated;
grant execute on function public.list_notifications(timestamptz, uuid, integer),
  public.get_unread_notification_count(), public.mark_notification_read(uuid) to authenticated;


create function public.set_notification_preferences(p_comments boolean, p_replies boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not authorized'; end if;
  if p_comments is null and p_replies is null then raise exception 'invalid preferences'; end if;
  insert into public.notification_preferences(user_id, comments_enabled, replies_enabled)
    values(auth.uid(), coalesce(p_comments, true), coalesce(p_replies, true))
    on conflict(user_id) do update
      set comments_enabled = coalesce(p_comments, public.notification_preferences.comments_enabled),
          replies_enabled = coalesce(p_replies, public.notification_preferences.replies_enabled);
end;
$$;
revoke all on function public.set_notification_preferences(boolean, boolean) from public, anon, authenticated;
grant execute on function public.set_notification_preferences(boolean, boolean) to authenticated;

notify pgrst, 'reload schema';

-- All Topic/Tag notifications
alter table public.notification_preferences
  add column notify_all_topics boolean not null default false,
  add column notify_all_tags boolean not null default false;
grant update(notify_all_topics, notify_all_tags) on public.notification_preferences to authenticated;

-- Store the selected classification identity, never a private body/title snapshot.
alter table public.notifications
  add column matched_topic_id uuid references public.topics(id) on delete set null,
  add column matched_tag_id uuid references public.tags(id) on delete set null,
  add constraint notifications_classification_check check (
    (matched_topic_id is null or matched_tag_id is null)
    and (kind = 'post' or (matched_topic_id is null and matched_tag_id is null))
  );

create function public.set_notification_global_preferences(p_topics boolean, p_tags boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not authorized'; end if;
  if p_topics is null and p_tags is null then raise exception 'invalid preferences'; end if;
  insert into public.notification_preferences(user_id, notify_all_topics, notify_all_tags)
    values(auth.uid(), coalesce(p_topics, false), coalesce(p_tags, false))
    on conflict(user_id) do update set
      notify_all_topics = coalesce(p_topics, public.notification_preferences.notify_all_topics),
      notify_all_tags = coalesce(p_tags, public.notification_preferences.notify_all_tags);
end;
$$;

create or replace function public.notify_new_post()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  -- Existing deferred INSERT trigger runs after create_post/create_post_with_tags finish.
  insert into public.notifications(user_id, kind, post_id, matched_topic_id, matched_tag_id)
  select chosen.user_id, 'post', p.id, chosen.topic_id, chosen.tag_id
  from public.posts p cross join lateral (
    select distinct on (matches.user_id) matches.user_id, matches.topic_id, matches.tag_id
    from (
      select s.user_id, t.id as topic_id, null::uuid as tag_id, 0 as priority, t.title as name
      from public.post_topics pt join public.topics t on t.id = pt.topic_id and t.deleted_at is null
        join public.topic_subscriptions s on s.topic_id = t.id
      where pt.post_id = p.id
      union all
      select pref.user_id, t.id, null::uuid, 0, t.title
      from public.post_topics pt join public.topics t on t.id = pt.topic_id and t.deleted_at is null
        cross join public.notification_preferences pref
      where pt.post_id = p.id and pref.notify_all_topics
      union all
      select s.user_id, null::uuid, t.id, 1, t.name
      from public.post_tags pt join public.tags t on t.id = pt.tag_id and t.is_active
        join public.tag_subscriptions s on s.tag_id = t.id
      where pt.post_id = p.id
      union all
      select pref.user_id, null::uuid, t.id, 1, t.name
      from public.post_tags pt join public.tags t on t.id = pt.tag_id and t.is_active
        cross join public.notification_preferences pref
      where pt.post_id = p.id and pref.notify_all_tags
    ) matches
    where matches.user_id is distinct from p.author_id
    order by matches.user_id, matches.priority, matches.name collate "C", matches.topic_id, matches.tag_id
  ) chosen
  where p.id = new.id and p.deleted_at is null and p.hidden_at is null
  on conflict do nothing;
  return new;
end;
$$;

-- Return one extra safe display field. Original clients ignore the extra column.
drop function public.list_notifications(timestamptz, uuid, integer);
create function public.list_notifications(
  p_before timestamptz default null, p_before_id uuid default null, p_limit integer default 30
)
returns table(id uuid, kind text, created_at timestamptz, read_at timestamptz, excerpt text, target_url text, context_name text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not authorized'; end if;
  if p_limit is null or p_limit not between 1 and 100
    or ((p_before is null) <> (p_before_id is null)) then raise exception 'invalid pagination'; end if;
  return query
    with page as (
      select n.* from public.notifications n where n.user_id = auth.uid()
        and (p_before is null or (n.created_at, n.id) < (p_before, p_before_id))
      order by n.created_at desc, n.id desc limit p_limit
    ), targets as (
      select n.*,
        (p.deleted_at is null and p.hidden_at is null
          and (n.kind = 'post' or (c.deleted_at is null and c.hidden_at is null))
          and (n.kind <> 'reply' or (r.deleted_at is null and r.hidden_at is null))) as available,
        case n.kind when 'post' then p.body when 'comment' then c.body else r.body end as current_body,
        coalesce(t.title, tag.name) as classification_name
      from page n join public.posts p on p.id = n.post_id
        left join public.comments c on c.id = n.comment_id
        left join public.replies r on r.id = n.reply_id
        left join public.topics t on t.id = n.matched_topic_id and t.deleted_at is null
        left join public.tags tag on tag.id = n.matched_tag_id and tag.is_active
    )
    select n.id, n.kind, n.created_at, n.read_at,
      case when n.available then left(n.current_body, 160) else null end,
      case when n.available then '/posts/' || n.post_id::text
        || case n.kind when 'comment' then '#comment-' || n.comment_id::text
          when 'reply' then '#reply-' || n.reply_id::text else '' end else null end,
      case when n.available and n.kind = 'post' then n.classification_name else null end
    from targets n order by n.created_at desc, n.id desc;
end;
$$;

revoke all on function public.set_notification_global_preferences(boolean, boolean),
  public.list_notifications(timestamptz, uuid, integer) from public, anon, authenticated;
grant execute on function public.set_notification_global_preferences(boolean, boolean),
  public.list_notifications(timestamptz, uuid, integer) to authenticated;
revoke all on function public.notify_new_post() from public, anon, authenticated;

notify pgrst, 'reload schema';

-- Post importance and basic notification preferences
alter table public.posts
  add column importance text not null default 'normal'
    check (importance in ('normal', 'important'));
comment on column public.posts.importance is
  'Independent of Topics/Tags. Only member/admin can change this through set_post_importance.';

create index posts_active_important_created_idx on public.posts(created_at desc, id)
  where importance = 'important' and deleted_at is null and hidden_at is null;

create function public.guard_post_importance()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if (tg_op = 'INSERT' and new.importance <> 'normal')
    or (tg_op = 'UPDATE' and new.importance is distinct from old.importance) then
    if auth.uid() is null or not public.can_moderate() then raise exception 'not authorized'; end if;
  end if;
  return new;
end;
$$;
create trigger posts_guard_importance before insert or update of importance on public.posts
  for each row execute function public.guard_post_importance();

create function public.set_post_importance(p_post_id uuid, p_importance text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or not public.can_moderate() then raise exception 'not authorized'; end if;
  if p_importance is null or p_importance not in ('normal', 'important') then raise exception 'invalid importance'; end if;
  -- UPDATE locks the target Post; no other content/classification fields are modified.
  update public.posts set importance = p_importance
    where id = p_post_id and deleted_at is null and hidden_at is null;
  if not found then raise exception 'post not available'; end if;
end;
$$;

revoke insert(importance), update(importance) on public.posts from public, anon, authenticated;
revoke all on function public.guard_post_importance(), public.set_post_importance(uuid, text)
  from public, anon, authenticated;
grant execute on function public.set_post_importance(uuid, text) to authenticated;

create or replace function public.get_post_for_display(p_post_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare result jsonb;
begin
  if auth.uid() is null then raise exception 'not authorized'; end if;
  select jsonb_build_object(
    'id', p.id,
    'author_id', case when public.can_moderate() or p.hidden_at is null then p.author_id else null end,
    'body', case when public.can_moderate() or p.hidden_at is null then p.body else 'この投稿は運営者により非表示になっています。' end,
    'importance', case when public.can_moderate() or p.hidden_at is null then p.importance else 'normal' end,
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

revoke all on function public.get_post_for_display(uuid) from public, anon, authenticated;
grant execute on function public.get_post_for_display(uuid) to authenticated;

alter table public.notification_preferences
  add column important_notices_enabled boolean not null default true;
grant update(important_notices_enabled) on public.notification_preferences to authenticated;

comment on column public.notification_preferences.important_notices_enabled is
  'Recipient preference for normal-to-important Post change notifications. Defaults to ON.';

create function public.set_important_notice_preference(p_enabled boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not authorized'; end if;
  if p_enabled is null then raise exception 'invalid preference'; end if;
  insert into public.notification_preferences(user_id, important_notices_enabled)
    values(auth.uid(), p_enabled)
    on conflict(user_id) do update set important_notices_enabled = excluded.important_notices_enabled;
end;
$$;
revoke all on function public.set_important_notice_preference(boolean) from public, anon, authenticated;
grant execute on function public.set_important_notice_preference(boolean) to authenticated;


-- Each normal -> important transition has an immutable event identity.
create table public.post_importance_events (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.posts(id) on delete cascade,
  actor_id uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
alter table public.post_importance_events enable row level security;
revoke all on public.post_importance_events from public, anon, authenticated;

alter table public.notifications
  drop constraint notifications_kind_check,
  drop constraint notifications_check,
  add column importance_event_id uuid references public.post_importance_events(id) on delete cascade,
  add constraint notifications_kind_check check (kind in ('post', 'comment', 'reply', 'importance')),
  add constraint notifications_target_check check (
    (kind = 'post' and comment_id is null and reply_id is null and importance_event_id is null)
    or (kind = 'comment' and comment_id is not null and reply_id is null and importance_event_id is null)
    or (kind = 'reply' and comment_id is not null and reply_id is not null and importance_event_id is null)
    or (kind = 'importance' and comment_id is null and reply_id is null and importance_event_id is not null)
  );
create unique index notifications_importance_uidx on public.notifications(user_id, importance_event_id)
  where kind = 'importance';

create function public.notify_post_importance()
returns trigger language plpgsql security definer set search_path = '' as $$
declare event_id uuid;
begin
  if new.deleted_at is not null or new.hidden_at is not null then return new; end if;
  if auth.uid() is null or not public.can_moderate() then raise exception 'not authorized'; end if;
  insert into public.post_importance_events(post_id, actor_id)
    values(new.id, auth.uid()) returning id into event_id;
  insert into public.notifications(user_id, kind, post_id, importance_event_id)
    select profile.id, 'importance', new.id, event_id
    from public.profiles profile
      left join public.notification_preferences pref on pref.user_id = profile.id
    where profile.id <> auth.uid() and coalesce(pref.important_notices_enabled, true)
    on conflict do nothing;
  return new;
end;
$$;
create trigger posts_notify_importance after update of importance on public.posts
  for each row when (old.importance = 'normal' and new.importance = 'important')
  execute function public.notify_post_importance();
revoke all on function public.notify_post_importance() from public, anon, authenticated;

create or replace function public.list_notifications(
  p_before timestamptz default null, p_before_id uuid default null, p_limit integer default 30
)
returns table(id uuid, kind text, created_at timestamptz, read_at timestamptz, excerpt text, target_url text, context_name text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not authorized'; end if;
  if p_limit is null or p_limit not between 1 and 100
    or ((p_before is null) <> (p_before_id is null)) then raise exception 'invalid pagination'; end if;
  return query
    with page as (
      select n.* from public.notifications n where n.user_id = auth.uid()
        and (p_before is null or (n.created_at, n.id) < (p_before, p_before_id))
      order by n.created_at desc, n.id desc limit p_limit
    ), targets as (
      select n.*,
        (p.deleted_at is null and p.hidden_at is null
          and (n.kind in ('post', 'importance') or (c.deleted_at is null and c.hidden_at is null))
          and (n.kind <> 'reply' or (r.deleted_at is null and r.hidden_at is null))) as available,
        case n.kind when 'post' then p.body when 'importance' then p.body when 'comment' then c.body else r.body end as current_body,
        coalesce(t.title, tag.name) as classification_name
      from page n join public.posts p on p.id = n.post_id
        left join public.comments c on c.id = n.comment_id
        left join public.replies r on r.id = n.reply_id
        left join public.topics t on t.id = n.matched_topic_id and t.deleted_at is null
        left join public.tags tag on tag.id = n.matched_tag_id and tag.is_active
    )
    select n.id, n.kind, n.created_at, n.read_at,
      case when n.available then left(n.current_body, 160) else null end,
      case when n.available then '/posts/' || n.post_id::text
        || case n.kind when 'comment' then '#comment-' || n.comment_id::text
          when 'reply' then '#reply-' || n.reply_id::text else '' end else null end,
      case when n.available and n.kind = 'post' then n.classification_name else null end
    from targets n order by n.created_at desc, n.id desc;
end;
$$;

notify pgrst, 'reload schema';

-- Admin broadcast notifications
create table public.broadcast_messages (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null unique,
  sender_id uuid references public.profiles(id) on delete set null,
  title text not null check (title = trim(title) and char_length(title) between 1 and 120 and title ~ '[^[:space:]]'),
  body text not null check (body = trim(body) and char_length(body) between 1 and 10000 and body ~ '[^[:space:]]'),
  sent_at timestamptz not null default now(),
  recipient_count bigint not null default 0 check (recipient_count >= 0)
);
alter table public.broadcast_messages enable row level security;
revoke all on public.broadcast_messages from public, anon, authenticated;
grant select on public.broadcast_messages to authenticated;

alter table public.notifications
  alter column post_id drop not null,
  add column broadcast_id uuid references public.broadcast_messages(id) on delete restrict,
  drop constraint notifications_kind_check,
  drop constraint notifications_target_check,
  add constraint notifications_kind_check check (kind in ('post', 'comment', 'reply', 'importance', 'broadcast')),
  add constraint notifications_target_check check (
    (kind = 'post' and post_id is not null and comment_id is null and reply_id is null and importance_event_id is null and broadcast_id is null)
    or (kind = 'comment' and post_id is not null and comment_id is not null and reply_id is null and importance_event_id is null and broadcast_id is null)
    or (kind = 'reply' and post_id is not null and comment_id is not null and reply_id is not null and importance_event_id is null and broadcast_id is null)
    or (kind = 'importance' and post_id is not null and comment_id is null and reply_id is null and importance_event_id is not null and broadcast_id is null)
    or (kind = 'broadcast' and post_id is null and comment_id is null and reply_id is null and importance_event_id is null and broadcast_id is not null)
  );
create unique index notifications_broadcast_uidx on public.notifications(user_id, broadcast_id)
  where kind = 'broadcast';

create policy "Recipients and admins read broadcasts" on public.broadcast_messages for select to authenticated
using (public.is_admin() or exists (
  select 1 from public.notifications n
  where n.broadcast_id = broadcast_messages.id and n.user_id = auth.uid()
));

create function public.send_broadcast(p_request_id uuid, p_title text, p_body text)
returns table(id uuid, sent_at timestamptz, recipient_count bigint)
language plpgsql security definer set search_path = '' as $$
declare
  sent public.broadcast_messages%rowtype;
  recipients bigint;
  normalized_title text := trim(p_title);
  normalized_body text := trim(p_body);
begin
  if auth.uid() is null or not public.is_admin() then raise exception 'not authorized'; end if;
  if p_request_id is null or normalized_title is null or char_length(normalized_title) not between 1 and 120
    or normalized_title !~ '[^[:space:]]' or normalized_body is null
    or char_length(normalized_body) not between 1 and 10000 or normalized_body !~ '[^[:space:]]' then raise exception 'invalid broadcast'; end if;

  -- A unique request serializes concurrent retries. No second fanout is performed.
  insert into public.broadcast_messages(request_id, sender_id, title, body)
    values(p_request_id, auth.uid(), normalized_title, normalized_body)
    on conflict(request_id) do nothing returning * into sent;
  if not found then
    select b.* into sent from public.broadcast_messages b where b.request_id = p_request_id;
    if sent.id is null or sent.sender_id is distinct from auth.uid()
      or sent.title is distinct from normalized_title or sent.body is distinct from normalized_body then
      raise exception 'request id cannot be reused for a different broadcast';
    end if;
    return query select sent.id, sent.sent_at, sent.recipient_count;
    return;
  end if;

  -- Capture membership now, ignoring every per-user notification preference.
  insert into public.notifications(user_id, kind, broadcast_id, created_at)
    select p.id, 'broadcast', sent.id, sent.sent_at from public.profiles p;
  get diagnostics recipients = row_count;
  update public.broadcast_messages b set recipient_count = recipients where b.id = sent.id;
  return query select sent.id, sent.sent_at, recipients;
end;
$$;
revoke all on function public.send_broadcast(uuid, text, text) from public, anon, authenticated;
grant execute on function public.send_broadcast(uuid, text, text) to authenticated;

create or replace function public.list_notifications(
  p_before timestamptz default null, p_before_id uuid default null, p_limit integer default 30
)
returns table(id uuid, kind text, created_at timestamptz, read_at timestamptz, excerpt text, target_url text, context_name text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not authorized'; end if;
  if p_limit is null or p_limit not between 1 and 100
    or ((p_before is null) <> (p_before_id is null)) then raise exception 'invalid pagination'; end if;
  return query
    with page as (
      select n.* from public.notifications n where n.user_id = auth.uid()
        and (p_before is null or (n.created_at, n.id) < (p_before, p_before_id))
      order by n.created_at desc, n.id desc limit p_limit
    ), targets as (
      select n.*,
        case when n.kind = 'broadcast' then b.id is not null else
          (p.id is not null and p.deleted_at is null and p.hidden_at is null
            and (n.kind in ('post', 'importance') or (c.deleted_at is null and c.hidden_at is null))
            and (n.kind <> 'reply' or (r.deleted_at is null and r.hidden_at is null))) end as available,
        case n.kind when 'broadcast' then b.body when 'post' then p.body when 'importance' then p.body when 'comment' then c.body else r.body end as current_body,
        coalesce(t.title, tag.name) as classification_name,
        b.title as broadcast_title
      from page n left join public.posts p on p.id = n.post_id
        left join public.comments c on c.id = n.comment_id
        left join public.replies r on r.id = n.reply_id
        left join public.topics t on t.id = n.matched_topic_id and t.deleted_at is null
        left join public.tags tag on tag.id = n.matched_tag_id and tag.is_active
        left join public.broadcast_messages b on b.id = n.broadcast_id
    )
    select n.id, n.kind, n.created_at, n.read_at,
      case when n.available then left(n.current_body, 160) else null end,
      case when not n.available then null
        when n.kind = 'broadcast' then '/notifications/broadcasts/' || n.broadcast_id::text
        else '/posts/' || n.post_id::text
          || case n.kind when 'comment' then '#comment-' || n.comment_id::text
            when 'reply' then '#reply-' || n.reply_id::text else '' end end,
      case when n.available and n.kind = 'broadcast' then n.broadcast_title
        when n.available and n.kind = 'post' then n.classification_name else null end
    from targets n order by n.created_at desc, n.id desc;
end;
$$;

notify pgrst, 'reload schema';
