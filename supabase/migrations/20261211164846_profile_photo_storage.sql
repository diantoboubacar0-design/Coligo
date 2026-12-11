-- Profile photos: public image delivery, owner-only writes.
alter table public.profiles add column if not exists avatar_path text;

insert into storage.buckets (id,name,public,file_size_limit,allowed_mime_types)
values ('profile-photos','profile-photos',true,2097152,array['image/jpeg','image/png','image/webp'])
on conflict (id) do update set
  public=true,
  file_size_limit=2097152,
  allowed_mime_types=array['image/jpeg','image/png','image/webp'];

drop policy if exists profile_photos_public_read on storage.objects;
create policy profile_photos_public_read on storage.objects
for select to public using (bucket_id='profile-photos');

drop policy if exists profile_photos_insert_own on storage.objects;
create policy profile_photos_insert_own on storage.objects
for insert to authenticated with check (
  bucket_id='profile-photos'
  and (storage.foldername(name))[1]=(select auth.uid())::text
);

drop policy if exists profile_photos_update_own on storage.objects;
create policy profile_photos_update_own on storage.objects
for update to authenticated using (
  bucket_id='profile-photos'
  and (storage.foldername(name))[1]=(select auth.uid())::text
) with check (
  bucket_id='profile-photos'
  and (storage.foldername(name))[1]=(select auth.uid())::text
);

drop policy if exists profile_photos_delete_own on storage.objects;
create policy profile_photos_delete_own on storage.objects
for delete to authenticated using (
  bucket_id='profile-photos'
  and (storage.foldername(name))[1]=(select auth.uid())::text
);
