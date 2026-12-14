-- Credit courier earnings for paid personal deliveries and safely recover
-- completed missions whose previous trigger skipped the wallet credit.
create or replace function public.driver_wallet_credit_completed_mission()
returns trigger
language plpgsql
security definer
set search_path to ''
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
  if new.status <> 'completed' then
    return new;
  end if;

  if old.status = 'completed' and exists (
    select 1 from public.driver_wallet_transactions
    where mission_id = new.id and transaction_type = 'earning'
  ) then
    return new;
  end if;

  select * into v_req
  from public.delivery_requests
  where id = new.request_id
  for share;

  if not found
     or v_req.assigned_driver_user_id is distinct from new.driver_user_id
     or v_req.fee_locked is distinct from true
     or v_req.accepted_fee_xof is null
     or v_req.accepted_fee_xof <= 0 then
    return new;
  end if;

  if v_req.request_type = 'enterprise' then
    select * into v_payment
    from public.coligo_payment_orders
    where metadata->>'enterprise_request_id' = v_req.id::text
      and status = 'paid' and paid_at is not null and currency = 'XOF'
      and order_id is null and product_amount_xof = 0
      and delivery_fee_xof = v_req.accepted_fee_xof
    order by paid_at desc, created_at desc
    limit 1 for share;
  elsif v_req.request_type = 'personal' then
    select * into v_payment
    from public.coligo_payment_orders
    where reference = v_req.payment_reference
      and metadata->>'personal_request_id' = v_req.id::text
      and metadata->>'personal_owner_user_id' = v_req.client_user_id::text
      and status = 'paid' and paid_at is not null and currency = 'XOF'
      and order_id is null and product_amount_xof = 0
      and amount_paid_xof = amount_xof
      and amount_xof = v_req.accepted_fee_xof
      and delivery_fee_xof = v_req.accepted_fee_xof
    order by paid_at desc, created_at desc
    limit 1 for share;
  elsif v_req.order_id is not null then
    select * into v_payment
    from public.coligo_payment_orders
    where order_id = v_req.order_id and status = 'paid'
      and paid_at is not null and currency = 'XOF'
      and delivery_fee_xof = v_req.accepted_fee_xof
    order by paid_at desc, created_at desc
    limit 1 for share;
  else
    return new;
  end if;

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
  values (new.driver_user_id)
  on conflict(owner_user_id) do update
    set updated_at = pg_catalog.now()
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
  select v_wallet_id, new.driver_user_id, new.id, 'earning',
    v_fee, v_percent, v_commission, v_net, v_balance, w.reserved_xof,
    jsonb_build_object(
      'order_id', v_req.order_id,
      'personal_request_id', case when v_req.request_type = 'personal' then v_req.id else null end,
      'enterprise_request_id', case when v_req.request_type = 'enterprise' then v_req.id else null end,
      'payment_order_id', v_payment.id,
      'payment_reference', v_payment.reference,
      'payment_verified', true,
      'currency', 'XOF'
    )
  from public.driver_wallets w where w.id = v_wallet_id;

  insert into public.user_notifications(user_id, event_key, title, body, deep_link)
  values(
    new.driver_user_id,
    'driver-wallet:earning:' || new.id,
    'Gain crédité',
    'Votre livraison est terminée. Votre gain net a été ajouté à votre portefeuille.',
    '/livreur/#retraits'
  )
  on conflict do nothing;

  return new;
end;
$function$;
