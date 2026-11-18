begin;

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
commit;
