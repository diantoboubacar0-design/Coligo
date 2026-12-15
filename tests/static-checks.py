import json, os, re, sys

ROOT = os.path.dirname(os.path.abspath(__file__))
# allow running from tests/
if os.path.basename(ROOT) == 'tests':
    ROOT = os.path.dirname(ROOT)

def read(rel):
    return open(os.path.join(ROOT, rel.replace('/', os.sep)), 'r', encoding='utf-8', errors='ignore').read()

errors = []
warnings = []

# 1) client catalog columns must match schema
client = read('client/index.html')
for bad in ["select('id,name,type,city,delivery_available')", "select('id,name,description,price_xof,stock_qty,unit_label,is_active')", 'p.unit_label']:
    if bad in client:
        errors.append(f'client/index.html still contains schema-mismatched token: {bad}')

# 2) no orange money / sms otp reintroduced in UI/auth pages
scan_files = [
    'index.html','client/index.html','inscription/index.html','compte/index.html','connexion/index.html',
    'connexion/mot-de-passe-oublie.html','connexion/reinitialiser.html','livreur/index.html','entreprise/index.html',
    'espace-boutique/index.html','espace-restaurant/index.html','admin/index.html',
    'assets/app.js','assets/supabase-client.js','assets/guard.js','assets/merchant-app.js','assets/admin-app.js','assets/payment.js'
]
for rel in scan_files:
    if not os.path.exists(os.path.join(ROOT, rel.replace('/',os.sep))):
        continue
    s = read(rel).lower()
    if 'orange money' in s or 'orangemoney' in s:
        # allow explicit exclusion notice (e.g. "Orange Money exclu")
        if 'exclu' not in s:
            errors.append(f'{rel}: contains Orange Money reference')
    if 'sms otp' in s or 'vérification sms' in s or 'verification sms' in s:
        # allow historical mention only in docs; UI files should not advertise sms otp
        if rel != 'docs/ETAT_AVANCEMENT.md':
            # explicit abandonment notice is acceptable
            if 'abandonn' not in s and 'ne sont plus' not in s:
                errors.append(f'{rel}: contains SMS OTP reference')

# 3) request_role must not be called with boutique/restaurant
for rel in ['inscription/index.html','compte/index.html']:
    s = read(rel)
    if "request_role('boutique')" in s or 'request_role("boutique")' in s or "request_role('restaurant')" in s:
        errors.append(f'{rel}: request_role called with boutique/restaurant (must be commerce)')
    if "p_role: 'boutique'" in s or "p_role: 'restaurant'" in s:
        errors.append(f'{rel}: p_role boutique/restaurant found')

# 4) role mapping present
insc = read('inscription/index.html')
if "commerce:boutique" not in insc or "commerce:restaurant" not in insc:
    errors.append('inscription/index.html missing Boutique/Restaurant selection values')
if "roleHome" not in read('connexion/index.html'):
    errors.append('connexion/index.html missing roleHome redirect')

# 4a) approved professional accounts must be able to create pending real profiles
account = read('compte/index.html')
for marker in [
    'professional-profile-setup', 'establishment-form', 'driver-form',
    "from('establishments').insert(", "from('driver_profiles').insert(",
    "status:'pending'", "requested_establishment_kind"
]:
    if marker not in account:
        errors.append(f'compte/index.html: missing professional profile onboarding marker: {marker}')

profile_policy = read('supabase/migrations/20261211161145_professional_profile_owner_policies.sql')
for marker in [
    "private.has_role((select auth.uid()), 'commerce'::public.app_role)",
    "private.has_role((select auth.uid()), 'livreur'::public.app_role)",
    "e.kind = 'restaurant'", "e.status = 'approved'",
    "decided_at is null", "decided_by is null"
]:
    if marker not in profile_policy:
        errors.append(f'professional profile RLS migration missing required guard: {marker}')

# 4b) server-side payment authz must be present
for rel, needle in [
    ('supabase/functions/saspay-init/index.ts','Authorization'),
    ('supabase/functions/saspay-init/index.ts','getUser(token)'),
    ('supabase/functions/saspay-init/index.ts','Math.max(0, Math.round(Number(linkedOrder.product_total_xof'),
    ('supabase/functions/saspay-init/index.ts','ord.user_id !== caller.id && !isAdmin'),
    ('supabase/functions/saspay-verify/index.ts','Authorization'),
    ('supabase/functions/saspay-verify/index.ts','getUser(token)'),
    ('supabase/functions/saspay-verify/index.ts','ownerUserId === caller.id'),
    ('supabase/functions/saspay-verify/index.ts','Commande introuvable.'),
    ('client/index.html',"functions/v1/saspay-init"),
    ('assets/payment.js',"postFn('saspay-init'"),
]:
    if needle not in read(rel):
        errors.append(f'{rel}: missing required security marker: {needle}')

# 4c) customer marketplace must expose approved establishments and global catalog search
for marker in [
    ".eq('status','approved')",
    'market-search-form', 'market-search-results',
    'async function searchMarketplace(term)',
    ".in('establishment_id', allShops.map(s=>s.id))",
    "cart_add_item"
]:
    if marker not in client:
        errors.append(f'client/index.html: missing marketplace catalog/search marker: {marker}')
if ".eq('status','active')" in client:
    errors.append("client/index.html: marketplace still filters establishments by nonexistent active status")

 
