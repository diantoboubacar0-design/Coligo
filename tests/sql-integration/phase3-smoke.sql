-- Execute after bootstrap.sql and the three Phase 3 prerequisite migrations.
-- This file runs in an isolated disposable PostgreSQL database only.

create temp table phase3_test_ids (private_mission uuid, private_driver uuid, client_user uuid, other_user uuid);
grant select on phase3_test_ids to authenticated;

do $phase3$
declare
  v_client constant uuid := '00000000-0000-0000-0000-000000000001';
  v_public_driver constant uuid := '00000000-0000-0000-0000-000000000002';
  v_private_driver constant uuid := '00000000-0000-0000-0000-000000000003';
  v_company constant uuid := '00000000-0000-0000-0000-000000000004';
  v_other constant uuid := '00000000-0000-0000-0000-000000000005';
  v_restaurant constant uuid := '10000000-0000-0000-0000-000000000001';
  v_boutique constant uuid := '10000000-0000-0000-0000-000000000002';
  v_restaurant_order constant uuid := '20000000-0000-0000-0000-000000000001';
  v_boutique_order constant uuid := '20000000-0000-0000-0000-000000000002';
  v_private_boutique_order constant uuid := '20000000-0000-0000-0000-000000000003';
  v_request uuid;
  v_mission uuid;
  v_code text;
  v_photo_path text;
  v_result jsonb;
  v_proof jsonb;
  v_bucket_public boolean;
  v_i integer;
