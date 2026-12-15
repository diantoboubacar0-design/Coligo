
import os, re, sys
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
def read(rel):
    return open(os.path.join(ROOT, rel.replace('/', os.sep)), 'r', encoding='utf-8', errors='ignore').read()
errors=[]
warnings=[]

def need(rel, pattern, msg=None):
    s=read(rel)
    if not re.search(pattern, s, re.I|re.S):
        errors.append(msg or f'{rel}: missing pattern {pattern}')

def forbid(rel, pattern, msg=None):
    s=read(rel)
    if re.search(pattern, s, re.I|re.S):
        errors.append(msg or f'{rel}: forbidden pattern {pattern}')

# Personal delivery payment target
need('client/index.html', r"data-pay-personal|payPersonalDelivery", 'client: assigned personal deliveries must expose a dedicated payment action')
need('client/index.html', r"delivery_requests[\s\S]*?request_type", 'client: payment target must be resolved from the clicked mission request')
need('supabase/functions/saspay-init/index.ts', r"already_paid:\s*true", 'saspay-init: repeated payment requests must report an already verified payment without a new checkout')
need('client/index.html', r"paymentStateByRequest[\s\S]*?saspay-verify", 'client: personal delivery payment action must be gated by server verification')
need('supabase/functions/saspay-verify/index.ts', r"metadata\?\.personal_request_id", 'saspay-verify: personal delivery owner must be authorized for verification')
need('supabase/functions/saspay-webhook/index.ts', r"pick\(body\?\.metadata,\s*\"reference\"", 'webhook: ColiGo metadata reference must take precedence over SasPay transaction reference')
need('supabase/functions/saspay-webhook/index.ts', r"api\.saspay\.me.*sk_live_", 'webhook: LIVE API host must be paired with a LIVE secret key')
forbid('supabase/functions/saspay-webhook/index.ts', r'hostname !== "sandbox-api\.saspay\.me"\s*\)\s*return', 'webhook: must not be sandbox-only')


# Client flow
need('client/index.html', r"cart_add_item", 'client: cart add must use RPC cart_add_item')
need('client/index.html', r"marketplace_create_order_from_cart", 'client: order creation must use RPC marketplace_create_order_from_cart')
need('client/index.html', r"marketplace_prepare_payment", 'client: payment prep must use RPC marketplace_prepare_payment')
need('client/index.html', r"functions/v1/saspay-init|/functions/v1/saspay-init", 'client: must call saspay-init')
# delivery fee is negotiated via RPC; UI must not force a fixed default fee
need('client/index.html', r"delivery_create_request|delivery_client_counter_offer", 'client: delivery negotiation RPCs must be wired')
need('client/index.html', r"delivery_accept_offer", 'client: delivery accept RPC must be wired')
need('client/index.html', r"delivery_cancel_request", 'client: delivery cancel/refuse RPC must be wired')
need('client/index.html', r"delivery_fee_locked", 'client: payment must be gated on locked delivery fee')
need('client/index.html', r"delivery_get_mission_proof|createSignedUrl", 'client: verified delivery photo proof must be viewable by the client')
need('client/index.html', r"nego-photo-required|p_photo_requested", 'client: optional private courier photo request must be selectable')
forbid('client/index.html', r"from\('orders'\)\.insert", 'client: must not insert orders directly')
forbid('client/index.html', r"from\('order_items'\)\.insert", 'client: must not insert order_items directly')
forbid('client/index.html', r"\.update\(\{[^}]*status", 'client: must not update order status directly')

# Merchant flow
need('assets/merchant-app.js', r"merchant_adjust_stock", 'merchant: stock changes must use RPC')
need('assets/merchant-app.js', r"merchant_set_order_status|merchant_cancel_order", 'merchant: order transitions must use RPC')
need('assets/merchant-app.js', r"owner_user_id", 'merchant: establishment scoped by owner')
need('assets/merchant-app.js', r"status\s*:\s*'pending'", 'merchant: new establishment must be pending')
forbid('assets/merchant-app.js', r"status\s*:\s*'approved'", 'merchant: must not self-approve establishment')

# Admin flow
need('assets/admin-app.js', r"admin_decide_role_request|admin_decide_role", 'admin: role decisions must use RPC')
need('assets/admin-app.js', r"admin_decide_establishment", 'admin: establishment decisions must use RPC')
need('assets/guard.js', r"requireAAL2", 'guard: AAL2 guard support required')
need('admin/index.html', r"admin-app\.js", 'admin page: must load admin-app.js (guarded)')

# Auth/signup
need('inscription/index.html', r"requested_establishment_kind", 'signup: must store requested_establishment_kind')
txt=read('compte/index.html')
if not re.search(r"request_role", txt) or not re.search(r"p_role\s*:\s*role", txt):
    errors.append('compte: request_role must use parsed commerce role')
need('inscription/index.html', r"requested_role:\s*role", 'signup: selected parsed role must be stored in signup metadata')
need('inscription/index.html', r"requested_establishment_kind:\s*establishment_kind", 'signup: selected establishment kind must be stored in signup metadata')
forbid('inscription/index.html', r"p_role\s*:\s*'boutique'|p_role\s*:\s*'restaurant'", 'signup: must not send boutique/restaurant as role')

# Professional account requests must preserve the distinct establishment kind
need('compte/index.html', r'<option\s+value="commerce:boutique"', 'compte: boutique must be a separate role-request choice')
need('compte/index.html', r'<option\s+value="commerce:restaurant"', 'compte: restaurant must be a separate role-request choice')
need('compte/index.html', r"requested_establishment_kind", 'compte: selected establishment kind must be saved in user metadata')

# Payments
need('assets/payment.js', r"saspay-init", 'payment: must call saspay-init')
need('assets/payment.js', r"saspay-verify", 'payment: must call verify endpoint')
forbid('assets/payment.js', r"from\('orders'\)\.update\(\{[^}]*status\s*:\s*'paid'", 'payment: must not mark order paid client-side')

print('FLOW CHECKS')
print('errors=', len(errors))
for e in errors: print('ERROR:', e)
print('warnings=', len(warnings))
for w in warnings: print('WARN:', w)
sys.exit(1 if errors else 0)
