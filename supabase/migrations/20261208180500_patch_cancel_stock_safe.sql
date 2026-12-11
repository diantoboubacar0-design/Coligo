-- Patch: prevent stock leak on cancel via merchant_set_order_status; make it safe
create or replace function public.merchant_set_order_status(
  p_order_id uuid,
  p_status text,
  p_reason text default null
) returns jsonb
language plpgsql security definer set search_path = ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_order public.orders%rowtype;
  v_est public.establishments%rowtype;
  v_reason text := nullif(btrim(coalesce(p_reason,'')),'');
  v_allowed boolean := false;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  if p_status = 'cancelled' then
    -- delegate to cancel RPC which releases stock
    return public.merchant_cancel_order(p_order_id, p_reason);
  end if;
  if p_status not in ('confirmed','preparing','ready','delivering','delivered') then
    raise exception 'invalid_status';
  end if;
  select * into v_order from public.orders where id=p_order_id for update;
  if not found then raise exception 'order_not_found'; end if;
  select * into v_est from public.establishments where id=v_order.establishment_id;
  if not (v_est.owner_user_id = v_uid or private.is_admin()) then raise exception 'not_authorized'; end if;
  if v_order.status = p_status then return jsonb_build_object('order_id', v_order.id, 'status', v_order.status, 'changed', false); end if;

  if v_order.status = 'paid' and p_status = 'confirmed' then v_allowed := true;
  elsif v_order.status = 'confirmed' and p_status = 'preparing' then v_allowed := true;
  elsif v_order.status = 'preparing' and p_status = 'ready' then v_allowed := true;
  elsif v_order.status = 'ready' and p_status = 'delivering' then v_allowed := true;
  elsif v_order.status = 'delivering' and p_status = 'delivered' then v_allowed := true;
  end if;
  if not v_allowed then raise exception 'invalid_status_transition'; end if;

  update public.orders set status=p_status, updated_at=now() where id=v_order.id returning * into v_order;
  insert into public.order_status_history(order_id, from_status, to_status, actor_user_id, reason)
  values (v_order.id, null, p_status, v_uid, v_reason);
  return jsonb_build_object('order_id', v_order.id, 'status', v_order.status, 'changed', true);
end;
$function$;
