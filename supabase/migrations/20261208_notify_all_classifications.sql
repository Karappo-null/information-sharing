begin;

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
commit;
