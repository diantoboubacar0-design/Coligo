-- Admin finance config via RPC (AAL2 admin), additive. Keeps existing edge function untouched.
create or replace function public.admin_get_finance_config()
returns jsonb
language plpgsql security definer set search_path = ''
as $function$
declare v_row public.coligo_finance_config%rowtype;
begin
  if not private.is_admin() then raise exception 'not_authorized'; end if;
  select * into v_row from public.coligo_finance_config where id='default';
  if not found then
    return jsonb_build_object(
      'id','default','coligo_commission_percent',20,'commission_base','delivery_fee_only',
      'saspay_fee_split_enabled',true,'saspay_fee_client_percent',50,'saspay_fee_merchant_percent',50,
      'saspay_fee_min_xof',null,'saspay_fee_max_xof',null,'currency','XOF','saspay_fee_mode','reported_by_saspay','saspay_fee_fixed_xof',null
    );
  end if;
  return to_jsonb(v_row);
end;
$function$;

create or replace function public.admin_set_finance_config(
  p_coligo_commission_percent numeric,
  p_saspay_fee_client_percent numeric,
  p_saspay_fee_merchant_percent numeric,
  p_saspay_fee_mode text,
  p_saspay_fee_fixed_xof integer default null,
  p_saspay_fee_max_xof integer default null,
  p_saspay_fee_min_xof integer default null,
  p_reason text default null
) returns jsonb
language plpgsql security definer set search_path = ''
as $function$
declare
  v_before public.coligo_finance_config%rowtype;
  v_reason text := btrim(coalesce(p_reason,''));
  v_mode text := coalesce(p_saspay_fee_mode,'reported_by_saspay');
  v_commission numeric := round(coalesce(p_coligo_commission_percent,20)::numeric,2);
  v_client numeric := round(coalesce(p_saspay_fee_client_percent,50)::numeric,2);
  v_merchant numeric := round(coalesce(p_saspay_fee_merchant_percent,50)::numeric,2);
begin
  if not private.is_admin() then raise exception 'not_authorized'; end if;
  if char_length(v_reason) < 3 then raise exception 'reason_required'; end if;
  if v_mode not in ('reported_by_saspay','fixed_amount') then raise exception 'invalid_fee_mode'; end if;
  if v_commission < 0 or v_commission > 100 then raise exception 'invalid_commission_percent'; end if;
  if v_client < 0 or v_client > 100 or v_merchant < 0 or v_merchant > 100 then raise exception 'invalid_fee_split_percent'; end if;
  if round((v_client + v_merchant)::numeric,2) <> 100.00 then raise exception 'fee_split_must_equal_100'; end if;
  if p_saspay_fee_fixed_xof is not null and p_saspay_fee_fixed_xof < 0 then raise exception 'invalid_fixed_fee'; end if;
  if p_saspay_fee_min_xof is not null and p_saspay_fee_min_xof < 0 then raise exception 'invalid_min_fee'; end if;
  if p_saspay_fee_max_xof is not null and p_saspay_fee_max_xof < 0 then raise exception 'invalid_max_fee'; end if;
  if p_saspay_fee_min_xof is not null and p_saspay_fee_max_xof is not null and p_saspay_fee_min_xof > p_saspay_fee_max_xof then raise exception 'invalid_min_max_fee'; end if;

  select * into v_before from public.coligo_finance_config where id='default' for update;
  insert into public.coligo_finance_config (
    id, coligo_commission_percent, commission_base, saspay_fee_split_enabled,
    saspay_fee_client_percent, saspay_fee_merchant_percent,
    saspay_fee_min_xof, saspay_fee_max_xof, currency, updated_at, updated_by,
    saspay_fee_mode, saspay_fee_fixed_xof
  ) values (
    'default', v_commission, 'delivery_fee_only', true,
    v_client, v_merchant,
    p_saspay_fee_min_xof, p_saspay_fee_max_xof, 'XOF', now(), auth.uid()::text,
    v_mode, p_saspay_fee_fixed_xof
  )
  on conflict (id) do update set
    coligo_commission_percent=excluded.coligo_commission_percent,
    commission_base='delivery_fee_only',
    saspay_fee_split_enabled=true,
    saspay_fee_client_percent=excluded.saspay_fee_client_percent,
    saspay_fee_merchant_percent=excluded.saspay_fee_merchant_percent,
    saspay_fee_min_xof=excluded.saspay_fee_min_xof,
    saspay_fee_max_xof=excluded.saspay_fee_max_xof,
    updated_at=now(),
    updated_by=auth.uid()::text,
    saspay_fee_mode=excluded.saspay_fee_mode,
    saspay_fee_fixed_xof=excluded.saspay_fee_fixed_xof;

  perform private.audit('finance_config.updated','coligo_finance_config','default', v_reason, to_jsonb(v_before),
    (select to_jsonb(c) from public.coligo_finance_config c where c.id='default'));
  return (select to_jsonb(c) from public.coligo_finance_config c where c.id='default');
end;
$function$;
