do $$
declare
  t text;
  tables text[] := array[
    'user_roles','establishments','products','product_stock_movements','orders',
    'delivery_requests','delivery_request_offers','delivery_missions','delivery_mission_events',
    'user_notifications','coligo_conversations','coligo_messages','merchant_wallets',
    'merchant_wallet_transactions','withdrawal_requests','driver_wallets',
    'driver_wallet_transactions','driver_withdrawal_requests',
    'coligo_commission_withdrawals','saspay_wallet_snapshots'
  ];
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    raise exception 'La publication supabase_realtime est introuvable.';
  end if;
  foreach t in array tables loop
    if to_regclass(format('public.%I', t)) is not null
       and not exists (
         select 1 from pg_publication_tables
         where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
       ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;
