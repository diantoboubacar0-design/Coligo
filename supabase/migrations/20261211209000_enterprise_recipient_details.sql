-- Require real recipient contact details for enterprise deliveries.
alter table public.delivery_requests
  add column if not exists recipient_name text,
  add column if not exists recipient_phone text,
  add column if not exists package_description text;

create or replace function private.guard_enterprise_recipient_details()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if new.request_type='enterprise' then
    if nullif(btrim(coalesce(new.recipient_name,'')),'') is null
       or char_length(btrim(new.recipient_name))<2
       or char_length(btrim(new.recipient_name))>120
       or nullif(btrim(coalesce(new.recipient_phone,'')),'') is null
       or char_length(btrim(new.recipient_phone))<6
       or char_length(btrim(new.recipient_phone))>32
       or btrim(new.recipient_phone) !~ '^[+0-9 ()-]+$'
       or nullif(btrim(coalesce(new.package_description,'')),'') is null
       or char_length(btrim(new.package_description))>500 then
      raise exception 'enterprise_recipient_details_required';
    end if;
  end if;
  return new;
end;
$function$;
revoke all on function private.guard_enterprise_recipient_details() from public,anon,authenticated;

drop trigger if exists guard_enterprise_recipient_details_before_insert on public.delivery_requests;
create trigger guard_enterprise_recipient_details_before_insert
before insert on public.delivery_requests
for each row execute function private.guard_enterprise_recipient_details();

create or replace function public.enterprise_create_delivery_request(
  p_pickup_address text,
  p_dropoff_address text,
  p_recipient_name text,
  p_recipient_phone text,
  p_package_description text,
  p_proposed_fee_xof integer,
  p_photo_requested boolean default false
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_req public.delivery_requests%rowtype;
  v_fee integer := coalesce(p_proposed_fee_xof,0);
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  if not private.has_role(v_uid,'entreprise'::public.app_role) then
    raise exception 'approved_enterprise_role_required';
  end if;
  if exists(select 1 from public.profiles p where p.id=v_uid and p.suspended_at is not null) then
    raise exception 'account_suspended';
  end if;
  if v_fee<=0 then raise exception 'positive_delivery_offer_required'; end if;
  if nullif(btrim(coalesce(p_pickup_address,'')),'') is null
     or char_length(btrim(p_pickup_address))>500
     or nullif(btrim(coalesce(p_dropoff_address,'')),'') is null
     or char_length(btrim(p_dropoff_address))>500 then
    raise exception 'valid_pickup_and_dropoff_required';
  end if;
  if nullif(btrim(coalesce(p_recipient_name,'')),'') is null
     or char_length(btrim(p_recipient_name))<2
     or char_length(btrim(p_recipient_name))>120
     or nullif(btrim(coalesce(p_recipient_phone,'')),'') is null
     or char_length(btrim(p_recipient_phone))<6
     or char_length(btrim(p_recipient_phone))>32
     or btrim(p_recipient_phone) !~ '^[+0-9 ()-]+$'
     or nullif(btrim(coalesce(p_package_description,'')),'') is null
     or char_length(btrim(p_package_description))>500 then
    raise exception 'enterprise_recipient_details_required';
  end if;

  insert into public.delivery_requests(
    order_id,client_user_id,assigned_driver_user_id,pickup_address,dropoff_address,
    status,proposed_fee_xof,current_offer_xof,current_offer_by,photo_requested,request_type,
    recipient_name,recipient_phone,package_description
  ) values (
    null,v_uid,null,btrim(p_pickup_address),btrim(p_dropoff_address),
    'proposed',v_fee,v_fee,'client',coalesce(p_photo_requested,false),'enterprise',
    btrim(p_recipient_name),btrim(p_recipient_phone),btrim(p_package_description)
  ) returning * into v_req;

  insert into public.delivery_request_offers(request_id,actor_user_id,actor_role,kind,amount_xof,note)
  values(v_req.id,v_uid,'client','propose',v_fee,null);

  return jsonb_build_object(
    'request_id',v_req.id,'request_type',v_req.request_type,'status',v_req.status,
    'current_offer_xof',v_req.current_offer_xof,'fee_locked',v_req.fee_locked
  );
end;
$function$;
revoke all on function public.enterprise_create_delivery_request(text,text,text,text,text,integer,boolean) from public,anon;
grant execute on function public.enterprise_create_delivery_request(text,text,text,text,text,integer,boolean) to authenticated;