begin
  insert into auth.users(id,email) values
    (v_client,'client@test.invalid'),
    (v_public_driver,'public-driver@test.invalid'),
    (v_private_driver,'private-driver@test.invalid'),
    (v_company,'company@test.invalid'),
    (v_other,'other@test.invalid');

  insert into public.establishments(id,kind) values
    (v_restaurant,'restaurant'),
    (v_boutique,'boutique');

  insert into public.driver_profiles(user_id,driver_type,status,company_user_id) values
    (v_public_driver,'public','approved',null),
    (v_private_driver,'private','approved',v_company);

  insert into public.orders(id,reference,user_id,establishment_id,status,product_total_xof)
  values
    (v_restaurant_order,'TEST-RESTAURANT',v_client,v_restaurant,'pending_payment',2500),
    (v_boutique_order,'TEST-BOUTIQUE',v_client,v_boutique,'pending_payment',1800),
    (v_private_boutique_order,'TEST-PRIVATE-BOUTIQUE',v_client,v_boutique,'pending_payment',2100);

  -- Private restaurant mission: mutual fee agreement creates a mission and requires GPS + photo.
  perform set_config('request.jwt.claim.sub',v_client::text,true);
  v_result := public.delivery_create_request(
    v_restaurant_order, 900, 'Collecte restaurant', 'Adresse client', v_private_driver
  );
  v_request := (v_result->>'request_id')::uuid;

  perform set_config('request.jwt.claim.sub',v_private_driver::text,true);
  v_result := public.delivery_accept_offer(v_request);
  select id into v_mission from public.delivery_missions where request_id=v_request;
  if v_mission is null then raise exception 'SMOKE_FAIL: mission not created after fee lock'; end if;
  if not (select photo_required from public.delivery_missions where id=v_mission) then
    raise exception 'SMOKE_FAIL: private restaurant mission must require photo';
  end if;

  perform public.delivery_record_position(v_mission,12.345,-1.234,8);
  perform public.delivery_advance_mission(v_mission,'pickup_started');
  perform public.delivery_record_position(v_mission,12.346,-1.235,7);
  perform public.delivery_advance_mission(v_mission,'picked_up');
  perform public.delivery_record_position(v_mission,12.347,-1.236,6);
  perform public.delivery_advance_mission(v_mission,'in_transit');

  perform set_config('request.jwt.claim.sub',v_client::text,true);
  v_result := public.delivery_issue_recipient_code(v_mission);
  v_code := v_result->>'recipient_code';
  if length(v_code) <> 12 then raise exception 'SMOKE_FAIL: recipient code length is not 12'; end if;

  v_photo_path := v_mission::text||'/'||v_private_driver::text||'/proof.jpg';
  insert into storage.objects(bucket_id,name) values ('delivery-proofs',v_photo_path);

  perform set_config('request.jwt.claim.sub',v_private_driver::text,true);
  v_result := public.delivery_verify_recipient_proof(v_mission,v_code,v_photo_path);
  if coalesce((v_result->>'ok')::boolean,false) is not true
     or v_result->>'status' <> 'completed' then
    raise exception 'SMOKE_FAIL: private restaurant proof did not complete mission: %',v_result;
  end if;

  perform set_config('request.jwt.claim.sub',v_client::text,true);
  v_proof := public.delivery_get_mission_proof(v_mission);
  if v_proof->>'photo_path' <> v_photo_path
     or coalesce((v_proof->>'photo_attached')::boolean,false) is not true then
    raise exception 'SMOKE_FAIL: client cannot retrieve verified photo metadata';
  end if;

  insert into phase3_test_ids values (v_mission,v_private_driver,v_client,v_other);

  perform set_config('request.jwt.claim.sub',v_other::text,true);
  begin
    perform public.delivery_get_mission_proof(v_mission);
    raise exception 'SMOKE_FAIL: unrelated user read mission proof';
  exception when others then
    if sqlerrm <> 'not_authorized' then raise; end if;
  end;

  -- Public courier: even an explicit photo request is ignored; GPS and photo stay disabled.

  perform set_config('request.jwt.claim.sub',v_client::text,true);
  v_result := public.delivery_create_request(
    v_boutique_order, 700, 'Collecte boutique', 'Adresse client', v_public_driver, true
  );
  v_request := (v_result->>'request_id')::uuid;

  perform set_config('request.jwt.claim.sub',v_public_driver::text,true);
  perform public.delivery_accept_offer(v_request);
  select id into v_mission from public.delivery_missions where request_id=v_request;
  if (select photo_required from public.delivery_missions where id=v_mission) then
    raise exception 'SMOKE_FAIL: public boutique mission unexpectedly requires photo';
  end if;

  begin
    perform public.delivery_record_position(v_mission,12.3,-1.2,10);
    raise exception 'SMOKE_FAIL: public courier GPS was accepted';
  exception when others then
    if sqlerrm <> 'gps_not_required_for_public_driver' then raise; end if;
  end;

  perform public.delivery_advance_mission(v_mission,'pickup_started');
  perform public.delivery_advance_mission(v_mission,'picked_up');
  perform public.delivery_advance_mission(v_mission,'in_transit');

  perform set_config('request.jwt.claim.sub',v_client::text,true);
  v_result := public.delivery_issue_recipient_code(v_mission);
  v_code := v_result->>'recipient_code';

  perform set_config('request.jwt.claim.sub',v_public_driver::text,true);
  for v_i in 1..5 loop
    v_result := public.delivery_verify_recipient_proof(v_mission,'WRONG-CODE-123',null);
    if coalesce((v_result->>'ok')::boolean,true) is not false then
      raise exception 'SMOKE_FAIL: incorrect recipient code was accepted';
    end if;
  end loop;

  perform set_config('request.jwt.claim.sub',v_client::text,true);
  begin
    perform public.delivery_issue_recipient_code(v_mission);
    raise exception 'SMOKE_FAIL: code reissue bypassed 30-second rate limit';
  exception when others then
    if sqlerrm <> 'please_wait_before_regenerating_code' then raise; end if;
  end;

  update public.delivery_mission_proofs
  set code_issued_at=now()-interval '31 seconds'
  where mission_id=v_mission;
  v_result := public.delivery_issue_recipient_code(v_mission);
  v_code := v_result->>'recipient_code';

  perform set_config('request.jwt.claim.sub',v_public_driver::text,true);
  v_result := public.delivery_verify_recipient_proof(v_mission,v_code,null);
  if coalesce((v_result->>'ok')::boolean,false) is not true
     or v_result->>'status' <> 'completed' then
    raise exception 'SMOKE_FAIL: public courier code-only proof failed: %',v_result;
  end if;

  -- Private company-linked courier can require photo on a non-restaurant delivery when requested.
  perform set_config('request.jwt.claim.sub',v_client::text,true);
  v_result := public.delivery_create_request(
    v_private_boutique_order, 650, 'Collecte entreprise', 'Adresse client', v_private_driver, true
  );
  v_request := (v_result->>'request_id')::uuid;
  perform set_config('request.jwt.claim.sub',v_private_driver::text,true);
  perform public.delivery_accept_offer(v_request);
  select id into v_mission from public.delivery_missions where request_id=v_request;
  if not (select photo_required from public.delivery_missions where id=v_mission) then
    raise exception 'SMOKE_FAIL: explicit photo request for private company courier was ignored';
  end if;

  select public into v_bucket_public from storage.buckets where id='delivery-proofs';
  if v_bucket_public is distinct from false then
    raise exception 'SMOKE_FAIL: delivery proof bucket is not private';
  end if;

  if has_table_privilege('authenticated','public.delivery_driver_positions','SELECT')
     or has_table_privilege('authenticated','public.delivery_driver_positions','INSERT')
     or has_table_privilege('authenticated','public.delivery_mission_proofs','SELECT') then
    raise exception 'SMOKE_FAIL: direct GPS or proof ledger table access is granted';
  end if;

  if not has_function_privilege('authenticated','public.delivery_get_mission_proof(uuid)','EXECUTE')
     or has_function_privilege('anon','public.delivery_get_mission_proof(uuid)','EXECUTE') then
    raise exception 'SMOKE_FAIL: proof retrieval RPC grants are incorrect';
  end if;

  if not has_function_privilege('authenticated','public.delivery_create_request(uuid,integer,text,text,uuid,boolean)','EXECUTE')
     or has_function_privilege('anon','public.delivery_create_request(uuid,integer,text,text,uuid,boolean)','EXECUTE')
     or not has_function_privilege('authenticated','public.delivery_driver_counter_offer(uuid,integer,text)','EXECUTE')
     or has_function_privilege('anon','public.delivery_driver_counter_offer(uuid,integer,text)','EXECUTE')
     or not has_function_privilege('authenticated','public.delivery_client_counter_offer(uuid,integer,text)','EXECUTE')
     or has_function_privilege('anon','public.delivery_client_counter_offer(uuid,integer,text)','EXECUTE')
     or not has_function_privilege('authenticated','public.delivery_accept_offer(uuid)','EXECUTE')
     or has_function_privilege('anon','public.delivery_accept_offer(uuid)','EXECUTE')
     or not has_function_privilege('authenticated','public.delivery_cancel_request(uuid,text)','EXECUTE')
     or has_function_privilege('anon','public.delivery_cancel_request(uuid,text)','EXECUTE')
     or not has_function_privilege('authenticated','public.marketplace_prepare_payment(uuid,integer)','EXECUTE')
     or has_function_privilege('anon','public.marketplace_prepare_payment(uuid,integer)','EXECUTE')
     or not has_function_privilege('authenticated','public.expire_stale_pending_orders(integer)','EXECUTE')
     or has_function_privilege('anon','public.expire_stale_pending_orders(integer)','EXECUTE') then
    raise exception 'SMOKE_FAIL: delivery RPC grants are not authenticated-only';
  end if;

  perform set_config('request.jwt.claim.sub',v_other::text,true);
  begin
    perform public.expire_stale_pending_orders(30);
    raise exception 'SMOKE_FAIL: non-admin user executed pending-order expiry';
  exception when others then
    if sqlerrm <> 'not_authorized' then raise; end if;
  end;

  raise notice 'PHASE3_SQL_SMOKE_OK: private GPS+photo, public code-only, authorization, rate limit, and grants';
