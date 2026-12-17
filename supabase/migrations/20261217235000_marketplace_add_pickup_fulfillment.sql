alter table public.orders
  add column if not exists fulfillment_method text not null default 'delivery';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname='orders_fulfillment_method_check'
      and conrelid='public.orders'::regclass
  ) then
    alter table public.orders
      add constraint orders_fulfillment_method_check
      check (fulfillment_method in ('delivery','pickup'));
  end if;
end $$;

create or replace function public.marketplace_set_order_pickup(p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_order public.orders%rowtype;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  select * into v_order from public.orders where id = p_order_id for update;
  if not found then raise exception 'order_not_found'; end if;
  if v_order.user_id <> v_uid and not private.is_admin() then raise exception 'not_authorized'; end if;
  if v_order.status not in ('pending_payment','payment_failed') then raise exception 'order_not_payable'; end if;
  if exists (select 1 from public.delivery_requests where order_id=p_order_id and status not in ('cancelled','expired')) then
    raise exception 'delivery_request_already_exists';
  end if;
  update public.orders
    set fulfillment_method='pickup',delivery_fee_xof=0,delivery_fee_locked=true,updated_at=now()
    where id=p_order_id returning * into v_order;
  return jsonb_build_object('order_id',v_order.id,'reference',v_order.reference,
    'fulfillment_method',v_order.fulfillment_method,'delivery_fee_xof',v_order.delivery_fee_xof,
    'delivery_fee_locked',v_order.delivery_fee_locked);
end;
$function$;

revoke all on function public.marketplace_set_order_pickup(uuid) from public, anon;
grant execute on function public.marketplace_set_order_pickup(uuid) to authenticated;
