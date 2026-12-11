-- Minimal Supabase-compatible PostgreSQL harness for Phase 3 migration smoke tests.
-- Runs only in an ephemeral GitHub Actions Postgres service; never against Supabase.

do $$
begin
  create role anon nologin;
exception when duplicate_object then null;
end $$;
do $$
begin
  create role authenticated nologin;
exception when duplicate_object then null;
end $$;
do $$
begin
  create role service_role nologin bypassrls;
exception when duplicate_object then null;
end $$;

create extension if not exists pgcrypto;
create schema if not exists auth;
create schema if not exists private;
create schema if not exists storage;

create table auth.users (
  id uuid primary key,
  email text unique
);

create or replace function auth.uid()
returns uuid
language sql stable
as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;

create or replace function private.is_admin()
returns boolean
language sql stable
as $$ select false $$;

grant usage on schema auth, private, storage to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;
grant execute on function private.is_admin() to anon, authenticated;

create table public.establishments (
  id uuid primary key,
  kind text not null check (kind in ('boutique','restaurant'))
);

create table public.driver_profiles (
  user_id uuid primary key references auth.users(id),
  driver_type text not null check (driver_type in ('public','private')),
  status text not null check (status in ('pending','approved','rejected','suspended')),
  company_user_id uuid
);

create table public.orders (
  id uuid primary key,
  reference text not null unique,
  user_id uuid not null references auth.users(id),
  establishment_id uuid not null references public.establishments(id),
  status text not null default 'pending_payment',
  product_total_xof integer not null default 1000,
  delivery_fee_xof integer not null default 0,
  delivery_fee_locked boolean not null default false,
  payment_reference text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.profiles (
  id uuid primary key references auth.users(id),
  display_name text
);

create table public.coligo_payment_orders (
  id uuid primary key default gen_random_uuid(),
  reference text not null unique,
  description text,
  amount_xof integer,
  currency text,
  country text,
  customer_name text,
  customer_email text,
  customer_phone text,
  status text,
  product_amount_xof integer,
  delivery_fee_xof integer,
  order_gross_xof integer,
  saspay_fee_total_xof integer,
  saspay_fee_client_xof integer,
  saspay_fee_merchant_xof integer,
  saspay_fee_source text,
  fee_split_applied boolean,
  fee_split_client_percent numeric,
  fee_split_merchant_percent numeric,
  coligo_commission_percent numeric,
  coligo_commission_base text,
  coligo_commission_amount_xof integer,
  merchant_net_xof integer,
  amount_paid_xof integer,
  client_total_xof integer,
  merchant_space text,
  metadata jsonb,
  order_id uuid
);

create table public.order_status_history (
  id bigint generated always as identity primary key,
  order_id uuid not null references public.orders(id),
  from_status text,
  to_status text not null,
  actor_user_id uuid references auth.users(id),
  reason text,
  created_at timestamptz not null default now()
);

create or replace function public.release_order_stock(p_order_id uuid, p_reason text)
returns void
language plpgsql
as $$ begin return; end $$;

create table storage.buckets (
  id text primary key,
  name text not null,
  public boolean not null default false,
  file_size_limit bigint,
  allowed_mime_types text[]
);

create table storage.objects (
  bucket_id text not null references storage.buckets(id),
  name text not null,
  primary key (bucket_id, name)
);
alter table storage.objects enable row level security;

create or replace function storage.foldername(name text)
returns text[]
language sql immutable
as $$
  select case
    when position('/' in name) = 0 then array[]::text[]
    else string_to_array(regexp_replace(name, '/[^/]*$', ''), '/')
  end
$$;

grant usage on schema public to anon, authenticated;
grant usage on schema storage to authenticated;
grant select, insert, delete on storage.objects to authenticated;
