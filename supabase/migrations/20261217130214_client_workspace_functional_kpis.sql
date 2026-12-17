-- Functional Client workspace KPIs and unread-message tracking.
-- Read markers are only writable through an authenticated, participant-checked RPC.

alter table public.coligo_messages
  add column if not exists read_at timestamptz;

create index if not exists coligo_messages_unread_idx
  on public.coligo_messages (conversation_id, sender_user_id)
  where read_at is null;

create or replace function public.mark_coligo_conversation_read(
  p_conversation_id uuid
) returns integer
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_count integer := 0;
begin
  if v_uid is null then
    raise exception 'authentication_required';
  end if;

  if not private.can_access_coligo_conversation(p_conversation_id) then
    raise exception 'conversation_access_denied';
  end if;

  update public.coligo_messages
  set read_at = now()
  where conversation_id = p_conversation_id
    and sender_user_id <> v_uid
    and read_at is null;

  get diagnostics v_count = row_count;
  return v_count;
end;
$function$;

revoke all on function public.mark_coligo_conversation_read(uuid) from public, anon, authenticated;
grant execute on function public.mark_coligo_conversation_read(uuid) to authenticated;
