-- Correct the message notification trigger body using PostgreSQL COALESCE syntax.
create or replace function private.coligo_notify_new_message()
returns trigger language plpgsql security definer set search_path = ''
as $function$
declare v_conversation public.coligo_conversations%rowtype; v_client uuid; v_other uuid; v_kind text; v_target uuid; v_link text;
begin
 select * into v_conversation from public.coligo_conversations where id=new.conversation_id;if not found then return new;end if;
 if v_conversation.kind='shop' then
  select o.user_id,e.owner_user_id,e.kind into v_client,v_other,v_kind from public.orders o join public.establishments e on e.id=o.establishment_id where o.id=v_conversation.order_id;v_target:=v_conversation.order_id;
  if new.sender_user_id=v_client then v_link:=case when v_kind='restaurant' then '/espace-restaurant/?page=messages&chat_kind=shop&chat_target='||v_target::text else '/espace-boutique/?page=messagerie&chat_kind=shop&chat_target='||v_target::text end;
  else v_other:=v_client;v_link:='/client/?page=messagerie&chat_kind=shop&chat_target='||v_target::text;end if;
 elsif v_conversation.kind='courier' then
  select dm.client_user_id,dm.driver_user_id into v_client,v_other from public.delivery_missions dm where dm.id=v_conversation.delivery_mission_id;v_target:=v_conversation.delivery_mission_id;
  if new.sender_user_id=v_client then v_link:='/livreur/?page=messagerie&chat_kind=courier&chat_target='||v_target::text;else v_other:=v_client;v_link:='/client/?page=messagerie&chat_kind=courier&chat_target='||v_target::text;end if;
 else return new;end if;
 if v_other is null or v_other=new.sender_user_id then return new;end if;
 insert into public.user_notifications(user_id,event_key,title,body,deep_link) values(v_other,'coligo-message:'||new.id::text||':recipient:'||v_other::text,'Nouveau message',left(coalesce(nullif(new.body,''),'Vous avez reçu un nouveau message.'),160),v_link) on conflict(event_key) do nothing;
 return new;
end;$function$;