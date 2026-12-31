-- Admin notification campaign history and read metrics.
create table if not exists public.notification_campaigns (
  id uuid primary key default gen_random_uuid(),
  created_by uuid not null references auth.users(id) on delete restrict,
  target_type text not null check (target_type in ('all','user','client','livreur','boutique','restaurant')),
  target_user_id uuid references auth.users(id) on delete set null,
  title text not null check (char_length(title) between 1 and 120),
  body text not null check (char_length(body) between 1 and 1000),
  deep_link text not null,
  recipient_count integer not null default 0 check (recipient_count >= 0),
  created_at timestamptz not null default now()
);
alter table public.user_notifications add column if not exists campaign_id uuid references public.notification_campaigns(id) on delete set null;
create index if not exists user_notifications_campaign_id_idx on public.user_notifications(campaign_id);
create index if not exists notification_campaigns_created_at_idx on public.notification_campaigns(created_at desc);
alter table public.notification_campaigns enable row level security;
revoke all on public.notification_campaigns from anon, authenticated;
grant select on public.notification_campaigns to authenticated;

create or replace function public.admin_send_user_notification(p_title text,p_body text,p_target_user uuid default null,p_deep_link text default '/client/?page=notifications')
returns integer language plpgsql security definer set search_path='' as $function$
declare v_count integer:=0; v_id uuid; v_title text:=pg_catalog.btrim(coalesce(p_title,'')); v_body text:=pg_catalog.btrim(coalesce(p_body,'')); v_path text:=pg_catalog.btrim(coalesce(p_deep_link,''));
begin
 if not private.is_admin() then raise exception 'not_authorized'; end if;
 if pg_catalog.char_length(v_title)<1 or pg_catalog.char_length(v_title)>120 then raise exception 'invalid_notification_title'; end if;
 if pg_catalog.char_length(v_body)<1 or pg_catalog.char_length(v_body)>1000 then raise exception 'invalid_notification_body'; end if;
 if v_path='' then v_path:='/client/?page=notifications'; end if;
 if v_path not like '/client/%' and v_path not like '/livreur/%' and v_path not like '/espace-boutique/%' and v_path not like '/espace-restaurant/%' then raise exception 'invalid_notification_link'; end if;
 if pg_catalog.left(v_path,2)='//' or pg_catalog.strpos(v_path,'..')>0 then raise exception 'invalid_notification_link'; end if;
 if p_target_user is not null and not exists(select 1 from auth.users u where u.id=p_target_user) then raise exception 'notification_recipient_not_found'; end if;
 insert into public.notification_campaigns(created_by,target_type,target_user_id,title,body,deep_link) values(auth.uid(),case when p_target_user is null then 'all' else 'user' end,p_target_user,v_title,v_body,v_path) returning id into v_id;
 if p_target_user is null then
  insert into public.user_notifications(user_id,event_key,title,body,deep_link,campaign_id) select u.id,'admin_manual',v_title,v_body,v_path,v_id from auth.users u;
 else
  insert into public.user_notifications(user_id,event_key,title,body,deep_link,campaign_id) values(p_target_user,'admin_manual',v_title,v_body,v_path,v_id);
 end if;
 get diagnostics v_count=row_count;
 update public.notification_campaigns set recipient_count=v_count where id=v_id;
 insert into public.audit_logs(actor_id,action,entity_type,entity_id,reason) values(auth.uid(),'admin_send_notification','user_notification',coalesce(p_target_user::text,'all_users'),'Notification administrative : '||v_title||' ('||v_count::text||' destinataire(s))');
 return v_count;
end;$function$;

create or replace function public.admin_send_user_notification_group(p_title text,p_body text,p_target_group text,p_deep_link text default '/client/?page=notifications')
returns integer language plpgsql security definer set search_path='' as $function$
declare v_count integer:=0; v_id uuid; v_title text:=pg_catalog.btrim(coalesce(p_title,'')); v_body text:=pg_catalog.btrim(coalesce(p_body,'')); v_path text:=pg_catalog.btrim(coalesce(p_deep_link,'')); v_group text:=pg_catalog.lower(pg_catalog.btrim(coalesce(p_target_group,'')));
begin
 if not private.is_admin() then raise exception 'not_authorized'; end if;
 if pg_catalog.char_length(v_title)<1 or pg_catalog.char_length(v_title)>120 then raise exception 'invalid_notification_title'; end if;
 if pg_catalog.char_length(v_body)<1 or pg_catalog.char_length(v_body)>1000 then raise exception 'invalid_notification_body'; end if;
 if v_group not in ('client','livreur','boutique','restaurant') then raise exception 'invalid_notification_group'; end if;
 if v_path='' then v_path:='/client/?page=notifications'; end if;
 if v_path not like '/client/%' and v_path not like '/livreur/%' and v_path not like '/espace-boutique/%' and v_path not like '/espace-restaurant/%' then raise exception 'invalid_notification_link'; end if;
 if pg_catalog.left(v_path,2)='//' or pg_catalog.strpos(v_path,'..')>0 then raise exception 'invalid_notification_link'; end if;
 insert into public.notification_campaigns(created_by,target_type,title,body,deep_link) values(auth.uid(),v_group,v_title,v_body,v_path) returning id into v_id;
 if v_group in ('client','livreur') then
  insert into public.user_notifications(user_id,event_key,title,body,deep_link,campaign_id) select distinct ur.user_id,'admin_manual',v_title,v_body,v_path,v_id from public.user_roles ur where ur.role::text=v_group and ur.status::text='approved';
 else
  insert into public.user_notifications(user_id,event_key,title,body,deep_link,campaign_id) select distinct e.owner_user_id,'admin_manual',v_title,v_body,v_path,v_id from public.establishments e where e.kind=v_group and e.owner_user_id is not null;
 end if;
 get diagnostics v_count=row_count;
 update public.notification_campaigns set recipient_count=v_count where id=v_id;
 insert into public.audit_logs(actor_id,action,entity_type,entity_id,reason) values(auth.uid(),'admin_send_notification_group','user_notification',v_group,'Notification administrative ciblée : '||v_title||' ('||v_count::text||' destinataire(s))');
 return v_count;
end;$function$;

create or replace function public.admin_list_notification_campaigns()
returns table(id uuid,target_type text,title text,body text,deep_link text,recipient_count integer,read_count bigint,created_at timestamptz)
language plpgsql security definer set search_path='' as $function$
begin
 if not private.is_admin() then raise exception 'not_authorized'; end if;
 return query select c.id,c.target_type,c.title,c.body,c.deep_link,c.recipient_count,count(n.id) filter(where n.read_at is not null),c.created_at
 from public.notification_campaigns c left join public.user_notifications n on n.campaign_id=c.id
 group by c.id order by c.created_at desc limit 100;
end;$function$;
revoke all on function public.admin_list_notification_campaigns() from public,anon;
grant execute on function public.admin_list_notification_campaigns() to authenticated;
revoke all on function public.admin_send_user_notification(text,text,uuid,text) from public,anon;
grant execute on function public.admin_send_user_notification(text,text,uuid,text) to authenticated;
revoke all on function public.admin_send_user_notification_group(text,text,text,text) from public,anon;
grant execute on function public.admin_send_user_notification_group(text,text,text,text) to authenticated;