-- A professional signup must create the requested pending role, not a default Client role.
-- User metadata is used only to create a pending request; it never grants access.
create or replace function private.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_requested_role text := coalesce(new.raw_user_meta_data->>'requested_role', '');
  v_establishment_kind text := coalesce(new.raw_user_meta_data->>'requested_establishment_kind', '');
begin
  insert into public.profiles(id, display_name)
  values (
    new.id,
    nullif(left(btrim(coalesce(new.raw_user_meta_data->>'display_name', new.raw_user_meta_data->>'full_name', '')), 80), '')
  );

  if v_requested_role = 'commerce' and v_establishment_kind in ('boutique', 'restaurant') then
    insert into public.user_roles(
      user_id, role, status, requested_at, decided_at, decided_by,
      requested_establishment_kind
    )
    values (new.id, 'commerce', 'pending', now(), null, null, v_establishment_kind);
  else
    insert into public.user_roles(user_id, role, status, requested_at, decided_at, decided_by)
    values (new.id, 'client', 'pending', now(), null, null);
  end if;

  return new;
end
$function$;

-- Repair older signups that explicitly selected Boutique or Restaurant but
-- received only the automatic Client row. Do not overwrite existing decisions.
with requested_commerce as (
  select
    u.id,
    u.raw_user_meta_data->>'requested_establishment_kind' as establishment_kind
  from auth.users u
  where u.raw_user_meta_data->>'requested_role' = 'commerce'
    and u.raw_user_meta_data->>'requested_establishment_kind' in ('boutique', 'restaurant')
)
insert into public.user_roles(
  user_id, role, status, requested_at, decided_at, decided_by,
  requested_establishment_kind
)
select
  rc.id, 'commerce', 'pending', now(), null, null, rc.establishment_kind
from requested_commerce rc
where not exists (
  select 1 from public.user_roles ur
  where ur.user_id = rc.id and ur.role = 'commerce'
)
on conflict (user_id, role) do nothing;

-- Remove only the untouched default Client row created automatically for
-- a professional signup. Preserve all rows already reviewed by an admin.
delete from public.user_roles ur
using auth.users u
where ur.user_id = u.id
  and ur.role = 'client'
  and ur.status = 'pending'
  and ur.decided_by is null
  and u.raw_user_meta_data->>'requested_role' = 'commerce'
  and u.raw_user_meta_data->>'requested_establishment_kind' in ('boutique', 'restaurant')
  and exists (
    select 1 from public.user_roles cr
    where cr.user_id = u.id and cr.role = 'commerce'
  );
