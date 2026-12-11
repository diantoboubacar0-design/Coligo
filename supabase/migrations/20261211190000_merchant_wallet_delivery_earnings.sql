-- Merchant earnings are credited only after a marketplace order is delivered.
-- Merchant receives product value less its SasPay fee share.
-- Driver receives delivery fee less the commission snapshot recorded at payment time.
-- No backfill: existing wallet balances and payment/order records remain untouched.

create table public.merchant_wallet_transactions (
  id uuid primary key default gen_random_uuid(),
  wallet_id uuid not null references public.merchant_wallets(id) on delete restrict,
  owner_user_id uuid not null references auth.users(id) on delete restrict,
  establishment_id uuid not null references public.establishments(id) on delete restrict,
  merchant_space text not null check (merchant_space in ('boutique','restaurant')),
  order_id uuid not null references public.orders(id) on delete restrict,
  payment_order_id uuid not null references public.coligo_payment_orders(id) on delete restrict,
  transaction_type text not null default 'earning' check (transaction_type = 'earning'),
  product_gross_xof integer not null check (product_gross_xof >= 0),
  saspay_fee_merchant_xof integer not null check (saspay_fee_merchant_xof >= 0),
  amount_xof integer not null check (amount_xof >= 0),
  available_after_xof integer not null check (available_after_xof >= 0),
  reserved_after_xof integer not null check (reserved_after_xof >= 0),
  currency text not null default 'XOF' check (currency = 'XOF'),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint merchant_wallet_transactions_order_key unique (order_id),
  constraint merchant_wallet_transactions_payment_key unique (payment_order_id)
);

alter table public.merchant_wallet_transactions enable row level security;
revoke all on public.merchant_wallet_transactions from public, anon;
grant select on public.merchant_wallet_transactions to authenticated;
create index merchant_wallet_transactions_owner_space_created_idx
  on public.merchant_wallet_transactions(owner_user_id, merchant_space, created_at desc);

create policy merchant_wallet_transactions_select_owner_or_admin
  on public.merchant_wallet_transactions
  for select to authenticated
  using (owner_user_id = (select auth.uid()) or private.is_admin());

-- At most one verified paid SasPay payment can settle a marketplace order.
create unique index if not exists coligo_payment_orders_one_paid_per_order_idx
  on public.coligo_payment_orders(order_id)
  where order_id is not null and status = 'paid';

create or replace function public.merchant_wallet_credit_delivered_order()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_est public.establishments%rowtype;
  v_payment public.coligo_payment_orders%rowtype;
  v_wallet_id uuid;
  v_available integer;
  v_reserved integer;
  v_merchant_net integer;
  v_expected_commission integer;
begin
  if new.status is distinct from 'delivered' or old.status = 'delivered' then
    return new;
  end if;

  select * into v_est
  from public.establishments
  where id = new.establishment_id;
  if not found or v_est.kind not in ('boutique','restaurant') then
    raise exception using errcode = '23514', message = 'merchant_establishment_not_found';
  end if;

  select * into v_payment
  from public.coligo_payment_orders
  where order_id = new.id
    and status = 'paid'
    and paid_at is not null
    and currency = 'XOF'
  order by paid_at desc, created_at desc
  limit 1
  for update;
  if not found then
    raise exception using errcode = '23514', message = 'verified_paid_payment_required';
  end if;

  if v_payment.merchant_space <> v_est.kind
     or v_payment.product_amount_xof <> new.product_total_xof
     or v_payment.delivery_fee_xof <> new.delivery_fee_xof
     or v_payment.order_gross_xof <> (new.product_total_xof + new.delivery_fee_xof)
     or v_payment.amount_paid_xof is distinct from v_payment.amount_xof
     or v_payment.client_total_xof is distinct from v_payment.amount_xof
     or v_payment.saspay_fee_total_xof <> (v_payment.saspay_fee_client_xof + v_payment.saspay_fee_merchant_xof)
     or v_payment.coligo_commission_base <> 'delivery_fee_only'
     or v_payment.coligo_commission_percent < 0
     or v_payment.coligo_commission_percent > 100 then
    raise exception using errcode = '23514', message = 'verified_payment_financial_snapshot_mismatch';
  end if;

  v_expected_commission := pg_catalog.round(
    new.delivery_fee_xof * v_payment.coligo_commission_percent / 100.0
  )::integer;
  if v_payment.coligo_commission_amount_xof <> v_expected_commission then
    raise exception using errcode = '23514', message = 'verified_payment_commission_mismatch';
  end if;

  v_merchant_net := greatest(0, new.product_total_xof - v_payment.saspay_fee_merchant_xof);
  if v_payment.merchant_net_xof <> v_merchant_net then
    raise exception using errcode = '23514', message = 'verified_payment_merchant_net_mismatch';
  end if;

  if exists (
    select 1 from public.merchant_wallet_transactions
    where order_id = new.id or payment_order_id = v_payment.id
  ) then
    return new;
  end if;

  insert into public.merchant_wallets(owner_user_id, merchant_space, available_xof, reserved_xof)
  values (v_est.owner_user_id, v_est.kind, 0, 0)
  on conflict (owner_user_id, merchant_space)
  do update set updated_at = pg_catalog.now()
  returning id, available_xof, reserved_xof
  into v_wallet_id, v_available, v_reserved;

  v_available := v_available + v_merchant_net;
  update public.merchant_wallets
  set available_xof = v_available, updated_at = pg_catalog.now()
  where id = v_wallet_id;

  insert into public.merchant_wallet_transactions(
    wallet_id, owner_user_id, establishment_id, merchant_space, order_id, payment_order_id,
    transaction_type, product_gross_xof, saspay_fee_merchant_xof, amount_xof,
    available_after_xof, reserved_after_xof, currency, metadata
  ) values (
    v_wallet_id, v_est.owner_user_id, v_est.id, v_est.kind, new.id, v_payment.id,
    'earning', new.product_total_xof, v_payment.saspay_fee_merchant_xof, v_merchant_net,
    v_available, v_reserved, 'XOF',
    pg_catalog.jsonb_build_object(
      'order_reference', new.reference,
      'payment_reference', v_payment.reference,
      'delivery_fee_xof', new.delivery_fee_xof,
      'coligo_commission_percent', v_payment.coligo_commission_percent,
      'coligo_commission_amount_xof', v_payment.coligo_commission_amount_xof,
      'merchant_space', v_est.kind,
      'payment_verified', true
    )
  );

  return new;
