import { supabase, q } from './supabase-client.js';
import { guardPage, bindLogout } from './guard.js';

function esc(s){ return String(s??'').replace(/[&<>"']/g, m=>({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[m])); }
function fmtDate(s){ if(!s) return '-'; try{return new Date(s).toLocaleString('fr-FR');}catch{return String(s);} }
function statusLabel(status){
  return ({pending:'En attente',approved:'Approuvé',rejected:'Refusé',suspended:'Suspendu',active:'Actif',paid:'Payé',payout_failed:'Échec du paiement',payout_processing:'Paiement en cours',pending_authorization:'En attente d’autorisation',verified:'Vérifié',unverified:'Non vérifié'})[status] || status || '-';
}
function pill(status){
  const map={pending:'wait',approved:'ok',rejected:'no',suspended:'no',active:'ok',paid:'ok',payout_failed:'no',payout_processing:'warn',pending_authorization:'wait',verified:'ok',unverified:'warn'};
  const cls=map[status]||'neutral'; return `<span class="pill ${cls}">${esc(statusLabel(status))}</span>`;
}
function setMsg(id, text, ok=true){ const el=q(id); if(!el) return; el.textContent=text||''; el.style.color = ok ? '#166534' : '#b91c1c'; }
function num(v){ const n=Number(v); return Number.isFinite(n)?n:0; }
function roleLabel(role, kind){
  if(role==='commerce'){
    if(kind==='restaurant') return 'Restaurant';
    if(kind==='boutique') return 'Boutique';
    return 'Type à préciser';
  }
  return ({livreur:'Livreur',entreprise:'Entreprise',client:'Client',admin:'Administrateur'})[role] || role;
}

async function loadOverview(){
  const { data, error } = await supabase.rpc('admin_overview_counts');
  if(error){ setMsg('admin-msg','Erreur chargement indicateurs: '+error.message,false); return; }
  const m = data || {};
  const set=(id,val)=>{ const el=q(id); if(el) el.textContent = (val===null||val===undefined)?'-':String(val); };
  set('kpi-users', m.users ?? '-');
  set('kpi-establishments', m.establishments_total ?? '-');
  set('kpi-establishments-sub', `${num(m.establishments_pending)} en attente`);
  set('kpi-deliveries', m.orders_total ?? '-');
  set('kpi-deliveries-sub', `${num(m.orders_paid)} payée(s) confirmée(s)`);
  set('kpi-verif', m.role_requests_pending ?? '-');
  set('kpi-verif-sub', `${num(m.role_requests_pending)} demande(s) rôle en attente`);
  set('kpi-withdrawals', m.withdrawals_pending ?? '-');
  set('kpi-withdrawals-sub', `Livreurs : ${num(m.driver_withdrawals_pending)} en attente, ${num(m.driver_withdrawals_approved)} à payer · Commerçants : ${Math.max(0,num(m.withdrawals_pending)-num(m.driver_withdrawals_pending))} en attente`);
}

async function loadRoleRequests(){
  const box = q('role-requests-body'); if(!box) return;
  const { data, error } = await supabase
    .from('user_roles')
    .select('user_id,role,status,requested_at,requested_establishment_kind')
    .neq('role','admin')
    .order('requested_at',{ascending:false}).limit(100);
  if(error){ box.innerHTML = `<tr><td colspan="5">Erreur: ${esc(error.message)}</td></tr>`; return; }
  const ids=[...new Set((data||[]).map(r=>r.user_id))];
  let profilesById={};
  let userMetaById={};
  if(ids.length){
    const [{ data: profs }, { data: userRows }] = await Promise.all([
      supabase.from('profiles').select('id,display_name').in('id', ids),
      supabase.rpc('admin_list_users')
    ]);
    (profs||[]).forEach(p=>profilesById[p.id]=p);
    (userRows||[]).forEach(u=>userMetaById[u.user_id]=u);
  }
  const rows=(data||[]).filter(r=>r.status==='pending');
  if(!rows.length){ box.innerHTML = '<tr class="empty-row"><td colspan="5">Aucune demande de rôle en attente.</td></tr>'; return; }
  box.innerHTML = rows.map(r=>{
    const name = profilesById[r.user_id]?.display_name || r.user_id;
    const isAutoBoutique = r.role==='commerce' && r.requested_establishment_kind==='boutique';
    const roleName = roleLabel(r.role, (userMetaById[r.user_id]?.roles||[]).find(x=>x.role===r.role)?.establishment_kind || r.requested_establishment_kind);
    const action = isAutoBoutique
      ? '<span class="muted">Validation automatique après approbation des justificatifs et vérification du nom.</span>'
      : `<button class="btn-xs ok" data-role-approve="${esc(r.user_id)}" data-role="${esc(r.role)}">Approuver</button> <button class="btn-xs ghost" data-role-reject="${esc(r.user_id)}" data-role="${esc(r.role)}">Refuser</button>`;
    return `<tr>
      <td><div class="cell-main">${esc(name)}</div><div class="cell-sub">${esc(r.user_id)}</div></td>
      <td>${esc(roleName)}</td><td>${pill(r.status)}</td><td>${esc(fmtDate(r.requested_at))}</td>
      <td class="actions">${action}</td></tr>`;
  }).join('');
  box.querySelectorAll('[data-role-approve]').forEach(btn=>btn.addEventListener('click', ()=>decideRole(btn.dataset.roleApprove, btn.dataset.role, 'approved')));
  box.querySelectorAll('[data-role-reject]').forEach(btn=>btn.addEventListener('click', ()=>decideRole(btn.dataset.roleReject, btn.dataset.role, 'rejected')));
}

async function decideRole(userId, role, decision){
  const label = decision === 'approved' ? 'approuver' : 'refuser';
  if(!confirm(`Confirmer la décision : ${label} cette demande de rôle ?`)) return;
  const { error } = await supabase.rpc('admin_decide_role', {
    p_user: userId, p_role: role, p_decision: decision, p_reason: null
  });
  if(error){ alert('Erreur: '+error.message); return; }
  await refreshCurrentPage();
}

async function loadUsers(){
  const box=q('users-body'); if(!box) return;
  const { data, error } = await supabase.rpc('admin_list_users');
  if(error){ box.innerHTML = `<tr><td colspan="6">Erreur: ${esc(error.message)}</td></tr>`; return; }
  const rows = data || [];
  if(!rows.length){ box.innerHTML = '<tr class="empty-row"><td colspan="6">Aucun utilisateur.</td></tr>'; return; }
  box.innerHTML = rows.map(u=>{
    const userRoles = u.roles||[];
    const roles = userRoles.map(r=>`<span class="pill ${r.status==='approved'?'ok':(r.status==='pending'?'wait':'neutral')}" style="margin-right:4px">${esc(roleLabel(r.role,r.establishment_kind))} : ${esc(statusLabel(r.status))}</span>`).join(' ');
    const roleActions = userRoles
      .filter(r=>['livreur','commerce','entreprise'].includes(r.role) && r.status==='approved')
      .map(r=>`<button class="btn-xs ghost" data-role-remove-user="${esc(u.user_id)}" data-role-remove-name="${esc(roleLabel(r.role,r.establishment_kind))}" data-role-remove="${esc(r.role)}">Retirer ${esc(roleLabel(r.role,r.establishment_kind))}</button>`)
      .join(' ');
    const suspended = !!u.suspended_at;
    return `<tr>
      <td><div class="cell-main">${esc(u.display_name||u.email||u.user_id)}</div><div class="cell-sub">${esc(u.email||'-')} · ${esc(u.user_id)}</div></td>
      <td>${u.email_confirmed_at ? pill('approved').replace('approved','confirmé') : pill('pending').replace('pending','non confirmé')}</td>
      <td>${roles||'<span class="muted">-</span>'}</td>
      <td>${suspended ? pill('suspended') : pill('active').replace('active','actif')}</td>
      <td>${esc(fmtDate(u.last_sign_in_at||u.created_at))}</td>
      <td class="actions">
        ${suspended
          ? `<button class="btn-xs ok" data-user-reactivate="${esc(u.user_id)}">Réactiver</button>`
          : `<button class="btn-xs ghost" data-user-suspend="${esc(u.user_id)}">Suspendre</button>`}
        ${roleActions}
      </td></tr>`;
  }).join('');
  box.querySelectorAll('[data-user-suspend]').forEach(btn=>btn.addEventListener('click',()=>suspendUser(btn.dataset.userSuspend,true)));
  box.querySelectorAll('[data-user-reactivate]').forEach(btn=>btn.addEventListener('click',()=>suspendUser(btn.dataset.userReactivate,false)));
  box.querySelectorAll('[data-role-remove-user]').forEach(btn=>btn.addEventListener('click',()=>removeProfessionalRole(btn.dataset.roleRemoveUser,btn.dataset.roleRemove,btn.dataset.roleRemoveName)));
}

async function removeProfessionalRole(userId, role, label){
  const reason = prompt(`Confirmer le retrait du rôle ${label}. Motif obligatoire (action auditée):`, 'Régularisation du compte : retrait du rôle professionnel non conservé.');
  if(!reason || reason.trim().length < 3) return;
  if(!confirm(`Retirer le rôle ${label} de ce compte ? Le compte Client et les autres rôles ne seront pas supprimés.`)) return;
  const { error } = await supabase.rpc('admin_decide_role', { p_user:userId, p_role:role, p_decision:'rejected', p_reason:reason.trim() });
  if(error){ alert('Erreur: '+error.message); return; }
  await Promise.all([loadUsers(), loadRoleRequests(), loadAudit(), loadOverview()]);
}

async function suspendUser(userId, suspend){
  const reason = prompt(suspend ? 'Motif de suspension (obligatoire):' : 'Motif de réactivation (obligatoire):','');
  if(!reason || reason.trim().length < 3) return;
  const fn = suspend ? 'admin_suspend_user' : 'admin_reactivate_user';
  const { error } = await supabase.rpc(fn, { p_user: userId, p_reason: reason.trim() });
  if(error){ alert('Erreur: '+error.message); return; }
  await Promise.all([loadUsers(), loadAudit(), loadOverview()]);
}


async function loadEstablishments(){
  const box=q('establishments-body'); if(!box) return;
  const { data, error } = await supabase.from('establishments').select('id,owner_user_id,kind,name,phone_contact,address,status,created_at,decision_reason').order('created_at',{ascending:false}).limit(100);
  if(error){ box.innerHTML = `<tr><td colspan="6">Erreur: ${esc(error.message)}</td></tr>`; return; }
  if(!data || !data.length){ box.innerHTML = '<tr class="empty-row"><td colspan="6">Aucun établissement enregistré. (Données réelles uniquement)</td></tr>'; return; }
  box.innerHTML = data.map(e=>`<tr>
    <td><div class="cell-main">${esc(e.name||'-')}</div><div class="cell-sub">${esc(e.id)}</div></td>
    <td>${esc(e.kind||'-')}</td>
    <td><div class="cell-main">${esc(e.owner_user_id)}</div><div class="cell-sub">${esc(e.phone_contact||'-')}</div></td>
    <td>${pill(e.status)}</td>
    <td>${esc(fmtDate(e.created_at))}</td>
    <td class="actions">${e.status==='pending'
      ? (e.kind==='boutique' ? '<span class="muted">Validation automatique après approbation des justificatifs et contrôle du nom.</span>' : `<button class="btn-xs ok" data-est-approve="${esc(e.id)}">Approuver</button><button class="btn-xs ghost" data-est-reject="${esc(e.id)}">Refuser</button>`)
      : `<span class="muted">${esc(e.decision_reason||'-')}</span> ${e.status!=='suspended'?`<button class="btn-xs ghost" data-est-suspend="${esc(e.id)}">Suspendre</button>`:''}`}</td>
  </tr>`).join('');
  box.querySelectorAll('[data-est-approve]').forEach(b=>b.addEventListener('click',()=>decideEstablishment(b.dataset.estApprove,'approved')));
  box.querySelectorAll('[data-est-reject]').forEach(b=>b.addEventListener('click',()=>decideEstablishment(b.dataset.estReject,'rejected')));
  box.querySelectorAll('[data-est-suspend]').forEach(b=>b.addEventListener('click',()=>decideEstablishment(b.dataset.estSuspend,'suspended')));
}

async function decideEstablishment(id, decision){
  const reason = prompt(decision==='approved'?"Motif d'approbation (obligatoire):":"Motif (obligatoire):", decision==='approved'?'Vérifié':'');
  if(!reason || reason.trim().length<3) return;
  const { error } = await supabase.rpc('admin_decide_establishment', { p_establishment_id: id, p_decision: decision, p_reason: reason.trim() });
  if(error){ alert('Erreur: '+error.message); return; }
  await Promise.all([loadEstablishments(), loadAudit(), loadOverview()]);
}

async function loadOrders(){
  const box=q('orders-body'); if(!box) return;
  const {data,error}=await supabase.from('orders')
    .select('id,reference,user_id,establishment_id,status,product_total_xof,delivery_fee_xof,delivery_fee_locked,currency,created_at,paid_at,establishments(name,kind)')
    .order('created_at',{ascending:false}).limit(100);
  if(error){box.innerHTML=`<tr><td colspan="8">Erreur: ${esc(error.message)}</td></tr>`;return;}
  if(!data?.length){box.innerHTML='<tr class="empty-row"><td colspan="8">Aucune commande enregistrée. (Données réelles uniquement)</td></tr>';return;}
  box.innerHTML=data.map(o=>{
    const e=o.establishments||{};
    const establishment=e.name?esc(e.name)+(e.kind==='restaurant'?' · Restaurant':(e.kind==='boutique'?' · Boutique':'')):esc(o.establishment_id||'-');
    return `<tr>
      <td><div class="cell-main">${esc(o.reference||o.id.slice(0,8))}</div><div class="cell-sub">${esc(o.currency||'XOF')}</div></td>
      <td>${establishment}</td>
      <td><div class="cell-main">${esc(o.user_id)}</div></td>
      <td>${pill(o.status)}${o.delivery_fee_locked?'<div class="cell-sub">Livraison verrouillée</div>':''}</td>
      <td><strong>${num(o.product_total_xof).toLocaleString('fr-FR')} XOF</strong></td>
      <td>${num(o.delivery_fee_xof).toLocaleString('fr-FR')} XOF</td>
      <td>${esc(fmtDate(o.created_at))}</td>
      <td>${esc(fmtDate(o.paid_at))}</td>
    </tr>`;
  }).join('');
}

async function loadDrivers(){
  const box=q('drivers-body'); if(!box) return;
  const { data, error } = await supabase.from('driver_profiles').select('user_id,driver_type,company_user_id,status,zone,vehicle_type,created_at,decision_reason').order('created_at',{ascending:false}).limit(100);
  if(error){ box.innerHTML = `<tr><td colspan="6">Erreur: ${esc(error.message)}</td></tr>`; return; }
  if(!data || !data.length){ box.innerHTML = '<tr class="empty-row"><td colspan="6">Aucun profil livreur enregistré. (Données réelles uniquement)</td></tr>'; return; }
  const companyIds=[...new Set(data.map(d=>d.company_user_id).filter(Boolean))];
  const [enterpriseProfiles,restaurantProfiles]=companyIds.length?await Promise.all([
    supabase.from('profiles').select('id,display_name').in('id',companyIds),
    supabase.from('establishments').select('owner_user_id,name,kind').in('owner_user_id',companyIds).eq('kind','restaurant')
  ]):[{data:[]},{data:[]}];
  const enterpriseNames=new Map((enterpriseProfiles.data||[]).map(x=>[x.id,x.display_name]));
  const restaurantNames=new Map((restaurantProfiles.data||[]).map(x=>[x.owner_user_id,x.name]));
  box.innerHTML = data.map(d=>`<tr>
    <td><div class="cell-main">${esc(d.user_id)}</div><div class="cell-sub">${esc(d.vehicle_type||'-')} ${d.zone?('· '+esc(d.zone)):''}</div></td>
    <td>${esc(d.driver_type==='enterprise'?'Entreprise':(d.driver_type==='private'?'Privé':'Public'))}</td>
    <td>${esc(d.company_user_id?(d.driver_type==='enterprise'?(enterpriseNames.get(d.company_user_id)||'Entreprise'):(restaurantNames.get(d.company_user_id)||'Restaurant')):'-')}<div class="cell-sub">${esc(d.company_user_id||'')}</div></td>
    <td>${pill(d.status)}</td>
    <td>${esc(fmtDate(d.created_at))}</td>
    <td class="actions">
      <button class="btn-xs ok" data-driver-approve="${esc(d.user_id)}" data-driver-type="${esc(d.driver_type||'public')}" data-company="${esc(d.company_user_id||'')}">Approuver</button>
      <button class="btn-xs ghost" data-driver-reject="${esc(d.user_id)}" data-driver-type="${esc(d.driver_type||'public')}" data-company="${esc(d.company_user_id||'')}">Refuser</button>
    </td></tr>`).join('');
  box.querySelectorAll('[data-driver-approve]').forEach(b=>b.addEventListener('click',()=>setDriverStatus(b.dataset.driverApprove,'approved',b.dataset.driverType,b.dataset.company||null)));
  box.querySelectorAll('[data-driver-reject]').forEach(b=>b.addEventListener('click',()=>setDriverStatus(b.dataset.driverReject,'rejected',b.dataset.driverType,b.dataset.company||null)));
}

async function setDriverStatus(userId, status, driverType, companyUserId){
  const reason = prompt(status==='approved'?"Motif d'approbation (obligatoire):":"Motif de refus/suspension (obligatoire):", status==='approved'?'Vérifié':'');
  if(!reason || reason.trim().length<3) return;
  const { error } = await supabase.rpc('admin_set_driver_profile', {
    p_user: userId, p_driver_type: driverType || 'public', p_status: status,
    p_company_user_id: companyUserId || null, p_zone: null, p_vehicle_type: null, p_reason: reason.trim()
  });
  if(error){ alert('Erreur: '+error.message); return; }
  await Promise.all([loadDrivers(), loadAudit(), loadOverview()]);
}


async function loadWithdrawals(){
  const box = q('withdrawals-body'); if(!box) return;
  const { data, error } = await supabase.from('withdrawal_requests')
    .select('id,owner_user_id,merchant_space,amount_xof,currency,status,requested_at,review_reason,reviewed_at,payout_reference,payout_status')
    .order('requested_at',{ascending:false}).limit(100);
  if(error){ box.innerHTML = `<tr><td colspan="6">Erreur: ${esc(error.message)}</td></tr>`; return; }
  if(!data || !data.length){ box.innerHTML = '<tr class="empty-row"><td colspan="6">Aucune demande de retrait.</td></tr>'; return; }
  box.innerHTML = data.map(w=>{
    let actions = `<span class="muted">${esc(w.review_reason||'-')}</span>`;
    if(w.status==='pending_authorization'){
      actions = `<button class="btn-xs ok" data-w-approve="${esc(w.id)}">Autoriser</button><button class="btn-xs ghost" data-w-reject="${esc(w.id)}">Refuser</button>`;
    } else if(w.status==='approved'){
      actions = `<button class="btn-xs ok" data-w-processing="${esc(w.id)}">Marquer payout en cours</button>`;
    } else if(w.status==='payout_processing'){
      actions = `<button class="btn-xs ok" data-w-paid="${esc(w.id)}">Marquer payé</button><button class="btn-xs ghost" data-w-failed="${esc(w.id)}">Marquer échec</button>`;
    }
    return `<tr>
      <td><div class="cell-main">${esc(w.id.slice(0,8))}</div><div class="cell-sub">${esc(w.owner_user_id)}</div></td>
      <td>${esc(w.merchant_space)}</td>
      <td>${Number(w.amount_xof||0).toLocaleString('fr-FR')} ${esc(w.currency||'XOF')}</td>
      <td>${pill(w.status)}${w.payout_reference?`<div class="cell-sub">ref: ${esc(w.payout_reference)}</div>`:''}</td>
      <td>${esc(fmtDate(w.requested_at))}</td>
      <td class="actions">${actions}</td></tr>`;
  }).join('');
  box.querySelectorAll('[data-w-approve]').forEach(btn=>btn.addEventListener('click',()=>reviewWithdrawal(btn.dataset.wApprove,'approved')));
  box.querySelectorAll('[data-w-reject]').forEach(btn=>btn.addEventListener('click',()=>reviewWithdrawal(btn.dataset.wReject,'rejected')));
  box.querySelectorAll('[data-w-processing]').forEach(btn=>btn.addEventListener('click',()=>markWithdrawalPayout(btn.dataset.wProcessing,'payout_processing')));
  box.querySelectorAll('[data-w-paid]').forEach(btn=>btn.addEventListener('click',()=>markWithdrawalPayout(btn.dataset.wPaid,'paid')));
  box.querySelectorAll('[data-w-failed]').forEach(btn=>btn.addEventListener('click',()=>markWithdrawalPayout(btn.dataset.wFailed,'payout_failed')));
}

async function reviewWithdrawal(id, decision){
  const reason = decision==='rejected' ? prompt('Motif de refus (obligatoire):','') : prompt("Note d'approbation (optionnel):","Approuvé par admin");
  if(decision==='rejected' && (!reason || !reason.trim())) return;
  const { error } = await supabase.rpc('admin_review_withdrawal', { p_withdrawal_id: id, p_decision: decision, p_reason: reason && reason.trim() ? reason.trim() : null });
  if(error){ alert('Erreur: '+error.message); return; }
  await Promise.all([loadWithdrawals(), loadAudit(), loadOverview()]);
}

async function markWithdrawalPayout(id, status){
  const reason = status==='payout_failed' ? prompt("Motif d'échec payout (obligatoire):",'') : prompt('Note (optionnel):','');
  if(status==='payout_failed' && (!reason || !reason.trim())) return;
  const payoutRef = (status==='paid' || status==='payout_processing') ? prompt('Référence payout (obligatoire si payé):','') : null;
  if(status==='paid' && (!payoutRef || !payoutRef.trim())) return;
  const { error } = await supabase.rpc('admin_mark_withdrawal_payout', { p_withdrawal_id: id, p_status: status, p_reason: reason && reason.trim()?reason.trim():null, p_payout_reference: payoutRef && payoutRef.trim()?payoutRef.trim():null });
  if(error){ alert('Erreur: '+error.message); return; }
  await Promise.all([loadWithdrawals(), loadAudit(), loadOverview()]);
}

async function loadDriverWithdrawals(){
 const box=q('driver-withdrawals-body');if(!box)return;const {data,error}=await supabase.from('driver_withdrawal_requests').select('id,driver_user_id,amount_xof,status,requested_at,review_reason,payout_reference').order('requested_at',{ascending:false}).limit(100);
 if(error){box.innerHTML=`<tr><td colspan="5">Erreur : ${esc(error.message)}</td></tr>`;return;}if(!data?.length){box.innerHTML='<tr class="empty-row"><td colspan="5">Aucune demande de retrait livreur.</td></tr>';return;}
 box.innerHTML=data.map(w=>{let actions=`<span class="muted">${esc(w.review_reason||'-')}</span>`;if(w.status==='pending_authorization')actions=`<button class="btn-xs ok" data-dw-approve="${esc(w.id)}">Approuver</button><button class="btn-xs ghost" data-dw-reject="${esc(w.id)}">Refuser</button>`;else if(w.status==='approved')actions=`<button class="btn-xs ok" data-dw-paid="${esc(w.id)}">Confirmer le paiement effectué</button><button class="btn-xs ghost" data-dw-failed="${esc(w.id)}">Signaler échec virement</button>`;else if(w.status==='paid')actions=`<button class="btn-xs ghost" data-dw-reverse="${esc(w.id)}">Annuler paiement non reçu</button>`;return `<tr><td><div class="cell-main">${esc(w.id.slice(0,8))}</div><div class="cell-sub">${esc(w.driver_user_id)}</div></td><td><strong>${Number(w.amount_xof).toLocaleString('fr-FR')} XOF</strong></td><td>${pill(w.status)}${w.payout_reference?`<div class="cell-sub">Réf. ${esc(w.payout_reference)}</div>`:''}</td><td>${esc(fmtDate(w.requested_at))}</td><td class="actions">${actions}</td></tr>`;}).join('');
 box.querySelectorAll('[data-dw-approve]').forEach(b=>b.addEventListener('click',()=>reviewDriverWithdrawal(b.dataset.dwApprove,'approved')));box.querySelectorAll('[data-dw-reject]').forEach(b=>b.addEventListener('click',()=>reviewDriverWithdrawal(b.dataset.dwReject,'rejected')));box.querySelectorAll('[data-dw-paid]').forEach(b=>b.addEventListener('click',()=>markDriverWithdrawalPaid(b.dataset.dwPaid)));box.querySelectorAll('[data-dw-failed]').forEach(b=>b.addEventListener('click',()=>markDriverWithdrawalFailed(b.dataset.dwFailed)));box.querySelectorAll('[data-dw-reverse]').forEach(b=>b.addEventListener('click',()=>reverseDriverWithdrawalPaid(b.dataset.dwReverse)));
}
async function reviewDriverWithdrawal(id,decision){
 const reason=decision==='rejected'?prompt('Motif obligatoire du refus :',''):prompt('Note d’approbation (facultatif) :','Approuvé par administration');if(decision==='rejected'&&(!reason||!reason.trim()))return;
 const {error}=await supabase.rpc('admin_review_driver_withdrawal',{p_withdrawal_id:id,p_decision:decision,p_reason:reason&&reason.trim()?reason.trim():null});if(error){alert('Erreur : '+error.message);return;}await Promise.all([loadDriverWithdrawals(),loadAudit(),loadOverview()]);
}
async function markDriverWithdrawalPaid(id){
 const ref=prompt('Après avoir effectué le transfert manuellement, saisir sa référence :','');if(!ref||!ref.trim())return;
 const {error}=await supabase.rpc('admin_mark_driver_withdrawal_paid',{p_withdrawal_id:id,p_payout_reference:ref.trim()});if(error){alert('Erreur : '+error.message);return;}await Promise.all([loadDriverWithdrawals(),loadAudit(),loadOverview()]);
}
async function reverseDriverWithdrawalPaid(id){
 const reason=prompt("Confirme que le livreur n'a PAS reçu l'argent. Les fonds seront recrédités à son solde disponible. Motif :", "Transfert mobile money non reçu par le livreur");
 if(!reason||reason.trim().length<5)return;
 if(!confirm("Confirmer le retour du montant au portefeuille du livreur ? Cette action annule le statut payé et est enregistrée dans le journal d'audit."))return;
 const {error}=await supabase.rpc('admin_reverse_driver_withdrawal_paid',{p_withdrawal_id:id,p_reason:reason.trim()});
 if(error){alert('Erreur : '+error.message);return;}
 alert("Retrait marqué en échec. Le montant a été remis au solde disponible du livreur.");
 await Promise.all([loadDriverWithdrawals(),loadAudit(),loadOverview()]);
}
async function markDriverWithdrawalFailed(id){
 const reason=prompt("Motif obligatoire de l'échec du virement. Le montant sera remis au solde disponible du livreur :", '');
 if(!reason||reason.trim().length<3)return;
 const ref=prompt('Référence du virement échoué (facultatif) :','');
 const {error}=await supabase.rpc('admin_mark_driver_withdrawal_failed',{p_withdrawal_id:id,p_reason:reason.trim(),p_payout_reference:ref&&ref.trim()?ref.trim():null});
 if(error){alert('Erreur : '+error.message);return;}await Promise.all([loadDriverWithdrawals(),loadAudit(),loadOverview()]);
}
async function loadAudit(){
  const box = q('audit-list'); if(!box) return;
  const { data, error } = await supabase.from('audit_logs').select('at,action,entity_type,entity_id,reason,actor_id').order('at',{ascending:false}).limit(30);
  if(error){ box.innerHTML = `<div class="audit-item"><div>Erreur audit: ${esc(error.message)}</div></div>`; return; }
  if(!data || !data.length){ box.innerHTML = '<div class="audit-item"><div>Aucune entrée d\'audit.</div></div>'; return; }
  box.innerHTML = data.map(a=>`<div class="audit-item"><span class="audit-time">${esc(fmtDate(a.at))}</span><div><strong>${esc(a.action)}</strong> — ${esc(a.entity_type||'')} ${esc(a.entity_id||'')}${a.reason?`<div class="cell-sub">Motif: ${esc(a.reason)}</div>`:''}${a.actor_id?`<div class="cell-sub">Acteur: ${esc(a.actor_id)}</div>`:''}</div><span class="pill neutral">journal</span></div>`).join('');
}

async function loadFinanceConfig(){
  const { data, error } = await supabase.rpc('admin_get_finance_config');
  if(error){ setMsg('fin-status','Lecture config impossible: '+error.message,false); return; }
  fillFinance(data||{});
  setMsg('fin-status','Configuration chargée (serveur).',true);
}
function fillFinance(data){
  if(!data) return;
  const set=(id,v)=>{ const el=q(id); if(el) el.value = (v===null||v===undefined)?'':v; };
  set('fin-commission', data.coligo_commission_percent);
  set('fin-client', data.saspay_fee_client_percent);
  set('fin-merchant', data.saspay_fee_merchant_percent);
  const mode=q('fin-mode'); if(mode) mode.value = data.saspay_fee_mode || 'reported_by_saspay';
  set('fin-fixed', data.saspay_fee_fixed_xof);
  set('fin-estimated-rate', data.saspay_fee_estimated_rate_percent ?? 3);
  set('fin-max', data.saspay_fee_max_xof);
}
async function saveFinanceConfig(){
  const reason = prompt('Motif de modification de la config finance (obligatoire, audit):','Ajustement configuration sandbox');
  if(!reason || reason.trim().length<3) return;
  const payload = {
    p_coligo_commission_percent: Number(q('fin-commission').value),
    p_saspay_fee_client_percent: Number(q('fin-client').value),
    p_saspay_fee_merchant_percent: Number(q('fin-merchant').value),
    p_saspay_fee_mode: q('fin-mode').value,
    p_saspay_fee_fixed_xof: q('fin-fixed').value===''?null:Number(q('fin-fixed').value),
    p_saspay_fee_estimated_rate_percent: Number(q('fin-estimated-rate').value || 3),
    p_saspay_fee_max_xof: q('fin-max').value===''?null:Number(q('fin-max').value),
    p_saspay_fee_min_xof: null,
    p_reason: reason.trim()
  };
  const total = Math.round((payload.p_saspay_fee_client_percent + payload.p_saspay_fee_merchant_percent)*100)/100;
  if(total !== 100){ setMsg('fin-status','Part client + commerçant doit être égale à 100%.',false); return; }
  if(!Number.isFinite(payload.p_saspay_fee_estimated_rate_percent) || payload.p_saspay_fee_estimated_rate_percent < 0 || payload.p_saspay_fee_estimated_rate_percent > 100){ setMsg('fin-status','Le taux estimatif doit être compris entre 0 et 100%.',false); return; }
  setMsg('fin-status','Enregistrement...',true);
  const { data, error } = await supabase.rpc('admin_set_finance_config', payload);
  if(error){ setMsg('fin-status','Erreur: '+error.message,false); return; }
  fillFinance(data); setMsg('fin-status','Configuration enregistrée et auditée.',true);
  await loadAudit();
}
function bindFinance(){
  const loadBtn=q('fin-load'); if(loadBtn) loadBtn.addEventListener('click', ()=>loadFinanceConfig().catch(e=>setMsg('fin-status',e.message,false)));
  const saveBtn=q('fin-save'); if(saveBtn) saveBtn.addEventListener('click', ()=>saveFinanceConfig().catch(e=>setMsg('fin-status',e.message,false)));
}


async function loadColigoCommissionWallet(){
  const kpiIds=['commission-earned','commission-reserved','commission-paid','commission-available'];
  const {data,error}=await supabase.rpc('admin_get_coligo_commission_wallet');
  if(error){setMsg('commission-wallet-status','Erreur: '+error.message,false);return;}
  const money=v=>Number(v||0).toLocaleString('fr-FR')+' XOF';
  const set=(id,value)=>{const el=q(id);if(el)el.textContent=money(value);};
  set('commission-earned',data?.earned_total_xof);
  set('commission-reserved',data?.reserved_xof);
  set('commission-paid',data?.paid_out_xof);
  set('commission-available',data?.available_xof);
  const cb=q('commission-details-body');
  if(cb){
    const rows=data?.commissions||[];
    cb.innerHTML=rows.length?rows.map(c=>`<tr><td><strong>${esc(c.reference||c.id)}</strong></td><td>${money(c.delivery_fee_xof)}</td><td>${esc(c.commission_percent)} %</td><td><strong>${money(c.commission_xof)}</strong></td><td>${esc(fmtDate(c.paid_at))}</td></tr>`).join(''):'<tr class="empty-row"><td colspan="5">Aucune commission confirmée.</td></tr>';
  }
  const wb=q('commission-withdrawals-body');
  if(wb){
    const rows=data?.withdrawals||[];
    wb.innerHTML=rows.length?rows.map(w=>{
      let actions='<span class="muted">Aucune action</span>';
      if(w.status==='pending_authorization')actions=`<button class="btn-xs ok" data-cw-approve="${esc(w.id)}">Approuver</button> <button class="btn-xs ghost" data-cw-reject="${esc(w.id)}">Refuser</button>`;
      else if(w.status==='approved')actions=`<button class="btn-xs ok" data-cw-processing="${esc(w.id)}">Paiement en cours</button>`;
      else if(w.status==='payout_processing')actions=`<button class="btn-xs ok" data-cw-paid="${esc(w.id)}">Confirmer payé</button> <button class="btn-xs ghost" data-cw-failed="${esc(w.id)}">Signaler échec</button>`;
      return `<tr><td><div class="cell-main">${esc(w.id.slice(0,8))}</div><div class="cell-sub">${esc(w.payout_phone||'-')}</div></td><td><strong>${money(w.amount_xof)}</strong></td><td>${pill(w.status)}</td><td>${esc(fmtDate(w.requested_at))}</td><td>${esc(w.payout_reference||'-')}</td><td class="actions">${actions}</td></tr>`;
    }).join(''):'<tr class="empty-row"><td colspan="6">Aucune demande de retrait de commission.</td></tr>';
    wb.querySelectorAll('[data-cw-approve]').forEach(b=>b.addEventListener('click',()=>reviewColigoCommissionWithdrawal(b.dataset.cwApprove,'approved')));
    wb.querySelectorAll('[data-cw-reject]').forEach(b=>b.addEventListener('click',()=>reviewColigoCommissionWithdrawal(b.dataset.cwReject,'rejected')));
    wb.querySelectorAll('[data-cw-processing]').forEach(b=>b.addEventListener('click',()=>markColigoCommissionPayout(b.dataset.cwProcessing,'payout_processing')));
    wb.querySelectorAll('[data-cw-paid]').forEach(b=>b.addEventListener('click',()=>markColigoCommissionPayout(b.dataset.cwPaid,'paid')));
    wb.querySelectorAll('[data-cw-failed]').forEach(b=>b.addEventListener('click',()=>markColigoCommissionPayout(b.dataset.cwFailed,'payout_failed')));
  }
  setMsg('commission-wallet-status','Solde et historique actualisés depuis les paiements confirmés.',true);
}
async function requestColigoCommissionWithdrawal(){
  const amount=Number(q('commission-withdrawal-amount')?.value);
  const phone=q('commission-withdrawal-phone')?.value?.trim()||'';
  if(!Number.isInteger(amount)||amount<=0){setMsg('commission-withdrawal-status','Saisis un montant entier positif en XOF.',false);return;}
  if(!/^\+?[0-9 () .-]{8,24}$/.test(phone)){setMsg('commission-withdrawal-status','Vérifie le numéro Mobile Money.',false);return;}
  if(!confirm('Envoyer cette demande de retrait de commission pour validation administrative ?'))return;
  const {data,error}=await supabase.rpc('admin_request_coligo_commission_withdrawal',{p_amount_xof:amount,p_payout_phone:phone});
  if(error){setMsg('commission-withdrawal-status','Erreur: '+error.message,false);return;}
  q('commission-withdrawal-amount').value='';
  q('commission-withdrawal-phone').value='';
  setMsg('commission-withdrawal-status','Demande enregistrée. Elle doit être validée par un autre administrateur.',true);
  await loadColigoCommissionWallet();
}
async function reviewColigoCommissionWithdrawal(id,decision){
  const reason=decision==='rejected'?prompt('Motif obligatoire du refus :',''):prompt('Note d’approbation (facultatif) :','Vérifié par un autre administrateur');
  if(decision==='rejected'&&(!reason||!reason.trim()))return;
  const {error}=await supabase.rpc('admin_review_coligo_commission_withdrawal',{p_withdrawal_id:id,p_decision:decision,p_reason:reason&&reason.trim()?reason.trim():null});
  if(error){alert('Erreur: '+error.message);return;}
  await Promise.all([loadColigoCommissionWallet(),loadAudit()]);
}
async function markColigoCommissionPayout(id,status){
  const reason=status==='payout_failed'?prompt('Motif obligatoire de l’échec :',''):null;
  if(status==='payout_failed'&&(!reason||!reason.trim()))return;
  const ref=(status==='paid'||status==='payout_processing')?prompt(status==='paid'?'Référence du transfert réellement effectué (obligatoire) :':'Référence ou note de suivi (facultatif) :',''):null;
  if(status==='paid'&&(!ref||!ref.trim()))return;
  if(status==='paid'&&!confirm('Confirmer que le bénéficiaire a réellement reçu le montant sur son Mobile Money ?'))return;
  const {error}=await supabase.rpc('admin_mark_coligo_commission_withdrawal_payout',{p_withdrawal_id:id,p_status:status,p_reason:reason&&reason.trim()?reason.trim():null,p_payout_reference:ref&&ref.trim()?ref.trim():null});
  if(error){alert('Erreur: '+error.message);return;}
  await Promise.all([loadColigoCommissionWallet(),loadAudit()]);
}
function bindColigoCommissionWallet(){
  const btn=q('commission-withdrawal-submit');
  if(btn)btn.addEventListener('click',()=>requestColigoCommissionWithdrawal().catch(e=>setMsg('commission-withdrawal-status',e.message,false)));
}


function formatXof(value){return Number(value||0).toLocaleString('fr-FR')+' XOF';}
async function loadSasPayWalletSnapshot(){
  const status=q('saspay-wallet-status');
  const body=q('saspay-history-body');
  if(status)status.textContent='Chargement du dernier relevé…';
  const {data,error}=await supabase.rpc('admin_get_saspay_wallet_snapshot');
  if(error){setMsg('saspay-wallet-status','Lecture impossible : '+error.message,false);if(body)body.innerHTML='<tr><td colspan="4">Impossible de charger l’historique.</td></tr>';return;}
  const latest=data?.latest||null;
  const balance=q('saspay-balance'), checked=q('saspay-checked-at');
  if(balance)balance.textContent=latest?formatXof(latest.balance_xof):'— XOF';
  if(checked)checked.textContent=latest?'Vérifié le '+fmtDate(latest.checked_at):'Aucun relevé enregistré';
  const rows=data?.history||[];
  if(body)body.innerHTML=rows.length?rows.map(row=>'<tr><td>'+esc(fmtDate(row.checked_at))+'</td><td><strong>'+esc(formatXof(row.balance_xof))+'</strong></td><td>'+esc(row.note||'-')+'</td><td>'+esc(fmtDate(row.created_at))+'</td></tr>').join(''):'<tr class="empty-row"><td colspan="4">Aucun relevé enregistré.</td></tr>';
  if(status)status.textContent='Dernier relevé enregistré. Ce montant est une saisie manuelle, pas une synchronisation automatique.';
}
async function saveSasPayWalletSnapshot(){
  const amountRaw=q('saspay-balance-input')?.value;
  const amount=Number(amountRaw);
  if(amountRaw===''||!Number.isSafeInteger(amount)||amount<0){setMsg('saspay-wallet-status','Saisis un solde entier positif ou égal à zéro en XOF.',false);return;}
  const dateRaw=q('saspay-checked-input')?.value;
  const checkedAt=dateRaw?new Date(dateRaw):new Date();
  if(Number.isNaN(checkedAt.getTime())||checkedAt.getTime()>Date.now()+5*60*1000){setMsg('saspay-wallet-status','Vérifie la date et l’heure du relevé.',false);return;}
  const note=q('saspay-note-input')?.value?.trim()||null;
  if(!confirm('Enregistrer '+formatXof(amount)+' comme solde disponible relevé dans le portefeuille SasPay BF ?'))return;
  setMsg('saspay-wallet-status','Enregistrement du relevé…',true);
  const {error}=await supabase.rpc('admin_record_saspay_wallet_snapshot',{p_balance_xof:amount,p_checked_at:checkedAt.toISOString(),p_note:note});
  if(error){setMsg('saspay-wallet-status','Enregistrement impossible : '+error.message,false);return;}
  if(q('saspay-balance-input'))q('saspay-balance-input').value='';
  if(q('saspay-note-input'))q('saspay-note-input').value='';
  setMsg('saspay-wallet-status','Relevé enregistré et journalisé. Aucun transfert n’a été effectué.',true);
  await Promise.all([loadSasPayWalletSnapshot(),loadAudit()]);
}
function bindSasPayWalletSnapshot(){
  const save=q('saspay-save'), reload=q('saspay-reload');
  if(save)save.addEventListener('click',()=>saveSasPayWalletSnapshot().catch(e=>setMsg('saspay-wallet-status',e.message,false)));
  if(reload)reload.addEventListener('click',()=>loadSasPayWalletSnapshot().catch(e=>setMsg('saspay-wallet-status',e.message,false)));
}

async function loadDeliveryIssues(){
  const box=q('delivery-issues-admin'); if(!box) return;
  const {data,error}=await supabase.from('delivery_mission_issues')
    .select('id,mission_id,client_user_id,category,description,status,resolution_note,created_at,resolved_at')
    .order('created_at',{ascending:false}).limit(100);
  if(error){box.textContent='Signalements indisponibles : '+error.message;return;}
  if(!data?.length){box.innerHTML='<p class="muted">Aucun signalement de remise.</p>';return;}
  const ids=[...new Set(data.map(x=>x.client_user_id))];
  const {data:profiles}=ids.length?await supabase.from('profiles').select('id,display_name').in('id',ids):{data:[]};
  const names=new Map((profiles||[]).map(p=>[p.id,p.display_name]));
  const labels={damaged:'Colis endommagé',wrong_item:'Mauvais colis / article',missing_item:'Colis incomplet',recipient_mismatch:'Mauvais destinataire',other:'Autre problème'};
  box.innerHTML=data.map(issue=>`<article style="border:1px solid #e2e8f0;border-radius:12px;padding:12px;margin:9px 0">
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><strong>${esc(labels[issue.category]||issue.category)}</strong>${pill(issue.status)}<span class="cell-sub">Mission #${esc(issue.mission_id.slice(0,8))}</span></div>
    <p style="margin:7px 0;font-size:13px">${esc(issue.description)}</p>
    <p class="cell-sub">Client : ${esc(names.get(issue.client_user_id)||issue.client_user_id)} · ${esc(fmtDate(issue.created_at))}</p>
    ${issue.status==='open'?'<button class="btn btn-primary btn-sm" data-resolve-delivery-issue="'+issue.id+'">Traiter et débloquer la livraison</button>':'<p class="muted" style="font-size:12px;margin:6px 0">Résolu : '+esc(issue.resolution_note||'-')+' · '+esc(fmtDate(issue.resolved_at))+'</p>'}
  </article>`).join('');
  box.querySelectorAll('[data-resolve-delivery-issue]').forEach(button=>button.addEventListener('click',()=>resolveDeliveryIssue(button.dataset.resolveDeliveryIssue)));
}
async function resolveDeliveryIssue(issueId){
  const note=prompt('Expliquez la décision ou la solution apportée au client (3 à 1 000 caractères) :','');
  if(!note||note.trim().length<3)return;
  if(!confirm('Confirmer le traitement du signalement ? La mission pourra ensuite être confirmée avec le code destinataire.'))return;
  const {error}=await supabase.rpc('admin_resolve_delivery_mission_issue',{p_issue_id:issueId,p_resolution_note:note.trim()});
  if(error){alert('Impossible de traiter le signalement : '+error.message);return;}
  await loadDeliveryIssues();
}

async function refreshCurrentPage(){
  const page = location.pathname.split('/').pop() || 'index.html';
  const loaders = {
    'index.html': [loadOverview, loadDeliveryIssues],
    'verifications.html': [loadRoleRequests],
    'users.html': [loadUsers],
    'establishments.html': [loadEstablishments],
    'orders.html': [loadOrders],
    'drivers.html': [loadDrivers],
    'withdrawals.html': [loadWithdrawals, loadDriverWithdrawals],
    'commission.html': [loadFinanceConfig],
    'commissions.html': [loadColigoCommissionWallet],
    'payments.html': [loadSasPayWalletSnapshot],
    'audit.html': [loadAudit]
  };
  await Promise.all((loaders[page] || [loadOverview]).map(fn => fn()));
}

async function main(){
  const g = await guardPage({ loginPath: '../connexion/', rolesAllowed: ['admin'], requireApprovedRole: true, requireAAL2: true });
  if(!g) return;
  bindLogout('#logout-btn');
  const who = q('admin-who'); if(who) who.textContent = g.user.email || g.user.id;
  const aal = q('admin-aal'); if(aal) aal.textContent = (g.aal||'').toUpperCase() || 'AAL?';
  bindFinance();
  bindColigoCommissionWallet();
  bindSasPayWalletSnapshot();
  const issueRefresh=q('delivery-issues-refresh'); if(issueRefresh) issueRefresh.addEventListener('click',()=>loadDeliveryIssues().catch(console.error));
  await refreshCurrentPage();
  const refresh = q('admin-refresh'); if(refresh) refresh.addEventListener('click', ()=>refreshCurrentPage().catch(console.error));
  const ordersRefresh=q('orders-refresh'); if(ordersRefresh) ordersRefresh.addEventListener('click', ()=>loadOrders().catch(console.error));
}

let adminRealtimeRefreshTimer = null;
let adminRealtimeRefreshBusy = false;
const ADMIN_LIVE_TABLES = new Set(['user_roles','establishments','orders','delivery_requests','delivery_request_offers','delivery_missions','delivery_mission_events','withdrawal_requests','driver_withdrawal_requests','driver_wallets','driver_wallet_transactions','merchant_wallets','merchant_wallet_transactions','delivery_mission_issues']);
async function refreshAdminLive() {
  if (document.hidden || adminRealtimeRefreshBusy) return;
  adminRealtimeRefreshBusy = true;
  try { await refreshCurrentPage(); } catch (error) { console.warn('ColiGo admin live refresh:', error); }
  finally { adminRealtimeRefreshBusy = false; }
}
window.addEventListener('coligo:db-change', event => {
  if (!ADMIN_LIVE_TABLES.has(event.detail?.table)) return;
  clearTimeout(adminRealtimeRefreshTimer);
  adminRealtimeRefreshTimer = setTimeout(refreshAdminLive, 250);
});
window.addEventListener('coligo:live-fallback', refreshAdminLive);

main().catch(err=>{ console.error(err); setMsg('admin-msg', err.message || String(err), false); });