# 4d) private chat entry points and participant-only schema
chat_migration = read('supabase/migrations/20261211183000_order_delivery_chat_foundation.sql')
for marker in ['private.can_access_coligo_conversation', 'get_or_create_coligo_conversation', 'coligo_messages_participant_select', 'coligo_messages_participant_insert', "char_length(btrim(body)) between 1 and 2000"]:
    if marker not in chat_migration:
        errors.append(f'chat migration missing security marker: {marker}')
chat_js = read('assets/chat.js')
for marker in ['get_or_create_coligo_conversation', 'coligo_messages', 'textContent = item.body', 'sender_user_id: currentUserId']:
    if marker not in chat_js:
        errors.append(f'assets/chat.js missing chat marker: {marker}')
for rel in ['client/index.html','espace-boutique/index.html','espace-restaurant/index.html','livreur/index.html']:
    s = read(rel)
    if 'id="coligo-chat"' not in s or 'assets/chat.js' not in s:
        errors.append(f'{rel}: missing chat panel/module')

# 5) supabase config should not contain service role/private secrets
cfg = read('assets/config.js')
cfg_lower = cfg.lower()
if 'service_role' in cfg_lower or 'begin private key' in cfg_lower:
    errors.append('assets/config.js appears to contain a server secret')
# secret names may appear in comments; flag only if assigned a value-like token
import re as _re
for name in ['SASPAY_WEBHOOK_SECRET','SASPAY_SECRET_KEY','SUPABASE_SERVICE_ROLE_KEY']:
    m = _re.search(rf'{name}\s*[:=]\s*["\']([^"\']+)["\']', cfg)
    if m and m.group(1).strip() and 'set-in-your-session' not in m.group(1).lower():
        errors.append(f'assets/config.js contains an assigned secret value for {name}')
if 'SUPABASE_URL' not in cfg or 'SUPABASE_ANON_KEY' not in cfg:
    errors.append('assets/config.js missing expected public keys')

# 6) no direct paid status set from client
for rel in ['client/index.html','assets/payment.js','assets/app.js']:
    if not os.path.exists(os.path.join(ROOT, rel.replace('/',os.sep))): continue
    s = read(rel)
    if re.search(r"status\s*[:=]\s*['\"]paid['\"]", s, re.I):
        warnings.append(f'{rel}: contains literal paid status assignment (verify it is display-only)')

# 7) sensitive files not meant to be published accidentally
# (existence check only)
for rel in ['_tmp_compte.mjs']:
    if os.path.exists(os.path.join(ROOT, rel)):
        warnings.append(f'{rel}: temporary file present locally (must not be committed)')


# 4e) opening hours and availability are enforced by the database and surfaced in UI
availability_migration = read('supabase/migrations/20261211184000_establishment_hours_availability.sql')
for marker in ['is_available boolean not null default true', 'hours_enabled boolean not null default false', 'Africa/Ouagadougou', 'merchant_update_establishment_availability', 'establishment_not_accepting_orders']:
    if marker not in availability_migration:
        errors.append(f'availability migration missing marker: {marker}')
for marker in ['shopAcceptsOrders', 'hours_enabled', 'opening_hours', 'data-search-add']:
    if marker not in client:
        errors.append(f'client/index.html missing availability marker: {marker}')
for marker in ['renderAvailabilityForm', 'saveAvailability', 'merchant_update_establishment_availability']:
    if marker not in read('assets/merchant-app.js'):
        errors.append(f'merchant app missing availability marker: {marker}')
for rel in ['espace-boutique/index.html','espace-restaurant/index.html']:
    if 'id="availability-form"' not in read(rel):
        errors.append(f'{rel}: missing availability settings form')

home = read('index.html')
if not re.search(r'<form class="search"[^>]*action="client/"[^>]*method="get"', home, re.I) or not re.search(r'<input[^>]*type="search"[^>]*name="search"', home, re.I):
    errors.append('homepage: global search must open the live client catalog with the search term')
# 8) public marketplace search cards must not be inert placeholders
for rel in ['boutiques/index.html', 'restaurants/index.html']:
    page = read(rel)
    if re.search(r'<a\s+class="product-card"\s+href="#"', page, re.I):
        errors.append(f'{rel}: inert placeholder product cards must not be clickable')
    if not re.search(r'<form\s+class="search"[^>]*action="../client/"[^>]*method="get"', page, re.I):
        errors.append(f'{rel}: search form must navigate to the live client catalog')
    if not re.search(r'<input[^>]*type="search"[^>]*name="search"', page, re.I):
        errors.append(f'{rel}: search term must be passed to the client catalog')
client_search = read('client/index.html')
if "new URLSearchParams(window.location.search).get('search')" not in client_search or 'await searchMarketplace(initialSearch)' not in client_search:
    errors.append('client: incoming marketplace search must execute in the live catalog')
for rel in ['espace-boutique/index.html', 'espace-restaurant/index.html']:
    page = read(rel)
    if 'href="#securite"' in page or 'href="../compte/#security-status"' not in page:
        errors.append(f'{rel}: security navigation must lead to the real account security section')

print('STATIC CHECKS')
print('errors=', len(errors))
for e in errors: print('ERROR:', e)
print('warnings=', len(warnings))
for w in warnings: print('WARN:', w)
sys.exit(1 if errors else 0)
