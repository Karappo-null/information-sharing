begin;

create table public.tags (
  id uuid primary key default gen_random_uuid(),
  name text not null check (name = trim(name) and char_length(name) between 1 and 40),
  is_active boolean not null default true
);
create unique index tags_name_uidx on public.tags (lower(name));

create table public.post_tags (
  post_id uuid not null references public.posts(id) on delete cascade,
  tag_id uuid not null references public.tags(id) on delete restrict,
  slot smallint not null check (slot between 1 and 3),
  primary key (post_id, tag_id),
  unique (post_id, slot)
);
create index post_tags_tag_post_idx on public.post_tags (tag_id, post_id);

alter table public.tags enable row level security;
alter table public.post_tags enable row level security;
revoke all on public.tags, public.post_tags from public, anon, authenticated;
grant select on public.tags, public.post_tags to authenticated;
grant insert (name), update (name, is_active) on public.tags to authenticated;

create policy "Authenticated users read tags" on public.tags
  for select to authenticated using (true);
create policy "Admins create tags" on public.tags
  for insert to authenticated with check (public.is_admin());
create policy "Admins manage tags" on public.tags
  for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "Users read tags of readable posts" on public.post_tags
  for select to authenticated using (exists (
    select 1 from public.posts p where p.id = post_tags.post_id
  ));

create function public.set_post_tags(p_post_id uuid, p_tag_ids uuid[])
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
  if cardinality(ids) > 3 then
    raise exception using errcode = '23514', message = 'タグは最大3件まで設定できます';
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

create function public.create_post_with_tags(p_body text, p_topic_ids uuid[], p_tag_ids uuid[])
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  new_id uuid;
begin
  new_id := public.create_post(p_body, p_topic_ids);
  perform public.set_post_tags(new_id, p_tag_ids);
  return new_id;
end;
$$;

revoke all on function public.set_post_tags(uuid, uuid[]), public.create_post_with_tags(text, uuid[], uuid[])
  from public, anon, authenticated;
grant execute on function public.set_post_tags(uuid, uuid[]), public.create_post_with_tags(text, uuid[], uuid[])
  to authenticated;

notify pgrst, 'reload schema';
commit;
