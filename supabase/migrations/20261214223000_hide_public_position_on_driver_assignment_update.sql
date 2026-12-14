-- Ensure the public marker is removed whether mission assignment inserts
-- a mission row or updates an existing offer/request row.
create or replace function public.driver_hide_public_position_on_assignment()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if new.driver_user_id is not null then
    perform 1 from public.driver_profiles
    where user_id=new.driver_user_id
    for update;
    delete from public.driver_public_positions
    where driver_user_id=new.driver_user_id;
  end if;
  return new;
end;
$function$;

drop trigger if exists driver_hide_public_position_on_assignment on public.delivery_missions;
create trigger driver_hide_public_position_on_assignment
before insert or update of driver_user_id on public.delivery_missions
for each row
when (new.driver_user_id is not null)
execute function public.driver_hide_public_position_on_assignment();

revoke all on function public.driver_hide_public_position_on_assignment() from public,anon,authenticated;
