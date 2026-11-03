begin;

alter table public.tags add column description text
  check (char_length(description) <= 280);
grant insert (description), update (description) on public.tags to authenticated;

alter table public.post_tags drop constraint post_tags_slot_check,
  add constraint post_tags_slot_check check (slot between 1 and 5);


create or replace function public.set_post_tags(p_post_id uuid, p_tag_ids uuid[])
returns void language plpgsql security definer set search_path = '' as $$
declare
  target public.posts%rowtype;
  ids uuid[];
begin
  if auth.uid() is null then raise exception 'not authorized'; end if;
  select * into target from public.posts where id = p_post_id for update;
  if not found or target.deleted_at is not null or target.hidden_at is not null
    or not (target.author_id is not distinct from auth.uid() or public.can_moderate()) then
    raise exception 'not authorized';
  end if;

  ids := array(select distinct id from unnest(coalesce(p_tag_ids, '{}'::uuid[])) as tag(id) order by id);
  if array_position(ids, null) is not null then raise exception 'invalid tag'; end if;
  if cardinality(ids) > 5 then
    raise exception using errcode = '23514', message = 'タグは最大5件まで設定できます';
  end if;

  perform 1 from public.tags t where t.id = any(ids) order by t.id for share;
  if exists (
    select 1 from unnest(ids) as requested(id)
    where not exists (
      select 1 from public.tags t where t.id = requested.id and (
        t.is_active or exists (
          select 1 from public.post_tags pt where pt.post_id = p_post_id and pt.tag_id = t.id
        )
      )
    )
  ) then raise exception '選択したタグは利用できません'; end if;

  delete from public.post_tags where post_id = p_post_id;
  insert into public.post_tags(post_id, tag_id, slot)
    select p_post_id, id, position::smallint from unnest(ids) with ordinality as tag(id, position);
end;
$$;

create function public.get_tag_post_counts()
returns table(tag_id uuid, post_count bigint)
language sql stable security invoker set search_path = '' as $$
  select pt.tag_id, count(*) from public.post_tags pt group by pt.tag_id;
$$;

revoke all on function public.get_tag_post_counts() from public, anon, authenticated;
grant execute on function public.get_tag_post_counts() to authenticated;

notify pgrst, 'reload schema';
commit;
