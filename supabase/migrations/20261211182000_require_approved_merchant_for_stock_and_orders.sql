-- Require an approved, unsuspended merchant role for stock and order operations.
-- Admin operations remain available; owners can still cancel existing orders while an establishment is suspended.
create or replace function public.merchant_adjust_stock(p_product_id uuid,p_delta integer,p_reason text,p_note text default null)
returns jsonb language plpgsql security definer set search_path = '' as $function$
declare
  v_uid uuid := auth.uid();
  v_product public.products%rowtype;
  v_est public.establishments%rowtype;
  v_before int;
  v_after int;
  v_reason text := pg_catalog.btrim(coalesce(p_reason,''));
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  if p_delta = 0 then raise exception 'delta_zero'; end if;
  if pg_catalog.char_length(v_reason) < 2 then raise exception 'reason_required'; end if;
  select * into v_product from public.products where id=p_product_id for update;
  if not found then raise exception 'product_not_found'; end if;
  select * into v_est from public.establishments where id=v_product.establishment_id;
  if not found then raise exception 'establishment_not_found'; end if;
  if not private.is_admin() then
    if not private.has_role(v_uid,'commerce'::public.app_role) then raise exception 'approved_merchant_role_required'; end if;
    if v_est.owner_user_id <> v_uid then raise exception 'not_authorized'; end if;
    if v_est.status <> 'approved' then raise exception 'establishment_not_available'; end if;
  end if;
  if not v_product.track_stock then raise exception 'stock_not_tracked'; end if;
  perform pg_catalog.set_config('app.allow_stock_write','1',true);
  v_before := v_product.stock_qty;
  v_after := v_before + p_delta;
  if v_after < 0 then raise exception 'insufficient_stock'; end if;
  update public.products set stock_qty=v_after,updated_at=pg_catalog.now() where id=p_product_id;
  insert into public.product_stock_movements(product_id,establishment_id,delta,stock_before,stock_after,reason,ref_type,ref_id,actor_user_id,note)
  values(p_product_id,v_product.establishment_id,p_delta,v_before,v_after,v_reason,'manual',null,v_uid,nullif(pg_catalog.btrim(coalesce(p_note,'')),''));
  return pg_catalog.jsonb_build_object('product_id',p_product_id,'stock_before',v_before,'stock_after',v_after);
end;$function$;

create or replace function public.merchant_cancel_order(p_order_id uuid,p_reason text default null)
returns jsonb language plpgsql security definer set search_path = '' as $function$
declare
  v_uid uuid := auth.uid();
  v_order public.orders%rowtype;
  v_est public.establishments%rowtype;
  v_reason text := nullif(pg_catalog.btrim(coalesce(p_reason,'')),'');
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  select * into v_order from public.orders where id=p_order_id for update;
  if not found then raise exception 'order_not_found'; end if;
  select * into v_est from public.establishments where id=v_order.establishment_id;
  if not found then raise exception 'establishment_not_found'; end if;
  if not private.is_admin() then
    if not private.has_role(v_uid,'commerce'::public.app_role) then raise exception 'approved_merchant_role_required'; end if;
    if v_est.owner_user_id <> v_uid then raise exception 'not_authorized'; end if;
  end if;
  if v_order.status in ('delivered','cancelled') then return pg_catalog.jsonb_build_object('order_id',v_order.id,'status',v_order.status,'changed',false); end if;
  if v_order.status not in ('pending_payment','payment_failed','paid','confirmed','preparing') then raise exception 'invalid_status_transition'; end if;
  update public.orders set status='cancelled',updated_at=pg_catalog.now() where id=v_order.id returning * into v_order;
  insert into public.order_status_history(order_id,from_status,to_status,actor_user_id,reason)
  values(v_order.id,null,'cancelled',v_uid,coalesce(v_reason,'Annulation marchand/admin'));
  perform public.release_order_stock(v_order.id,'cancelled');
  return pg_catalog.jsonb_build_object('order_id',v_order.id,'status',v_order.status,'changed',true);
end;$function$;

create or replace function public.merchant_set_order_status(p_order_id uuid,p_status text,p_reason text default null)
returns jsonb language plpgsql security definer set search_path = '' as $function$
declare
  v_uid uuid := auth.uid();
  v_order public.orders%rowtype;
  v_est public.establishments%rowtype;
  v_reason text := nullif(pg_catalog.btrim(coalesce(p_reason,'')),'');
  v_allowed boolean := false;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  if p_status='cancelled' then return public.merchant_cancel_order(p_order_id,p_reason); end if;
  if p_status not in ('confirmed','preparing','ready','delivering','delivered') then raise exception 'invalid_status'; end if;
  select * into v_order from public.orders where id=p_order_id for update;
  if not found then raise exception 'order_not_found'; end if;
  select * into v_est from public.establishments where id=v_order.establishment_id;
  if not found then raise exception 'establishment_not_found'; end if;
  if not private.is_admin() then
    if not private.has_role(v_uid,'commerce'::public.app_role) then raise exception 'approved_merchant_role_required'; end if;
    if v_est.owner_user_id <> v_uid then raise exception 'not_authorized'; end if;
    if v_est.status <> 'approved' then raise exception 'establishment_not_available'; end if;
  end if;
  if v_order.status=p_status then return pg_catalog.jsonb_build_object('order_id',v_order.id,'status',v_order.status,'changed',false); end if;
  if v_order.status='paid' and p_status='confirmed' then v_allowed:=true;
  elsif v_order.status='confirmed' and p_status='preparing' then v_allowed:=true;
  elsif v_order.status='preparing' and p_status='ready' then v_allowed:=true;
  elsif v_order.status='ready' and p_status='delivering' then v_allowed:=true;
  elsif v_order.status='delivering' and p_status='delivered' then v_allowed:=true;
  end if;
  if not v_allowed then raise exception 'invalid_status_transition'; end if;
  update public.orders set status=p_status,updated_at=pg_catalog.now() where id=v_order.id returning * into v_order;
  insert into public.order_status_history(order_id,from_status,to_status,actor_user_id,reason)
  values(v_order.id,null,p_status,v_uid,v_reason);
  return pg_catalog.jsonb_build_object('order_id',v_order.id,'status',v_order.status,'changed',true);
end;$function$;
