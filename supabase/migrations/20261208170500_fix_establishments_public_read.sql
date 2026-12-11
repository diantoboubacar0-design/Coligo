-- Fix Phase 2 RLS/policies before apply: public storefront access + tighten client writes.

-- Allow public to read approved establishments (storefront). Sensitive fields exist but storefront needs name/kind/address;
-- front selects only safe columns. Admin/owner still see all via same policy.
drop policy if exists establishments_select on public.establishments;
create policy establishments_select on public.establishments for select
  using (status = 'approved' or owner_user_id = auth.uid() or private.is_admin());

-- Helper for product policy (avoids RLS recursion/visibility issues)
create or replace function private.establishment_is_approved(p_establishment_id uuid)
returns boolean language sql stable security definer set search_path = ''
as $fn$
  select exists(select 1 from public.establishments e where e.id = p_establishment_id and e.status='approved');
$fn$;

create or replace function private.establishment_is_owner(p_establishment_id uuid)
returns boolean language sql stable security definer set search_path = ''
as $fn$
  select exists(select 1 from public.establishments e where e.id = p_establishment_id and e.owner_user_id = auth.uid());
$fn$;
