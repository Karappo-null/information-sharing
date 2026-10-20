-- Restore authenticated users' access to impression totals only.
-- Detail counts and all raw logs keep their existing restrictions.
begin;
create or replace function public.get_post_view_counts(p_post_ids uuid[])
returns table(post_id uuid, view_count bigint)
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'not authorized'; end if;
  return query
  select p.id, count(v.id)
  from public.posts p left join public.topics t on t.id = p.topic_id
  left join public.post_views v on v.post_id = p.id
  where p.id = any(p_post_ids) and (
    public.is_admin() or (
      p.deleted_at is null and (p.hidden_at is null or public.can_moderate())
      and (p.topic_id is null or (t.deleted_at is null and t.hidden_at is null))
    )
  )
  group by p.id;
end;
$$;
revoke all on function public.get_post_view_counts(uuid[]) from public, anon, authenticated;
grant execute on function public.get_post_view_counts(uuid[]) to authenticated;
commit;
