-- Apply only after Phase 2. No data is automatically unlinked/deleted.
-- Existing over-limit Posts abort this entire single-statement migration.
-- Confirmed outstanding before application: dc95882a-fc43-44bf-8183-bc1ec328eeae (33).
do $topic_limit_atomic$
begin
execute $topic_limit_sql$
set local lock_timeout = '5s';
set local statement_timeout = '60s';
lock table public.posts, public.topics, public.post_topics in share row exclusive mode;
do $$ declare excess jsonb; begin
  select jsonb_agg(to_jsonb(x) order by x.post_id) into excess from (
    select post_id, count(*) as topic_count from public.post_topics
    group by post_id having count(*) > 3
  ) x;
  if excess is not null then
    raise exception 'Existing Posts exceed three related Topics: %', excess;
  end if;
end; $$;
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

revoke all on function public.create_post(text, uuid[]), public.set_post_topics(uuid, uuid[]), public.get_post_topic_edit_state(uuid) from public, anon, authenticated;
grant execute on function public.create_post(text, uuid[]), public.set_post_topics(uuid, uuid[]), public.get_post_topic_edit_state(uuid) to authenticated;
revoke all on function public.enforce_post_topic_limit() from public, anon, authenticated;
drop trigger if exists post_topics_limit on public.post_topics;
create trigger post_topics_limit before insert or update of post_id, topic_id on public.post_topics
  for each row execute function public.enforce_post_topic_limit();
notify pgrst, 'reload schema';
$topic_limit_sql$;
end;
$topic_limit_atomic$;
