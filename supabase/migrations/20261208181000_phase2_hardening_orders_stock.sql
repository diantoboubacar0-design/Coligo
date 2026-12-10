-- Security hardening patch: block direct client updates on orders; guard product stock direct writes
drop policy if exists orders_update_owner_admin on public.orders;

create or replace function public.guard_product_stock_write()
returns trigger
language plpgsql security definer set search_path = ''
as $function$
begin
  if new.stock_qty is distinct from old.stock_qty then
    if current_setting('app.allow_stock_write', true) <> '1' then
      raise exception 'direct_stock_update_forbidden_use_rpc';
    end if;
  end if;
  return new;
end;
$function$;

drop trigger if exists trg_guard_product_stock_write on public.products;
create trigger trg_guard_product_stock_write
before update on public.products
for each row execute function public.guard_product_stock_write();

-- allow stock writes inside trusted RPCs
create or replace function public.merchant_adjust_stock(
  p_product_id uuid,
  p_delta integer,
  p_reason text,
  p_note text default null
) returns jsonb
language plpgsql security definer set search_path = ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_product public.products%rowtype;
  v_est public.establishments%rowtype;
  v_before int;
  v_after int;
  v_reason text := btrim(coalesce(p_reason,''));
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  if p_delta = 0 then raise exception 'delta_zero'; end if;
  if char_length(v_reason) < 2 then raise exception 'reason_required'; end if;
  perform set_config('app.allow_stock_write','1',true);
  select * into v_product from public.products where id = p_product_id for update;
  if not found then raise exception 'product_not_found'; end if;
  select * into v_est from public.establishments where id = v_product.establishment_id;
  if not found then raise exception 'establishment_not_found'; end if;
  if not (v_est.owner_user_id = v_uid or private.is_admin()) then raise exception 'not_authorized'; end if;
  if not v_product.track_stock then raise exception 'stock_not_tracked'; end if;
  v_before := v_product.stock_qty;
  v_after := v_before + p_delta;
  if v_after < 0 then raise exception 'insufficient_stock'; end if;
  update public.products set stock_qty = v_after, updated_at = now() where id = p_product_id;
  insert into public.product_stock_movements(product_id, establishment_id, delta, stock_before, stock_after, reason, ref_type, ref_id, actor_user_id, note)
  values (p_product_id, v_product.establishment_id, p_delta, v_before, v_after, v_reason, 'manual', null, v_uid, nullif(btrim(coalesce(p_note,'')),''));
  return jsonb_build_object('product_id', p_product_id, 'stock_before', v_before, 'stock_after', v_after);
end;
$function$;

create or replace function public.marketplace_create_order_from_cart(
  p_cart_id uuid,
  p_note text default null
) returns jsonb
language plpgsql security definer set search_path = ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_cart public.carts%rowtype;
  v_est public.establishments%rowtype;
  v_item record;
  v_order public.orders%rowtype;
  v_total int := 0;
  v_ref text;
  v_name text;
  v_price int;
  v_line int;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  perform set_config('app.allow_stock_write','1',true);
  select * into v_cart from public.carts where id = p_cart_id for update;
  if not found then raise exception 'cart_not_found'; end if;
  if v_cart.user_id <> v_uid then raise exception 'not_authorized'; end if;
  if v_cart.status <> 'open' then raise exception 'cart_not_open'; end if;

  select * into v_est from public.establishments where id = v_cart.establishment_id;
  if not found then raise exception 'establishment_not_found'; end if;
  if v_est.status <> 'approved' then raise exception 'establishment_not_available'; end if;

  if not exists (select 1 from public.cart_items ci where ci.cart_id = v_cart.id) then
    raise exception 'cart_empty';
  end if;

  v_ref := 'CG-ORD-' || to_char(now(),'YYYYMMDD') || '-' || upper(substr(replace(gen_random_uuid()::text,'-',''),1,8));

  insert into public.orders(reference, user_id, establishment_id, status, product_total_xof, delivery_fee_xof, delivery_fee_locked, currency, note)
  values (v_ref, v_uid, v_cart.establishment_id, 'pending_payment', 0, 0, false, 'XOF', nullif(btrim(coalesce(p_note,'')),''))
  returning * into v_order;

  for v_item in
    select ci.id as cart_item_id, ci.product_id, ci.qty, p.name, p.price_xof, p.is_active, p.track_stock, p.stock_qty, p.establishment_id
    from public.cart_items ci
    join public.products p on p.id = ci.product_id
    where ci.cart_id = v_cart.id
    order by ci.created_at
    for update of p
  loop
    if v_item.establishment_id <> v_cart.establishment_id then raise exception 'product_establishment_mismatch'; end if;
    if not v_item.is_active then raise exception 'product_not_available'; end if;
    if v_item.qty <= 0 then raise exception 'invalid_qty'; end if;
    if v_item.track_stock and v_item.stock_qty < v_item.qty then raise exception 'insufficient_stock'; end if;

    v_name := v_item.name;
    v_price := v_item.price_xof;
    v_line := v_price * v_item.qty;
    v_total := v_total + v_line;

    insert into public.order_items(order_id, product_id, name_snapshot, unit_price_xof, qty, line_total_xof)
    values (v_order.id, v_item.product_id, v_name, v_price, v_item.qty, v_line);

    if v_item.track_stock then
      update public.products
        set stock_qty = stock_qty - v_item.qty, updated_at = now()
        where id = v_item.product_id and stock_qty >= v_item.qty;
      if not found then raise exception 'insufficient_stock'; end if;
      insert into public.product_stock_movements(product_id, establishment_id, delta, stock_before, stock_after, reason, ref_type, ref_id, actor_user_id, note)
      values (v_item.product_id, v_cart.establishment_id, -v_item.qty, v_item.stock_qty, v_item.stock_qty - v_item.qty, 'order_checkout_reserve', 'order', v_order.id::text, v_uid, null);
    end if;
  end loop;

  if v_total <= 0 then raise exception 'invalid_order_total'; end if;

  update public.orders set product_total_xof = v_total, updated_at = now() where id = v_order.id returning * into v_order;
  update public.carts set status='converted', converted_at=now(), updated_at=now() where id=v_cart.id;

  insert into public.order_status_history(order_id, from_status, to_status, actor_user_id, reason)
  values (v_order.id, null, 'pending_payment', v_uid, 'Commande créée depuis panier (stock réservé serveur)');

  return jsonb_build_object(
    'order_id', v_order.id,
    'reference', v_order.reference,
    'status', v_order.status,
    'establishment_id', v_order.establishment_id,
    'product_total_xof', v_order.product_total_xof,
    'delivery_fee_xof', v_order.delivery_fee_xof,
    'currency', v_order.currency
  );
end;
$function$;

create or replace function public.release_order_stock(p_order_id uuid, p_reason text default 'release')
returns void
language plpgsql security definer set search_path = ''
as $function$
declare
  v_item record;
  v_product public.products%rowtype;
  v_has_release boolean;
begin
  select exists(
    select 1 from public.product_stock_movements m
    where m.ref_type='order' and m.ref_id=p_order_id::text and m.reason='order_stock_release'
  ) into v_has_release;
  if v_has_release then return; end if;
  perform set_config('app.allow_stock_write','1',true);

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
