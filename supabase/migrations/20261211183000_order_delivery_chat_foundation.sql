-- Private, participant-only messaging for marketplace orders and delivery missions.
create table if not exists public.coligo_conversations (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('shop','courier')),
  order_id uuid references public.orders(id) on delete cascade,
  delivery_mission_id uuid references public.delivery_missions(id) on delete cascade,
  created_at timestamptz not null default now(),
  constraint coligo_conversations_target_check check (
    (kind = 'shop' and order_id is not null and delivery_mission_id is null)
    or
    (kind = 'courier' and order_id is null and delivery_mission_id is not null)
  )
);

create unique index if not exists coligo_conversations_shop_order_uidx
  on public.coligo_conversations(order_id) where kind = 'shop';
create unique index if not exists coligo_conversations_courier_mission_uidx
  on public.coligo_conversations(delivery_mission_id) where kind = 'courier';

create table if not exists public.coligo_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.coligo_conversations(id) on delete cascade,
  sender_user_id uuid not null references auth.users(id) on delete restrict,
  body text not null check (char_length(btrim(body)) between 1 and 2000),
  created_at timestamptz not null default now()
);
create index if not exists coligo_messages_conversation_created_idx
  on public.coligo_messages(conversation_id, created_at desc);

alter table public.coligo_conversations enable row level security;
alter table public.coligo_messages enable row level security;

create or replace function private.can_access_coligo_conversation(p_conversation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.coligo_conversations c
    left join public.orders o on o.id = c.order_id
    left join public.establishments e on e.id = o.establishment_id
    left join public.delivery_missions dm on dm.id = c.delivery_mission_id
    where c.id = p_conversation_id
      and auth.uid() is not null
      and (
        (c.kind = 'shop' and (o.user_id = auth.uid() or e.owner_user_id = auth.uid()))
        or
        (c.kind = 'courier' and (dm.client_user_id = auth.uid() or dm.driver_user_id = auth.uid()))
      )
  );
$$;

revoke all on function private.can_access_coligo_conversation(uuid) from public, anon;
grant usage on schema private to authenticated;
grant execute on function private.can_access_coligo_conversation(uuid) to authenticated;

drop policy if exists coligo_conversations_participant_select on public.coligo_conversations;
create policy coligo_conversations_participant_select
on public.coligo_conversations for select to authenticated
using (private.can_access_coligo_conversation(id));

drop policy if exists coligo_messages_participant_select on public.coligo_messages;
create policy coligo_messages_participant_select
on public.coligo_messages for select to authenticated
using (private.can_access_coligo_conversation(conversation_id));

drop policy if exists coligo_messages_participant_insert on public.coligo_messages;
create policy coligo_messages_participant_insert
on public.coligo_messages for insert to authenticated
with check (
  sender_user_id = (select auth.uid())
  and private.can_access_coligo_conversation(conversation_id)
);

grant select on public.coligo_conversations to authenticated;
grant select, insert on public.coligo_messages to authenticated;
revoke all on public.coligo_conversations, public.coligo_messages from anon;

create or replace function public.get_or_create_coligo_conversation(
  p_kind text,
  p_order_id uuid default null,
  p_delivery_mission_id uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_conversation_id uuid;
  v_order_user uuid;
  v_establishment_id uuid;
  v_mission_client uuid;
  v_mission_driver uuid;
begin
  if v_uid is null then
    raise exception 'authentication_required';
  end if;

  if p_kind = 'shop' then
    if p_order_id is null or p_delivery_mission_id is not null then
      raise exception 'invalid_conversation_target';
    end if;

    select o.user_id, o.establishment_id
      into v_order_user, v_establishment_id
    from public.orders o
    where o.id = p_order_id;

    if not found then
      raise exception 'order_not_found';
    end if;

    if v_uid <> v_order_user and not exists (
      select 1 from public.establishments e
      where e.id = v_establishment_id and e.owner_user_id = v_uid
    ) then
      raise exception 'conversation_access_denied';
    end if;

    insert into public.coligo_conversations(kind, order_id)
    values ('shop', p_order_id)
    on conflict (order_id) where kind = 'shop' do nothing;

    select c.id into v_conversation_id
    from public.coligo_conversations c
    where c.kind = 'shop' and c.order_id = p_order_id;
  elsif p_kind = 'courier' then
    if p_delivery_mission_id is null or p_order_id is not null then
      raise exception 'invalid_conversation_target';
    end if;

    select dm.client_user_id, dm.driver_user_id
      into v_mission_client, v_mission_driver
    from public.delivery_missions dm
    where dm.id = p_delivery_mission_id;

    if not found then
      raise exception 'delivery_mission_not_found';
    end if;

    if v_uid <> v_mission_client and v_uid <> v_mission_driver then
      raise exception 'conversation_access_denied';
    end if;

    insert into public.coligo_conversations(kind, delivery_mission_id)
    values ('courier', p_delivery_mission_id)
    on conflict (delivery_mission_id) where kind = 'courier' do nothing;

    select c.id into v_conversation_id
    from public.coligo_conversations c
    where c.kind = 'courier' and c.delivery_mission_id = p_delivery_mission_id;
  else
    raise exception 'invalid_conversation_kind';
  end if;

  return v_conversation_id;
end;
$$;

revoke all on function public.get_or_create_coligo_conversation(text, uuid, uuid) from public, anon;
grant execute on function public.get_or_create_coligo_conversation(text, uuid, uuid) to authenticated;
