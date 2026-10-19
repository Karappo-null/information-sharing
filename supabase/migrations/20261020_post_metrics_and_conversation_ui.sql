-- Requires the Reply and post_detail_views migrations to have been applied first.
-- Aggregate-only access: individual view logs remain private.
begin;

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

-- Preserve the legacy aggregate signature, but guard it with the same role check.
create or replace function public.get_post_view_counts(p_post_ids uuid[])
returns table(post_id uuid, view_count bigint)
language plpgsql security definer set search_path = public as $$
begin
  return query select v.post_id, v.impression_count from public.get_post_internal_view_counts(p_post_ids) v;
end;
$$;

-- Shared public-facing conversation count: exclude inactive children AND Replies
-- whose parent Comment is hidden. Display of existing Reply threads is unchanged.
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
revoke all on function public.get_post_internal_view_counts(uuid[]), public.get_post_view_counts(uuid[]), public.get_conversation_counts(uuid[]) from public, anon, authenticated;
grant execute on function public.get_post_internal_view_counts(uuid[]), public.get_post_view_counts(uuid[]), public.get_conversation_counts(uuid[]) to authenticated;

commit;
