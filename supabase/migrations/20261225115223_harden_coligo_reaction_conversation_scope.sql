drop policy if exists coligo_message_reactions_insert on public.coligo_message_reactions;
create policy coligo_message_reactions_insert on public.coligo_message_reactions
  for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and private.can_access_coligo_conversation(coligo_message_reactions.conversation_id)
    and exists (
      select 1 from public.coligo_messages m
      where m.id = coligo_message_reactions.message_id
        and m.conversation_id = coligo_message_reactions.conversation_id
    )
  );
