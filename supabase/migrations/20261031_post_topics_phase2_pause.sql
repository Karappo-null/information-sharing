-- STEP A: install the cutover pause before running Phase 2.
-- SQL Editor only. No destructive data operations. Pause persists across sessions.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';
create table if not exists public.post_topics_cutover_control (
  singleton boolean primary key default true check(singleton),
  paused boolean not null default true,
  verification_users uuid[] not null default '{}'
);
alter table public.post_topics_cutover_control enable row level security;
revoke all on public.post_topics_cutover_control from public, anon, authenticated;
insert into public.post_topics_cutover_control(singleton, paused) values(true, true)
  on conflict(singleton) do update set paused = true, verification_users = '{}';

create or replace function public.enforce_post_topics_cutover_pause()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  -- session_user remains the connection login even inside SECURITY DEFINER RPCs.
  -- Do NOT use current_user: definer RPCs also run as postgres.
  if session_user not in ('postgres', 'supabase_admin')
    and exists (select 1 from public.post_topics_cutover_control where singleton and paused
      and not (coalesce(auth.uid() = any(verification_users), false))) then
    raise exception 'ShareBoard maintenance: writes are temporarily paused' using errcode = '55000';
  end if;
  return null;
end;
$$;
revoke all on function public.enforce_post_topics_cutover_pause() from public, anon, authenticated;
do $$ declare tbl text; begin
  foreach tbl in array array['profiles','topics','posts','post_topics','comments','replies',
    'post_images','comment_images','post_helpful','comment_helpful','topic_views','post_views',
    'post_detail_views','search_events','search_result_clicks','post_revisions','comment_revisions','reply_revisions'] loop
    execute format('drop trigger if exists phase2_write_pause on public.%I', tbl);
    execute format('create trigger phase2_write_pause before insert or update or delete or truncate on public.%I for each statement execute function public.enforce_post_topics_cutover_pause()', tbl);
  end loop;
end; $$;
commit;
select session_user as migration_login, current_user as current_role, paused
from public.post_topics_cutover_control;
