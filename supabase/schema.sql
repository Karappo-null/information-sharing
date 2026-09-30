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
  last_activity_at timestamptz not null default now()
);
create table public.posts (
  id uuid primary key default gen_random_uuid(),
  topic_id uuid not null references public.topics(id) on delete cascade,
  author_id uuid not null default auth.uid() references public.profiles(id),
  body text not null check (char_length(body) between 1 and 5000),
  created_at timestamptz not null default now(),
  updated_at timestamptz
);
create table public.comments (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.posts(id) on delete cascade,
  author_id uuid not null default auth.uid() references public.profiles(id),
  body text not null check (char_length(body) between 1 and 2000),
  created_at timestamptz not null default now(),
  updated_at timestamptz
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
  if new.author_id is distinct from old.author_id or new.topic_id is distinct from old.topic_id then raise exception 'post ownership and topic cannot be changed'; end if;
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
create or replace function public.update_post_with_revision(p_post_id uuid, p_body text)
returns void language plpgsql security definer set search_path = public as $$
declare previous_body text;
begin
  select body into previous_body from public.posts where id = p_post_id;
  if not found then raise exception 'post not found'; end if;
  if not exists (select 1 from public.posts where id = p_post_id and (author_id = auth.uid() or public.is_admin())) then raise exception 'not authorized'; end if;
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
  if not exists (select 1 from public.comments where id = p_comment_id and (author_id = auth.uid() or public.is_admin())) then raise exception 'not authorized'; end if;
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
create or replace function public.record_topic_view(p_topic_id uuid)
returns integer language plpgsql security definer set search_path = public as $$
declare total_count integer;
begin
  if auth.uid() is null or not exists (select 1 from public.topics where id = p_topic_id) then raise exception 'not authorized'; end if;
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
  if auth.uid() is null or not exists (select 1 from public.posts where id = p_post_id) then raise exception 'not authorized'; end if;
  perform pg_advisory_xact_lock(hashtext(p_post_id::text || auth.uid()::text));
  if not exists (select 1 from public.post_views where post_id = p_post_id and user_id = auth.uid() and viewed_at >= now() - interval '1 minute') then insert into public.post_views (post_id, user_id) values (p_post_id, auth.uid()); end if;
  select count(*) into total_count from public.post_views where post_id = p_post_id;
  return total_count;
end;
$$;
create or replace function public.get_topic_view_counts(p_topic_ids uuid[])
returns table(topic_id uuid, view_count bigint) language sql security definer set search_path = public as $$ select topic_id, count(*) from public.topic_views where topic_id = any(p_topic_ids) group by topic_id; $$;
create or replace function public.get_post_view_counts(p_post_ids uuid[])
returns table(post_id uuid, view_count bigint) language sql security definer set search_path = public as $$ select post_id, count(*) from public.post_views where post_id = any(p_post_ids) group by post_id; $$;
revoke all on function public.record_topic_view(uuid), public.record_post_view(uuid), public.get_topic_view_counts(uuid[]), public.get_post_view_counts(uuid[]) from public;
grant execute on function public.record_topic_view(uuid), public.record_post_view(uuid), public.get_topic_view_counts(uuid[]), public.get_post_view_counts(uuid[]) to authenticated;
create or replace function public.touch_topic_activity_from_post()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  update public.topics set last_activity_at = now() where id = new.topic_id;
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
create trigger posts_update_topic_activity after insert on public.posts for each row execute procedure public.touch_topic_activity_from_post();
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
create policy "Authenticated users read topics" on public.topics for select to authenticated using (true);
create policy "Authenticated users create topics" on public.topics for insert to authenticated with check (author_id = auth.uid());
create policy "Authors and admins edit topics" on public.topics for update to authenticated using (author_id = auth.uid() or public.is_admin()) with check (author_id = auth.uid() or public.is_admin());
create policy "Admins delete topics" on public.topics for delete to authenticated using (public.is_admin());
create policy "Authenticated users read posts" on public.posts for select to authenticated using (true);
create policy "Authenticated users create posts" on public.posts for insert to authenticated with check (author_id = auth.uid());
create policy "Authors and admins delete posts" on public.posts for delete to authenticated using (author_id = auth.uid() or public.is_admin());
create policy "Authenticated users read comments" on public.comments for select to authenticated using (true);
create policy "Authenticated users create comments" on public.comments for insert to authenticated with check (author_id = auth.uid());
create policy "Authors and admins delete comments" on public.comments for delete to authenticated using (author_id = auth.uid() or public.is_admin());
create policy "Authenticated users read image records" on public.post_images for select to authenticated using (true);
create policy "Post authors add image records" on public.post_images for insert to authenticated with check (exists (select 1 from public.posts where id = post_id and author_id = auth.uid()));
create policy "Admins add image records" on public.post_images for insert to authenticated with check (public.is_admin());
create policy "Post authors and admins delete image records" on public.post_images for delete to authenticated using (exists (select 1 from public.posts where id = post_id and (author_id = auth.uid() or public.is_admin())));
create policy "Authenticated users read post helpful" on public.post_helpful for select to authenticated using (true);
create policy "Users add post helpful" on public.post_helpful for insert to authenticated with check (user_id = auth.uid());
create policy "Users remove their own post helpful" on public.post_helpful for delete to authenticated using (user_id = auth.uid());
create policy "Authenticated users read comment helpful" on public.comment_helpful for select to authenticated using (true);
create policy "Users add comment helpful" on public.comment_helpful for insert to authenticated with check (user_id = auth.uid());
create policy "Users remove their own comment helpful" on public.comment_helpful for delete to authenticated using (user_id = auth.uid());
create policy "Users read their own search events" on public.search_events for select to authenticated using (user_id = auth.uid());
create policy "Users create their own search events" on public.search_events for insert to authenticated with check (user_id = auth.uid());
create policy "Users create their own search result clicks" on public.search_result_clicks for insert to authenticated with check (user_id = auth.uid() and exists (select 1 from public.search_events where id = search_event_id and user_id = auth.uid()));

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('post-images', 'post-images', false, 31457280, array['image/webp'])
on conflict (id) do update set public = false, file_size_limit = 31457280, allowed_mime_types = array['image/webp'];
create policy "Authenticated users read post images" on storage.objects for select to authenticated using (bucket_id = 'post-images');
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
