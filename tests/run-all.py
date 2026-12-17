
import subprocess, sys, os
root=os.path.abspath(os.path.join(os.path.dirname(__file__),'..'))
checks=[
  [sys.executable, 'tests/static-checks.py'],
  [sys.executable, 'tests/flow-checks.py'],
  [sys.executable, 'tests/sql-checks.py'],
  [sys.executable, 'tests/publish-safety-checks.py'],
  [sys.executable, 'tests/security-checks.py'],
  [sys.executable, 'tests/identity-verification-checks.py'],
  [sys.executable, 'tests/signup-requested-role-checks.py'],
  [sys.executable, 'tests/html-script-checks.py'],
  ['node', 'tests/payment-authz-checks.mjs'],
  ['node', 'supabase/functions/_shared/saspay_test.ts'],
  ['node', 'supabase/functions/_shared/finance_test.ts'],
]
failed=0
for cmd in checks:
    print('\n== RUN', ' '.join(cmd))
    r=subprocess.run(cmd, cwd=root)
    if r.returncode!=0: failed+=1
print('\nFAILED=', failed)
sys.exit(1 if failed else 0)
