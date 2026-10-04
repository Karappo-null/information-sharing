-- ShareBoard: authenticated users can read aggregate statistics only.
begin;

create or replace function public.get_public_stats()
returns table(user_count bigint, topic_count bigint, post_count bigint, comment_count bigint, helpful_count bigint, topic_view_count bigint, post_view_count bigint, search_count bigint)
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'not authenticated'; end if;
  return query select
    (select count(*) from public.profiles),
    (select count(*) from public.topics where deleted_at is null and hidden_at is null),
    (select count(*) from public.posts post join public.topics topic on topic.id = post.topic_id where post.deleted_at is null and post.hidden_at is null and topic.deleted_at is null and topic.hidden_at is null),
    (select count(*) from public.comments comment join public.posts post on post.id = comment.post_id join public.topics topic on topic.id = post.topic_id where comment.deleted_at is null and comment.hidden_at is null and post.deleted_at is null and post.hidden_at is null and topic.deleted_at is null and topic.hidden_at is null),
    (select count(*) from public.post_helpful) + (select count(*) from public.comment_helpful),
    (select count(*) from public.topic_views),
    (select count(*) from public.post_views),
    (select count(*) from public.search_events);
end;
$$;

revoke all on function public.get_public_stats() from public;
grant execute on function public.get_public_stats() to authenticated;

commit;
