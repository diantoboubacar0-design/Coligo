-- Preserve the exact account type selected during signup as the pending role request.
-- User metadata is used only to create a pending row; it never grants access.
create or replace function private.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_requested_role text := lower(btrim(coalesce(new.raw_user_meta_data->>'requested_role', 'client')));
  v_establishment_kind text := lower(btrim(coalesce(new.raw_user_meta_data->>'requested_establishment_kind', '')));
  v_vehicle_text text := lower(btrim(coalesce(new.raw_user_meta_data->>'requested_vehicle_motorized', '')));
  v_role public.app_role;
  v_vehicle_motorized boolean := null;
begin
  insert into public.profiles(id, display_name)
  values (new.id, nullif(left(btrim(coalesce(new.raw_user_meta_data->>'display_name', new.raw_user_meta_data->>'full_name', '')), 80), ''));

  -- Never allow signup metadata to create an administrator.
  if v_requested_role not in ('client', 'livreur', 'commerce', 'entreprise') then
    raise exception 'Type de compte demandé invalide.';
  end if;
  if v_requested_role = 'commerce' and v_establishment_kind not in ('boutique', 'restaurant') then
    raise exception 'Le type Boutique ou Restaurant est obligatoire.';
  end if;
  if v_requested_role <> 'commerce' and v_establishment_kind <> '' then
    raise exception 'Type d’établissement inattendu pour ce compte.';
  end if;
  if v_requested_role = 'livreur' then
    if v_vehicle_text not in ('true', 'false') then raise exception 'Le moyen de déplacement du livreur est obligatoire.'; end if;
    v_vehicle_motorized := v_vehicle_text::boolean;
  end if;

  v_role := v_requested_role::public.app_role;
  insert into public.user_roles(user_id, role, status, requested_at, decided_at, decided_by, requested_establishment_kind, requested_vehicle_motorized)
  values (new.id, v_role, 'pending', now(), null, null,
    case when v_role = 'commerce' then v_establishment_kind else null end,
    v_vehicle_motorized);
  return new;
end
$function$;

-- Repair earlier signups whose selected professional role was replaced by Client.
-- Existing reviewed decisions are never overwritten.
with requested as (
  select u.id,
    lower(btrim(u.raw_user_meta_data->>'requested_role')) as requested_role,
    lower(btrim(coalesce(u.raw_user_meta_data->>'requested_establishment_kind', ''))) as establishment_kind,
    lower(btrim(coalesce(u.raw_user_meta_data->>'requested_vehicle_motorized', ''))) as vehicle_text
  from auth.users u
  where lower(btrim(coalesce(u.raw_user_meta_data->>'requested_role', ''))) in ('livreur', 'commerce', 'entreprise')
), normalized as (
  select id, requested_role::public.app_role as role,
    case when requested_role = 'commerce' then establishment_kind else null end as establishment_kind,
    case when requested_role = 'livreur' and vehicle_text in ('true','false') then vehicle_text::boolean else null end as vehicle_motorized
  from requested where requested_role <> 'commerce' or establishment_kind in ('boutique','restaurant')
)
insert into public.user_roles(user_id, role, status, requested_at, decided_at, decided_by, requested_establishment_kind, requested_vehicle_motorized)
select id, role, 'pending', now(), null, null, establishment_kind, vehicle_motorized
from normalized n
where not exists (select 1 from public.user_roles ur where ur.user_id=n.id and ur.role=n.role)
on conflict (user_id, role) do nothing;

-- Remove only an untouched default Client row when a matching professional request exists.
delete from public.user_roles ur using auth.users u
where ur.user_id=u.id and ur.role='client' and ur.status='pending' and ur.decided_by is null
  and lower(btrim(coalesce(u.raw_user_meta_data->>'requested_role',''))) in ('livreur','commerce','entreprise')
  and exists (select 1 from public.user_roles professional where professional.user_id=u.id and professional.role in ('livreur','commerce','entreprise'));
