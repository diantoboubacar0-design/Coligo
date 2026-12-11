-- Restrict professional profile creation to accounts with the matching approved role.
-- Profile records always start pending and cannot self-approve.

drop policy if exists establishments_insert_owner on public.establishments;
create policy establishments_insert_owner
on public.establishments
for insert
to authenticated
with check (
  owner_user_id = (select auth.uid())
  and status = 'pending'
  and decided_at is null
  and decided_by is null
  and private.has_role((select auth.uid()), 'commerce'::public.app_role)
);

drop policy if exists driver_profiles_insert_owner on public.driver_profiles;
create policy driver_profiles_insert_owner
on public.driver_profiles
for insert
to authenticated
with check (
  user_id = (select auth.uid())
  and status = 'pending'
  and decided_at is null
  and decided_by is null
  and private.has_role((select auth.uid()), 'livreur'::public.app_role)
  and (
    (driver_type = 'public' and company_user_id is null)
    or (
      driver_type = 'private'
      and company_user_id is not null
      and exists (
        select 1
        from public.establishments e
        where e.owner_user_id = driver_profiles.company_user_id
          and e.kind = 'restaurant'
          and e.status = 'approved'
      )
    )
  )
);
