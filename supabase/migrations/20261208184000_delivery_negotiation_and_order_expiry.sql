-- Delivery negotiation (client <-> driver) + pending-payment order expiry.
-- Additive, sandbox-safe. No remote schedule.

create table if not exists public.delivery_requests (
  id uuid primary key default gen_random_uuid(),
  order_id uuid references public.orders(id) on delete set null,
  client_user_id uuid not null references auth.users(id) on delete cascade,
  assigned_driver_user_id uuid references auth.users(id) on delete set null,
  pickup_address text,
  dropoff_address text,
  status text not null default 'proposed' check (status in ('proposed','countered','accepted','locked','cancelled','expired')),
  proposed_fee_xof integer not null check (proposed_fee_xof >= 0),
  current_offer_xof integer not null check (current_offer_xof >= 0),
  current_offer_by text not null check (current_offer_by in ('client','driver','system')),
  photo_requested boolean not null default false,
  accepted_fee_xof integer check (accepted_fee_xof is null or accepted_fee_xof >= 0),
  fee_locked boolean not null default false,
  locked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  cancelled_at timestamptz,
  cancel_reason text
);
create index if not exists delivery_requests_client_idx on public.delivery_requests(client_user_id, created_at desc);
create index if not exists delivery_requests_driver_idx on public.delivery_requests(assigned_driver_user_id, created_at desc);
create index if not exists delivery_requests_status_idx on public.delivery_requests(status, created_at desc);
create unique index if not exists delivery_requests_open_order_uidx on public.delivery_requests(order_id) where order_id is not null and status in ('proposed','countered','accepted');

create table if not exists public.delivery_request_offers (
  id bigint generated always as identity primary key,
  request_id uuid not null references public.delivery_requests(id) on delete cascade,
  actor_user_id uuid not null references auth.users(id) on delete cascade,
  actor_role text not null check (actor_role in ('client','driver')),
  kind text not null check (kind in ('propose','counter','accept','cancel')),
  amount_xof integer check (amount_xof is null or amount_xof >= 0),
  note text,
  created_at timestamptz not null default now()
);
create index if not exists delivery_request_offers_req_idx on public.delivery_request_offers(request_id, created_at desc);

alter table public.delivery_requests enable row level security;
alter table public.delivery_request_offers enable row level security;

drop policy if exists delivery_requests_select on public.delivery_requests;
create policy delivery_requests_select on public.delivery_requests for select using (
  client_user_id = auth.uid() or assigned_driver_user_id = auth.uid() or private.is_admin()
);
drop policy if exists delivery_request_offers_select on public.delivery_request_offers;
create policy delivery_request_offers_select on public.delivery_request_offers for select using (
  exists (select 1 from public.delivery_requests r where r.id = delivery_request_offers.request_id and (r.client_user_id = auth.uid() or r.assigned_driver_user_id = auth.uid() or private.is_admin()))
);
-- No direct client writes; RPC/service-role only.

create or replace function public.delivery_create_request(
  p_order_id uuid default null,
  p_proposed_fee_xof integer default 0,
  p_pickup_address text default null,
  p_dropoff_address text default null,
  p_assigned_driver_user_id uuid default null,
  p_photo_requested boolean default false
) returns jsonb
language plpgsql security definer set search_path = ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_order public.orders%rowtype;
  v_req public.delivery_requests%rowtype;
  v_fee int := greatest(0, coalesce(p_proposed_fee_xof,0));
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  if p_order_id is not null then
    select * into v_order from public.orders where id = p_order_id for update;
    if not found then raise exception 'order_not_found'; end if;
    if v_order.user_id <> v_uid and not private.is_admin() then raise exception 'not_authorized'; end if;
    if v_order.delivery_fee_locked then raise exception 'delivery_fee_locked'; end if;
  end if;
  if p_assigned_driver_user_id is not null and p_assigned_driver_user_id = v_uid then
    raise exception 'invalid_driver';
  end if;

  insert into public.delivery_requests(order_id, client_user_id, assigned_driver_user_id, pickup_address, dropoff_address, status, proposed_fee_xof, current_offer_xof, current_offer_by, photo_requested)
  values (p_order_id, v_uid, p_assigned_driver_user_id, nullif(btrim(coalesce(p_pickup_address,'')),''), nullif(btrim(coalesce(p_dropoff_address,'')),''), 'proposed', v_fee, v_fee, 'client', coalesce(p_photo_requested,false))
  returning * into v_req;

  insert into public.delivery_request_offers(request_id, actor_user_id, actor_role, kind, amount_xof, note)
  values (v_req.id, v_uid, 'client', 'propose', v_fee, null);

  -- keep order in sync (not locked) for convenience
  if v_order.id is not null then
    update public.orders set delivery_fee_xof = v_fee, delivery_fee_locked = false, updated_at = now() where id = v_order.id and delivery_fee_locked = false;
  end if;

  return jsonb_build_object('request_id', v_req.id, 'status', v_req.status, 'current_offer_xof', v_req.current_offer_xof, 'fee_locked', v_req.fee_locked);
