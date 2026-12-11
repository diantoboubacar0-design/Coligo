-- Phase 2 (additive): marketplace catalog, stocks, carts, orders.
-- Sandbox only. No destructive operations.

create table if not exists public.product_categories (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  name text not null,
  kind text not null default 'both' check (kind in ('boutique','restaurant','both')),
  parent_id uuid references public.product_categories(id) on delete set null,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.products (
  id uuid primary key default gen_random_uuid(),
  establishment_id uuid not null references public.establishments(id) on delete cascade,
  category_id uuid references public.product_categories(id) on delete set null,
  name text not null,
  description text,
  price_xof integer not null check (price_xof >= 0),
  currency text not null default 'XOF' check (currency='XOF'),
  image_url text,
  is_active boolean not null default true,
  track_stock boolean not null default true,
  stock_qty integer not null default 0 check (stock_qty >= 0),
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists products_establishment_idx on public.products(establishment_id, is_active, created_at desc);
create index if not exists products_category_idx on public.products(category_id);
create index if not exists products_name_idx on public.products using gin (to_tsvector('simple', coalesce(name,'') || ' ' || coalesce(description,'')));

create table if not exists public.product_stock_movements (
  id bigint generated always as identity primary key,
  product_id uuid not null references public.products(id) on delete cascade,
  establishment_id uuid not null references public.establishments(id) on delete cascade,
  delta integer not null,
  stock_before integer not null check (stock_before >= 0),
  stock_after integer not null check (stock_after >= 0),
  reason text not null,
  ref_type text,
  ref_id text,
  actor_user_id uuid references auth.users(id),
  note text,
  created_at timestamptz not null default now()
);
create index if not exists stock_movements_product_idx on public.product_stock_movements(product_id, created_at desc);

create table if not exists public.carts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  establishment_id uuid not null references public.establishments(id) on delete cascade,
  status text not null default 'open' check (status in ('open','converted','abandoned')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  converted_at timestamptz
);
create unique index if not exists carts_one_open_per_establishment_idx on public.carts(user_id, establishment_id) where status='open';
create index if not exists carts_user_idx on public.carts(user_id, updated_at desc);

create table if not exists public.cart_items (
  id uuid primary key default gen_random_uuid(),
  cart_id uuid not null references public.carts(id) on delete cascade,
  product_id uuid not null references public.products(id) on delete restrict,
  qty integer not null check (qty > 0),
  unit_price_xof integer not null check (unit_price_xof >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(cart_id, product_id)
);
create index if not exists cart_items_cart_idx on public.cart_items(cart_id);

create table if not exists public.orders (
  id uuid primary key default gen_random_uuid(),
  reference text not null unique,
  user_id uuid not null references auth.users(id) on delete restrict,
  establishment_id uuid not null references public.establishments(id) on delete restrict,
  status text not null default 'pending_payment' check (status in ('pending_payment','paid','confirmed','preparing','ready','delivering','delivered','cancelled','payment_failed')),
  product_total_xof integer not null default 0 check (product_total_xof >= 0),
  delivery_fee_xof integer not null default 0 check (delivery_fee_xof >= 0),
  delivery_fee_locked boolean not null default false,
  currency text not null default 'XOF' check (currency='XOF'),
  note text,
  payment_reference text references public.coligo_payment_orders(reference),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  paid_at timestamptz
);
create index if not exists orders_user_idx on public.orders(user_id, created_at desc);
create index if not exists orders_establishment_idx on public.orders(establishment_id, created_at desc);
create index if not exists orders_status_idx on public.orders(status, created_at desc);
create unique index if not exists orders_payment_reference_uidx on public.orders(payment_reference) where payment_reference is not null;

create table if not exists public.order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  product_id uuid references public.products(id) on delete set null,
  name_snapshot text not null,
  unit_price_xof integer not null check (unit_price_xof >= 0),
  qty integer not null check (qty > 0),
  line_total_xof integer not null check (line_total_xof >= 0),
  created_at timestamptz not null default now()
);
create index if not exists order_items_order_idx on public.order_items(order_id);

create table if not exists public.order_status_history (
  id bigint generated always as identity primary key,
  order_id uuid not null references public.orders(id) on delete cascade,
  from_status text,
  to_status text not null,
  actor_user_id uuid references auth.users(id),
  reason text,
  created_at timestamptz not null default now()
);
create index if not exists order_status_history_order_idx on public.order_status_history(order_id, created_at desc);

alter table public.coligo_payment_orders add column if not exists order_id uuid references public.orders(id);
create index if not exists coligo_payment_orders_order_id_idx on public.coligo_payment_orders(order_id);
