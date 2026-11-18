begin;

-- Aggregate Helpful before any classification joins so each Post is counted once.
create function public.get_popular_post_ids(p_limit integer default null)
returns table(post_id uuid, helpful_count bigint)
language plpgsql stable security invoker set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not authorized'; end if;
  if p_limit is not null and p_limit < 1 then raise exception 'invalid limit'; end if;
  return query
    select p.id, count(h.user_id)
    from public.posts p
    join public.post_helpful h on h.post_id = p.id
    where p.deleted_at is null and p.hidden_at is null
      and p.created_at >= now() - interval '30 days'
      and p.created_at <= now()
    group by p.id, p.created_at
    order by count(h.user_id) desc, p.created_at desc, p.id
    limit p_limit;
end;
$$;

revoke all on function public.get_popular_post_ids(integer) from public, anon, authenticated;
grant execute on function public.get_popular_post_ids(integer) to authenticated;

notify pgrst, 'reload schema';
commit;
