
import os, re, sys
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
def read(rel):
    return open(os.path.join(ROOT, rel.replace('/', os.sep)), 'r', encoding='utf-8', errors='ignore').read()
errors=[]
warnings=[]
all_sql = ''
for base in ['supabase/migrations', 'supabase/functions']:
    for dp,_,fns in os.walk(os.path.join(ROOT, base.replace('/',os.sep))):
        for fn in fns:
            p=os.path.join(dp,fn)
            try: all_sql += '\n' + open(p,'r',encoding='utf-8',errors='ignore').read()
            except: pass

def need_file(rel, pattern, msg=None):
    s=read(rel)
    if not re.search(pattern, s, re.I|re.S):
        errors.append(msg or f'{rel}: missing {pattern}')

def need_sql(pattern, msg):
    if not re.search(pattern, all_sql, re.I|re.S):
        errors.append(msg)

# migrations presence
for rel in [
 'supabase/migrations/20261208170000_marketplace_phase2_schema.sql',
 'supabase/migrations/20261208172000_marketplace_phase2_cart_stock_rpcs.sql',
 'supabase/migrations/20261208173000_marketplace_phase2_order_rpcs.sql',
 'supabase/migrations/20261208174000_marketplace_phase2_payment_rpc.sql',
 'supabase/migrations/20261208175000_sync_payment_to_order.sql',
 'supabase/migrations/20261208180000_phase2_security_reliability_patch.sql',
 'supabase/migrations/20261208181000_phase2_hardening_orders_stock.sql',
 'supabase/migrations/20261208150000_email_only_verification_admin_aal2.sql',
 'supabase/migrations/20261212150000_require_admin_approval_for_all_accounts.sql',
 'supabase/migrations/20261212180000_signup_requested_commerce_role.sql',
 'supabase/migrations/20261208160000_admin_phase1_ops.sql',
 'supabase/migrations/20261208182000_harden_orders_rls.sql',
 'supabase/migrations/20261208184000_delivery_negotiation_and_order_expiry.sql',
 'supabase/migrations/20261208185000_lock_delivery_fee_on_prepare_payment.sql',
 'supabase/migrations/20261208190000_delivery_cancel_and_payment_lock.sql',
 'supabase/migrations/20261211120000_delivery_mission_gps_foundation.sql',
 'supabase/migrations/20261211133000_delivery_recipient_proof.sql',
 'supabase/migrations/20261211190000_merchant_wallet_delivery_earnings.sql',
 'supabase/migrations/20261211193000_driver_withdrawal_payout_failure.sql',
 'supabase/migrations/20261211200000_require_delivery_proof_before_order_delivered.sql',
 'supabase/migrations/20261211203000_require_fresh_gps_for_private_delivery_proof.sql',
 'supabase/migrations/20261211204000_enforce_private_driver_restaurant_match.sql',
 'supabase/migrations/20261211205000_link_enterprise_couriers.sql',
 'supabase/migrations/20261211206000_admin_approve_enterprise_couriers.sql',
 'supabase/migrations/20261211207000_enterprise_paid_delivery_workflow.sql',
 'supabase/migrations/20261211208000_require_approved_driver_role_for_delivery.sql',
 'supabase/migrations/20261211209000_enterprise_recipient_details.sql',
]:
    if not os.path.exists(os.path.join(ROOT, rel.replace('/',os.sep))):
        errors.append(f'missing migration: {rel}')

