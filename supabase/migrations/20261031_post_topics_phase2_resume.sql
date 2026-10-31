-- STEP C: explicit release only after Phase 2 SQL + new application are verified.
-- Can also release a cancelled cutover if Phase 2 never committed.
begin;
update public.post_topics_cutover_control set paused = false, verification_users = '{}' where singleton;
commit;
select paused from public.post_topics_cutover_control;
-- Leave the dormant guard installed until Phase 3 finishes.
-- To re-pause, rerun the pause script; do not rerun Phase 2 migration.
