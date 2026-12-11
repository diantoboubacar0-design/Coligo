-- Apply the suspended-account guard to owner updates as well as inserts.
drop trigger if exists guard_active_account_orders on public.orders;
create trigger guard_active_account_orders
before insert or update on public.orders
for each row execute function private.guard_active_account_mutations();

drop trigger if exists guard_active_account_delivery_requests on public.delivery_requests;
create trigger guard_active_account_delivery_requests
before insert or update on public.delivery_requests
for each row execute function private.guard_active_account_mutations();
