-- Send a controlled reapplication email only for accounts with a rejected professional role.
-- This lookup is callable only by the trusted Edge Function service role.
create table if not exists private.signup_email_notice_log (
  user_id uuid primary key references auth.users(id) on delete cascade,
  last_sent_at timestamptz not null default now()
);
alter table private.signup_email_notice_log enable row level security;
revoke all on table private.signup_email_notice_log from public, anon, authenticated;

create or replace function public.claim_rejected_signup_email_notice(p_email text)
returns text
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_user_id uuid;
  v_role_label text;
  v_last_sent_at timestamptz;
begin
  if p_email is null or length(btrim(p_email)) > 320 or position('@' in p_email) < 2 then
    return null;
  end if;

  select u.id
    into v_user_id
  from auth.users u
  where lower(u.email) = lower(btrim(p_email))
  limit 1;

  if v_user_id is null then
    return null;
  end if;

  select case
      when ur.role::text = 'commerce' and ur.requested_establishment_kind = 'boutique' then 'Boutique'
      when ur.role::text = 'commerce' and ur.requested_establishment_kind = 'restaurant' then 'Restaurant'
      when ur.role::text = 'livreur' then 'Livreur'
      when ur.role::text = 'entreprise' then 'Entreprise'
      else null
    end
    into v_role_label
  from public.user_roles ur
  where ur.user_id = v_user_id
    and ur.status::text = 'rejected'
    and ur.role::text in ('commerce', 'livreur', 'entreprise')
  order by ur.decided_at desc nulls last, ur.requested_at desc
  limit 1;

  if v_role_label is null then
    return null;
  end if;

  select l.last_sent_at
    into v_last_sent_at
  from private.signup_email_notice_log l
  where l.user_id = v_user_id;

  if v_last_sent_at is not null and v_last_sent_at > now() - interval '15 minutes' then
    return null;
  end if;

  insert into private.signup_email_notice_log(user_id, last_sent_at)
  values (v_user_id, now())
  on conflict (user_id) do update set last_sent_at = excluded.last_sent_at;

  return v_role_label;
end
$function$;

revoke all on function public.claim_rejected_signup_email_notice(text) from public, anon, authenticated;
grant execute on function public.claim_rejected_signup_email_notice(text) to service_role;
