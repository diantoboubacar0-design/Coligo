import { supabase } from './supabase-client.js';
import { guardPage } from './guard.js';

const guard = await guardPage({loginPath:'../connexion/',rolesAllowed:['admin'],requireApprovedRole:true,requireAAL2:true});
if (guard?.approved?.includes('admin') && guard.aal === 'aal2') {
  const box=document.getElementById('identity-documents-body');
  const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const labels={selfie:'Selfie',identity_document:'CNIB / passeport',driving_license:'Permis de conduire',business_registration:'Document d’existence'};
  async function load(){
    if(!box)return;
    const {data,error}=await supabase.from('identity_verification_documents').select('id,user_id,document_type,storage_path,status,review_reason,created_at').order('created_at',{ascending:false}).limit(100);
    if(error){box.innerHTML='<tr><td colspan="5">Erreur : '+esc(error.message)+'</td></tr>';return;}
    if(!data?.length){box.innerHTML='<tr><td colspan="5">Aucun justificatif envoyé.</td></tr>';return;}
    const ids=[...new Set(data.map(d=>d.user_id))];
    const {data:profiles}=await supabase.from('profiles').select('id,display_name').in('id',ids);
    const names=new Map((profiles||[]).map(p=>[p.id,p.display_name]));
    box.innerHTML=data.map(d=>'<tr><td>'+esc(names.get(d.user_id)||d.user_id)+'<div class="cell-sub">'+esc(d.user_id)+'</div></td><td>'+esc(labels[d.document_type]||d.document_type)+'</td><td>'+esc(d.status)+(d.review_reason?' · '+esc(d.review_reason):'')+'</td><td>'+esc(new Date(d.created_at).toLocaleString('fr-FR'))+'</td><td class="actions"><button class="btn-xs ghost" data-open="'+esc(d.id)+'">Voir</button>'+(d.status==='pending'?'<button class="btn-xs ok" data-review="'+esc(d.id)+'" data-decision="approved">Valider</button><button class="btn-xs ghost" data-review="'+esc(d.id)+'" data-decision="rejected">Refuser</button>':'')+'</td></tr>').join('');
    box.querySelectorAll('[data-open]').forEach(b=>b.onclick=async()=>{b.disabled=true;try{const doc=data.find(d=>d.id===b.dataset.open);const {data:signed,error}=await supabase.storage.from('identity-verification').createSignedUrl(doc.storage_path,300);if(error)throw error;window.open(signed.signedUrl,'_blank','noopener');}catch(e){alert('Ouverture impossible : '+e.message);}finally{b.disabled=false;}});
    box.querySelectorAll('[data-review]').forEach(b=>b.onclick=async()=>{const decision=b.dataset.decision;const reason=prompt(decision==='approved'?'Motif de validation obligatoire :':'Motif du refus obligatoire :','');if(!reason||reason.trim().length<3)return;b.disabled=true;const {error}=await supabase.rpc('admin_review_identity_document',{p_document_id:b.dataset.review,p_decision:decision,p_reason:reason.trim()});if(error){alert('Décision impossible : '+error.message);b.disabled=false;return;}await load();});
  }
  document.getElementById('identity-refresh')?.addEventListener('click',load);
  await load();
}
