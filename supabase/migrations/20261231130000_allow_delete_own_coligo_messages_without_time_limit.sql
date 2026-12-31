-- Allow users to delete their own messages at any age.
-- Keep ownership and conversation-participant checks enforced.
create or replace function public.delete_coligo_message(p_message_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_message public.coligo_messages%rowtype;
begin
  select * into v_message
  from public.coligo_messages
  where id = p_message_id
  for update;

  if not found
     or v_message.sender_user_id <> auth.uid()
     or not private.can_access_coligo_conversation(v_message.conversation_id)
     or v_message.deleted_at is not null then
    raise exception 'message_delete_not_allowed';
  end if;

  update public.coligo_messages
     set body = 'Message supprimé',
         deleted_at = now()
   where id = p_message_id;

  return true;
end;
$$;

revoke all on function public.delete_coligo_message(uuid) from public, anon;
grant execute on function public.delete_coligo_message(uuid) to authenticated;
