create extension if not exists pg_net with schema extensions;

create table if not exists public.user_push_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  token text not null unique,
  platform text not null default 'web' check (platform in ('web')),
  user_agent text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  disabled_at timestamptz
);

create index if not exists user_push_tokens_user_active_idx
  on public.user_push_tokens(user_id) where disabled_at is null;

alter table public.user_push_tokens enable row level security;

create policy "Users can read their own push tokens"
  on public.user_push_tokens for select to authenticated
  using ((select auth.uid()) = user_id);
create policy "Users can register their own push tokens"
  on public.user_push_tokens for insert to authenticated
  with check ((select auth.uid()) = user_id);
create policy "Users can update their own push tokens"
  on public.user_push_tokens for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
create policy "Users can delete their own push tokens"
  on public.user_push_tokens for delete to authenticated
  using ((select auth.uid()) = user_id);

grant select, insert, update, delete on public.user_push_tokens to authenticated;

create or replace function public.dispatch_coligo_push_notification()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_project_url text;
  v_internal_secret text;
begin
  select decrypted_secret into v_project_url
  from vault.decrypted_secrets where name = 'coligo_project_url' limit 1;
  select decrypted_secret into v_internal_secret
  from vault.decrypted_secrets where name = 'coligo_push_internal_secret' limit 1;

  if v_project_url is null or v_internal_secret is null then
    raise warning 'ColiGo push secrets are not configured; notification % was stored without push delivery.', new.id;
    return new;
  end if;

  perform net.http_post(
    url := rtrim(v_project_url, '/') || '/functions/v1/coligo-push-dispatch',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-coligo-internal-secret', v_internal_secret
    ),
    body := jsonb_build_object('record', to_jsonb(new)),
    timeout_milliseconds := 10000
  );
  return new;
end;
$$;

drop trigger if exists trg_coligo_push_notification_insert on public.user_notifications;
create trigger trg_coligo_push_notification_insert
after insert on public.user_notifications
for each row execute function public.dispatch_coligo_push_notification();