end;
$function$;

revoke all on function public.merchant_wallet_credit_delivered_order() from public, anon, authenticated;
drop trigger if exists merchant_wallet_credit_after_order_delivered on public.orders;
create trigger merchant_wallet_credit_after_order_delivered
  after update of status on public.orders
  for each row
  when (new.status = 'delivered' and old.status is distinct from 'delivered')
  execute function public.merchant_wallet_credit_delivered_order();

-- Driver earnings must use the commission snapshot from the verified payment,
-- not a finance configuration that may have changed after checkout.
create or replace function public.driver_wallet_credit_completed_mission()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_req public.delivery_requests%rowtype;
  v_payment public.coligo_payment_orders%rowtype;
  v_fee integer;
  v_percent numeric(5,2);
  v_commission integer;
  v_net integer;
  v_wallet_id uuid;
  v_balance bigint;
begin
  if new.status <> 'completed' or old.status = 'completed' then return new; end if;

  select * into v_req
  from public.delivery_requests
  where id = new.request_id
  for share;
  if not found
     or v_req.assigned_driver_user_id <> new.driver_user_id
     or not v_req.fee_locked
     or v_req.accepted_fee_xof is null
     or v_req.accepted_fee_xof <= 0
     or v_req.order_id is null then
    return new;
  end if;

  select * into v_payment
  from public.coligo_payment_orders
  where order_id = v_req.order_id
    and status = 'paid'
    and paid_at is not null
    and currency = 'XOF'
    and delivery_fee_xof = v_req.accepted_fee_xof
  order by paid_at desc, created_at desc
  limit 1
  for share;
  if not found then return new; end if;

  if v_payment.coligo_commission_base <> 'delivery_fee_only'
     or v_payment.coligo_commission_percent < 0
     or v_payment.coligo_commission_percent > 100 then
    raise exception 'invalid_paid_commission_snapshot';
  end if;

  v_fee := v_req.accepted_fee_xof;
  v_percent := v_payment.coligo_commission_percent;
  v_commission := pg_catalog.round(v_fee * v_percent / 100.0)::integer;
  if v_payment.coligo_commission_amount_xof <> v_commission then
    raise exception 'paid_commission_snapshot_mismatch';
  end if;
  v_net := v_fee - v_commission;

  insert into public.driver_wallets(owner_user_id)
  values(new.driver_user_id)
  on conflict(owner_user_id)
  do update set updated_at = pg_catalog.now()
  returning id into v_wallet_id;

  if exists (
    select 1 from public.driver_wallet_transactions
    where mission_id = new.id and transaction_type = 'earning'
  ) then
    return new;
  end if;

  update public.driver_wallets
  set available_xof = available_xof + v_net, updated_at = pg_catalog.now()
  where id = v_wallet_id
  returning available_xof into v_balance;

  insert into public.driver_wallet_transactions(
    wallet_id, driver_user_id, mission_id, transaction_type,
    gross_delivery_fee_xof, commission_percent, commission_xof,
    amount_xof, available_after_xof, reserved_after_xof, metadata
  )
  select
    v_wallet_id, new.driver_user_id, new.id, 'earning',
    v_fee, v_percent, v_commission, v_net, v_balance, w.reserved_xof,
    pg_catalog.jsonb_build_object(
      'order_id', v_req.order_id,
      'payment_order_id', v_payment.id,
      'payment_reference', v_payment.reference,
      'payment_verified', true,
      'currency', 'XOF'
    )
  from public.driver_wallets w
  where w.id = v_wallet_id;

  insert into public.user_notifications(user_id,event_key,title,body,deep_link)
  values(
    new.driver_user_id,
    'driver-wallet:earning:'||new.id,
    'Gain crédité',
    'Votre livraison est terminée. Votre gain net a été ajouté à votre portefeuille.',
    '/livreur/#retraits'
  )
  on conflict do nothing;

  return new;
end;
$function$;

revoke all on function public.driver_wallet_credit_completed_mission() from public, anon, authenticated;
