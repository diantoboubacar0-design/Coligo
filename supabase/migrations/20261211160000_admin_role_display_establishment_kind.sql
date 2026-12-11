-- Afficher Boutique / Restaurant depuis le type demandé du compte, sans renommer l'identifiant DB commerce.
create or replace function public.admin_list_users()
returns table(user_id uuid,email text,email_confirmed_at timestamptz,phone text,last_sign_in_at timestamptz,display_name text,suspended_at timestamptz,suspended_reason text,created_at timestamptz,roles jsonb)
language plpgsql security definer set search_path = ''
as $function$
begin
 if not private.is_admin() then raise exception 'not_authorized'; end if;
 return query
 select u.id,u.email::text,u.email_confirmed_at,u.phone::text,u.last_sign_in_at,p.display_name,p.suspended_at,p.suspended_reason,u.created_at,
 coalesce((select jsonb_agg(jsonb_build_object('role',ur.role,'status',ur.status,'requested_at',ur.requested_at,'decided_at',ur.decided_at,'decision_reason',ur.decision_reason,'establishment_kind',case when ur.role='commerce' then nullif(u.raw_user_meta_data->>'requested_establishment_kind','') else null end) order by ur.role) from public.user_roles ur where ur.user_id=u.id),'[]'::jsonb)
 from auth.users u left join public.profiles p on p.id=u.id order by u.created_at desc limit 200;
end;
$function$;
revoke all on function public.admin_list_users() from public, anon;
grant execute on function public.admin_list_users() to authenticated;
