import os
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
def read(path):
    with open(os.path.join(ROOT, path.replace('/', os.sep)), encoding='utf-8-sig') as f:
        return f.read()
signup = read('inscription/index.html')
migration = read('supabase/migrations/20261217160000_signup_selected_role_requests.sql')
checks = {
    'signup sends selected role': 'requested_role: role' in signup,
    'signup sends establishment kind': 'requested_establishment_kind: establishment_kind' in signup,
    'signup sends courier vehicle selection': 'requested_vehicle_motorized' in signup and 'signup-driver-vehicle' in signup,
    'signup explains selected role request': 'transmis directement comme demande correspondante' in signup,
    'trigger reads requested role': "new.raw_user_meta_data->>'requested_role'" in migration,
    'trigger inserts selected role pending': "new.id, v_role, 'pending'" in migration,
    'trigger saves boutique/restaurant kind': 'requested_establishment_kind' in migration,
    'trigger saves courier vehicle type': 'requested_vehicle_motorized' in migration,
    'signup metadata cannot grant admin': "not in ('client', 'livreur', 'commerce', 'entreprise')" in migration,
    'legacy role requests repaired safely': 'Repair earlier signups' in migration and 'decided_by is null' in migration,
}
for label, ok in checks.items(): print(('PASS' if ok else 'FAIL') + ': ' + label)
if not all(checks.values()): raise SystemExit(1)
print('SIGNUP ROLE REQUEST CHECKS: PASS')
