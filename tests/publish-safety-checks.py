
import os, re, sys
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
# Simulate .gitignore critical rules (minimal)
GITIGNORE_RULES = ['supabase/.temp/', '.env', '.env.*', 'assets/config.local.js', '*.log', '_tmp_compte.mjs', 'docs/ETAT_AVANCEMENT.md']

def read(rel):
    return open(os.path.join(ROOT, rel.replace('/', os.sep)), 'r', encoding='utf-8', errors='ignore').read()

errors=[]

# files that must never be published
forbidden = ['_tmp_compte.mjs','docs/ETAT_AVANCEMENT.md']
for rel in forbidden:
    # must be listed in gitignore
    gi = read('.gitignore')
    base = os.path.basename(rel)
    if rel not in gi and base not in gi:
        errors.append(f'.gitignore missing exclusion for {rel}')

# config.js must not contain private secrets
s = read('assets/config.js')
if re.search(r'SUPABASE_SERVICE_ROLE_KEY\s*[:=]\s*["\'](?!\s*$)[^"\']+', s):
    errors.append('assets/config.js contains service role key value')
if re.search(r'SASPAY_SECRET_KEY\s*[:=]\s*["\'](?!\s*$)[^"\']+', s):
    errors.append('assets/config.js contains SASPAY_SECRET_KEY value')
if re.search(r'SASPAY_WEBHOOK_SECRET\s*[:=]\s*["\'](?!\s*$)[^"\']+', s):
    errors.append('assets/config.js contains SASPAY_WEBHOOK_SECRET value')

# no .env files
for rel in os.listdir(ROOT):
    if rel.startswith('.env') and rel != '.env.example':
        errors.append(f'env file present: {rel}')

# supabase temp must stay ignored
if 'supabase/.temp/' not in read('.gitignore'):
    errors.append('.gitignore missing supabase/.temp/')

print('PUBLISH-SAFETY CHECKS')
print('errors=', len(errors))
for e in errors: print('ERROR:', e)
sys.exit(1 if errors else 0)
