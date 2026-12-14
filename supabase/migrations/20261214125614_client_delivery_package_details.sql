-- Client package details and private package photos for delivery requests.
alter table public.delivery_requests
  add column if not exists package_photo_path text;

insert into storage.buckets (id,name,public,file_size_limit,allowed_mime_types)
values (
  'delivery-packages',
  'delivery-packages',
  false,
  5242880,
  array['image/jpeg','image/png','image/webp']::text[]
)
on conflict (id) do update set
  public=false,
  file_size_limit=5242880,
  allowed_mime_types=array['image/jpeg','image/png','image/webp']::text[];

drop policy if exists delivery_package_photo_upload_client on storage.objects;
create policy delivery_package_photo_upload_client on storage.objects
for insert to authenticated
with check (
  bucket_id='delivery-packages'
  and (storage.foldername(name))[2]=(select auth.uid())::text
  and exists (
    select 1 from public.delivery_requests r
    where r.id::text=(storage.foldername(name))[1]
      and r.client_user_id=(select auth.uid())
      and r.fee_locked=false
      and r.status in ('proposed','countered','accepted')
  )
);

drop policy if exists delivery_package_photo_read_participants on storage.objects;
create policy delivery_package_photo_read_participants on storage.objects
for select to authenticated
using (
  bucket_id='delivery-packages'
  and exists (
    select 1 from public.delivery_requests r
    where r.id::text=(storage.foldername(name))[1]
      and (
        r.client_user_id=(select auth.uid())
        or r.assigned_driver_user_id=(select auth.uid())
        or (
          r.assigned_driver_user_id is null
          and r.status in ('proposed','countered')
          and exists (
            select 1 from public.driver_profiles dp
            where dp.user_id=(select auth.uid()) and dp.status='approved'
          )
        )
        or (select private.is_admin())
      )
  )
);

create or replace function public.delivery_update_package_details(
  p_request_id uuid,
  p_package_description text,
  p_package_photo_path text default null
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_req public.delivery_requests%rowtype;
  v_description text := nullif(btrim(coalesce(p_package_description,'')),'');
  v_photo_path text := nullif(btrim(coalesce(p_package_photo_path,'')),'');
  v_prefix text;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  if v_description is null or char_length(v_description)<2 or char_length(v_description)>500 then
    raise exception 'invalid_package_description';
  end if;

  select * into v_req
  from public.delivery_requests
  where id=p_request_id
  for update;

  if not found then raise exception 'request_not_found'; end if;
  if v_req.client_user_id<>v_uid then raise exception 'not_authorized'; end if;
  if v_req.fee_locked or v_req.status not in ('proposed','countered','accepted') then
    raise exception 'request_not_editable';
  end if;

  if v_photo_path is not null then
    v_prefix:=p_request_id::text||'/'||v_uid::text||'/';
    if left(v_photo_path,length(v_prefix))<>v_prefix
       or v_photo_path !~ '\.(jpg|jpeg|png|webp)$'
       or not exists (
         select 1 from storage.objects o
         where o.bucket_id='delivery-packages' and o.name=v_photo_path
       ) then
      raise exception 'invalid_package_photo';
    end if;
  end if;

  update public.delivery_requests
  set package_description=v_description,
      package_photo_path=coalesce(v_photo_path,package_photo_path),
      updated_at=now()
  where id=p_request_id;

  return jsonb_build_object(
    'ok',true,
    'request_id',p_request_id,
    'photo_attached',coalesce(v_photo_path, v_req.package_photo_path) is not null
  );
end;
$function$;

revoke all on function public.delivery_update_package_details(uuid,text,text) from public,anon;
grant execute on function public.delivery_update_package_details(uuid,text,text) to authenticated;
