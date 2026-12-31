create or replace function private.audit_coligo_message_edit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.body is distinct from old.body then
    -- A soft-delete changes the body and deleted_at together; it is not an edit.
    if new.deleted_at is distinct from old.deleted_at and new.deleted_at is not null then
      return new;
    end if;

    if old.sender_user_id <> auth.uid() or old.deleted_at is not null
       or old.created_at < now() - interval '15 minutes' then
      raise exception 'message_edit_not_allowed';
    end if;

    insert into public.coligo_message_revisions(message_id, conversation_id, editor_user_id, previous_body)
    values (old.id, old.conversation_id, auth.uid(), old.body);
    new.edited_at := now();
  end if;
  return new;
end;
$$;