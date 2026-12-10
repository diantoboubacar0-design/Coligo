-- Sync verified SasPay payment status to marketplace orders (additive, no edge redeploy needed)
create or replace function public.sync_marketplace_order_from_payment()
returns trigger
language plpgsql security definer set search_path = ''
as $function$
declare
  v_order public.orders%rowtype;
  v_new_status text;
begin
  if new.order_id is null then
    -- try link by payment_reference
    select * into v_order from public.orders where payment_reference = new.reference limit 1 for update;
  else
    select * into v_order from public.orders where id = new.order_id for update;
  end if;
  if not found then return new; end if;

  if new.status = 'paid' and v_order.status in ('pending_payment','payment_failed') then
    v_new_status := 'paid';
  elsif new.status in ('failed','cancelled','expired') and v_order.status = 'pending_payment' then
    v_new_status := 'payment_failed';
  else
    v_new_status := null;
  end if;

  if v_new_status is not null then
    update public.orders
      set status = v_new_status,
          paid_at = case when v_new_status='paid' then coalesce(v_order.paid_at, now()) else v_order.paid_at end,
          payment_reference = coalesce(v_order.payment_reference, new.reference),
          updated_at = now()
      where id = v_order.id;
    insert into public.order_status_history(order_id, from_status, to_status, actor_user_id, reason)
    values (v_order.id, v_order.status, v_new_status, null,
      case when v_new_status='paid' then 'Paiement confirmé serveur SasPay (verify/webhook)'
           else 'Paiement non confirmé/échoué (SasPay)' end);
  end if;

  -- backfill link
  if v_order.payment_reference is null then
    update public.orders set payment_reference = new.reference, updated_at = now() where id = v_order.id;
  end if;
  if new.order_id is null and v_order.id is not null then
    -- cannot update NEW in AFTER trigger; skip
    null;
  end if;
  return new;
end;
$function$;

drop trigger if exists trg_sync_marketplace_order_from_payment on public.coligo_payment_orders;
create trigger trg_sync_marketplace_order_from_payment
after insert or update of status, order_id on public.coligo_payment_orders
for each row execute function public.sync_marketplace_order_from_payment();
