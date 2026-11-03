-- Read-only single statement: use after the missing-temporary-table error.
-- Historical cutover recovery only. Do not compare legacy links during normal operation.
-- No migration rerun, data modification, or maintenance release.
with checks as (
  select
    (select paused from public.post_topics_cutover_control where singleton) as paused,
    (select count(*) from public.posts) as post_count,
    (select count(*) from public.post_topics) as association_count,
    (select count(*) from (
      select id, topic_id from public.posts where topic_id is not null
      except select post_id, topic_id from public.post_topics
    ) x) as missing_legacy_links,
    (select count(*) from (
      select post_id, topic_id from public.post_topics
      except select id, topic_id from public.posts where topic_id is not null
    ) x) as extra_links_before_new_writes,
    (select count(*) from (
      select post_id, topic_id from public.post_topics
      group by post_id, topic_id having count(*) > 1
    ) x) as duplicate_pairs,
    (select count(*) from public.post_topics pt
      left join public.posts p on p.id = pt.post_id
      left join public.topics t on t.id = pt.topic_id
      left join public.profiles pr on pr.id = pt.created_by
      where p.id is null or t.id is null or (pt.created_by is not null and pr.id is null)) as orphan_links,
    (select count(*) from public.phase2_topic_hidden_archive) as archived_hidden_topics,
    (select count(*) from public.topics where hidden_at is not null or hidden_by is not null or hidden_reason is not null) as remaining_topic_hidden_states,
    (select count(*) from pg_constraint where conrelid = 'public.posts'::regclass and conname = 'posts_topic_id_fkey') as legacy_fk_count,
    to_regprocedure('public.set_post_topic(uuid,uuid)') is not null as legacy_rpc_exists,
    to_regprocedure('public.set_topic_hidden(uuid,text)') is not null as topic_hide_rpc_exists,
    to_regprocedure('public.clear_topic_hidden(uuid)') is not null as topic_unhide_rpc_exists,
    (select relrowsecurity from pg_class where oid = 'public.post_topics'::regclass) as bridge_rls_enabled,
    has_any_column_privilege('authenticated','public.topics','UPDATE') as direct_topic_update,
    has_any_column_privilege('authenticated','public.posts','INSERT') as direct_post_insert,
    has_any_column_privilege('authenticated','public.post_topics','INSERT') as direct_link_insert,
    has_any_column_privilege('authenticated','public.post_topics','UPDATE') as direct_link_update,
    has_table_privilege('authenticated','public.post_topics','DELETE') as direct_link_delete,
    has_function_privilege('authenticated','public.create_post(text,uuid[])','EXECUTE') as authenticated_create_rpc,
    has_function_privilege('anon','public.create_post(text,uuid[])','EXECUTE') as anonymous_create_rpc,
    has_function_privilege('authenticated','public.set_post_topics(uuid,uuid[])','EXECUTE') as authenticated_edit_rpc,
    has_function_privilege('anon','public.set_post_topics(uuid,uuid[])','EXECUTE') as anonymous_edit_rpc,
    has_function_privilege('anon','public.get_topic_view_counts(uuid[])','EXECUTE') as anonymous_topic_counts,
    (select count(*) from pg_policy where polrelid='public.topics'::regclass and polcmd in ('w','*')) as topic_update_policies
), archived as (
  select
    a.topic_before ->> 'id' as topic_id,
    t.id is not null as topic_retained,
    t.deleted_at = (a.topic_before ->> 'hidden_at')::timestamptz as deletion_time_matches,
    t.deleted_by = (a.topic_before ->> 'hidden_by')::uuid as deletion_actor_matches,
    jsonb_array_length(a.posts_before) as related_posts_at_cutover,
    (select count(*) from jsonb_array_elements(a.posts_before) saved
      left join public.posts p on p.id = (saved ->> 'id')::uuid
      where p.id is null or to_jsonb(p) is distinct from saved) as changed_or_missing_posts,
    (select count(*) from jsonb_array_elements(a.posts_before) saved
      where not exists (select 1 from public.post_topics pt
        where pt.post_id = (saved ->> 'id')::uuid and pt.topic_id = (a.topic_before ->> 'id')::uuid)) as missing_preserved_associations
  from public.phase2_topic_hidden_archive a
  left join public.topics t on t.id = (a.topic_before ->> 'id')::uuid
), triggers as (
  select c.relname as table_name, t.tgname as trigger_name,
    t.tgenabled as enabled, pg_get_triggerdef(t.oid) as definition
  from pg_trigger t join pg_class c on c.oid = t.tgrelid
  where t.tgrelid in ('public.topics'::regclass,'public.posts'::regclass,
    'public.post_topics'::regclass,'public.comments'::regclass,'public.replies'::regclass)
    and not t.tgisinternal
), legacy_functions as (
  select p.oid::regprocedure::text as signature
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname='public' and p.prokind='f'
    and p.proname <> 'prevent_post_relationship_change'
    and pg_get_functiondef(p.oid) ~ '\m(p|post)\.topic_id\M'
)
select
  to_jsonb(checks) as checks,
  coalesce((select jsonb_agg(to_jsonb(a) order by a.topic_id) from archived a), '[]'::jsonb) as archived_topics,
  coalesce((select jsonb_agg(to_jsonb(t) order by t.table_name,t.trigger_name) from triggers t), '[]'::jsonb) as triggers,
  coalesce((select jsonb_agg(signature order by signature) from legacy_functions), '[]'::jsonb) as legacy_dependent_functions
from checks;