# key SQL guarantees
need_file('supabase/migrations/20261212150000_require_admin_approval_for_all_accounts.sql', r"insert into public\.user_roles[\s\S]*?'client', 'pending'[\s\S]*?update public\.user_roles[\s\S]*?status = 'pending'[\s\S]*?decided_by is null", 'new and legacy client accounts must require explicit admin approval')
need_file('assets/guard.js', r"email_confirmed_at[\s\S]*?status === 'approved'[\s\S]*?approval=pending", 'all guarded spaces must fail closed unless email is confirmed and the requested role is admin-approved')
need_file('supabase/migrations/20261211212000_block_suspended_account_updates.sql', r"before insert or update on public\.orders[\s\S]*?before insert or update on public\.delivery_requests", 'suspended accounts must not update their existing orders or delivery requests')
need_file('supabase/migrations/20261211211000_block_suspended_client_actions.sql', r"guard_active_account_mutations[\s\S]*?guard_active_account_carts[\s\S]*?guard_active_account_cart_items[\s\S]*?guard_active_account_orders[\s\S]*?guard_active_account_delivery_requests", 'suspended accounts must be blocked from creating carts, orders and delivery requests')
need_file('supabase/functions/saspay-init/index.ts', r"callerProfile[\s\S]*?callerProfile\.suspended_at", 'suspended accounts must not start SasPay checkout')
need_file('supabase/migrations/20261211210000_block_suspended_merchant_withdrawals.sql', r"request_withdrawal[\s\S]*?private\.has_role\(v_uid, 'commerce'[\s\S]*?approved_establishment_required", 'merchant withdrawals must reject suspended or unapproved merchant accounts')
need_sql(r'carts_one_open_per_establishment_idx', 'missing one-open-cart-per-establishment index')
need_sql(r'create\s+or\s+replace\s+function\s+public\.cart_add_item', 'missing cart_add_item RPC')
need_sql(r'create\s+or\s+replace\s+function\s+public\.marketplace_create_order_from_cart', 'missing marketplace_create_order_from_cart RPC')
need_sql(r'create\s+or\s+replace\s+function\s+public\.marketplace_prepare_payment', 'missing marketplace_prepare_payment RPC')
need_sql(r'create\s+or\s+replace\s+function\s+public\.release_order_stock', 'missing release_order_stock')
need_sql(r'payment_reference', 'missing payment_reference handling')
need_sql(r'admin_mark_driver_withdrawal_failed', 'driver payout failure must have an audited admin recovery RPC')
need_sql(r'withdrawal_payout_failed', 'driver payout failure must have a compensating wallet ledger entry')
need_file('assets/admin-app.js', r'admin_mark_driver_withdrawal_failed', 'admin UI must expose driver payout failure recovery')
need_sql(r'merchant_wallet_transactions_order_key', 'merchant earning ledger must be unique per order')
need_sql(r'merchant_wallet_credit_after_order_delivered', 'merchant wallet must credit after order delivery')
need_sql(r'verified_paid_payment_required', 'merchant earnings must require a server-verified paid payment')
need_sql(r'merchant_net_xof\s*<>\s*v_merchant_net', 'merchant net snapshot must be checked before wallet credit')
need_sql(r'guard_order_delivery_completion[\s\S]*?verified_delivery_proof_required', 'orders must require completed delivery proof before delivered status')
need_sql(r'coligo_commission_percent', 'driver settlement must use paid commission snapshot')
need_sql(r'status\s*=\s*''paid''|''paid''', 'missing paid status handling')
need_sql(r'email_confirmed_at\s+is\s+not\s+null|email_confirmed', 'missing email-confirmed guard')
need_sql(r'aal2|private\.is_admin', 'missing admin AAL2/admin guard')
need_sql(r'delivery_create_request', 'missing delivery_create_request RPC')
need_sql(r'delivery_driver_counter_offer', 'missing delivery_driver_counter_offer RPC')
need_sql(r'delivery_client_counter_offer', 'missing delivery_client_counter_offer RPC')
need_sql(r'delivery_accept_offer', 'missing delivery_accept_offer RPC')
need_sql(r'delivery_cancel_request', 'missing delivery_cancel_request RPC')
need_sql(r'auth\.uid\(\)\s+is\s+null\s+or\s+not\s+private\.is_admin', 'pending-order expiry must reject anonymous and non-admin callers')
need_sql(r'revoke\s+all\s+on\s+function\s+public\.delivery_create_request', 'delivery negotiation RPC execute grants must be restricted')
need_sql(r'delivery_fee_not_locked', 'marketplace_prepare_payment must require locked delivery fee')
need_sql(r'cannot_accept_own_offer', 'delivery accept must reject self-accept')
need_sql(r'create\s+table\s+if\s+not\s+exists\s+public\.delivery_missions', 'missing delivery mission lifecycle table')
need_sql(r'delivery_record_position[\s\S]*?fresh_gps_position_required', 'private mission steps must require fresh GPS')
need_sql(r'delivery_mission_proofs', 'missing restricted delivery proof ledger')
need_sql(r'recipient_code_hash', 'recipient code must be stored as a hash')
need_sql(r'sha256\(convert_to', 'recipient code must use SHA-256 hash')
need_sql(r'delivery_issue_recipient_code', 'missing client-only recipient code issuance RPC')
need_sql(r'delivery_verify_recipient_proof', 'missing server-side delivery proof verification RPC')
need_sql(r'delivery_get_mission_proof', 'missing participant-scoped delivery proof retrieval RPC')
need_sql(r'photo_required', 'missing conditional photo requirement')
need_sql(r'photo_requested', 'missing optional private-courier photo request flag')
need_sql(r"bucket_id\s*=\s*'delivery-proofs'", 'missing private delivery proof storage bucket policy')
need_sql(r'public\s*=\s*false', 'delivery proof bucket must be private')
need_sql(r'delivery_proof_photo_upload_driver', 'missing driver-scoped proof photo upload policy')
need_sql(r'delivery_proof_photo_read_participants', 'missing participant-scoped proof photo read policy')

