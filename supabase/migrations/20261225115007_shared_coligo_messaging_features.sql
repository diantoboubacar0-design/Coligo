-- Shared ColiGo messaging capabilities. Participant-only metadata and attachments.
alter table public.coligo_messages
  add column if not exists edited_at timestamptz,
  add column if not exists deleted_at timestamptz,
  add column if not exists reply_to_message_id uuid references public.coligo_messages(id) on delete set null;

create table if not exists public.coligo_conversation_settings (
  conversation_id uuid not null references public.coligo_conversations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  is_pinned boolean not null default false,
  is_archived boolean not null default false,
  is_muted boolean not null default false,
  manual_unread_at timestamptz,
  private_note text not null default '' check (char_length(private_note) <= 2000),
  updated_at timestamptz not null default now(),
  primary key (conversation_id, user_id)
);
alter table public.coligo_conversation_settings enable row level security;
drop policy if exists coligo_conversation_settings_self on public.coligo_conversation_settings;
create policy coligo_conversation_settings_self on public.coligo_conversation_settings
  for all to authenticated
  using (user_id = (select auth.uid()) and private.can_access_coligo_conversation(conversation_id))
  with check (user_id = (select auth.uid()) and private.can_access_coligo_conversation(conversation_id));
grant select, insert, update, delete on public.coligo_conversation_settings to authenticated;
revoke all on public.coligo_conversation_settings from anon;

create table if not exists public.coligo_message_revisions (
  id uuid primary key default gen_random_uuid(),
  message_id uuid not null references public.coligo_messages(id) on delete cascade,
  conversation_id uuid not null references public.coligo_conversations(id) on delete cascade,
  editor_user_id uuid not null references auth.users(id) on delete restrict,
  previous_body text not null,
  changed_at timestamptz not null default now()
);
alter table public.coligo_message_revisions enable row level security;
drop policy if exists coligo_message_revisions_participant_read on public.coligo_message_revisions;
create policy coligo_message_revisions_participant_read on public.coligo_message_revisions
  for select to authenticated using (private.can_access_coligo_conversation(conversation_id));
grant select on public.coligo_message_revisions to authenticated;
revoke all on public.coligo_message_revisions from anon;

create or replace function private.audit_coligo_message_edit()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if new.body is distinct from old.body then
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
drop trigger if exists coligo_message_edit_audit on public.coligo_messages;
create trigger coligo_message_edit_audit before update of body on public.coligo_messages
for each row execute function private.audit_coligo_message_edit();

drop policy if exists coligo_messages_sender_edit on public.coligo_messages;
create policy coligo_messages_sender_edit on public.coligo_messages
  for update to authenticated
  using (sender_user_id = (select auth.uid()) and private.can_access_coligo_conversation(conversation_id)
         and deleted_at is null and created_at >= now() - interval '15 minutes')
  with check (sender_user_id = (select auth.uid()) and private.can_access_coligo_conversation(conversation_id));
grant update (body) on public.coligo_messages to authenticated;

create or replace function public.delete_coligo_message(p_message_id uuid)
returns boolean language plpgsql security definer set search_path = ''
as $$
declare v_message public.coligo_messages%rowtype;
begin
  select * into v_message from public.coligo_messages where id = p_message_id for update;
  if not found or v_message.sender_user_id <> auth.uid()
     or not private.can_access_coligo_conversation(v_message.conversation_id)
     or v_message.deleted_at is not null
     or v_message.created_at < now() - interval '15 minutes' then
    raise exception 'message_delete_not_allowed';
  end if;
  update public.coligo_messages
     set body = 'Message supprimé', deleted_at = now()
   where id = p_message_id;
  return true;
end;
$$;
revoke all on function public.delete_coligo_message(uuid) from public, anon;
grant execute on function public.delete_coligo_message(uuid) to authenticated;

create table if not exists public.coligo_message_reactions (
  id uuid primary key default gen_random_uuid(),
  message_id uuid not null references public.coligo_messages(id) on delete cascade,
  conversation_id uuid not null references public.coligo_conversations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  reaction text not null check (reaction in ('👍','❤️','😂','✅')),
  created_at timestamptz not null default now(),
  unique(message_id, user_id, reaction)
);
alter table public.coligo_message_reactions enable row level security;
drop policy if exists coligo_message_reactions_read on public.coligo_message_reactions;
create policy coligo_message_reactions_read on public.coligo_message_reactions
  for select to authenticated using (private.can_access_coligo_conversation(conversation_id));
drop policy if exists coligo_message_reactions_insert on public.coligo_message_reactions;
create policy coligo_message_reactions_insert on public.coligo_message_reactions
  for insert to authenticated with check (user_id = (select auth.uid()) and private.can_access_coligo_conversation(conversation_id)
    and exists (select 1 from public.coligo_messages m where m.id = message_id and m.conversation_id = conversation_id));
drop policy if exists coligo_message_reactions_delete on public.coligo_message_reactions;
create policy coligo_message_reactions_delete on public.coligo_message_reactions
  for delete to authenticated using (user_id = (select auth.uid()) and private.can_access_coligo_conversation(conversation_id));
grant select, insert, delete on public.coligo_message_reactions to authenticated;
revoke all on public.coligo_message_reactions from anon;

create table if not exists public.coligo_conversation_reports (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.coligo_conversations(id) on delete cascade,
  reporter_user_id uuid not null references auth.users(id) on delete cascade,
  reason text not null check (char_length(btrim(reason)) between 3 and 500),
  created_at timestamptz not null default now()
);
alter table public.coligo_conversation_reports enable row level security;
drop policy if exists coligo_conversation_reports_insert on public.coligo_conversation_reports;
create policy coligo_conversation_reports_insert on public.coligo_conversation_reports
  for insert to authenticated with check (reporter_user_id = (select auth.uid()) and private.can_access_coligo_conversation(conversation_id));
drop policy if exists coligo_conversation_reports_read_own on public.coligo_conversation_reports;
create policy coligo_conversation_reports_read_own on public.coligo_conversation_reports
  for select to authenticated using (reporter_user_id = (select auth.uid()));
grant select, insert on public.coligo_conversation_reports to authenticated;
revoke all on public.coligo_conversation_reports from anon;

insert into storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
values ('coligo-chat-attachments', 'coligo-chat-attachments', false, 5242880,
        array['image/jpeg','image/png','image/webp','application/pdf'])
on conflict (id) do update set public = false, file_size_limit = 5242880,
  allowed_mime_types = array['image/jpeg','image/png','image/webp','application/pdf'];

drop policy if exists coligo_chat_attachment_read on storage.objects;
create policy coligo_chat_attachment_read on storage.objects
  for select to authenticated using (
    bucket_id = 'coligo-chat-attachments'
    and private.can_access_coligo_conversation(((storage.foldername(name))[1])::uuid)
  );
drop policy if exists coligo_chat_attachment_upload on storage.objects;
create policy coligo_chat_attachment_upload on storage.objects
  for insert to authenticated with check (
    bucket_id = 'coligo-chat-attachments'
    and private.can_access_coligo_conversation(((storage.foldername(name))[1])::uuid)
  );
drop policy if exists coligo_chat_attachment_delete on storage.objects;
create policy coligo_chat_attachment_delete on storage.objects
  for delete to authenticated using (
    bucket_id = 'coligo-chat-attachments'
    and owner_id = (select auth.uid())::text
    and private.can_access_coligo_conversation(((storage.foldername(name))[1])::uuid)
  );
