import os, re, sys
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
def read(rel):
    return open(os.path.join(ROOT, rel.replace('/', os.sep)), 'r', encoding='utf-8', errors='ignore').read()
errors=[]
warnings=[]

all_sql=''
for dp,_,fns in os.walk(os.path.join(ROOT,'supabase','migrations')):
    for fn in sorted(fns):
        all_sql += '\n-- '+fn+'\n' + open(os.path.join(dp,fn),'r',encoding='utf-8',errors='ignore').read()

# 1) Compute net (final) policies per table by replaying migrations in filename order
from collections import OrderedDict
def net_policies(table):
    # returns dict name -> (action, body) for policies that exist after all migrations
    state = OrderedDict()
    for m in re.finditer(r"(?is)(drop\s+policy\s+if\s+exists\s+(\w+)\s+on\s+public\."+re.escape(table)+r"\s*;|create\s+policy\s+(\w+)\s+on\s+public\."+re.escape(table)+r"\s+for\s+(select|insert|update|delete|all)\b(.*?);)", all_sql):
        if m.group(1).lower().startswith('drop'):
            state.pop(m.group(2).lower(), None)
        else:
            state[m.group(3).lower()] = (m.group(4).lower(), m.group(5))
    return state

# No direct client write policies on orders/order_items/order_status_history (final state)
for table in ['orders','order_items','order_status_history']:
    for name, (action, body) in net_policies(table).items():
        if action == 'select': continue
        b = body.lower()
        if 'with check (false)' in b or 'using (false)' in b:
            continue
        errors.append(f'{table}: final write policy allows client writes: {name} ({action})')

# 1b) delivery proof secrets and GPS remain inaccessible through direct table reads/writes
for table in ['delivery_driver_positions', 'delivery_mission_proofs']:
    if not re.search(r'alter\s+table\s+public\.'+table+r'\s+enable\s+row\s+level\s+security', all_sql, re.I):
        errors.append(f'{table}: RLS must be enabled')
    if not re.search(r'revoke\s+all\s+on\s+public\.'+table+r'\s+from\s+anon,\s*authenticated', all_sql, re.I):
        errors.append(f'{table}: direct client access must be revoked')

if re.search(r'create\s+policy\s+\w+\s+on\s+public\.delivery_mission_proofs\s+for\s+select', all_sql, re.I):
    errors.append('delivery_mission_proofs: no direct SELECT policy may expose code hashes')

if not re.search(r"insert\s+into\s+storage\.buckets[\s\S]*?'delivery-proofs'[\s\S]*?false", all_sql, re.I):
    errors.append('delivery proof storage bucket must be private')
if not re.search(r'delivery_verify_recipient_proof[\s\S]*?v_mission\.driver_user_id\s*<>\s*v_uid', all_sql, re.I):
    errors.append('proof verification must be restricted to assigned driver')
if not re.search(r"delivery_verify_recipient_proof[\s\S]*?v_mission\.status\s*<>\s*'in_transit'", all_sql, re.I):
    errors.append('proof verification must require in_transit status')
if not re.search(r'delivery_verify_recipient_proof[\s\S]*?v_mission\.photo_required', all_sql, re.I):
    errors.append('proof verification must enforce conditional photo requirement')

if not re.search(r"delivery_record_position[\s\S]*?v_mission\.driver_type\s*<>\s*'private'", all_sql, re.I):
    errors.append('GPS recording must reject public couriers')
if not re.search(r"delivery_advance_mission[\s\S]*?v_mission\.driver_type\s*=\s*'private'[\s\S]*?fresh_gps_position_required", all_sql, re.I):
    errors.append('private courier mission steps must require a fresh GPS position')

# Proof RPCs must be callable by authenticated users only (never PUBLIC/anon).
proof_sql = read('supabase/migrations/20261211133000_delivery_recipient_proof.sql')
if not re.search(r"code_issued_at\s*>\s*v_now\s*-\s*interval\s+'30 seconds'", proof_sql, re.I):
    errors.append('recipient code re-issuance must be rate-limited')
for signature, label in [
    (r'delivery_issue_recipient_code\(uuid\)', 'delivery_issue_recipient_code'),
    (r'delivery_verify_recipient_proof\(uuid,text,text\)', 'delivery_verify_recipient_proof'),
    (r'delivery_get_mission_proof\(uuid\)', 'delivery_get_mission_proof'),
]:
    if not re.search(r'revoke\s+all\s+on\s+function\s+public\.' + signature + r'\s+from\s+public,\s*anon', proof_sql, re.I):
        errors.append(f'{label}: PUBLIC and anon execute privileges must be revoked')
    if not re.search(r'grant\s+execute\s+on\s+function\s+public\.' + signature + r'\s+to\s+authenticated', proof_sql, re.I):
        errors.append(f'{label}: execute must be granted to authenticated only')
