-- Requires the current soft-delete/member moderation schema.
-- Uses the existing private post-images bucket. Run the entire transaction.
begin;
create table public.comment_images (
  id uuid primary key default gen_random_uuid(),
  comment_id uuid not null references public.comments(id) on delete cascade,
  storage_path text not null unique,
  created_at timestamptz not null default now()
);
create index comment_images_comment_id_idx on public.comment_images(comment_id);
alter table public.comment_images enable row level security;
revoke all on public.comment_images from public, anon, authenticated;
grant select on public.comment_images to authenticated;
create policy "Read visible comment images" on public.comment_images
for select to authenticated using (
  public.is_admin() or exists (
    select 1 from public.comments c join public.posts p on p.id = c.post_id
      left join public.topics t on t.id = p.topic_id
    where c.id = comment_id and c.deleted_at is null
      and (c.hidden_at is null or public.can_moderate())
      and p.deleted_at is null and (p.hidden_at is null or public.can_moderate())
      and (p.topic_id is null or (t.deleted_at is null and t.hidden_at is null))
  )
);
create policy "Read visible comment image objects" on storage.objects
for select to authenticated using (
  bucket_id = 'post-images' and exists (
    select 1 from public.comment_images image where image.storage_path = name
  )
);

create or replace function public.create_comment_with_images(p_post_id uuid, p_body text, p_storage_paths text[] default '{}')
returns uuid language plpgsql security definer set search_path = public as $$
declare
  viewer uuid := auth.uid();
  new_comment_id uuid;
  paths text[] := coalesce(p_storage_paths, '{}'::text[]);
  path text;
begin
  if viewer is null then raise exception 'not authorized'; end if;
  if p_body is null or char_length(trim(p_body)) not between 1 and 2000 then raise exception 'invalid body'; end if;
  if cardinality(paths) > 4 then raise exception 'too many images'; end if;
  -- Lock the parent while validating it; never post into unavailable content.
  perform 1 from public.posts p where p.id = p_post_id and p.deleted_at is null and p.hidden_at is null
    and (p.topic_id is null or exists (
      select 1 from public.topics t where t.id = p.topic_id and t.deleted_at is null and t.hidden_at is null
    )) for share;
  if not found then raise exception 'not authorized'; end if;
  foreach path in array paths loop
    if path is null or path not like viewer::text || '/comments/%.webp'
      or not exists (
        select 1 from storage.objects o where o.bucket_id = 'post-images'
          and o.name = path and o.owner_id = viewer::text
      ) then raise exception 'invalid image'; end if;
  end loop;
  insert into public.comments(post_id, author_id, body) values(p_post_id, viewer, trim(p_body))
    returning id into new_comment_id;
  insert into public.comment_images(comment_id, storage_path)
    select new_comment_id, unnest(paths);
  return new_comment_id;
end;
$$;
revoke all on function public.create_comment_with_images(uuid, text, text[]) from public, anon, authenticated;
grant execute on function public.create_comment_with_images(uuid, text, text[]) to authenticated;
commit;
