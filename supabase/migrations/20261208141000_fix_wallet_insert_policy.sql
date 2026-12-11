-- Tighten merchant_wallets insert: owner can create own wallet only with zero balances.
drop policy if exists merchant_wallets_insert_owner on public.merchant_wallets;
create policy merchant_wallets_insert_owner on public.merchant_wallets for insert
with check (
  (owner_user_id = auth.uid() and available_xof = 0 and reserved_xof = 0)
  or private.is_admin()
);
