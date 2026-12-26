-- Client handoff issue reports with an AAL2 admin resolution workflow.
create table if not exists public.delivery_mission_issues (
  id uuid primary key default gen_random_uuid(),
  mission_id uuid not null unique references public.delivery_missions(id) on delete cascade,
  client_user_id uuid not null references auth.users(id) on delete restrict,
  category text not null check (category in ('damaged','wrong_item','missing_item','recipient_mismatch','other')),
  description text not null check (char_length(btrim(description)) between 10 and 1000),
  status text not null default 'open' check (status in ('open','resolved')),
  resolution_note text,
  resolved_by uuid references auth.users(id) on delete set null,
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists delivery_mission_issues_status_created_idx on public.delivery_mission_issues(status, created_at desc);
alter table public.delivery_mission_issues enable row level security;
revoke all on public.delivery_mission_issues from anon, authenticated;
grant select on public.delivery_mission_issues to authenticated;
drop policy if exists delivery_mission_issues_select_participants on public.delivery_mission_issues;
create policy delivery_mission_issues_select_participants on public.delivery_mission_issues for select to authenticated
using (client_user_id = (select auth.uid()) or (select private.is_admin()));

create or replace function public.delivery_report_handoff_issue(p_mission_id uuid,p_category text,p_description text)
returns jsonb language plpgsql security definer set search_path = '' as $function$
declare v_uid uuid := auth.uid(); v_mission public.delivery_missions%rowtype; v_issue public.delivery_mission_issues%rowtype;
begin
 if v_uid is null then raise exception 'not_authenticated'; end if;
 if p_category not in ('damaged','wrong_item','missing_item','recipient_mismatch','other') then raise exception 'invalid_issue_category'; end if;
 if p_description is null or char_length(btrim(p_description)) not between 10 and 1000 then raise exception 'issue_description_length_invalid'; end if;
 select * into v_mission from public.delivery_missions where id=p_mission_id for update;
 if not found then raise exception 'mission_not_found'; end if;
 if v_mission.client_user_id<>v_uid then raise exception 'not_authorized'; end if;
 if v_mission.status<>'in_transit' then raise exception 'issue_report_not_available'; end if;
 insert into public.delivery_mission_issues(mission_id,client_user_id,category,description)
 values(p_mission_id,v_uid,p_category,btrim(p_description)) on conflict(mission_id) do nothing returning * into v_issue;
 if not found then raise exception 'issue_already_reported'; end if;
 insert into public.delivery_mission_events(mission_id,actor_user_id,event_type,metadata)
 values(p_mission_id,v_uid,'recipient_handoff_issue_reported',jsonb_build_object('issue_id',v_issue.id,'category',v_issue.category));
 insert into public.user_notifications(user_id,event_key,title,body,deep_link) values
 (v_mission.driver_user_id,'delivery-issue:'||v_issue.id||':driver:reported','Problème signalé par le client','Le client a signalé un problème avant la confirmation de réception. Consultez la mission et contactez-le.','/livreur/'),
 (v_uid,'delivery-issue:'||v_issue.id||':client:received','Signalement enregistré','Votre signalement a été transmis à ColiGo. La confirmation de livraison est suspendue jusqu’au traitement du signalement.','/client/');
 return jsonb_build_object('ok',true,'issue_id',v_issue.id,'status','open');
end; $function$;

create or replace function public.delivery_block_completion_with_open_issue()
returns trigger language plpgsql security definer set search_path = '' as $function$
begin
 if new.status='completed' and old.status is distinct from 'completed' and exists(select 1 from public.delivery_mission_issues i where i.mission_id=new.id and i.status='open') then
  raise exception 'delivery_issue_must_be_resolved_first';
 end if;
 return new;
end; $function$;
drop trigger if exists delivery_block_completion_with_open_issue on public.delivery_missions;
create trigger delivery_block_completion_with_open_issue before update of status on public.delivery_missions
for each row execute function public.delivery_block_completion_with_open_issue();

create or replace function public.admin_resolve_delivery_mission_issue(p_issue_id uuid,p_resolution_note text)
returns jsonb language plpgsql security definer set search_path = '' as $function$
declare v_uid uuid:=auth.uid(); v_issue public.delivery_mission_issues%rowtype; v_mission public.delivery_missions%rowtype;
begin
 if v_uid is null or not private.is_admin() then raise exception 'not_authorized'; end if;
 if coalesce(auth.jwt()->>'aal','')<>'aal2' then raise exception 'admin_aal2_required'; end if;
 if p_resolution_note is null or char_length(btrim(p_resolution_note)) not between 3 and 1000 then raise exception 'resolution_note_required'; end if;
 select * into v_issue from public.delivery_mission_issues where id=p_issue_id for update;
 if not found then raise exception 'issue_not_found'; end if;
 if v_issue.status<>'open' then raise exception 'issue_already_resolved'; end if;
 update public.delivery_mission_issues set status='resolved',resolution_note=btrim(p_resolution_note),resolved_by=v_uid,resolved_at=now(),updated_at=now() where id=p_issue_id returning * into v_issue;
 select * into v_mission from public.delivery_missions where id=v_issue.mission_id;
 insert into public.delivery_mission_events(mission_id,actor_user_id,event_type,metadata)
 values(v_issue.mission_id,v_uid,'recipient_handoff_issue_resolved',jsonb_build_object('issue_id',v_issue.id,'resolution_note',v_issue.resolution_note));
 insert into public.user_notifications(user_id,event_key,title,body,deep_link) values
 (v_issue.client_user_id,'delivery-issue:'||v_issue.id||':client:resolved','Signalement traité','ColiGo a traité votre signalement : '||v_issue.resolution_note,'/client/'),
 (v_mission.driver_user_id,'delivery-issue:'||v_issue.id||':driver:resolved','Signalement traité','Le signalement lié à votre mission a été traité. Vous pouvez reprendre la procédure de confirmation.','/livreur/');
 return jsonb_build_object('ok',true,'issue_id',v_issue.id,'status','resolved');
end; $function$;
revoke all on function public.delivery_report_handoff_issue(uuid,text,text) from public,anon;
revoke all on function public.admin_resolve_delivery_mission_issue(uuid,text) from public,anon;
grant execute on function public.delivery_report_handoff_issue(uuid,text,text) to authenticated;
grant execute on function public.admin_resolve_delivery_mission_issue(uuid,text) to authenticated;
comment on table public.delivery_mission_issues is 'Client handoff issue reports. An open report blocks mission completion until an AAL2 administrator resolves it.';
