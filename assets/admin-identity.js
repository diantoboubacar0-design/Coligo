import { supabase } from './supabase-client.js';
import { guardPage } from './guard.js';

const guard = await guardPage({loginPath:'../connexion/',rolesAllowed:['admin'],requireApprovedRole:true,requireAAL2:true});
if (guard?.approved?.includes('admin') && guard.aal === 'aal2') {
  const box=document.getElementById('identity-documents-body');
  const precheck=document.getElementById('identity-precheck-body');
  const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const labels={selfie:'Selfie',identity_document_front:'CNIB / passeport — recto',identity_document_back:'CNIB / passeport — verso',driving_license_front:'Permis de conduire — recto',driving_license_back:'Permis de conduire — verso',identity_document:'Ancienne pièce à remplacer',driving_license:'Ancien permis à remplacer',business_registration:'Document d’existence'};
  const requiredFor=role=>{
    if(role.role==='livreur' || (role.role==='commerce' && ['boutique','restaurant'].includes(role.requested_establishment_kind))) return [
      {type:'selfie',label:'Selfie du responsable/candidat'},
      {types:['identity_document_front','driving_license_front'],label:'Pièce d’identité — recto'},
      {types:['identity_document_back','driving_license_back'],label:'Pièce d’identité — verso'}
    ];
    return null;
  };
  async function load(){
    if(!box)return;
    const [docsResult,rolesResult]=await Promise.all([
      supabase.from('identity_verification_documents').select('id,user_id,document_type,storage_path,status,review_reason,created_at,mime_type,file_size_bytes').order('created_at',{ascending:false}).limit(200),
      supabase.from('user_roles').select('user_id,role,status,requested_establishment_kind,requested_vehicle_motorized,requested_at').in('role',['livreur','commerce']).in('status',['pending','approved']).order('requested_at',{ascending:false}).limit(200)
    ]);
    if(docsResult.error){box.innerHTML='<tr><td colspan="5">Erreur : '+esc(docsResult.error.message)+'</td></tr>';return;}
    const data=docsResult.data||[];
    const roles=rolesResult.error?[]:(rolesResult.data||[]);
    const ids=[...new Set([...data.map(d=>d.user_id),...roles.map(r=>r.user_id)])];
    const {data:profiles}=ids.length?await supabase.from('profiles').select('id,display_name').in('id',ids):{data:[]};
    const names=new Map((profiles||[]).map(p=>[p.id,p.display_name]));
    const latestByUserType=new Map();
    for(const d of data){const k=d.user_id+':'+d.document_type;if(!latestByUserType.has(k))latestByUserType.set(k,d);}
    if(precheck){
      const applicable=roles.map(role=>({role,required:requiredFor(role)})).filter(x=>x.required);
      precheck.innerHTML=applicable.length?applicable.map(({role,required})=>{
        const docs=required.map(req=>{
          const candidates=(req.types||[req.type]).map(type=>latestByUserType.get(role.user_id+':'+type)).filter(Boolean).sort((a,b)=>new Date(b.created_at)-new Date(a.created_at));
          return {req,doc:candidates[0]||null};
        });
        const ready=docs.every(x=>x.doc?.status==='approved' && x.doc.file_size_bytes>0 && x.doc.file_size_bytes<=10485760 && ['image/jpeg','image/png','image/webp','application/pdf'].includes(x.doc.mime_type));
        const pending=docs.some(x=>!x.doc||x.doc.status==='pending');
        const state=ready?'Pièces approuvées — dossier prêt':pending?'Pièces manquantes ou en attente':'Dossier à corriger';
        return '<tr><td>'+esc(names.get(role.user_id)||role.user_id)+'</td><td>'+esc(role.role==='livreur'?'Livreur':(role.requested_establishment_kind==='restaurant'?'Restaurant':'Boutique'))+'</td><td>'+docs.map(x=>'<div>'+esc(x.req.label)+' : <strong>'+esc(x.doc?.status||'manquant')+'</strong></div>').join('')+'</td><td><strong>'+esc(state)+'</strong><div class="cell-sub">Précontrôle automatique des exigences et fichiers</div></td><td><a href="#identity-documents">Examiner les pièces</a></td></tr>';
      }).join(''):'<tr><td colspan="5">Aucune demande professionnelle à contrôler.</td></tr>';
    }
    if(!data.length){box.innerHTML='<tr><td colspan="5">Aucun justificatif envoyé.</td></tr>';return;}
    box.innerHTML=data.map(d=>'<tr><td>'+esc(names.get(d.user_id)||d.user_id)+'<div class="cell-sub">'+esc(d.user_id)+'</div></td><td>'+esc(labels[d.document_type]||d.document_type)+'</td><td>'+esc(d.status)+(d.review_reason?' · '+esc(d.review_reason):'')+'</td><td>'+esc(new Date(d.created_at).toLocaleString('fr-FR'))+'</td><td class="actions"><button class="btn-xs ghost" data-open="'+esc(d.id)+'">Voir</button>'+(d.status==='pending'?'<button class="btn-xs ok" data-review="'+esc(d.id)+'" data-decision="approved">Valider</button><button class="btn-xs ghost" data-review="'+esc(d.id)+'" data-decision="rejected">Refuser</button>':'')+'</td></tr>').join('');
    box.querySelectorAll('[data-open]').forEach(b=>b.onclick=async()=>{b.disabled=true;try{const doc=data.find(d=>d.id===b.dataset.open);const {data:signed,error}=await supabase.storage.from('identity-verification').createSignedUrl(doc.storage_path,300);if(error)throw error;window.open(signed.signedUrl,'_blank','noopener');}catch(e){alert('Ouverture impossible : '+e.message);}finally{b.disabled=false;}});
    box.querySelectorAll('[data-review]').forEach(b=>b.onclick=async()=>{const decision=b.dataset.decision;const reason=prompt(decision==='approved'?'Motif de validation obligatoire :':'Motif du refus obligatoire :','');if(!reason||reason.trim().length<3)return;b.disabled=true;const {error}=await supabase.rpc('admin_review_identity_document',{p_document_id:b.dataset.review,p_decision:decision,p_reason:reason.trim()});if(error){alert('Décision impossible : '+error.message);b.disabled=false;return;}await load();});
  }
  document.getElementById('identity-refresh')?.addEventListener('click',load);
  await load();
}