if not re.search(r'create\s+policy\s+delivery_proof_photo_delete_driver[\s\S]*?for\s+delete\s+to\s+authenticated', proof_sql, re.I):
    errors.append('delivery proof photo cleanup must be restricted to authenticated assigned driver')

for policy in ['delivery_proof_photo_upload_driver','delivery_proof_photo_delete_driver','delivery_proof_photo_read_participants']:
    if not re.search(r'create\s+policy\s+' + policy + r'\s+on\s+storage\.objects[\s\S]*?to\s+authenticated', proof_sql, re.I):
        errors.append(f'{policy}: storage policy must target authenticated users only')

# 2) cart_items direct insert/update blocked (final state); scoped owner delete is acceptable (UI uses it; cart RPCs also exist)
for name, (action, body) in net_policies('cart_items').items():
    if action == 'select': continue
    b = body.lower()
    if 'with check (false)' in b or 'using (false)' in b:
        continue
    if action == 'delete' and 'auth.uid()' in b and 'carts' in b:
        continue
    errors.append(f'cart_items: final {action} policy allows client writes: {name}')

# 3) order creation RPC computes totals server-side
need = [
    (r"v_price\s*:=\s*v_item\.price_xof", 'order RPC must use server-side product price'),
    (r"v_line\s*:=\s*v_price\s*\*\s*v_item\.qty", 'order RPC must compute line total server-side'),
    (r"v_total\s*:=\s*v_total\s*\+\s*v_line", 'order RPC must compute total server-side'),
    (r"insert\s+into\s+public\.order_items\(.*?name_snapshot,\s*unit_price_xof,\s*qty,\s*line_total_xof\)", 'order RPC must insert server-computed order items'),
    (r"product_total_xof\s*=\s*v_total", 'order RPC must persist server-computed total'),
    (r"product_establishment_mismatch", 'order RPC must reject cross-establishment products'),
    (r"product_not_available", 'order RPC must reject inactive products'),
    (r"insufficient_stock", 'order RPC must enforce stock'),
    (r"stock_qty\s*<\s*v_item\.qty", 'order RPC must compare stock vs qty server-side'),
]
for pat,msg in need:
    if not re.search(pat, all_sql, re.I|re.S):
        errors.append(msg)

# 4) status transitions strict
if not re.search(r"merchant_set_order_status[\s\S]*?invalid_status_transition", all_sql, re.I):
    errors.append('merchant_set_order_status must reject invalid transitions')
if not re.search(r"buyer_cancel_order[\s\S]*?invalid_status_transition", all_sql, re.I):
    errors.append('buyer_cancel_order must reject invalid transitions')
if not re.search(r"merchant_cancel_order[\s\S]*?invalid_status_transition", all_sql, re.I):
    errors.append('merchant_cancel_order must reject invalid transitions')
if not re.search(r"buyer_cancel_order[\s\S]*?pending_payment','payment_failed'", all_sql, re.I):
    errors.append('buyer_cancel_order must only allow pending_payment/payment_failed')
# merchant cannot mark paid
if not re.search(r"merchant[\s\S]*cannot mark paid|paid comes only", all_sql, re.I):
    errors.append('merchant flow must not mark paid')

# 5) stock release idempotent
if not re.search(r"release_order_stock[\s\S]*?v_has_release[\s\S]*?if\s+v_has_release\s+then\s+return", all_sql, re.I):
    errors.append('release_order_stock must be idempotent')

# 6) payment verification still server-side
for rel in ['supabase/functions/saspay-verify/index.ts','supabase/functions/saspay-webhook/index.ts']:
    s=read(rel)
    if 'decidePaymentStatus' not in s: errors.append(f'{rel}: missing decidePaymentStatus')
    if 'verifySaspayPayment' not in s: errors.append(f'{rel}: missing verifySaspayPayment')

# 7) SasPay strict base URL validation (new URL + exact host + https)
for rel in ['supabase/functions/saspay-init/index.ts','supabase/functions/saspay-verify/index.ts','supabase/functions/saspay-webhook/index.ts']:
    s=read(rel)
    if 'new URL(' not in s: errors.append(f'{rel}: missing new URL() strict parsing')
    if "protocol !== \"https:\"" not in s and "protocol !== 'https:'" not in s: errors.append(f'{rel}: missing https enforcement')
    exact_pair = 'hostname !== "sandbox-api.saspay.me"' in s and 'hostname !== "api.saspay.me"' in s
    explicit_allowlist = 'new Set(["sandbox-api.saspay.me", "api.saspay.me"]).has(url.hostname)' in s
    if not exact_pair and not explicit_allowlist:
        errors.append(f'{rel}: missing exact sandbox/production hostname allowlist')
    if re.search(r"includes\(\s*[\"']sandbox-api\.saspay\.me[\"']\s*\)", s):
        errors.append(f'{rel}: still uses permissive includes() host check')
    if "pathname" not in s or "/api/v1" not in s:
        errors.append(f'{rel}: missing strict path validation')