end;
$function$;

create or replace function public.delivery_driver_counter_offer(
  p_request_id uuid,
  p_amount_xof integer,
  p_note text default null
) returns jsonb
language plpgsql security definer set search_path = ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_req public.delivery_requests%rowtype;
  v_fee int := greatest(0, coalesce(p_amount_xof,0));
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  select * into v_req from public.delivery_requests where id = p_request_id for update;
  if not found then raise exception 'request_not_found'; end if;
  if v_req.fee_locked or v_req.status in ('locked','cancelled','expired') then raise exception 'request_not_editable'; end if;
  if v_req.assigned_driver_user_id is distinct from v_uid and not private.is_admin() then raise exception 'not_authorized'; end if;
  if v_req.assigned_driver_user_id is null then
    -- first driver to counter can claim unassigned request only if they are approved driver
    if not exists (select 1 from public.driver_profiles dp where dp.user_id = v_uid and dp.status='approved') and not private.is_admin() then
      raise exception 'driver_not_approved';
    end if;
    update public.delivery_requests set assigned_driver_user_id = v_uid where id = v_req.id;
    v_req.assigned_driver_user_id := v_uid;
  end if;

  update public.delivery_requests
    set current_offer_xof = v_fee, current_offer_by='driver', status='countered', updated_at=now()
    where id = v_req.id returning * into v_req;

  insert into public.delivery_request_offers(request_id, actor_user_id, actor_role, kind, amount_xof, note)
  values (v_req.id, v_uid, 'driver', 'counter', v_fee, nullif(btrim(coalesce(p_note,'')),''));

  return jsonb_build_object('request_id', v_req.id, 'status', v_req.status, 'current_offer_xof', v_req.current_offer_xof, 'assigned_driver_user_id', v_req.assigned_driver_user_id);
end;
$function$;

create or replace function public.delivery_client_counter_offer(
  p_request_id uuid,
  p_amount_xof integer,
  p_note text default null
) returns jsonb
language plpgsql security definer set search_path = ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_req public.delivery_requests%rowtype;
  v_fee int := greatest(0, coalesce(p_amount_xof,0));
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  select * into v_req from public.delivery_requests where id = p_request_id for update;
  if not found then raise exception 'request_not_found'; end if;
  if v_req.client_user_id <> v_uid and not private.is_admin() then raise exception 'not_authorized'; end if;
  if v_req.fee_locked or v_req.status in ('locked','cancelled','expired') then raise exception 'request_not_editable'; end if;
  update public.delivery_requests
    set current_offer_xof = v_fee, current_offer_by='client', status='countered', updated_at=now()
    where id = v_req.id returning * into v_req;
  insert into public.delivery_request_offers(request_id, actor_user_id, actor_role, kind, amount_xof, note)
  values (v_req.id, v_uid, 'client', 'counter', v_fee, nullif(btrim(coalesce(p_note,'')),''));
  return jsonb_build_object('request_id', v_req.id, 'status', v_req.status, 'current_offer_xof', v_req.current_offer_xof);
end;
$function$;

