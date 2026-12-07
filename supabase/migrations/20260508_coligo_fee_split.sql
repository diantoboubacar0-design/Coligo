-- ColiGo finance: fee split config + order fee/commission ledger (additive, non-destructive)
-- No DROP/DELETE/TRUNCATE. Existing payment flow remains compatible.

create table if not exists public.coligo_finance_config (
  id text primary key default 'default',
  coligo_commission_percent numeric(5,2) not null default 20.00 check (coligo_commission_percent >= 0 and coligo_commission_percent <= 100),
  commission_base text not null default 'delivery_fee_only' check (commission_base = 'delivery_fee_only'),
  saspay_fee_split_enabled boolean not null default true,
  saspay_fee_client_percent numeric(5,2) not null default 50.00 check (saspay_fee_client_percent >= 0 and saspay_fee_client_percent <= 100),
  saspay_fee_merchant_percent numeric(5,2) not null default 50.00 check (saspay_fee_merchant_percent >= 0 and saspay_fee_merchant_percent <= 100),
  saspay_fee_min_xof integer check (saspay_fee_min_xof is null or saspay_fee_min_xof >= 0),
  saspay_fee_max_xof integer check (saspay_fee_max_xof is null or saspay_fee_max_xof >= 0),
  currency text not null default 'XOF',
  updated_at timestamptz not null default now(),
  updated_by text,
  constraint coligo_finance_split_total_100 check (saspay_fee_client_percent + saspay_fee_merchant_percent = 100),
  constraint coligo_finance_fee_minmax check (saspay_fee_min_xof is null or saspay_fee_max_xof is null or saspay_fee_min_xof <= saspay_fee_max_xof)
);

insert into public.coligo_finance_config (id) values ('default') on conflict (id) do nothing;

create table if not exists public.coligo_finance_config_audit (
  id uuid primary key default gen_random_uuid(),
  config_id text not null default 'default',
  actor text,
  action text not null,
  old_value jsonb,
  new_value jsonb,
  created_at timestamptz not null default now()
);

-- Additive columns on existing orders (safe for existing rows; null/defaults)
alter table public.coligo_payment_orders add column if not exists product_amount_xof integer not null default 0 check (product_amount_xof >= 0);
alter table public.coligo_payment_orders add column if not exists delivery_fee_xof integer not null default 0 check (delivery_fee_xof >= 0);
alter table public.coligo_payment_orders add column if not exists order_gross_xof integer not null default 0 check (order_gross_xof >= 0);
alter table public.coligo_payment_orders add column if not exists saspay_fee_total_xof integer not null default 0 check (saspay_fee_total_xof >= 0);
alter table public.coligo_payment_orders add column if not exists saspay_fee_client_xof integer not null default 0 check (saspay_fee_client_xof >= 0);
alter table public.coligo_payment_orders add column if not exists saspay_fee_merchant_xof integer not null default 0 check (saspay_fee_merchant_xof >= 0);
alter table public.coligo_payment_orders add column if not exists saspay_fee_source text not null default 'unknown';
alter table public.coligo_payment_orders add column if not exists fee_split_applied boolean not null default true;
alter table public.coligo_payment_orders add column if not exists fee_split_client_percent numeric(5,2) not null default 50.00;
alter table public.coligo_payment_orders add column if not exists fee_split_merchant_percent numeric(5,2) not null default 50.00;
alter table public.coligo_payment_orders add column if not exists coligo_commission_percent numeric(5,2) not null default 20.00;
alter table public.coligo_payment_orders add column if not exists coligo_commission_base text not null default 'delivery_fee_only';
alter table public.coligo_payment_orders add column if not exists coligo_commission_amount_xof integer not null default 0 check (coligo_commission_amount_xof >= 0);
alter table public.coligo_payment_orders add column if not exists merchant_net_xof integer not null default 0;
alter table public.coligo_payment_orders add column if not exists amount_paid_xof integer;
alter table public.coligo_payment_orders add column if not exists merchant_space text not null default 'boutique' check (merchant_space in ('boutique','restaurant','none'));

create index if not exists coligo_payment_orders_merchant_space_idx on public.coligo_payment_orders(merchant_space, created_at desc);

alter table public.coligo_finance_config enable row level security;
alter table public.coligo_finance_config_audit enable row level security;
-- No public policies: access only via Edge Functions (service role).
-- extend migration with fee mode and totals
alter table public.coligo_finance_config add column if not exists saspay_fee_mode text not null default 'reported_by_saspay' check (saspay_fee_mode in ('reported_by_saspay','fixed_amount'));
alter table public.coligo_finance_config add column if not exists saspay_fee_fixed_xof integer check (saspay_fee_fixed_xof is null or saspay_fee_fixed_xof >= 0);
alter table public.coligo_payment_orders add column if not exists client_total_xof integer not null default 0 check (client_total_xof >= 0);
