import os, re, sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
def read(path):
    with open(os.path.join(ROOT, path.replace('/', os.sep)), encoding='utf-8', errors='ignore') as f:
        return f.read()

errors = []
def require(condition, message):
    if not condition:
        errors.append(message)

account = read('compte/index.html')
admin = read('assets/admin-identity.js')
admin_page = read('admin/verifications.html')
private_storage = read('supabase/migrations/20261212100000_private_identity_verification.sql')
request_gate = read('supabase/migrations/20261212110000_gate_professional_role_approval_on_identity.sql')
latest_gate = read('supabase/migrations/20261212113000_harden_latest_identity_submission_gate.sql')
auto_approval = read('supabase/migrations/20261218192901_auto_approve_commerce_after_identity.sql')
front_back_gate = read('supabase/migrations/20261212111005_require_identity_document_front_back.sql')

# Account-only clients must not see the professional KYC upload section.
require("function selectedProfessionalKind()" in account, "Account UI: professional-kind selector helper missing")
require("return 'entreprise';" in account, "Account UI: no-role/client default must resolve to the hidden professional state")
require("const shouldShow=['livreur','commerce:boutique','commerce:restaurant'].includes(roleValue);" in account and "section.style.display=shouldShow?'block':'none';" in account, "Account UI: professional documents must show only for professional role requests")
require("updateIdentityOptions();" in account, "Account UI: identity options are not refreshed after role changes")
require("roleReq')?.addEventListener('change'" in account, "Account UI: role changes must refresh document requirements")

# Exactly the confirmed documents are offered for each role.
require("identity_document_front" in account and "identity_document_back" in account, "Professional account UI must provide separate identity recto and verso fields")
require("CNIB, passeport ou permis" in account, "Account UI must explain accepted identity documents")
require("kind==='boutique'" in account and "kind==='restaurant'" in account, "Boutique and Restaurant UI must be distinguished")
require("return ['livreur','boutique','restaurant'].includes(selectedProfessionalKind())" in account, "Courier, Boutique and Restaurant must all require identity verification")
require("Aucun RCCM n’est obligatoire." in account, "Boutique UI must explicitly say RCCM is not mandatory")
require("vehicleMotorized" in account or "driver-vehicle-class" in account, "Driver UI must collect motorized/non-motorized vehicle status")
require("file.size>10*1024*1024" in account, "Browser upload must enforce 10 MiB file limit")
require("identity-verification').upload" in account, "Documents must upload to the private identity bucket")

# Storage and metadata are private and owner-scoped.
require("alter table public.identity_verification_documents enable row level security" in private_storage, "Identity metadata RLS is missing")
require("values ('identity-verification','identity-verification',false" in private_storage, "Identity bucket must be private")
require("grant select, insert on public.identity_verification_documents to authenticated" in private_storage, "Client metadata privileges must be read/insert only")
require("user_id = (select auth.uid())" in private_storage, "Identity metadata must be owner-scoped")
require("(select private.is_admin())" in private_storage, "Identity document read policy must require an authorized admin")
require("file_size_bytes <= 10485760" in private_storage, "Database must enforce 10 MiB limit")
require("perform private.audit(" in private_storage, "Document decisions must be audited")

# Server-side request captures authoritative application details and removes legacy bypass.
require("requested_establishment_kind" in request_gate and "requested_vehicle_motorized" in request_gate, "Professional application metadata columns are missing")
require("p_establishment_kind text default null" in request_gate and "p_vehicle_motorized boolean default null" in request_gate, "Role request RPC must accept establishment and vehicle details")
require("drop function if exists public.request_role(public.app_role);" in latest_gate, "Legacy one-argument role request RPC must be removed")

# The final admin approval function must gate on the latest submission for each required document.
require("create or replace function public.admin_decide_role" in latest_gate, "Final role approval RPC override is missing")
for doc in ["'selfie'", "'identity_document'"]:
    require(doc in latest_gate, f"Role approval gate is missing document type {doc}")
