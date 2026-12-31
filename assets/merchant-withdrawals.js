import { supabase, q, setMsg, getProfile } from './supabase-client.js';
import { guardPage, bindLogout } from './guard.js';

function money(n){ return Number(n||0).toLocaleString('fr-FR')+' FCFA'; }
function esc(s){ return String(s??'').replace(/[&<>"']/g,m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m])); }
function pill(status){ const m={pending_authorization:'warn',approved:'ok',rejected:'no',payout_processing:'warn',paid:'ok',payout_failed:'no'}; return `<span class="pill ${m[status]||'neutral'}">${esc(status)}</span>`; }

async function main(){
  const space = document.body.dataset.merchantSpace;
  if(!space) return;
  const g = await guardPage({ loginPath: '../connexion/' });
  if(!g) return;
  bindLogout('#logout-btn');
  const who=q('merchant-who'); if(who) who.textContent = g.profile?.display_name || g.user.email || g.user.id;
  const msg=q('wd-msg');
  const payoutPhoneInput = q('wd-payout-phone');
  if (payoutPhoneInput) {
    const { data: establishment, error: establishmentError } = await supabase.from('establishments').select('payout_phone').eq('owner_user_id', g.user.id).eq('kind', space).maybeSingle();
    if (establishmentError) setMsg(msg, 'Impossible de charger le numéro de retrait: ' + establishmentError.message, 'err');
    else if (establishment?.payout_phone) payoutPhoneInput.value = establishment.payout_phone;
  }
  // ensure wallet exists (0 balance by default; no fake funds)
  const { error: wErr } = await supabase.rpc('ensure_merchant_wallet', { p_merchant_space: space });
  if(wErr){ setMsg(msg, 'Portefeuille: '+wErr.message, 'err'); }

  async function load(){
    const { data: wallet } = await supabase.from('merchant_wallets').select('id,available_xof,reserved_xof,currency').eq('owner_user_id', g.user.id).eq('merchant_space', space).maybeSingle();
    if(q('wd-available')) q('wd-available').textContent = wallet ? money(wallet.available_xof) : '-';
    if(q('wd-reserved')) q('wd-reserved').textContent = wallet ? money(wallet.reserved_xof) : '-';
    const { data: ledger, error: ledgerError } = await supabase.from('merchant_wallet_transactions').select('id,transaction_type,product_gross_xof,saspay_fee_merchant_xof,amount_xof,available_after_xof,reserved_after_xof,created_at,order_id,metadata').eq('owner_user_id', g.user.id).eq('merchant_space', space).order('created_at',{ascending:false}).limit(30);
    const ledgerBox=q('wd-earnings-body');
    if(ledgerBox){
      if(ledgerError){ ledgerBox.innerHTML = `<tr><td colspan="6">Erreur: ${esc(ledgerError.message)}</td></tr>`; }
      else if(!ledger || !ledger.length){ ledgerBox.innerHTML = '<tr class="empty-row"><td colspan="6">Aucune transaction pour le moment.</td></tr>'; }
      else { ledgerBox.innerHTML = ledger.map(r=>`<tr><td>${esc(r.metadata?.order_reference || (r.order_id ? String(r.order_id).slice(0,8) : '—'))}</td><td>${esc(({sale_credit:'Vente créditée',withdrawal_requested:'Retrait demandé',withdrawal_paid:'Retrait payé',withdrawal_rejected:'Retrait rejeté',withdrawal_payout_failed:'Retrait échoué',refund:'Remboursement',adjustment:'Ajustement'})[r.transaction_type] || r.transaction_type || 'Transaction')}</td><td>${money(r.product_gross_xof)}</td><td>${money(r.saspay_fee_merchant_xof)}</td><td><strong>${money(r.amount_xof)}</strong></td><td>${new Date(r.created_at).toLocaleString('fr-FR')}</td></tr>`).join(''); }
    }
    const { data: reqs, error } = await supabase.from('withdrawal_requests').select('id,amount_xof,status,requested_at,review_reason,payout_phone').eq('owner_user_id', g.user.id).eq('merchant_space', space).order('requested_at',{ascending:false}).limit(20);
    const box=q('wd-body');
    if(error){ box.innerHTML = `<tr><td colspan="${space === 'restaurant' ? 5 : 4}">Erreur: ${esc(error.message)}</td></tr>`; return; }
    if(!reqs || !reqs.length){ box.innerHTML = `<tr class="empty-row"><td colspan="${space === 'restaurant' ? 5 : 4}">Aucune demande de retrait.</td></tr>`; return; }
    box.innerHTML = reqs.map(r=>`<tr><td>${money(r.amount_xof)}</td>${space === 'restaurant' ? `<td>${esc(r.payout_phone || '-')}</td>` : ''}<td>${pill(r.status)}</td><td>${new Date(r.requested_at).toLocaleString('fr-FR')}</td><td>${esc(r.review_reason||'-')}</td></tr>`).join('');
  }

  const form=q('wd-form');
  if(form) form.addEventListener('submit', async (e)=>{
    e.preventDefault();
    const amount = Math.round(Number(q('wd-amount').value||0));
    if(!amount || amount<=0){ setMsg(msg,'Montant invalide.','err'); return; }
    if (payoutPhoneInput) {
      const phone = payoutPhoneInput.value.trim();
      if (!phone) { setMsg(msg, 'Renseigne le numéro Mobile Money de réception.', 'err'); return; }
      setMsg(msg, 'Enregistrement du numéro et envoi de la demande...', 'info');
      const { error: phoneError } = await supabase.rpc('merchant_save_payout_phone', { p_merchant_space: space, p_phone: phone });
      if (phoneError) { setMsg(msg, phoneError.message || 'Numéro de réception invalide.', 'err'); return; }
    } else setMsg(msg,'Envoi de la demande...','info');
    const { error } = await supabase.rpc('request_withdrawal', { p_merchant_space: space, p_amount_xof: amount });
    if(error){ setMsg(msg, error.message || 'Demande refusée.', 'err'); return; }
    setMsg(msg,'Demande envoyée. Statut: en attente d’autorisation administrateur. Aucun virement exécuté.','ok');
    form.reset();
    await load();
  });

  await load();
}
main().catch(e=>{ console.error(e); const m=document.getElementById('wd-msg'); if(m){ m.textContent=e.message; m.className='pay-msg err'; } });
