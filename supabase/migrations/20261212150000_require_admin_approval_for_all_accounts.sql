-- Every ColiGo account, including the basic Client role, requires explicit admin approval.
-- Existing auto-approved Client rows are moved back to pending unless an admin decided them.
create or replace function private.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  insert into public.profiles(id, display_name)
  values (
    new.id,
    nullif(left(btrim(coalesce(new.raw_user_meta_data->>'display_name', new.raw_user_meta_data->>'full_name', '')), 80), '')
  );

  insert into public.user_roles(user_id, role, status, requested_at, decided_at, decided_by)
  values (new.id, 'client', 'pending', now(), null, null);

  return new;
end
$function$;

update public.user_roles
set status = 'pending',
    requested_at = coalesce(requested_at, now()),
    decided_at = null,
    decided_by = null,
    decision_reason = null
where role = 'client'
  and status = 'approved'
  and decided_by is null;

