create or replace function public.admin_review_coligo_commission_withdrawal(
  p_withdrawal_id uuid,
  p_decision text,
  p_reason text default null
)
returns void
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_admin uuid := auth.uid();
  v_req public.coligo_commission_withdrawals%rowtype;
begin
  if not private.is_admin() then raise exception 'not_authorized'; end if;
  if p_decision not in ('approved','rejected') then raise exception 'invalid_decision'; end if;

  select * into v_req
  from public.coligo_commission_withdrawals
  where id=p_withdrawal_id
  for update;

  if not found then raise exception 'withdrawal_not_found'; end if;
  if v_req.status <> 'pending_authorization' then raise exception 'invalid_status_transition'; end if;
  if p_decision='rejected' and coalesce(btrim(p_reason),'')='' then
    raise exception 'rejection_reason_required';
  end if;

  update public.coligo_commission_withdrawals
  set status=p_decision,
      reviewed_by=v_admin,
      reviewed_at=now(),
      review_reason=case when p_decision='rejected' then btrim(p_reason) else null end,
      updated_at=now()
  where id=v_req.id;

  perform private.audit(
    'coligo_commission_withdrawal.'||p_decision,
    'coligo_commission_withdrawal',
    v_req.id::text,
    p_reason,
    to_jsonb(v_req),
    jsonb_build_object('status',p_decision,'reviewed_by',v_admin)
  );
end;
$function$;

revoke all on function public.admin_review_coligo_commission_withdrawal(uuid,text,text) from public, anon;
grant execute on function public.admin_review_coligo_commission_withdrawal(uuid,text,text) to authenticated;