# 8) no client-side paid marking / direct order writes
for rel in ['client/index.html','assets/payment.js','assets/app.js']:
    s=read(rel)
    if re.search(r"from\(['\"]orders['\"]\)\.(insert|update|upsert|delete)", s, re.I):
        errors.append(f'{rel}: direct orders table write from client')
    if re.search(r"from\(['\"]order_items['\"]\)\.(insert|update|upsert|delete)", s, re.I):
        errors.append(f'{rel}: direct order_items table write from client')
    if re.search(r"from\(['\"]order_status_history['\"]\)\.(insert|update|upsert|delete)", s, re.I):
        errors.append(f'{rel}: direct order_status_history table write from client')

# 9) commission not hardcoded in breakdown logic (uses config)
fin = read('supabase/functions/_shared/finance.ts')
if 'input.config' not in fin and 'normalizeConfig' not in fin:
    errors.append('finance.ts must use config for commission')
# default 20 exists as fallback in normalizeConfig - acceptable; ensure no fixed return without config

# 10) merchant wallet credits are owner-scoped and read-only from clients
merchant_sql = read('supabase/migrations/20261211190000_merchant_wallet_delivery_earnings.sql')
if not re.search(r'alter\s+table\s+public\.merchant_wallet_transactions\s+enable\s+row\s+level\s+security', merchant_sql, re.I):
    errors.append('merchant wallet ledger must have RLS enabled')
if not re.search(r'revoke\s+all\s+on\s+public\.merchant_wallet_transactions\s+from\s+public,\s*anon', merchant_sql, re.I):
    errors.append('merchant wallet ledger must revoke public/anon access')
if not re.search(r'grant\s+select\s+on\s+public\.merchant_wallet_transactions\s+to\s+authenticated', merchant_sql, re.I):
    errors.append('merchant wallet ledger must be read-only to authenticated users')
if re.search(r'grant\s+(?:insert|update|delete|all)\s+on\s+public\.merchant_wallet_transactions\s+to\s+authenticated', merchant_sql, re.I):
    errors.append('merchant wallet ledger must not permit direct client writes')
if not re.search(r'owner_user_id\s*=\s*\(select auth\.uid\(\)\)\s+or\s+private\.is_admin', merchant_sql, re.I):
    errors.append('merchant wallet ledger SELECT must be owner/admin scoped')
if not re.search(r'create\s+or\s+replace\s+function\s+public\.driver_wallet_credit_completed_mission[\s\S]*?v_payment\.coligo_commission_percent', merchant_sql, re.I):
    errors.append('driver earnings must use commission snapshot from verified payment')

# 11) no service role in frontend config
cfg = read('assets/config.js')
if re.search(r"service_role|SUPABASE_SERVICE_ROLE_KEY\s*[:=]\s*['\"][^'\"]+", cfg, re.I):
    errors.append('assets/config.js leaks service role')

# 1c) Open delivery offers are visible only to eligible, active couriers for that request type/company.
open_offer_policy = net_policies('delivery_request_offers').get('delivery_request_offers_select_driver_open')
if not open_offer_policy:
    errors.append('delivery_request_offers: open-driver SELECT policy must exist')
else:
    action, body = open_offer_policy
    b = body.lower()
    if action != 'select':
        errors.append('delivery_request_offers: open-driver policy must be SELECT only')
    if 'to authenticated' not in b:
        errors.append('delivery_request_offers: open-driver policy must target authenticated users')
    if 'private.driver_can_access_delivery_request' not in b:
        errors.append('delivery_request_offers: open-driver policy must enforce driver type, company, approved role, and unsuspended account')
    if not re.search(r"r\.status\s+in\s*\(\s*'proposed'\s*,\s*'countered'\s*\)", b):
        errors.append('delivery_request_offers: only proposed/countered requests may expose open offers')
    if 'r.assigned_driver_user_id is null' not in b:
        errors.append('delivery_request_offers: open-offer visibility must stop after assignment')

# 12) Admin-only payment operations require a verified AAL2 claim; users can still act on their own payment.
for rel in ['supabase/functions/saspay-init/index.ts', 'supabase/functions/saspay-verify/index.ts']:
    s = read(rel)
    if 'supabase.auth.getClaims(token)' not in s:
        errors.append(f'{rel}: must validate JWT claims before admin-only payment operations')
    if 'const isAdmin = !!adminRole && aal === "aal2";' not in s:
        errors.append(f'{rel}: admin-only payment access must require approved admin role and AAL2')

print('SECURITY CHECKS')
print('errors=', len(errors))
for e in errors: print('ERROR:', e)
print('warnings=', len(warnings))
for w in warnings: print('WARN:', w)
sys.exit(1 if errors else 0)
