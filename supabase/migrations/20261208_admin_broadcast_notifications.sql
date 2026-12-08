begin;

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
commit;
