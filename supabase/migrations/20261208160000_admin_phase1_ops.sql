-- Admin phase 1 (additive): establishments + driver profiles + audited admin decisions.
-- No destructive changes. Sandbox only.

create table if not exists public.establishments (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('boutique','restaurant')),
  name text not null,
  phone_contact text,
  address text,
  status text not null default 'pending' check (status in ('pending','approved','rejected','suspended')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by uuid references auth.users(id),
  decision_reason text
);
create index if not exists establishments_owner_idx on public.establishments(owner_user_id, created_at desc);
create index if not exists establishments_status_idx on public.establishments(status, created_at desc);

create table if not exists public.driver_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  driver_type text not null default 'public' check (driver_type in ('public','private')),
  company_user_id uuid references auth.users(id),
  status text not null default 'pending' check (status in ('pending','approved','rejected','suspended')),
  zone text,
  vehicle_type text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by uuid references auth.users(id),
  decision_reason text,
  constraint driver_private_company_check check ((driver_type='private' and company_user_id is not null) or (driver_type='public' and company_user_id is null))
);
create index if not exists driver_profiles_status_idx on public.driver_profiles(status, driver_type);

alter table public.establishments enable row level security;
alter table public.driver_profiles enable row level security;

drop policy if exists establishments_select on public.establishments;
create policy establishments_select on public.establishments for select
  using (owner_user_id = auth.uid() or private.is_admin());
drop policy if exists establishments_insert_owner on public.establishments;
create policy establishments_insert_owner on public.establishments for insert
  with check (
    owner_user_id = auth.uid()
    and status = 'pending'
    and decided_at is null
    and decided_by is null
  );
drop policy if exists establishments_update_owner_pending on public.establishments;
create policy establishments_update_owner_pending on public.establishments for update
  using (owner_user_id = auth.uid() and status = 'pending')
  with check (owner_user_id = auth.uid() and status = 'pending');

drop policy if exists driver_profiles_select on public.driver_profiles;
create policy driver_profiles_select on public.driver_profiles for select
  using (user_id = auth.uid() or company_user_id = auth.uid() or private.is_admin());
drop policy if exists driver_profiles_insert_owner on public.driver_profiles;
create policy driver_profiles_insert_owner on public.driver_profiles for insert
  with check (user_id = auth.uid() and status = 'pending' and decided_at is null and decided_by is null);
drop policy if exists driver_profiles_update_owner_pending on public.driver_profiles;
create policy driver_profiles_update_owner_pending on public.driver_profiles for update
  using (user_id = auth.uid() and status = 'pending')
  with check (user_id = auth.uid() and status = 'pending');

-- Audited admin decisions
create or replace function public.admin_decide_establishment(p_establishment_id uuid, p_decision text, p_reason text)
returns void
language plpgsql security definer set search_path = ''
as $function$
declare
  v_row public.establishments%rowtype;
  v_reason text := btrim(coalesce(p_reason,''));
begin
  if not private.is_admin() then raise exception 'not_authorized'; end if;
  if p_decision not in ('approved','rejected','suspended') then raise exception 'invalid_decision'; end if;
  if char_length(v_reason) < 3 then raise exception 'reason_required'; end if;
  select * into v_row from public.establishments where id = p_establishment_id for update;
  if not found then raise exception 'establishment_not_found'; end if;
  update public.establishments
    set status = p_decision, decided_at = now(), decided_by = auth.uid(), decision_reason = v_reason, updated_at = now()
    where id = p_establishment_id;
  perform private.audit('establishment.'||p_decision, 'establishment', p_establishment_id::text, v_reason, to_jsonb(v_row),
    (select to_jsonb(e) from public.establishments e where e.id=p_establishment_id));
end;
$function$;

create or replace function public.admin_set_driver_profile(
  p_user uuid,
  p_driver_type text,
  p_status text,
  p_company_user_id uuid default null,
  p_zone text default null,
  p_vehicle_type text default null,
  p_reason text default null
) returns void
language plpgsql security definer set search_path = ''
as $function$
declare
  v_reason text := btrim(coalesce(p_reason,''));
  v_before jsonb;
  v_has_role boolean;
begin
  if not private.is_admin() then raise exception 'not_authorized'; end if;
  if p_driver_type not in ('public','private') then raise exception 'invalid_driver_type'; end if;
  if p_status not in ('pending','approved','rejected','suspended') then raise exception 'invalid_status'; end if;
  if char_length(v_reason) < 3 then raise exception 'reason_required'; end if;
  if p_driver_type='private' and p_company_user_id is null then raise exception 'company_required_for_private_driver'; end if;
  if p_driver_type='public' and p_company_user_id is not null then raise exception 'company_forbidden_for_public_driver'; end if;
  select exists(select 1 from public.user_roles where user_id=p_user and role='livreur') into v_has_role;
  if not v_has_role then raise exception 'driver_role_required'; end if;
  select to_jsonb(d) into v_before from public.driver_profiles d where user_id=p_user for update;
  insert into public.driver_profiles(user_id, driver_type, company_user_id, status, zone, vehicle_type, decided_at, decided_by, decision_reason, updated_at)
  values (p_user, p_driver_type, p_company_user_id, p_status, nullif(btrim(coalesce(p_zone,'')),''), nullif(btrim(coalesce(p_vehicle_type,'')),''), now(), auth.uid(), v_reason, now())
  on conflict (user_id) do update set
    driver_type=excluded.driver_type,
    company_user_id=excluded.company_user_id,
    status=excluded.status,
    zone=excluded.zone,
    vehicle_type=excluded.vehicle_type,
    decided_at=now(),
    decided_by=auth.uid(),
    decision_reason=excluded.decision_reason,
    updated_at=now();
  perform private.audit('driver_profile.'||p_status, 'driver_profile', p_user::text, v_reason, v_before,
    (select to_jsonb(d) from public.driver_profiles d where d.user_id=p_user));
end;
$function$;