# edge functions
need_file('supabase/functions/saspay-webhook/index.ts', r'HMAC|sha-?256', 'webhook: missing HMAC/sha256')
need_file('supabase/functions/saspay-webhook/index.ts', r'safeEqual|timingSafe|constant', 'webhook: missing timing-safe compare')
need_file('supabase/functions/saspay-webhook/index.ts', r'X-SasPay-Signature|signature', 'webhook: missing signature handling')
need_file('supabase/functions/saspay-webhook/index.ts', r'verify|SasPay', 'webhook: missing verification path')
need_file('supabase/functions/saspay-init/index.ts', r'orders', 'saspay-init: must read orders')
need_file('supabase/functions/saspay-verify/index.ts', r'verify|status', 'saspay-verify: missing verification logic')
need_file('supabase/functions/_shared/marketplace-payment-sync.ts', r'syncVerifiedPaidMarketplaceOrder', 'paid payment sync helper must exist')
need_file('supabase/functions/saspay-verify/index.ts', r'syncVerifiedPaidMarketplaceOrder', 'verify retries must repair marketplace order sync')
need_file('supabase/functions/saspay-webhook/index.ts', r'syncVerifiedPaidMarketplaceOrder', 'webhook retries must repair marketplace order sync')
need_file('supabase/functions/_shared/marketplace-payment-sync.ts', r'order_history_lookup_failed', 'paid order history repair must be idempotent')


need_file('supabase/migrations/20261211203000_require_fresh_gps_for_private_delivery_proof.sql', r"delivery_verify_recipient_proof[\s\S]*?driver_type\s*=\s*'private'[\s\S]*?fresh_gps_position_required", 'private delivery proof must require fresh GPS at handoff');

need_file('supabase/migrations/20261211204000_enforce_private_driver_restaurant_match.sql', r"driver_type\s*=\s*'private'[\s\S]*?kind\s+is\s+distinct\s+from\s+'restaurant'[\s\S]*?company_user_id", 'private couriers must be matched to their own approved restaurant');
need_file('supabase/migrations/20261211205000_link_enterprise_couriers.sql', r"driver_type in \('public','private','enterprise'\)[\s\S]*?list_approved_enterprise_accounts[\s\S]*?driver_can_access_delivery_request[\s\S]*?enterprise_driver_company_mismatch", 'enterprise couriers must be linked to approved enterprise accounts and restricted to their own shipments');
need_file('supabase/migrations/20261211206000_admin_approve_enterprise_couriers.sql', r"p_driver_type not in \('public','private','enterprise'\)[\s\S]*?approved_enterprise_required_for_driver", 'admin must be able to approve enterprise courier profiles only for approved enterprise accounts');
need_file('compte/index.html', r'Livreur d’entreprise[\s\S]*?list_approved_enterprise_accounts', 'driver onboarding must allow linking to an approved enterprise');
need_file('inscription/index.html', r"Nom de l'entreprise", 'enterprise signup must ask for the enterprise name');