end $phase3$;
-- Exercise Storage RLS as the authenticated Postgres role, not as the table owner.
update public.delivery_missions
set status='in_transit'
where id=(select private_mission from phase3_test_ids);

select set_config('request.jwt.claim.sub',(select private_driver::text from phase3_test_ids),false);
set role authenticated;
insert into storage.objects(bucket_id,name)
select 'delivery-proofs', private_mission::text||'/'||private_driver::text||'/rls-upload.jpg'
from phase3_test_ids;

select set_config('request.jwt.claim.sub',(select client_user::text from phase3_test_ids),false);
do $storage_read$
declare v_count integer;
begin
  select count(*) into v_count
  from storage.objects
  where bucket_id='delivery-proofs' and name like '%/rls-upload.jpg';
  if v_count <> 1 then raise exception 'SMOKE_FAIL: client participant cannot read proof photo'; end if;
end $storage_read$;

select set_config('request.jwt.claim.sub',(select other_user::text from phase3_test_ids),false);
do $storage_unauth$
declare v_count integer;
begin
  select count(*) into v_count
  from storage.objects
  where bucket_id='delivery-proofs' and name like '%/rls-upload.jpg';
  if v_count <> 0 then raise exception 'SMOKE_FAIL: unrelated user can read proof photo'; end if;
end $storage_unauth$;

select set_config('request.jwt.claim.sub',(select private_driver::text from phase3_test_ids),false);
do $storage_delete$
declare v_deleted integer;
begin
  delete from storage.objects
  where bucket_id='delivery-proofs' and name like '%/rls-upload.jpg';
  get diagnostics v_deleted = row_count;
  if v_deleted <> 1 then raise exception 'SMOKE_FAIL: assigned driver cannot delete own pending proof photo'; end if;
end $storage_delete$;
reset role;