require("order by d2.created_at desc limit 1" in latest_gate, "Approval must check the latest document submission, not an older approved copy")
require("v_motorized is true" not in latest_gate and "dernier permis de conduire doit être approuvé" not in latest_gate, "Driving licence must never block courier approval")
require("requested_establishment_kind" in latest_gate and "v_kind" in read('supabase/migrations/20261212140000_require_selfie_and_one_identity_proof.sql'), "Boutique and Restaurant must keep distinct establishment kinds")
require("business_registration" not in latest_gate, "RCCM/business existence document must not be required for Boutique approval")
require("private.audit(" in latest_gate, "Role approval decisions must be audit logged")

# Admin precheck summarizes the latest required documents for couriers and boutiques.
require("types: ['identity_document_front', 'driving_license_front']" in admin, "Admin precheck must accept either identity recto")
require("types: ['identity_document_back', 'driving_license_back']" in admin, "Admin precheck must accept either identity verso")
require("value=\"commerce:boutique\"" in read('inscription/index.html') and "value=\"commerce:restaurant\"" in read('inscription/index.html'), "Signup must capture the selected Boutique or Restaurant role")
require("identity-document-front" in account and "identity-document-back" in account, "Account page must show recto and verso fields")
require("identity_document_front" in front_back_gate and "identity_document_back" in front_back_gate, "Server migration must support both sides")
require("v_latest_front.status<>'approved' or v_latest_back.status<>'approved'" in front_back_gate, "Both sides must be approved before professional approval")
require("restaurant" in admin and "requested_establishment_kind" in admin, "Admin precheck must include Restaurants")
require("identity-precheck-body" in admin_page, "Admin page must display the automated identity precheck")
require("mime_type" in admin and "file_size_bytes" in admin, "Precheck must validate file MIME and size metadata")
require("ne certifie pas l’authenticité" in admin_page, "Admin must be warned that automated checks do not prove document authenticity")

# Admin interface is guarded by server-enforced admin RPCs and short-lived signed links.
require("requireAAL2: true" in admin, "Admin KYC review UI must require AAL2")
require("guard?.approved?.includes('admin') && guard.aal === 'aal2'" in admin, "Admin KYC review UI must verify approved admin and AAL2 session")
require("createSignedUrl(doc.storage_path, 300)" in admin, "Admin document links must expire after five minutes")
require("admin_review_identity_document" in admin, "Admin UI must use the protected review RPC")
require("p_reason: null" in admin and "reason.length < 3" not in admin, "Admin photo review must not ask for a reason")
require("Motif :" not in admin and "review_reason" not in admin, "Admin photo review must not display a reason field or label")
require("identity-account" in admin and "identity-document-grid" in admin, "Admin identity documents must be grouped by applicant")
require("Approuver cette photo" in admin and "Refuser cette photo" in admin, "Each document must have separate approve/reject actions")
require("backType" in admin and "Pièce — verso (même document)" in admin, "Admin precheck must pair recto and verso from the same identity document")
require("Échec : " in admin, "Admin review errors must be visible next to the document")

# Boutique and Restaurant must both activate automatically after all latest identity proofs are approved.
require("requested_establishment_kind in ('boutique','restaurant')" in auto_approval, "Automatic approval must cover both Boutique and Restaurant")
require("kind = v_role.requested_establishment_kind" in auto_approval, "Automatic approval must match the requested establishment kind")
require("identity_document_front" in auto_approval and "identity_document_back" in auto_approval, "Automatic approval must accept approved CNIB/passport recto and verso")
require("driving_license_front" in auto_approval and "driving_license_back" in auto_approval, "Automatic approval must accept approved driving licence recto and verso")
require("v_selfie.status <> 'approved'" in auto_approval and "v_front.status <> 'approved'" in auto_approval and "v_back.status <> 'approved'" in auto_approval, "Automatic approval must require every identity document to be approved")
require("private.auto_approve_boutique_on_name_change" in auto_approval and "new.kind in ('boutique','restaurant')" in auto_approval, "New or renamed establishments of both kinds must retry automatic approval")
require("private.audit(" in auto_approval, "Automatic role and establishment approval must remain audited")

if errors:
    print("IDENTITY VERIFICATION AUTOMATED CHECKS: FAIL")
    for error in errors:
        print("FAIL:", error)
    sys.exit(1)
print("IDENTITY VERIFICATION AUTOMATED CHECKS: PASS")
print("Client visibility, role document rules, private storage, server approval gates and admin review checks passed.")
