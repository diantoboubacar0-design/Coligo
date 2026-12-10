-- Phase 2 RPCs (additive). Secure, server-side stock/order/cart operations.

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

create or replace function public.cart_add_item(
  p_establishment_id uuid,
  p_product_id uuid,
  p_qty integer
) returns jsonb
language plpgsql security definer set search_path = ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_product public.products%rowtype;
  v_est public.establishments%rowtype;
  v_cart public.carts%rowtype;
  v_item public.cart_items%rowtype;
  v_qty int := greatest(1, coalesce(p_qty,1));
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  select * into v_est from public.establishments where id = p_establishment_id;
  if not found then raise exception 'establishment_not_found'; end if;
  if v_est.status <> 'approved' then raise exception 'establishment_not_available'; end if;
  select * into v_product from public.products where id = p_product_id;
  if not found then raise exception 'product_not_found'; end if;
  if v_product.establishment_id <> p_establishment_id then raise exception 'product_establishment_mismatch'; end if;
  if not v_product.is_active then raise exception 'product_not_available'; end if;
  if v_product.track_stock and v_product.stock_qty < v_qty then raise exception 'insufficient_stock'; end if;

  select * into v_cart from public.carts
    where user_id = v_uid and establishment_id = p_establishment_id and status='open'
    for update;
  if not found then
    insert into public.carts(user_id, establishment_id, status) values (v_uid, p_establishment_id, 'open')
    returning * into v_cart;
  end if;

  select * into v_item from public.cart_items where cart_id = v_cart.id and product_id = p_product_id for update;
  if found then
    v_qty := v_item.qty + v_qty;
    if v_product.track_stock and v_product.stock_qty < v_qty then raise exception 'insufficient_stock'; end if;
    update public.cart_items set qty = v_qty, unit_price_xof = v_product.price_xof, updated_at = now()
      where id = v_item.id returning * into v_item;
  else
    insert into public.cart_items(cart_id, product_id, qty, unit_price_xof)
    values (v_cart.id, p_product_id, v_qty, v_product.price_xof)
    returning * into v_item;
  end if;

  update public.carts set updated_at = now() where id = v_cart.id;
  return jsonb_build_object('cart_id', v_cart.id, 'item_id', v_item.id, 'qty', v_item.qty);
end;
$function$;

create or replace function public.cart_set_item_qty(p_cart_item_id uuid, p_qty integer)
returns jsonb
language plpgsql security definer set search_path = ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_item public.cart_items%rowtype;
  v_cart public.carts%rowtype;
  v_product public.products%rowtype;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  select * into v_item from public.cart_items where id = p_cart_item_id for update;
  if not found then raise exception 'cart_item_not_found'; end if;
  select * into v_cart from public.carts where id = v_item.cart_id for update;
  if v_cart.user_id <> v_uid then raise exception 'not_authorized'; end if;
  if v_cart.status <> 'open' then raise exception 'cart_not_open'; end if;
  if coalesce(p_qty,0) <= 0 then
    delete from public.cart_items where id = p_cart_item_id;
    update public.carts set updated_at=now() where id=v_cart.id;
    return jsonb_build_object('cart_id', v_cart.id, 'deleted', true);
  end if;
  select * into v_product from public.products where id = v_item.product_id;
  if v_product.track_stock and v_product.stock_qty < p_qty then raise exception 'insufficient_stock'; end if;
  update public.cart_items set qty = p_qty, unit_price_xof = v_product.price_xof, updated_at=now() where id=p_cart_item_id returning * into v_item;
  update public.carts set updated_at=now() where id=v_cart.id;
  return jsonb_build_object('cart_id', v_cart.id, 'item_id', v_item.id, 'qty', v_item.qty);
end;
$function$;

create or replace function public.cart_clear(p_cart_id uuid)
returns void
language plpgsql security definer set search_path = ''
as $function$
declare v_uid uuid := auth.uid(); v_cart public.carts%rowtype;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  select * into v_cart from public.carts where id=p_cart_id for update;
  if not found then raise exception 'cart_not_found'; end if;
  if v_cart.user_id <> v_uid and not private.is_admin() then raise exception 'not_authorized'; end if;
  delete from public.cart_items where cart_id = p_cart_id;
  update public.carts set updated_at=now() where id=p_cart_id;
end;
$function$;
