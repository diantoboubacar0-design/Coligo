-- A merchant must not mark an order delivered before the assigned courier
-- completes the recipient-code proof flow. This also prevents premature merchant
-- wallet credits and keeps driver mission completion/earnings in sync.
create or replace function public.guard_order_delivery_completion()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if new.status = 'delivered' and old.status is distinct from 'delivered' then
    if not exists (
      select 1
      from public.delivery_missions m
      where m.order_id = new.id
        and m.status = 'completed'
    ) then
      raise exception 'verified_delivery_proof_required';
    end if;
  end if;
  return new;
end;
$function$;

revoke all on function public.guard_order_delivery_completion() from public, anon, authenticated;

drop trigger if exists guard_order_delivery_completion_before_update on public.orders;
create trigger guard_order_delivery_completion_before_update
before update of status on public.orders
for each row
execute function public.guard_order_delivery_completion();
