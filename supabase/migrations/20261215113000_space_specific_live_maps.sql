-- Scoped live map access for each ColiGo workspace.
-- Coordinates are returned only for missions the authenticated workspace may follow.
create or replace function public.delivery_list_space_live_positions()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_is_admin boolean := false;
  v_result jsonb;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;

  v_is_admin := private.is_admin();
  if v_is_admin and coalesce(auth.jwt()->>'aal','') <> 'aal2' then
    raise exception 'aal2_required';
  end if;

  if not v_is_admin
     and not private.has_role(v_uid,'livreur'::public.app_role)
     and not private.has_role(v_uid,'commerce'::public.app_role)
     and not private.has_role(v_uid,'entreprise'::public.app_role) then
    raise exception 'not_authorized';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'mission_id', m.id,
    'status', m.status,
    'latitude', p.latitude,
    'longitude', p.longitude,
    'recorded_at', p.recorded_at
  ) order by p.recorded_at desc), '[]'::jsonb)
  into v_result
  from public.delivery_missions m
  join lateral (
    select pos.latitude, pos.longitude, pos.recorded_at
    from public.delivery_driver_positions pos
    where pos.mission_id = m.id
      and pos.driver_user_id = m.driver_user_id
    order by pos.recorded_at desc
    limit 1
  ) p on true
  where m.status in ('assigned','pickup_started','picked_up','in_transit')
    and p.recorded_at >= now() - interval '90 seconds'
    and (
      v_is_admin
      or (
        private.has_role(v_uid,'livreur'::public.app_role)
        and m.driver_user_id = v_uid
      )
      or (
        private.has_role(v_uid,'commerce'::public.app_role)
        and exists (
          select 1
          from public.orders o
          join public.establishments e on e.id = o.establishment_id
          where o.id = m.order_id
            and e.owner_user_id = v_uid
        )
      )
      or (
        private.has_role(v_uid,'entreprise'::public.app_role)
        and m.client_user_id = v_uid
        and exists (
          select 1 from public.delivery_requests r
          where r.id = m.request_id and r.client_user_id = v_uid
        )
      )
    );

  return v_result;
end;
$function$;

revoke all on function public.delivery_list_space_live_positions() from public, anon;
grant execute on function public.delivery_list_space_live_positions() to authenticated;

comment on function public.delivery_list_space_live_positions() is
  'Returns fresh live mission coordinates only to the assigned driver, owning merchant, owning enterprise client, or AAL2 administrator; no driver identity is exposed.';
