-- Apply after 20261014_member_moderation_and_post_detail.sql.
-- Run the whole file in Supabase SQL Editor. Existing content is not rewritten.
begin;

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

-- Publicly visible conversation count, identical for every role. Hidden Comment
-- bodies do not count, but their active visible Replies do. Deleted parents do not count at all.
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
    where c.deleted_at is null and r.deleted_at is null and r.hidden_at is null
  ) select p.id, count(c.post_id) from available_posts p left join conversations c on c.post_id = p.id group by p.id;
end;
$$;

revoke all on function public.reply_parent_available(uuid, boolean), public.create_reply(uuid, text), public.update_reply_with_revision(uuid, text), public.soft_delete_reply(uuid), public.change_reply_hidden(uuid, boolean, text), public.set_reply_hidden(uuid, text), public.clear_reply_hidden(uuid), public.get_post_replies_for_display(uuid), public.get_conversation_counts(uuid[]) from public, anon, authenticated;
grant execute on function public.reply_parent_available(uuid, boolean), public.create_reply(uuid, text), public.update_reply_with_revision(uuid, text), public.soft_delete_reply(uuid), public.set_reply_hidden(uuid, text), public.clear_reply_hidden(uuid), public.get_post_replies_for_display(uuid), public.get_conversation_counts(uuid[]) to authenticated;
revoke all on function public.prevent_reply_relationship_change(), public.touch_topic_activity_from_reply() from public, anon, authenticated;
revoke all on function public.reply_parent_mutable(uuid) from public, anon, authenticated;

commit;