need_file('supabase/migrations/20261211207000_enterprise_paid_delivery_workflow.sql', r"request_type in \('personal','marketplace','enterprise'\)[\s\S]*?enterprise_paid_delivery_snapshot_mismatch[\s\S]*?driver_wallet_credit_completed_mission", 'enterprise deliveries must be isolated, paid before mission creation, and credited from verified SasPay settlement')
need_file('supabase/functions/saspay-init/index.ts', r"enterprise_request_id[\s\S]*?accepted_fee_xof[\s\S]*?product_amount_xof = 0", 'SasPay init must derive enterprise delivery fee from the locked server-side request')
need_file('supabase/functions/saspay-verify/index.ts', r"enterprise_request_id[\s\S]*?ownerUserId = enterpriseRequest.client_user_id", 'SasPay verify must authorize enterprise request owner')

need_file('supabase/functions/saspay-init/index.ts', r'metadata:\s*\{\s*\.\.\.\(existing\?\.metadata \|\| \{\}\)[\s\S]*?enterprise_request_id[\s\S]*?saspay_checkout: d', 'SasPay checkout update must preserve enterprise request metadata')
need_file('supabase/functions/saspay-init/index.ts', r'metadata:\s*\{\s*\.\.\.\(existing\?\.metadata \|\| \{\}\)[\s\S]*?enterprise_request_id[\s\S]*?saspay_error: payload', 'SasPay failure update must preserve enterprise request metadata')

need_file('entreprise/index.html', r'delivery_client_counter_offer[\s\S]*?p_amount_xof:amount', 'enterprise dashboard must support client counteroffers during delivery negotiation')

need_file('supabase/migrations/20261211208000_require_approved_driver_role_for_delivery.sql', r"has_role\(p_driver_user_id,'livreur'[\s\S]*?guard_delivery_driver_role_before_lock[\s\S]*?guard_enterprise_paid_driver_role_before_paid", 'delivery access, fee lock and enterprise payment must require an approved courier role')
need_file('supabase/functions/saspay-init/index.ts', r"driverRole[\s\S]*?eq\(\"role\", \"livreur\"\)", 'enterprise checkout must recheck the linked courier approved role')

need_file('supabase/migrations/20261211209000_enterprise_recipient_details.sql', r"guard_enterprise_recipient_details_before_insert[\s\S]*?enterprise_create_delivery_request[\s\S]*?recipient_phone[\s\S]*?grant execute", 'enterprise shipments must require recipient contact and package details')
need_file('entreprise/index.html', r"enterprise_create_delivery_request[\s\S]*?p_recipient_phone[\s\S]*?p_package_description", 'enterprise form must submit recipient details through the secure RPC')
need_file('livreur/index.html', r"recipient_name,recipient_phone,package_description[\s\S]*?Destinataire", 'enterprise courier must see recipient contact and package details')

need_file('entreprise/index.html', r"delivery_get_mission_proof[\s\S]*?createSignedUrl", 'enterprise owner must be able to open the verified delivery proof photo')

# no destructive migration patterns
for dp,_,fns in os.walk(os.path.join(ROOT,'supabase','migrations')):
    for fn in fns:
        s=open(os.path.join(dp,fn),'r',encoding='utf-8',errors='ignore').read()
        if re.search(r'\b(drop\s+table|drop\s+schema|truncate\s+)\b', s, re.I):
            errors.append(f'destructive SQL in migration {fn}')

print('SQL CHECKS')
print('errors=', len(errors))
for e in errors: print('ERROR:', e)
print('warnings=', len(warnings))
for w in warnings: print('WARN:', w)
sys.exit(1 if errors else 0)
