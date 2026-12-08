begin;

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
commit;
