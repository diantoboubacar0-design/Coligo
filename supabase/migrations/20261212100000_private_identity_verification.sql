-- Private KYC document storage and auditable administrator review.
-- Public profile photos remain in the separate profile-photos bucket.
create table if not exists public.identity_verification_documents (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  document_type text not null check (document_type in ('selfie','identity_document','driving_license','business_registration')),
  storage_path text not null unique,
  mime_type text not null check (mime_type in ('image/jpeg','image/png','image/webp','application/pdf')),
  file_size_bytes bigint not null check (file_size_bytes > 0 and file_size_bytes <= 10485760),
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  review_reason text,
  reviewed_at timestamptz,
  reviewed_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  constraint identity_document_path_owner check (split_part(storage_path,'/',1) = user_id::text)
);

create index if not exists identity_verification_documents_user_created_idx
  on public.identity_verification_documents(user_id, created_at desc);
create index if not exists identity_verification_documents_status_created_idx
  on public.identity_verification_documents(status, created_at desc);

alter table public.identity_verification_documents enable row level security;
revoke all on public.identity_verification_documents from anon, public;
grant select, insert on public.identity_verification_documents to authenticated;

drop policy if exists identity_documents_owner_read on public.identity_verification_documents;
create policy identity_documents_owner_read on public.identity_verification_documents
  for select to authenticated using (user_id = (select auth.uid()));
drop policy if exists identity_documents_admin_read on public.identity_verification_documents;
create policy identity_documents_admin_read on public.identity_verification_documents
  for select to authenticated using ((select private.is_admin()));
drop policy if exists identity_documents_owner_insert on public.identity_verification_documents;
create policy identity_documents_owner_insert on public.identity_verification_documents
  for insert to authenticated with check (
    user_id = (select auth.uid())
    and status = 'pending'
    and reviewed_at is null
    and reviewed_by is null
    and review_reason is null
    and split_part(storage_path,'/',1) = (select auth.uid())::text
  );

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('identity-verification','identity-verification',false,10485760,
        array['image/jpeg','image/png','image/webp','application/pdf'])
on conflict (id) do update set
  public = false,
  file_size_limit = 10485760,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists identity_verification_owner_upload on storage.objects;
create policy identity_verification_owner_upload on storage.objects
  for insert to authenticated with check (
    bucket_id = 'identity-verification'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );
drop policy if exists identity_verification_owner_read on storage.objects;
create policy identity_verification_owner_read on storage.objects
  for select to authenticated using (
    bucket_id = 'identity-verification'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );
drop policy if exists identity_verification_admin_read on storage.objects;
create policy identity_verification_admin_read on storage.objects
  for select to authenticated using (
    bucket_id = 'identity-verification'
    and (select private.is_admin())
  );

create or replace function public.admin_review_identity_document(
  p_document_id uuid,
  p_decision text,
  p_reason text
)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_before jsonb;
  v_after jsonb;
begin
  if not private.is_admin() then
    raise exception 'interdit' using errcode = '42501';
  end if;
  if p_decision not in ('approved','rejected') then
    raise exception 'décision invalide';
  end if;
  if p_reason is null or char_length(btrim(p_reason)) < 3 then
    raise exception 'motif obligatoire';
  end if;
  select to_jsonb(d) into v_before
  from public.identity_verification_documents d
  where d.id = p_document_id
  for update;
  if v_before is null then raise exception 'document introuvable'; end if;

  update public.identity_verification_documents
  set status = p_decision,
      review_reason = btrim(p_reason),
      reviewed_at = now(),
      reviewed_by = auth.uid()
  where id = p_document_id;

  select to_jsonb(d) into v_after
  from public.identity_verification_documents d
  where d.id = p_document_id;

  perform private.audit(
    'identity.document.' || p_decision,
    'identity_verification_document',
    p_document_id::text,
    btrim(p_reason),
    v_before,
    v_after
  );
end
$function$;

revoke all on function public.admin_review_identity_document(uuid,text,text) from public, anon;
grant execute on function public.admin_review_identity_document(uuid,text,text) to authenticated;
