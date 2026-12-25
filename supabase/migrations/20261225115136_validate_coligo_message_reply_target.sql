create or replace function private.validate_coligo_message_reply()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if new.reply_to_message_id is not null and not exists (
    select 1 from public.coligo_messages m
    where m.id = new.reply_to_message_id
      and m.conversation_id = new.conversation_id
      and private.can_access_coligo_conversation(m.conversation_id)
  ) then
    raise exception 'invalid_reply_target';
  end if;
  return new;
end;
$$;
drop trigger if exists coligo_message_reply_target on public.coligo_messages;
create trigger coligo_message_reply_target before insert or update of reply_to_message_id, conversation_id
on public.coligo_messages for each row execute function private.validate_coligo_message_reply();
