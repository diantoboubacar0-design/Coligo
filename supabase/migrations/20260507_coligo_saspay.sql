-- ColiGo x Saspay (Burkina Faso, XOF) - schema local (a deployer via Supabase migration)
-- Source API: https://docs.saspay.me (checkout-sessions, payments verify, webhooks)
create extension if not exists pgcrypto;

create table if not exists public.coligo_payment_orders (
  id uuid primary key default gen_random_uuid(),
  reference text not null unique,
  description text not null,
  amount_xof integer not null check (amount_xof > 0),
  currency text not null default 'XOF' check (currency = 'XOF'),
  country text not null default 'BF',
  customer_name text not null,
  customer_email text not null,
  customer_phone text,
  status text not null default 'pending' check (status in ('pending','initiated','paid','failed','cancelled','expired')),
  saspay_checkout_id uuid unique,
  saspay_checkout_slug text,
  saspay_checkout_url text,
  saspay_transaction_id uuid unique,
  saspay_transaction_reference text,
  saspay_status text,
  paid_at timestamptz,
  failed_at timestamptz,
  cancelled_at timestamptz,
  last_verified_at timestamptz,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.coligo_payment_events (
  id uuid primary key default gen_random_uuid(),
  provider text not null default 'saspay',
  event_key text not null unique,
  event_type text,
  saspay_transaction_id uuid,
  order_reference text,
  signature text,
  payload jsonb not null default '{}'::jsonb,
  processing_status text not null default 'received' check (processing_status in ('received','processed','ignored','error')),
  error text,
  received_at timestamptz not null default now(),
  processed_at timestamptz
);

create index if not exists coligo_payment_orders_status_idx on public.coligo_payment_orders(status);
create index if not exists coligo_payment_orders_created_idx on public.coligo_payment_orders(created_at desc);
create index if not exists coligo_payment_events_tx_idx on public.coligo_payment_events(saspay_transaction_id);

create or replace function public.coligo_touch_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end $$;

drop trigger if exists trg_coligo_payment_orders_touch on public.coligo_payment_orders;
create trigger trg_coligo_payment_orders_touch
before update on public.coligo_payment_orders
for each row execute function public.coligo_touch_updated_at();

alter table public.coligo_payment_orders enable row level security;
alter table public.coligo_payment_events enable row level security;
-- No public policies: access only via Edge Functions (service role).
