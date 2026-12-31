-- ColiGo in-app notifications for all workspaces.
create or replace function public.user_notifications_mark_read(p_notification_id uuid default null)
returns integer language plpgsql security definer set search_path = ''
as $function$
declare v_uid uuid := auth.uid(); v_count integer := 0;
begin
 if v_uid is null then raise exception 'not_authenticated'; end if;
 update public.user_notifications set read_at=coalesce(read_at,now())
 where user_id=v_uid and read_at is null and (p_notification_id is null or id=p_notification_id);
 get diagnostics v_count=row_count; return v_count;
end;
$function$;
revoke all on function public.user_notifications_mark_read(uuid) from public,anon;
grant execute on function public.user_notifications_mark_read(uuid) to authenticated;
create or replace function private.coligo_notify_order_status()
returns trigger language plpgsql security definer set search_path = ''
as $function$
declare v_owner uuid; v_kind text; v_title text; v_body text;
begin
 if tg_op<>'UPDATE' or new.status is not distinct from old.status then return new; end if;
 select e.owner_user_id,e.kind into v_owner,v_kind from public.establishments e where e.id=new.establishment_id;
 if new.status='paid' then
  if v_owner is not null then
   insert into public.user_notifications(user_id,event_key,title,body,deep_link)
   values(v_owner,'order:'||new.id::text||':merchant:paid','Nouvelle commande à confirmer','Une commande payée vient d’arriver. Ouvrez vos commandes pour la traiter.',case when v_kind='restaurant' then '/espace-restaurant/?page=commandes' else '/espace-boutique/?page=commandes' end) on conflict(event_key) do nothing;
  end if;
  insert into public.user_notifications(user_id,event_key,title,body,deep_link) values(new.user_id,'order:'||new.id::text||':client:paid','Paiement confirmé','Le paiement de votre commande a été confirmé.','/client/?page=commandes') on conflict(event_key) do nothing;
  return new;
 end if;
 v_title:=case new.status when 'confirmed' then 'Commande confirmée' when 'preparing' then 'Commande en préparation' when 'ready' then 'Commande prête' when 'delivering' then 'Commande en livraison' when 'delivered' then 'Commande livrée' when 'cancelled' then 'Commande annulée' else 'Commande mise à jour' end;
 v_body:=case new.status when 'confirmed' then 'Votre commande a été confirmée par l’établissement.' when 'preparing' then 'Votre commande est en cours de préparation.' when 'ready' then 'Votre commande est prête.' when 'delivering' then 'Votre commande est en cours de livraison.' when 'delivered' then 'Votre commande a été marquée comme livrée.' when 'cancelled' then 'Votre commande a été annulée.' else 'Le statut de votre commande a changé.' end;
 insert into public.user_notifications(user_id,event_key,title,body,deep_link) values(new.user_id,'order:'||new.id::text||':client:'||new.status,v_title,v_body,'/client/?page=commandes') on conflict(event_key) do nothing;
 return new;
end;$function$;
drop trigger if exists coligo_notify_order_status on public.orders;
create trigger coligo_notify_order_status after update of status on public.orders for each row execute function private.coligo_notify_order_status();
create or replace function private.coligo_notify_new_message()
returns trigger language plpgsql security definer set search_path = ''
as $function$
declare v_conversation public.coligo_conversations%rowtype; v_client uuid; v_other uuid; v_kind text; v_target uuid; v_link text;
begin
 select * into v_conversation from public.coligo_conversations where id=new.conversation_id;if not found then return new;end if;
 if v_conversation.kind='shop' then
  select o.user_id,e.owner_user_id,e.kind into v_client,v_other,v_kind from public.orders o join public.establishments e on e.id=o.establishment_id where o.id=v_conversation.order_id;
  v_target:=v_conversation.order_id;
  if new.sender_user_id=v_client then v_link:=case when v_kind='restaurant' then '/espace-restaurant/?page=messages&chat_kind=shop&chat_target='||v_target::text else '/espace-boutique/?page=messagerie&chat_kind=shop&chat_target='||v_target::text end;
  else v_other:=v_client;v_link:='/client/?page=messagerie&chat_kind=shop&chat_target='||v_target::text;end if;
 elsif v_conversation.kind='courier' then
  select dm.client_user_id,dm.driver_user_id into v_client,v_other from public.delivery_missions dm where dm.id=v_conversation.delivery_mission_id;v_target:=v_conversation.delivery_mission_id;
  if new.sender_user_id=v_client then v_link:='/livreur/?page=messagerie&chat_kind=courier&chat_target='||v_target::text;
  else v_other:=v_client;v_link:='/client/?page=messagerie&chat_kind=courier&chat_target='||v_target::text;end if;
 else return new;end if;
 if v_other is null or v_other=new.sender_user_id then return new;end if;
 insert into public.user_notifications(user_id,event_key,title,body,deep_link) values(v_other,'coligo-message:'||new.id::text||':recipient:'||v_other::text,'Nouveau message',left(coalesce(nullif(new.body,''),'Vous avez reçu un nouveau message.'),160),v_link) on conflict(event_key) do nothing;
 return new;
end;$function$;
drop trigger if exists coligo_notify_new_message on public.coligo_messages;
create trigger coligo_notify_new_message after insert on public.coligo_messages for each row execute function private.coligo_notify_new_message();
create or replace function private.coligo_notify_merchant_delivery()
returns trigger language plpgsql security definer set search_path = ''
as $function$
declare v_owner uuid;v_kind text;v_event text;v_title text;v_body text;
begin
 if new.order_id is null then return new;end if;
 if tg_op='UPDATE' and new.status is not distinct from old.status then return new;end if;
 select e.owner_user_id,e.kind into v_owner,v_kind from public.orders o join public.establishments e on e.id=o.establishment_id where o.id=new.order_id;
 if v_owner is null or v_owner=new.driver_user_id then return new;end if;
 v_event:=case when tg_op='INSERT' then 'assigned' else new.status end;
 v_title:=case v_event when 'assigned' then 'Livreur confirmé' when 'pickup_started' then 'Livreur en route vers le colis' when 'picked_up' then 'Colis récupéré' when 'in_transit' then 'Livraison en cours' when 'completed' then 'Livraison terminée' when 'cancelled' then 'Livraison annulée' else 'Livraison mise à jour' end;
 v_body:=case v_event when 'assigned' then 'Un livreur a été affecté à une commande de votre établissement.' when 'pickup_started' then 'Le livreur se dirige vers le point de récupération.' when 'picked_up' then 'Le colis de votre commande a été récupéré.' when 'in_transit' then 'La livraison de votre commande est en cours.' when 'completed' then 'La livraison de votre commande est terminée.' when 'cancelled' then 'La livraison liée à votre commande a été annulée.' else 'Le statut de la livraison liée à votre commande a changé.' end;
 insert into public.user_notifications(user_id,event_key,title,body,deep_link) values(v_owner,'delivery-mission:'||new.id::text||':merchant:'||v_event,v_title,v_body,case when v_kind='restaurant' then '/espace-restaurant/?page=livraisons' else '/espace-boutique/?page=livraisons' end) on conflict(event_key) do nothing;
 return new;
end;$function$;
drop trigger if exists coligo_notify_merchant_delivery on public.delivery_missions;
create trigger coligo_notify_merchant_delivery after insert or update of status on public.delivery_missions for each row execute function private.coligo_notify_merchant_delivery();