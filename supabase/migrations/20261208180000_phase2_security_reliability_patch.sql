-- Phase 2 security/reliability patch (additive)
-- Fixes: cart item tampering, stock release on failed/cancelled, idempotent payment-order linkage

-- 1) Tighten cart_items: force writes through RPCs / safe constraints
drop policy if exists cart_items_insert on public.cart_items;
drop policy if exists cart_items_update on public.cart_items;
-- keep select/delete for owner (delete used by UI), but inserts/updates must go through RPC to enforce price/stock/establishment match
create policy cart_items_insert_via_rpc_only_block on public.cart_items for insert with check (false);
create policy cart_items_update_via_rpc_only_block on public.cart_items for update using (false);

-- carts: allow insert/select/delete own; updates by RPC/service only
drop policy if exists carts_update on public.carts;
create policy carts_update_block_client on public.carts for update using (private.is_admin()) with check (private.is_admin());

-- 2) Helper: release reserved stock for an order (idempotent)
create or replace function public.release_order_stock(p_order_id uuid, p_reason text default 'release')
returns void
language plpgsql security definer set search_path = ''
as $function$
declare
  v_item record;
  v_product public.products%rowtype;
  v_has_release boolean;
begin
  -- idempotency: if we already released for this order, skip
  select exists(
    select 1 from public.product_stock_movements m
    where m.ref_type='order' and m.ref_id=p_order_id::text and m.reason='order_stock_release'
  ) into v_has_release;
  if v_has_release then return; end if;

  for v_item in
    select oi.product_id, oi.qty, o.establishment_id
    from public.order_items oi join public.orders o on o.id=oi.order_id
    where oi.order_id = p_order_id
  loop
    if v_item.product_id is null then continue; end if;
    select * into v_product from public.products where id=v_item.product_id for update;
    if not found then continue; end if;
    if not v_product.track_stock then continue; end if;
    update public.products set stock_qty = stock_qty + v_item.qty, updated_at=now() where id=v_product.id;
    insert into public.product_stock_movements(product_id, establishment_id, delta, stock_before, stock_after, reason, ref_type, ref_id, actor_user_id, note)
    values (v_product.id, v_item.establishment_id, v_item.qty, v_product.stock_qty, v_product.stock_qty + v_item.qty, 'order_stock_release', 'order', p_order_id::text, auth.uid(), p_reason);
  end loop;
end;
$function$;

-- 3) Merchant cancel RPC: cancels allowed statuses and releases stock
create or replace function public.merchant_cancel_order(p_order_id uuid, p_reason text default null)
returns jsonb
language plpgsql security definer set search_path = ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_order public.orders%rowtype;
  v_est public.establishments%rowtype;
  v_reason text := nullif(btrim(coalesce(p_reason,'')),'');
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  select * into v_order from public.orders where id=p_order_id for update;
  if not found then raise exception 'order_not_found'; end if;
  select * into v_est from public.establishments where id=v_order.establishment_id;
  if not (v_est.owner_user_id = v_uid or private.is_admin()) then raise exception 'not_authorized'; end if;
  if v_order.status in ('delivered','cancelled') then
    return jsonb_build_object('order_id', v_order.id, 'status', v_order.status, 'changed', false);
  end if;
  if v_order.status not in ('pending_payment','payment_failed','paid','confirmed','preparing') then
    raise exception 'invalid_status_transition';
  end if;
  update public.orders set status='cancelled', updated_at=now() where id=v_order.id returning * into v_order;
  insert into public.order_status_history(order_id, from_status, to_status, actor_user_id, reason)
    values (v_order.id, null, 'cancelled', v_uid, coalesce(v_reason,'Annulation marchand/admin'));
  perform public.release_order_stock(v_order.id, 'cancelled');
  return jsonb_build_object('order_id', v_order.id, 'status', v_order.status, 'changed', true);
end;
$function$;

-- 4) Sync trigger: also release stock on payment_failed/cancelled and link payment_reference safely
create or replace function public.sync_marketplace_order_from_payment()
returns trigger
language plpgsql security definer set search_path = ''
as $function$
declare
  v_order public.orders%rowtype;
  v_new_status text;
begin
  if new.order_id is not null then
    select * into v_order from public.orders where id = new.order_id for update;
  else
    select * into v_order from public.orders where payment_reference = new.reference limit 1 for update;
  end if;
  if not found then return new; end if;

  -- never downgrade a paid/delivered/cancelled-final order incorrectly
  if new.status = 'paid' and v_order.status in ('pending_payment','payment_failed') then
    v_new_status := 'paid';
  elsif new.status in ('failed','cancelled','expired') and v_order.status in ('pending_payment') then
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
    if v_new_status = 'payment_failed' then
      perform public.release_order_stock(v_order.id, 'payment_failed');
    end if;
  end if;

  if v_order.payment_reference is null then
    update public.orders set payment_reference = new.reference, updated_at = now() where id = v_order.id;
  end if;
  return new;
end;
$function$;

-- 5) Make marketplace_create_order_from_cart set item unit_price from product (already) and be safe on duplicate? cart converted protects.
-- Also add RPC for buyer to cancel own pending order.
create or replace function public.buyer_cancel_order(p_order_id uuid, p_reason text default null)
returns jsonb
language plpgsql security definer set search_path = ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_order public.orders%rowtype;
  v_reason text := nullif(btrim(coalesce(p_reason,'')),'');
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  select * into v_order from public.orders where id=p_order_id for update;
  if not found then raise exception 'order_not_found'; end if;
  if v_order.user_id <> v_uid and not private.is_admin() then raise exception 'not_authorized'; end if;
  if v_order.status in ('cancelled','delivered') then return jsonb_build_object('order_id',v_order.id,'status',v_order.status,'changed',false); end if;
  if v_order.status not in ('pending_payment','payment_failed') then raise exception 'invalid_status_transition'; end if;
  update public.orders set status='cancelled', updated_at=now() where id=v_order.id returning * into v_order;
  insert into public.order_status_history(order_id, from_status, to_status, actor_user_id, reason)
    values (v_order.id, null, 'cancelled', v_uid, coalesce(v_reason,'Annulation client avant paiement confirmé'));
  perform public.release_order_stock(v_order.id, 'buyer_cancelled');
  return jsonb_build_object('order_id',v_order.id,'status',v_order.status,'changed',true);
end;
$function$;
