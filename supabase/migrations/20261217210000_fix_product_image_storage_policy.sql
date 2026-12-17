-- Fix the product image upload policy: explicitly reference storage.objects.name
-- inside the establishments subquery to avoid resolving "name" to establishments.name.
drop policy if exists product_images_owner_upload on storage.objects;

create policy product_images_owner_upload
on storage.objects
for insert
to authenticated
with check (
  bucket_id = 'product-images'
  and (storage.foldername(storage.objects.name))[1] = (select auth.uid())::text
  and exists (
    select 1
    from public.establishments e
    where e.id::text = (storage.foldername(storage.objects.name))[2]
      and e.owner_user_id = (select auth.uid())
  )
);
