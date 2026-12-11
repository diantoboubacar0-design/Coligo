-- Prevent suspended accounts from starting new customer-facing cart, order or delivery actions.
create or replace function private.guard_active_account_mutations()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_owner uuid;
begin
  if auth.uid() is null then
    return new;
  end if;

  if tg_table_name = 'cart_items' then
    select c.user_id into v_owner
    from public.carts c
    where c.id = new.cart_id;
  elsif tg_table_name = 'carts' or tg_table_name = 'orders' then
    v_owner := new.user_id;
  elsif tg_table_name = 'delivery_requests' then
    v_owner := new.client_user_id;
  else
    raise exception 'unsupported_active_account_guard_table';
  end if;

  if v_owner = auth.uid() and not exists (
    select 1
    from public.profiles p
    where p.id = v_owner
      and p.suspended_at is null
  ) then
    raise exception 'account_suspended';
  end if;

  return new;
end;
$function$;
revoke all on function private.guard_active_account_mutations() from public,anon,authenticated;

drop trigger if exists guard_active_account_carts on public.carts;
create trigger guard_active_account_carts
before insert or update on public.carts
for each row execute function private.guard_active_account_mutations();

drop trigger if exists guard_active_account_cart_items on public.cart_items;
create trigger guard_active_account_cart_items
before insert or update on public.cart_items
for each row execute function private.guard_active_account_mutations();

drop trigger if exists guard_active_account_orders on public.orders;
create trigger guard_active_account_orders
before insert on public.orders
for each row execute function private.guard_active_account_mutations();

drop trigger if exists guard_active_account_delivery_requests on public.delivery_requests;
create trigger guard_active_account_delivery_requests
before insert on public.delivery_requests
for each row execute function private.guard_active_account_mutations();