create or replace function public.delivery_accept_offer(
  p_request_id uuid
) returns jsonb
language plpgsql security definer set search_path = ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_req public.delivery_requests%rowtype;
  v_actor text;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  select * into v_req from public.delivery_requests where id = p_request_id for update;
  if not found then raise exception 'request_not_found'; end if;
  if v_req.fee_locked or v_req.status in ('locked','cancelled','expired') then raise exception 'request_not_editable'; end if;
  if v_req.client_user_id = v_uid then v_actor := 'client';
  elsif v_req.assigned_driver_user_id = v_uid then v_actor := 'driver';
  elsif private.is_admin() then v_actor := 'client';
  else raise exception 'not_authorized';
  end if;
  if v_req.assigned_driver_user_id is null then raise exception 'driver_required_before_accept'; end if;
  -- must accept the other party's current offer (or own if explicitly same) to form mutual agreement
  if v_req.current_offer_by = v_actor then raise exception 'cannot_accept_own_offer'; end if;

  update public.delivery_requests
    set status='locked', accepted_fee_xof = v_req.current_offer_xof, fee_locked=true, locked_at=now(), updated_at=now()
    where id = v_req.id returning * into v_req;

  insert into public.delivery_request_offers(request_id, actor_user_id, actor_role, kind, amount_xof, note)
  values (v_req.id, v_uid, case when v_actor='driver' then 'driver' else 'client' end, 'accept', v_req.accepted_fee_xof, 'Accord mutuel - montant verrouillé');

  if v_req.order_id is not null then
    update public.orders
      set delivery_fee_xof = v_req.accepted_fee_xof,
          delivery_fee_locked = true,
          updated_at = now()
      where id = v_req.order_id
        and status in ('pending_payment','payment_failed');
  end if;

  return jsonb_build_object('request_id', v_req.id, 'status', v_req.status, 'accepted_fee_xof', v_req.accepted_fee_xof, 'fee_locked', true, 'order_id', v_req.order_id);
end;
$function$;

-- Expire stale pending orders (no remote schedule). Safe + idempotent.
create or replace function public.expire_stale_pending_orders(p_older_than_minutes integer default 30)
returns jsonb
language plpgsql security definer set search_path = ''
as $function$
declare
  v_order public.orders%rowtype;
  v_count int := 0;
  v_minutes int := greatest(5, coalesce(p_older_than_minutes,30));
begin
  -- This RPC is callable only by an authenticated admin.
  -- A null auth.uid() also describes anonymous callers, not just service-role jobs.
  if v_order.id is not null then
    null;
  end if;
  if auth.uid() is null or not private.is_admin() then
    raise exception 'not_authorized';
  end if;

  for v_order in
    select * from public.orders
    where status = 'pending_payment'
      and created_at < now() - make_interval(mins => v_minutes)
    for update
  loop
    update public.orders set status='payment_failed', updated_at=now() where id=v_order.id and status='pending_payment';
    insert into public.order_status_history(order_id, from_status, to_status, actor_user_id, reason)
    values (v_order.id, 'pending_payment', 'payment_failed', auth.uid(), 'Expiration automatique: paiement non confirmé');
    perform public.release_order_stock(v_order.id, 'expired_pending_payment');
    v_count := v_count + 1;
  end loop;

  return jsonb_build_object('expired_count', v_count, 'older_than_minutes', v_minutes);
end;
$function$;

-- Delivery RPCs are never callable by PUBLIC or anonymous users.
revoke all on function public.delivery_create_request(uuid,integer,text,text,uuid,boolean) from public, anon;
revoke all on function public.delivery_driver_counter_offer(uuid,integer,text) from public, anon;
revoke all on function public.delivery_client_counter_offer(uuid,integer,text) from public, anon;
revoke all on function public.delivery_accept_offer(uuid) from public, anon;
revoke all on function public.expire_stale_pending_orders(integer) from public, anon;
grant execute on function public.delivery_create_request(uuid,integer,text,text,uuid,boolean) to authenticated;
grant execute on function public.delivery_driver_counter_offer(uuid,integer,text) to authenticated;
grant execute on function public.delivery_client_counter_offer(uuid,integer,text) to authenticated;
grant execute on function public.delivery_accept_offer(uuid) to authenticated;
grant execute on function public.expire_stale_pending_orders(integer) to authenticated;
