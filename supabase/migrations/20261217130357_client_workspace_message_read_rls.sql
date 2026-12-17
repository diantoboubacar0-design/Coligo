-- Allow participants to mark only incoming unread messages as read.
-- The sender and all message content remain immutable through this permission.

drop function if exists public.mark_coligo_conversation_read(uuid);

grant update (read_at) on public.coligo_messages to authenticated;

drop policy if exists coligo_messages_mark_incoming_read on public.coligo_messages;
create policy coligo_messages_mark_incoming_read
on public.coligo_messages
for update
to authenticated
using (
  private.can_access_coligo_conversation(conversation_id)
  and sender_user_id <> (select auth.uid())
  and read_at is null
)
with check (
  private.can_access_coligo_conversation(conversation_id)
  and sender_user_id <> (select auth.uid())
  and read_at is not null
);
