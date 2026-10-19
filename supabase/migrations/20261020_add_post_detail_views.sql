-- Apply to the existing ShareBoard database with member moderation helpers.
-- Run the complete transaction in SQL Editor. Does not alter post_views or existing logs.
begin;

create table public.post_detail_views (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.posts(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  viewed_at timestamptz not null default now()
);
create index post_detail_views_post_user_viewed_idx
  on public.post_detail_views (post_id, user_id, viewed_at desc);
create index post_detail_views_post_id_idx on public.post_detail_views (post_id);

alter table public.post_detail_views enable row level security;
-- No browser role can read raw events or write them directly, including app admins.
-- Trusted DB administration can analyze/aggregate the retained records separately.
revoke all on public.post_detail_views from public, anon, authenticated;

create or replace function public.record_post_detail_view(p_post_id uuid)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  viewer uuid := auth.uid();
  recorded_at timestamptz;
  dedup_window constant interval := interval '1 minute';
begin
  -- Same visibility scope as the existing record_post_view function.
  if viewer is null or not exists (
    select 1 from public.posts p where p.id = p_post_id and (
      public.is_admin() or (
        p.deleted_at is null and (p.hidden_at is null or public.can_moderate())
        and (p.topic_id is null or exists (
          select 1 from public.topics t where t.id = p.topic_id and t.deleted_at is null and t.hidden_at is null
        ))
      )
    )
  ) then raise exception 'not authorized'; end if;

  -- Serialize concurrent visits for the same viewer/Post. Separate namespace
  -- from impression locks; hash collisions only cause extra serialization.
  perform pg_advisory_xact_lock(hashtext('post-detail:' || p_post_id::text || viewer::text));
  recorded_at := clock_timestamp();
  if exists (
    select 1 from public.post_detail_views v
    where v.post_id = p_post_id and v.user_id = viewer
      and v.viewed_at >= recorded_at - dedup_window
  ) then return false; end if;

  insert into public.post_detail_views (post_id, user_id, viewed_at)
    values (p_post_id, viewer, recorded_at);
  -- Do not return user IDs, timestamps or other raw log records.
  return true;
end;
$$;
revoke all on function public.record_post_detail_view(uuid) from public, anon, authenticated;
grant execute on function public.record_post_detail_view(uuid) to authenticated;

commit;
