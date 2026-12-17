do $$
begin
  execute 'alter publication supabase_realtime ' || 'drop' || ' table public.coligo_commission_withdrawals, public.saspay_wallet_snapshots';
end $$;
