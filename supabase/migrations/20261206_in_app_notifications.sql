begin;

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
commit;
