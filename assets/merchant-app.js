import { supabase } from './supabase-client.js';
import { guardPage, bindLogout } from './guard.js';

const q = (id) => document.getElementById(id);
function startupTimeout(promise, ms) {
  return Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('La vérification de connexion prend trop de temps. Vérifiez Internet puis reconnectez-vous.')), ms))]);
}
try {
  const g = await startupTimeout(guardPage({ loginPath: '../connexion/', rolesAllowed: ['commerce','admin'], requireApprovedRole: true }), 10000);
  if (g) bindLogout('#logout-btn');
} catch (error) {
  const msg = q('m-msg');
  if (msg) { msg.textContent = error.message || 'Connexion impossible.'; msg.style.color = '#b91c1c'; }
  const select = q('est-select');
  if (select) select.innerHTML = '<option value="">Connexion non vérifiée — rechargez la page</option>';
  const products = q('products-box');
  if (products) products.textContent = 'Catalogue indisponible : vérification de connexion interrompue.';
  ['p-name','p-price','p-wholesale-min','p-wholesale-price','p-track-stock','p-stock','p-image','p-desc','p-active','btn-save-product','btn-new-product'].forEach(id => { const el=q(id); if(el) el.disabled=true; });
  throw error;
}
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
const money = (n) => new Intl.NumberFormat('fr-FR').format(Number(n||0)) + ' FCFA';
const fmt = (d) => d ? new Date(d).toLocaleString('fr-FR') : '-';
function setMsg(t, kind='info'){ const el=q('m-msg'); if(!el) return; el.style.color = kind==='err'?'#b91c1c':(kind==='ok'?'#166534':'#475569'); el.textContent=t||''; }
function setProductMsg(t, kind='info'){ const el=q('product-form-message'); if(el){ el.style.color=kind==='err'?'#b91c1c':(kind==='ok'?'#166534':'#475569'); el.textContent=t||''; } setMsg(t,kind); }
function productErrorMessage(error){ const parts=[error?.message||String(error||'')]; if(error?.code) parts.push('Code: '+error.code); if(error?.details) parts.push('Détails: '+error.details); if(error?.hint) parts.push('Indication: '+error.hint); return parts.filter(Boolean).join(' — '); }
function withMerchantTimeout(promise,ms,message){ return Promise.race([promise,new Promise((_,reject)=>setTimeout(()=>reject(new Error(message)),ms))]); }

let currentEst = null;
let currentProducts = [];
// Taux estimatif SasPay affiché à la boutique.
let merchantSaspayFeeRatePercent = 3;
let editingProductImages = [];
let removeExistingProductImages = false;
const space = document.body?.dataset?.merchantSpace || 'boutique';
const wantedKind = space === 'restaurant' ? 'restaurant' : 'boutique';
const openingDays = [
  ['mon','Lundi'],['tue','Mardi'],['wed','Mercredi'],['thu','Jeudi'],
  ['fri','Vendredi'],['sat','Samedi'],['sun','Dimanche']
];

function renderAvailabilityForm(est){
  const available=q('availability-is-available');
  const enabled=q('availability-hours-enabled');
  const rows=q('availability-hours-rows');
  if(!available || !enabled || !rows) return;
  available.checked=est.is_available!==false;
  enabled.checked=!!est.hours_enabled;
  const hours=est.opening_hours||{};
  const allowed=est.status==='approved';
  rows.innerHTML=openingDays.map(([day,label])=>{
    const slot=Array.isArray(hours[day])?hours[day][0]:null;
    const open=slot?.open||'08:00';
    const close=slot?.close||'18:00';
    return '<div style="display:grid;grid-template-columns:minmax(90px,1fr) auto auto auto;gap:8px;align-items:center;padding:6px 0;border-bottom:1px solid #e5e7eb">'+
      '<label><input type="checkbox" data-hours-day="'+day+'" '+(slot?'checked':'')+' '+(!allowed?'disabled':'')+'> '+label+'</label>'+
      '<label class="muted">De <input type="time" data-hours-open="'+day+'" value="'+open+'" '+(!allowed||!slot?'disabled':'')+'></label>'+
      '<label class="muted">à <input type="time" data-hours-close="'+day+'" value="'+close+'" '+(!allowed||!slot?'disabled':'')+'></label>'+
      '<span class="muted" style="font-size:12px">'+(slot?'Ouvert':'Fermé')+'</span></div>';
  }).join('');
  rows.querySelectorAll('[data-hours-day]').forEach(el=>el.addEventListener('change',()=>{
    const day=el.dataset.hoursDay;
    rows.querySelector('[data-hours-open="'+day+'"]').disabled=!allowed||!el.checked;
    rows.querySelector('[data-hours-close="'+day+'"]').disabled=!allowed||!el.checked;
  }));
  available.disabled=!allowed;
  enabled.disabled=!allowed;
  q('availability-save').disabled=!allowed;
}

async function saveAvailability(ev){
  ev.preventDefault();
  if(!currentEst||currentEst.status!=='approved') return;
  const isAvailable=q('availability-is-available').checked;
  const hoursEnabled=q('availability-hours-enabled').checked;
  const openingHours={};
  for(const [day] of openingDays){
    const active=q('availability-hours-rows').querySelector('[data-hours-day="'+day+'"]').checked;
    const open=q('availability-hours-rows').querySelector('[data-hours-open="'+day+'"]').value;
    const close=q('availability-hours-rows').querySelector('[data-hours-close="'+day+'"]').value;
    if(active&&(!open||!close||open>=close)){
      q('availability-msg').textContent='Horaires invalides : la fermeture doit être après l’ouverture.';
      q('availability-msg').style.color='#b91c1c';
      return;
    }
    openingHours[day]=active?[{open,close}]:[];
  }
  const btn=q('availability-save');
  btn.disabled=true;
  btn.textContent='Enregistrement...';
  try{
    const {data,error}=await supabase.rpc('merchant_update_establishment_availability',{
      p_establishment_id:currentEst.id,
      p_is_available:isAvailable,
      p_hours_enabled:hoursEnabled,
      p_opening_hours:openingHours
    });
    if(error) throw error;
    currentEst={...currentEst,is_available:data.is_available,hours_enabled:data.hours_enabled,opening_hours:data.opening_hours};
    renderAvailabilityForm(currentEst);
    q('availability-msg').textContent=data.accepting_orders_now?'Enregistré : établissement ouvert aux commandes maintenant.':'Enregistré : établissement fermé aux commandes maintenant.';
    q('availability-msg').style.color='#166534';
    setMsg('Disponibilité et horaires enregistrés.','ok');
  }catch(error){
    q('availability-msg').textContent=error.message||'Enregistrement impossible.';
    q('availability-msg').style.color='#b91c1c';
  }finally{
    btn.disabled=currentEst.status!=='approved';
    btn.textContent='Enregistrer les horaires';
  }
}

const requestedKind = (()=>{
  try { return (JSON.parse(localStorage.getItem('coligo_requested_establishment_kind')||'null')) || null; } catch { return null; }
})();

async function renderMerchantProfileChecklist(){
  const box=q('merchant-profile-check');
  if(!box) return;
  box.innerHTML='<p class="muted">Vérification du profil en cours…</p>';
  try{
    const {data:{user}}=await supabase.auth.getUser();
    if(!user){box.textContent='Connectez-vous pour vérifier votre profil.';return;}
    const [{data:profile,error:profileError},{data:docs,error:docsError}]=await Promise.all([
      supabase.from('profiles').select('display_name').eq('id',user.id).maybeSingle(),
      supabase.from('identity_verification_documents')
        .select('document_type,status,storage_path,created_at,id')
        .eq('user_id',user.id)
        .in('document_type',['selfie','identity_document_front','identity_document_back','driving_license_front','driving_license_back'])
        .order('created_at',{ascending:false}).order('id',{ascending:false})
    ]);
    if(profileError) throw profileError;
    if(docsError) throw docsError;
    const latest={};
    for(const d of (docs||[])){if(!latest[d.document_type]) latest[d.document_type]=d;}
    const selfie=latest.selfie||null;
    // CNIB/passeport or permis: use one complete pair, never mix recto and verso.
    const identityFront=latest.identity_document_front||null;
    const identityBack=latest.identity_document_back||null;
    const licenceFront=latest.driving_license_front||null;
    const licenceBack=latest.driving_license_back||null;
    const identityPair=!!identityFront&&!!identityBack;
    const licencePair=!!licenceFront&&!!licenceBack;
    const useLicence=!identityPair&&licencePair;
    const front=useLicence?licenceFront:identityFront;
    const back=useLicence?licenceBack:identityBack;
    const documentLabel=useLicence?'Permis de conduire':'CNIB / passeport';
    const managerName=q('restaurant-manager-name');
    if(managerName && document.activeElement!==managerName) managerName.value=profile?.display_name||'';
    const checks=[
      {label:'Nom du responsable renseigné',ok:!!profile?.display_name?.trim(),status:profile?.display_name?'renseigné':'manquant'},
      {label:'Photo selfie approuvée',ok:selfie?.status==='approved'&&!!selfie?.storage_path,status:selfie?.status||'à envoyer'},
      {label:documentLabel+' — recto approuvé',ok:front?.status==='approved'&&!!front?.storage_path,status:front?.status||'à envoyer'},
      {label:documentLabel+' — verso approuvé',ok:back?.status==='approved'&&!!back?.storage_path,status:back?.status||'à envoyer'},
      {label:'Établissement approuvé',ok:currentEst?.status==='approved',status:currentEst?.status||'à créer'}
    ];
    const done=checks.filter(x=>x.ok).length;
    const all=done===checks.length;
    box.innerHTML='<div class="merchant-verification-summary"><div><strong>'+done+'/'+checks.length+' vérifications validées</strong><p class="muted" style="margin:4px 0 0">'+(all?'Votre profil est complet. Vous pouvez publier vos articles.':'Complétez les éléments ci-dessous avant toute publication.')+'</p></div><span class="pill '+(all?'ok':'warn')+'">'+(all?'Profil complet':'Publication bloquée')+'</span></div>'+
      '<div class="merchant-verification-grid">'+checks.map((x,index)=>'<div class="merchant-verification-row"><span class="merchant-verification-label"><span class="merchant-verification-number">'+(index+1)+'</span>'+esc(x.label)+'</span><span class="merchant-verification-status '+(x.ok?'is-ok':'is-pending')+'">'+(x.ok?'✓ Validé':'○ '+esc(x.status))+'</span></div>').join('')+'</div>'+
      '<p class="muted" style="font-size:12px;margin:12px 0 0">Pour un restaurant, une selfie et les justificatifs d’identité du responsable sont requis. Aucun document non prévu par les règles de validation n’est demandé.</p>'+
      (!all?'<p style="margin:14px 0 0"><a class="btn btn-outline btn-sm" href="../compte/">Compléter mon profil / envoyer mes documents</a></p>':'');
  }catch(error){
    box.innerHTML='<p class="muted">Impossible de vérifier le profil pour le moment : '+esc(error.message||'erreur')+'. La sécurité de publication reste contrôlée par le serveur.</p><a class="btn btn-outline btn-sm" href="../compte/">Ouvrir Mon compte</a>';
  }
}

function renderRestaurantEstablishmentEditor(est){
  const form=q('restaurant-establishment-form');
  if(!form) return;
  form.hidden=!est;
  if(!est) return;
  const editable=['pending','approved'].includes(est?.status);
  q('restaurant-est-name').value=est?.name||'';
  q('restaurant-est-phone').value=est?.phone_contact||'';
  q('restaurant-est-address').value=est?.address||'';
  ['restaurant-est-name','restaurant-est-phone','restaurant-est-address','restaurant-est-save'].forEach(id=>{if(q(id)) q(id).disabled=!editable;});
  q('restaurant-est-edit-status').textContent=editable?'Vous pouvez modifier ces informations.':'Modification indisponible pour le statut actuel.';
}
async function saveRestaurantEstablishment(ev){
  ev.preventDefault();
  if(space!=='restaurant'||!currentEst) return;
  const button=q('restaurant-est-save'), status=q('restaurant-est-edit-status');
  button.disabled=true; button.textContent='Enregistrement…'; status.textContent='';
  try{
    const {data,error}=await supabase.rpc('restaurant_update_establishment_profile',{
      p_establishment_id:currentEst.id,
      p_name:q('restaurant-est-name').value.trim(),
      p_phone_contact:q('restaurant-est-phone').value.trim()||null,
      p_address:q('restaurant-est-address').value.trim()||null
    });
    if(error) throw error;
    currentEst={...currentEst,...data};
    const option=q('est-select')?.selectedOptions?.[0];
    if(option) option.textContent=currentEst.name+' ('+currentEst.status+')';
    q('est-status').innerHTML='<span class="pill '+(currentEst.status==='approved'?'ok':'warn')+'">'+esc(currentEst.status)+'</span> <span class="muted" style="font-size:12px">Informations enregistrées</span>';
    status.textContent='Informations du restaurant enregistrées.'; status.style.color='#166534';
    q('merchant-who-name').textContent=currentEst.name;
    await renderMerchantProfileChecklist();
  }catch(error){ status.textContent=error.message||'Enregistrement impossible.'; status.style.color='#b91c1c'; }
  finally{ button.disabled=!['pending','approved'].includes(currentEst?.status); button.textContent='Enregistrer les informations'; }
}
async function saveRestaurantManagerProfile(ev){
  ev.preventDefault();
  if(space!=='restaurant') return;
  const button=q('restaurant-manager-save'), status=q('restaurant-manager-status');
  button.disabled=true; button.textContent='Enregistrement…'; status.textContent='';
  try{
    const {data:{user}}=await supabase.auth.getUser();
    if(!user) throw new Error('Session expirée. Reconnectez-vous.');
    const display_name=q('restaurant-manager-name').value.trim();
    if(!display_name) throw new Error('Le nom du responsable est obligatoire.');
    const {error}=await supabase.from('profiles').update({display_name}).eq('id',user.id);
    if(error) throw error;
    status.textContent='Profil du responsable enregistré.'; status.style.color='#166534';
    await renderMerchantProfileChecklist();
  }catch(error){ status.textContent=error.message||'Enregistrement impossible.'; status.style.color='#b91c1c'; }
  finally{ button.disabled=false; button.textContent='Enregistrer le profil'; }
}

async function loadMyEstablishments(){
  const { data: { user } } = await supabase.auth.getUser();
  q('merchant-who-name').textContent = user?.email || user?.id || '-';
  const metaKind = user?.user_metadata?.requested_establishment_kind;
  const kindHint = (metaKind === 'restaurant' || metaKind === 'boutique') ? metaKind : ((requestedKind === 'restaurant' || requestedKind === 'boutique') ? requestedKind : wantedKind);
  const { data, error } = await supabase.from('establishments').select('*').eq('owner_user_id', user.id).order('created_at',{ascending:false});
  if(error) throw error;
  const own = (data||[]);
  const list = own.filter(e => e.kind === wantedKind || (wantedKind === 'boutique' && e.kind === 'shop'));
  const sel = q('est-select');
  sel.innerHTML = '';
  const box = q('est-status');
  if(!list.length){
    // Ne jamais laisser le catalogue afficher « Chargement... » quand le compte
    // n'a pas encore d'établissement : cette situation est normale avant sa création.
    const productsBox = q('products-box');
    if(productsBox) productsBox.innerHTML = '<div class="empty-state" style="text-align:left"><strong>Votre établissement n’est pas encore créé.</strong><p>Créez d’abord votre établissement ci-dessus. Après sa validation par l’administration, vous pourrez ajouter vos produits.</p></div>';
    currentProducts = [];
    const pendingOther = own.find(e => e.status === 'pending');
    sel.innerHTML = '<option value="">Aucun établissement (ce type)</option>';
    if(pendingOther){
      box.innerHTML = `<span class="pill warn">Aucun établissement ${wantedKind}.</span> <span class="muted" style="font-size:12px">Un établissement ${esc(pendingOther.kind)} est déjà lié (statut ${esc(pendingOther.status)}).</span>`;
    } else {
      box.innerHTML = `<span class="pill warn">Aucun établissement lié.</span>`;
    }
    box.insertAdjacentHTML('beforeend', `
      <details id="est-create" style="margin-top:10px"><summary class="btn btn-outline btn-sm" style="display:inline-flex;cursor:pointer">Créer mon établissement (${wantedKind})</summary>
        <form id="est-create-form" style="margin-top:10px;display:grid;grid-template-columns:1fr 1fr;gap:10px;max-width:760px">
          <label class="field"><span>Nom</span><input id="est-name" required placeholder="Nom de l'établissement"></label>
          <label class="field"><span>Téléphone contact</span><input id="est-phone" placeholder="+226..."></label>
          <label class="field" style="grid-column:1/-1"><span>Adresse</span><input id="est-address" placeholder="Adresse / zone"></label>
          <div style="grid-column:1/-1;display:flex;gap:10px;align-items:center;flex-wrap:wrap">
            <button class="btn btn-primary btn-sm" type="submit">Soumettre (en attente validation admin)</button>
            <span class="muted" style="font-size:12px">Type: <strong>${wantedKind}</strong> (lié à votre compte). Aucune approbation automatique.</span>
          </div>
        </form>
      </details>`);
    const form = document.getElementById('est-create-form');
    if(form){
      form.onsubmit = async (ev)=>{
        ev.preventDefault();
        const name = q('est-name').value.trim();
        if(!name){ setMsg('Nom établissement requis.','err'); return; }
        setMsg('Soumission établissement...', 'info');
        const { error: insErr } = await supabase.from('establishments').insert({
          owner_user_id: user.id,
          kind: wantedKind,
          name,
          phone_contact: q('est-phone').value.trim() || null,
          address: q('est-address').value.trim() || null,
          status: 'pending'
        });
        if(insErr){ setMsg(insErr.message || 'Création impossible.', 'err'); return; }
        setMsg('Établissement soumis (pending). Validation admin requise.', 'ok');
        await loadMyEstablishments();
      };
    }
    disableAll(true);
    await renderMerchantProfileChecklist();
    return;
  }
  for(const e of list){
    const o=document.createElement('option'); o.value=e.id; o.textContent=`${e.name} (${e.status})`; sel.appendChild(o);
  }
  sel.onchange = ()=> selectEst(list.find(x=>x.id===sel.value));
  await selectEst(list[0]);
}

function disableAll(dis){ ['p-name','p-price','p-wholesale-min','p-wholesale-price','p-track-stock','p-stock','p-image','p-desc','p-active','btn-save-product','btn-new-product'].forEach(id=>{ const el=q(id); if(el) el.disabled=dis; }); }

async function selectEst(est){
  currentEst = est;
  if(!est){ disableAll(true); return; }
  q('est-select').value = est.id;
  q('est-status').innerHTML = `<span class="pill ${est.status==='approved'?'ok':(est.status==='pending'?'warn':'bad')}">${esc(est.status)}</span> <span class="muted" style="font-size:12px">ID: ${esc(est.id)}</span>`;
  const allowed = est.status === 'approved';
  if(space==='restaurant') renderRestaurantEstablishmentEditor(est);
  await renderMerchantProfileChecklist();
  renderAvailabilityForm(est);
  disableAll(!allowed);
  if(!allowed) setMsg("Établissement non approuvé: gestion catalogue/commandes bloquée (statut réel).", 'err');
  else setMsg('Établissement chargé.', 'ok');
  await Promise.all([loadProducts(), loadOrders(), loadFinanceSummary(), ...(space === 'restaurant' ? [] : [loadDashboardSummary()])]);
}

function renderProductPhotoPreview(files=[]){
  const preview=q('p-photo-preview'), remove=q('p-photo-remove');
  if(!preview) return;
  const selected=Array.from(files||[]);
  const urls=selected.length?selected.map(file=>URL.createObjectURL(file)):editingProductImages;
  preview.innerHTML=urls.map((url,index)=>'<img src="'+esc(url)+'" alt="Photo du produit '+(index+1)+'">').join('');
  preview.hidden=!urls.length;
  if(remove) remove.hidden=!urls.length;
}
function clearProductPhotoSelection(){
  const input=q('p-photo-file');
  if(input) input.value='';
  renderProductPhotoPreview([]);
}
async function uploadProductPhotos(){
  const input=q('p-photo-file'), files=Array.from(input?.files||[]);
  if(!files.length) return [];
  if(files.length>5) throw new Error('Vous pouvez ajouter 5 photos maximum par produit.');
  const {data:{user}}=await supabase.auth.getUser();
  if(!user) throw new Error('Votre session a expiré. Reconnectez-vous.');
  if(!currentEst?.id) throw new Error('Établissement introuvable.');
  const urls=[];
  for(const file of files){
    if(!['image/jpeg','image/png','image/webp'].includes(file.type)) throw new Error('Format photo non accepté. Utilisez JPG, PNG ou WebP.');
    if(file.size>5*1024*1024) throw new Error('Une photo dépasse 5 Mo. Choisissez des images plus légères.');
    const ext=file.type==='image/png'?'png':file.type==='image/webp'?'webp':'jpg';
    const path=user.id+'/'+currentEst.id+'/'+crypto.randomUUID()+'.'+ext;
    const {error}=await supabase.storage.from('product-images').upload(path,file,{cacheControl:'31536000',contentType:file.type,upsert:false});
    if(error) throw new Error('Envoi d’une photo impossible : '+error.message);
    urls.push(supabase.storage.from('product-images').getPublicUrl(path).data.publicUrl);
  }
  return urls;
}
function readProductForm(){
  return {
    name: q('p-name').value.trim(),
    price_xof: Math.max(0, parseInt(q('p-price').value||'0',10)||0),
    wholesale_min_qty: space === 'restaurant' ? null : (q('p-wholesale-min').value.trim() ? Math.max(2, parseInt(q('p-wholesale-min').value,10)||2) : null),
    wholesale_price_xof: space === 'restaurant' ? null : (q('p-wholesale-price').value.trim() ? Math.max(0, parseInt(q('p-wholesale-price').value,10)||0) : null),
    track_stock: q('p-track-stock').checked,
    stock_qty: Math.max(0, parseInt(q('p-stock').value||'0',10)||0),
    image_url: q('p-image').value.trim() || null,
    description: q('p-desc').value.trim() || null,
    is_active: q('p-active').value === 'true',
  };
}
function fillProductForm(p){
  q('p-id').value = p?.id || '';
  q('p-name').value = p?.name || '';
  q('p-price').value = p?.price_xof ?? 0;
  if(q('p-wholesale-min')) q('p-wholesale-min').value = space === 'restaurant' ? '' : (p?.wholesale_min_qty ?? '');
  if(q('p-wholesale-price')) q('p-wholesale-price').value = space === 'restaurant' ? '' : (p?.wholesale_price_xof ?? '');
  q('p-track-stock').checked = p?.track_stock !== false;
  q('p-stock').value = p?.stock_qty ?? 0;
  q('p-stock').disabled = !!p?.id;
  editingProductImages = Array.isArray(p?.image_urls) && p.image_urls.length ? p.image_urls.slice(0,5) : (p?.image_url ? [p.image_url] : []);
  removeExistingProductImages = false;
  q('p-image').value = p?.image_url || '';
  clearProductPhotoSelection();
  q('p-desc').value = p?.description || '';
  q('p-active').value = String(p?.is_active ?? true);
  q('btn-save-product').textContent = p?.id ? 'Enregistrer les modifications' : 'Créer le produit';
}

async function loadProducts(){
  const box=q('products-box');
  if(!currentEst){ box.textContent='Aucun établissement.'; return; }
  const { data, error } = await supabase.from('products').select('id,name,description,price_xof,wholesale_min_qty,wholesale_price_xof,stock_qty,track_stock,is_active,image_url,image_urls,updated_at,created_at').eq('establishment_id', currentEst.id).order('created_at',{ascending:false});
  if(error){ box.innerHTML='<span class="pill warn">Erreur</span> '+esc(productErrorMessage(error)); return; }
  currentProducts = data||[];
  renderProductList();
}
function renderProductList(){
  const box=q('products-box'); if(!box) return;
  if(!currentProducts.length){ box.innerHTML='<div class="empty-state" style="text-align:left"><p>Aucun produit enregistré. Ajoutez votre premier produit.</p></div>'; return; }
  const term=(q('product-search')?.value||'').trim().toLocaleLowerCase();
  const requestedFilter=q('product-filter')?.value||'all';
  const filter=space === 'restaurant' && requestedFilter === 'wholesale' ? 'all' : requestedFilter;
  const rows=currentProducts.filter(p=>{
    const matches=!term || (p.name+' '+(p.description||'')).toLocaleLowerCase().includes(term);
    const stock=Number(p.stock_qty||0);
    const byFilter=filter==='active'?p.is_active:filter==='inactive'?!p.is_active:filter==='low'?p.is_active&&p.track_stock!==false&&stock>0&&stock<=5:filter==='out'?p.is_active&&p.track_stock!==false&&stock<=0:filter==='wholesale'?!!p.wholesale_min_qty:true;
    return matches&&byFilter;
  });
  if(!rows.length){box.innerHTML='<div class="empty-state">Aucun produit ne correspond à ce filtre.</div>';return;}
  box.innerHTML='<div class="merchant-product-list">'+rows.map(p=>{
    const stock=Number(p.stock_qty||0), status=!p.is_active?'Désactivé':p.track_stock!==false&&stock<=0?'Rupture':p.track_stock!==false&&stock<=5?'Stock faible':'Disponible';
    const price=Number(p.price_xof||0);
    const estimatedFee=Math.round(price*merchantSaspayFeeRatePercent/100);
    const netToReceive=Math.max(0,price-estimatedFee);
    const wholesaleInfo=space === 'restaurant' ? '' : (p.wholesale_min_qty?'<div class="merchant-wholesale">Gros dès '+Number(p.wholesale_min_qty)+' unités : <strong>'+money(p.wholesale_price_xof)+'/unité</strong></div>':'<div class="muted">Tarif au détail uniquement</div>');
    return '<article class="merchant-product-card">'+(p.image_url?'<img class="merchant-product-image" src="'+esc(p.image_url)+'" alt="'+esc(p.name)+'" loading="lazy">':'<div class="merchant-product-image merchant-product-placeholder">Produit</div>')+'<div class="merchant-product-body"><div class="merchant-product-heading"><strong>'+esc(p.name)+'</strong><span class="pill '+(!p.is_active?'neutral':status==='Disponible'?'ok':'warn')+'">'+status+'</span></div><div class="merchant-product-price-row"><div class="merchant-product-price-block"><span>'+(space === 'restaurant' ? 'Prix du plat' : 'Prix boutique')+'</span><strong>'+money(price)+'</strong></div><div class="merchant-product-price-block merchant-product-net"><span>Prix à recevoir</span><strong>'+money(netToReceive)+'</strong><small>− '+money(estimatedFee)+' ('+merchantSaspayFeeRatePercent+' % SasPay estimés)</small></div></div>'+wholesaleInfo+'<div class="merchant-product-meta">Stock : '+(p.track_stock===false?'Non suivi':stock+' unité(s)')+'</div><div class="muted">'+esc(p.description||'')+'</div><div class="merchant-product-actions"><button class="btn btn-outline btn-sm" data-edit="'+p.id+'">Modifier</button><button class="btn btn-outline btn-sm" data-toggle="'+p.id+'">'+(p.is_active?'Désactiver':'Activer')+'</button></div></div></article>';
  }).join('')+'</div>';
  box.querySelectorAll('[data-edit]').forEach(b=>b.onclick=()=>{const p=currentProducts.find(x=>x.id===b.dataset.edit);fillProductForm(p);window.location.hash='#produits';});
  box.querySelectorAll('[data-toggle]').forEach(b=>b.onclick=()=>toggleProduct(b.dataset.toggle));
}

async function toggleProduct(id){
  const p=currentProducts.find(x=>x.id===id); if(!p) return;
  const { error } = await supabase.from('products').update({ is_active: !p.is_active, updated_at: new Date().toISOString() }).eq('id', id).eq('establishment_id', currentEst.id);
  if(error){ setMsg(error.message,'err'); return; }
  setMsg(`Produit ${!p.is_active?'activé':'désactivé'}.`, 'ok');
  await loadProducts();
}

async function saveProduct(ev){
  ev.preventDefault();
  if(!currentEst){ setProductMsg('Aucun établissement Restaurant chargé. Actualisez la page puis réessayez.','err'); return; }
  if(space === 'restaurant' && currentEst.kind !== 'restaurant'){ setProductMsg('Le formulaire n’est pas relié à un établissement Restaurant.','err'); return; }
  const id = q('p-id').value.trim();
  const payload = readProductForm();
  if(!payload.name){ setProductMsg('Nom produit requis.', 'err'); return; }
  if(payload.price_xof <= 0){ setProductMsg('Le prix au détail doit être supérieur à zéro.', 'err'); return; }
  const hasWholesale=payload.wholesale_min_qty!==null || payload.wholesale_price_xof!==null;
  if(hasWholesale && (payload.wholesale_min_qty===null || payload.wholesale_price_xof===null || payload.wholesale_min_qty<2 || payload.wholesale_price_xof<0 || payload.wholesale_price_xof>=payload.price_xof)){ setProductMsg('Pour le gros, indiquez un minimum (2+) et un prix unitaire inférieur au prix au détail.', 'err'); return; }
  const selectedPhotoCount=q('p-photo-file')?.files?.length||0;
  if(selectedPhotoCount>5){ setProductMsg('Vous pouvez ajouter 5 photos maximum par produit.','err'); return; }
  setProductMsg(selectedPhotoCount ? 'Envoi des photos et enregistrement...' : 'Enregistrement...', 'info');
  try {
    const uploadedUrls=await uploadProductPhotos();
    const finalImages=uploadedUrls.length?uploadedUrls:(removeExistingProductImages?[]:editingProductImages);
    payload.image_urls=finalImages.slice(0,5);
    payload.image_url=payload.image_urls[0]||null;
  } catch(error) { setProductMsg(error.message || String(error), 'err'); return; }
  const saveButton=q('btn-save-product');
  const originalLabel=saveButton?.textContent||'Créer le produit';
  if(saveButton){ saveButton.disabled=true; saveButton.textContent='Enregistrement…'; }
  try {
    let error;
    if(id){
      const { stock_qty, ...safe } = payload; // stock changes only via RPC merchant_adjust_stock
      ({ error } = await withMerchantTimeout(supabase.from('products').update({ ...safe, updated_at: new Date().toISOString() }).eq('id', id).eq('establishment_id', currentEst.id),20000,'Enregistrement trop long. Vérifiez Internet puis réessayez.'));
    } else {
      const { data: { user }, error: userError } = await supabase.auth.getUser();
      if(userError) throw userError;
      if(!user) throw new Error('Votre session a expiré. Reconnectez-vous.');
      if(space === 'restaurant'){
        const result = await withMerchantTimeout(supabase.from('products').insert({ ...payload, establishment_id: currentEst.id, created_by: user.id, currency:'XOF' }).select('id').single(),20000,'Enregistrement trop long. Vérifiez Internet puis réessayez.');
        error = result.error;
        if(!error && !result.data?.id) throw new Error('Le serveur n’a pas confirmé la création du plat.');
      } else {
        ({ error } = await withMerchantTimeout(supabase.from('products').insert({ ...payload, establishment_id: currentEst.id, created_by: user.id, currency:'XOF' }),20000,'Enregistrement trop long. Vérifiez Internet puis réessayez.'));
      }
    }
    if(error) throw error;
  } catch(error) {
    console.error('ColiGo product save failed:',error);
    setProductMsg(productErrorMessage(error)||'Création du produit impossible. Réessayez.','err');
    if(saveButton){ saveButton.disabled=false; saveButton.textContent=originalLabel; }
    return;
  }
  if(saveButton){ saveButton.disabled=false; saveButton.textContent=originalLabel; }
  setProductMsg(id ? 'Produit modifié (stock inchangé via ce formulaire; utiliser Ajustement stock).' : 'Produit créé.', 'ok');
  fillProductForm(null);
  await loadProducts();
}

async function adjustStock(ev){
  ev.preventDefault();
  if(!currentEst) return;
  const pid=q('stock-product').value; const delta=parseInt(q('stock-delta').value||'0',10); const reason=q('stock-reason').value.trim(); const note=q('stock-note').value.trim();
  if(!pid || !delta || !reason){ setMsg('Produit, delta non nul et motif requis.', 'err'); return; }
  setMsg('Ajustement stock...', 'info');
  const { data, error } = await supabase.rpc('merchant_adjust_stock', { p_product_id: pid, p_delta: delta, p_reason: reason, p_note: note || null });
  if(error){ setMsg(error.message, 'err'); return; }
  setMsg(`Stock mis à jour (${data?.stock_before} -> ${data?.stock_after}).`, 'ok');
  q('stock-delta').value=''; q('stock-note').value='';
  await Promise.all([loadProducts(), loadStockHistory()]);
}

async function loadStockHistory(){
  const box=q('stock-history');
  if(!currentEst){ box.textContent='-'; return; }
  const { data, error } = await supabase.from('product_stock_movements').select('created_at,delta,stock_before,stock_after,reason,note,products(name)').eq('establishment_id', currentEst.id).order('created_at',{ascending:false}).limit(20);
  if(error){ box.innerHTML='<span class="pill warn">Erreur</span> '+esc(productErrorMessage(error)); return; }
  if(!data?.length){ box.textContent='Aucun mouvement de stock.'; return; }
  box.innerHTML = '<table class="table"><thead><tr><th>Date</th><th>Produit</th><th>Delta</th><th>Avant</th><th>Après</th><th>Motif</th></tr></thead><tbody>' + data.map(m=>`
    <tr><td style="font-size:12px">${esc(fmt(m.created_at))}</td><td>${esc(m.products?.name||'-')}</td><td>${m.delta>0?'+':''}${Number(m.delta)}</td><td>${m.stock_before}</td><td>${m.stock_after}</td><td>${esc(m.reason||'')}${m.note?`<div class="muted" style="font-size:11px">${esc(m.note)}</div>`:''}</td></tr>`).join('') + '</tbody></table>';
}

let merchantOrders = [];
let merchantOrderFilter = 'all';
let merchantOrderSearch = '';

const orderStatusLabels = {
  pending_payment:'Paiement en attente', payment_failed:'Paiement échoué',
  paid:'À confirmer', confirmed:'Confirmée', preparing:'En préparation',
  ready:'Prête', delivering:'En livraison', delivered:'Livrée', cancelled:'Annulée'
};
function orderStatusClass(status){
  if(status==='delivered') return 'ok';
  if(['paid','pending_payment'].includes(status)) return 'warn';
  if(['confirmed','preparing','ready','delivering'].includes(status)) return 'info';
  if(['cancelled','payment_failed'].includes(status)) return 'bad';
  return '';
}
function orderActions(status){
  const actions=[];
  if(status==='paid') actions.push(['confirmed','Confirmer la commande']);
  if(status==='confirmed') actions.push(['preparing','Commencer la préparation']);
  if(status==='preparing') actions.push(['ready','Marquer comme prête']);
  if(status==='ready') actions.push(['delivering','Remettre en livraison']);
  if(status==='delivering') actions.push(['delivered','Confirmer la livraison']);
  if(['paid','confirmed','preparing'].includes(status)) actions.push(['cancelled','Annuler']);
  return actions;
}
function renderOrders(){
  const box=q('orders-box');
  const rows=merchantOrders;
  q('orders-count-total').textContent=String(rows.length);
  q('orders-count-confirm').textContent=String(rows.filter(o=>o.status==='paid').length);
  q('orders-count-preparing').textContent=String(rows.filter(o=>['confirmed','preparing','ready'].includes(o.status)).length);
  q('orders-count-delivered').textContent=String(rows.filter(o=>o.status==='delivered').length);
  const filtered=rows.filter(o=>{
    const matchesFilter=merchantOrderFilter==='all'||o.status===merchantOrderFilter;
    const haystack=[o.reference,o.payment_reference,o.status,orderStatusLabels[o.status]].join(' ').toLowerCase();
    return matchesFilter&&haystack.includes(merchantOrderSearch);
  });
  if(!rows.length){
    box.innerHTML='<div class="empty-state" style="text-align:left"><p>Aucune commande réelle pour le moment.</p></div>';
    return;
  }
  if(!filtered.length){
    box.innerHTML='<div class="empty-state" style="text-align:left"><p>Aucune commande ne correspond à ce filtre ou à cette recherche.</p></div>';
    return;
  }
  box.innerHTML=filtered.map(o=>{
    const actions=orderActions(o.status);
    return `<article class="merchant-order-card">
      <div class="merchant-order-head">
        <div><div class="merchant-order-ref">Commande #${esc(o.reference||String(o.id).slice(0,8))}</div><div class="merchant-order-date">Reçue le ${esc(fmt(o.created_at))}</div></div>
        <span class="merchant-order-status ${orderStatusClass(o.status)}">${esc(orderStatusLabels[o.status]||o.status||'Statut inconnu')}</span>
      </div>
      <div class="merchant-order-amounts">
        <div><span>Produits</span><strong>${money(o.product_total_xof)}</strong></div>
        <div><span>Livraison</span><strong>${money(o.delivery_fee_xof)}</strong></div>
        <div><span>Total client</span><strong>${money(Number(o.product_total_xof||0)+Number(o.delivery_fee_xof||0))}</strong></div>
      </div>
      <ul class="merchant-order-items">${(o.items||[]).map(item=>'<li><span>'+esc(item.name_snapshot)+'</span><strong>× '+Number(item.qty||0)+'</strong></li>').join('')||'<li>Détail des articles indisponible</li>'}</ul>
      <div class="merchant-order-meta"><span>Paiement : ${esc(o.payment_reference||'Référence non disponible')}</span>${o.paid_at?`<span>Payée le ${esc(fmt(o.paid_at))}</span>`:''}</div>
      <div class="merchant-order-actions">
        <button class="btn btn-outline btn-sm" type="button" data-coligo-chat-kind="shop" data-coligo-chat-target="${o.id}">Contacter le client</button>
        ${actions.map(([s,label])=>`<button class="btn ${s==='cancelled'?'btn-outline':'btn-primary'} btn-sm" type="button" data-order="${o.id}" data-status="${s}">${label}</button>`).join('')}
      </div>
    </article>`;
  }).join('');
  box.querySelectorAll('[data-order]').forEach(b=>b.onclick=()=>updateOrderStatus(b.dataset.order,b.dataset.status));
}
async function loadOrders(){
  const box=q('orders-box');
  if(!currentEst){ box.textContent='Aucun établissement sélectionné.'; return; }
  box.innerHTML='<p class="muted">Actualisation des commandes…</p>';
  const {data,error}=await supabase.from('orders')
    .select('id,reference,status,product_total_xof,delivery_fee_xof,payment_reference,created_at,paid_at')
    .eq('establishment_id',currentEst.id).order('created_at',{ascending:false}).limit(100);
  if(error){box.innerHTML='<span class="pill warn">Erreur de chargement</span> '+esc(error.message);return;}
  const rows = data || [];
  const orderIds = rows.map(order => order.id);
  let itemsByOrder = new Map();
  if (orderIds.length) {
    const { data: itemRows, error: itemError } = await supabase.from('order_items')
      .select('order_id,name_snapshot,qty,unit_price_xof,line_total_xof')
      .in('order_id', orderIds);
    if (!itemError) {
      for (const item of itemRows || []) {
        if (!itemsByOrder.has(item.order_id)) itemsByOrder.set(item.order_id, []);
        itemsByOrder.get(item.order_id).push(item);
      }
    }
  }
  merchantOrders=rows.map(order=>({...order,items:itemsByOrder.get(order.id)||[]}));
  renderOrders();
  const refresh=q('orders-refresh');
  if(refresh) refresh.onclick=loadOrders;
  const search=q('orders-search');
  if(search&&!search.dataset.bound){search.dataset.bound='1';search.addEventListener('input',()=>{merchantOrderSearch=search.value.trim().toLowerCase();renderOrders();});}
  const filters=q('orders-filters');
  if(filters&&!filters.dataset.bound){filters.dataset.bound='1';filters.addEventListener('click',ev=>{
    const button=ev.target.closest('[data-order-filter]');if(!button)return;
    merchantOrderFilter=button.dataset.orderFilter;
    filters.querySelectorAll('button').forEach(item=>item.classList.toggle('active',item===button));
    renderOrders();
  });}
}
async function updateOrderStatus(orderId, status){
  if(!confirm(`Changer le statut commande vers "${status}" ?`)) return;
  setMsg('Mise à jour commande...', 'info');
  const rpc = status==='cancelled' ? 'merchant_cancel_order' : 'merchant_set_order_status';
  const payload = status==='cancelled' ? { p_order_id: orderId, p_reason: 'Annulation depuis espace marchand' } : { p_order_id: orderId, p_status: status, p_reason: null };
  const { error } = await supabase.rpc(rpc, payload);
  if(error){ setMsg(error.message,'err'); return; }
  setMsg('Commande mise à jour.', 'ok');
  await Promise.all([loadOrders(), loadStockHistory(), loadProducts()]);
}

async function loadFinanceSummary(){
  if(!currentEst) return;
  const { data } = await supabase.from('orders').select('product_total_xof,delivery_fee_xof,status').eq('establishment_id', currentEst.id);
  const rows=data||[];
  const gross = rows.filter(o=>o.status!=='cancelled' && o.status!=='payment_failed').reduce((s,o)=>s+Number(o.product_total_xof||0)+Number(o.delivery_fee_xof||0),0);
  const paid = rows.filter(o=>['paid','confirmed','preparing','ready','delivering','delivered'].includes(o.status)).reduce((s,o)=>s+(Number(o.product_total_xof||0)+Number(o.delivery_fee_xof||0)),0);
  if(q('k-gross')) q('k-gross').textContent = money(gross);
  if(q('k-net')) q('k-net').textContent = money(paid) + ' (brut payé)';
}

async function loadDashboardSummary(){
  if(!currentEst || space === 'restaurant') return;
  const {data:orders,error}=await supabase.from('orders')
    .select('id,status,product_total_xof,delivery_fee_xof,created_at')
    .eq('establishment_id',currentEst.id);
  if(error) throw error;
  const rows=orders||[];
  const paidRows=rows.filter(o=>['paid','confirmed','preparing','ready','delivering','delivered'].includes(o.status));
  const grossPaid=paidRows.reduce((sum,o)=>sum+(Number(o.product_total_xof||0)+Number(o.delivery_fee_xof||0)),0);
  const revenueTotal=paidRows.reduce((sum,o)=>sum+Number(o.product_total_xof||0)+Number(o.delivery_fee_xof||0),0);
  const now=new Date();
  const monday=new Date(now);
  monday.setHours(0,0,0,0);
  const day=(monday.getDay()+6)%7;
  monday.setDate(monday.getDate()-day);
  const weekRows=paidRows.filter(o=>o.created_at&&new Date(o.created_at)>=monday);
  const revenueWeek=weekRows.reduce((sum,o)=>sum+Number(o.product_total_xof||0)+Number(o.delivery_fee_xof||0),0);
  const delivered=rows.filter(o=>o.status==='delivered').length;
  q('dash-revenue-total').textContent=money(revenueTotal);
  q('dash-revenue-week').textContent=money(revenueWeek);
  q('dash-orders').textContent=String(rows.length);
  q('dash-delivered').textContent=String(delivered);
  q('dash-gross-paid').textContent=money(grossPaid);
  // Net réel disponible dans le portefeuille : crédit marchand après livraison confirmée.
  const {data:credits,error:creditsError}=await supabase.from('merchant_wallet_transactions')
    .select('amount_xof').eq('establishment_id',currentEst.id).eq('merchant_space','boutique');
  if(creditsError){
    q('dash-net').textContent='—';
    q('dash-net').title='Net indisponible : '+(creditsError.message||'lecture impossible');
  }else{
    const net= (credits||[]).reduce((sum,row)=>sum+Number(row.amount_xof||0),0);
    q('dash-net').textContent=money(net);
    q('dash-net').title='Total net réellement crédité au portefeuille après livraison.';
  }
}

async function loadMerchantGreeting(){
  const heading=q('merchant-greeting');
  if(!heading) return;
  try{
    const {data:{user}}=await supabase.auth.getUser();
    if(!user){heading.textContent='Bonjour';return;}
    const {data:profile}=await supabase.from('profiles').select('display_name').eq('id',user.id).maybeSingle();
    const name=(profile?.display_name||user.user_metadata?.first_name||user.user_metadata?.full_name||user.user_metadata?.name||'').trim();
    heading.textContent=name?'Bonjour '+name:'Bonjour';
  }catch(error){ heading.textContent='Bonjour'; }
}

async function refreshAll(){
  await loadMyEstablishments();
  if(currentEst){ await loadStockHistory(); await fillStockProductSelect(); }
}

function fillStockProductSelect(){
  const sel=q('stock-product'); if(!sel) return;
  sel.innerHTML = '<option value="">-- Produit --</option>' + currentProducts.map(p=>`<option value="${p.id}">${esc(p.name)} (stock ${Number(p.stock_qty||0)})</option>`).join('');
}

async function main(){
  // Les commandes du formulaire restent actives même si une lecture serveur est lente.
  try {
    fillProductForm(null);
    q('product-form')?.addEventListener('submit', saveProduct);
    q('p-photo-file')?.addEventListener('change', ()=>{
      const files=Array.from(q('p-photo-file').files||[]);
      if(files.length>5){ setMsg('Vous pouvez sélectionner 5 photos maximum.','err'); q('p-photo-file').value=''; renderProductPhotoPreview([]); return; }
      const invalid=files.find(file=>!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size>5*1024*1024);
      if(invalid){ setMsg('Chaque photo doit être en JPG, PNG ou WebP et ne pas dépasser 5 Mo.','err'); q('p-photo-file').value=''; renderProductPhotoPreview([]); return; }
      renderProductPhotoPreview(files);
      setMsg(files.length+' photo(s) prête(s) à être envoyée(s).','info');
    });
    q('p-photo-remove')?.addEventListener('click', ()=>{
      q('p-photo-file').value='';
      editingProductImages=[];
      removeExistingProductImages=true;
      renderProductPhotoPreview([]);
      setMsg('Les photos seront retirées lors de l’enregistrement.','info');
    });
    q('product-search')?.addEventListener('input', renderProductList);
    q('product-filter')?.addEventListener('change', renderProductList);
    q('btn-new-product')?.addEventListener('click', ()=>fillProductForm(null));
    q('stock-form')?.addEventListener('submit', adjustStock);
    q('availability-form')?.addEventListener('submit', saveAvailability);
    q('restaurant-establishment-form')?.addEventListener('submit', saveRestaurantEstablishment);
    q('restaurant-manager-profile-form')?.addEventListener('submit', saveRestaurantManagerProfile);
    q('refresh-all')?.addEventListener('click', async ()=>{
      setMsg('Actualisation en cours…','info');
      try { await withMerchantTimeout(refreshAll(),15000,'Actualisation trop longue'); setMsg('Rafraîchi.','ok'); }
      catch(error){ setMsg(error.message||'Impossible d’actualiser. Réessayez.','err'); }
    });
  } catch(error) {
    console.error('ColiGo merchant form initialization:',error);
    setMsg('Erreur d’initialisation : '+(error.message||String(error)),'err');
    return;
  }

  try {
    setMsg('Connexion à votre espace Boutique…','info');
    await withMerchantTimeout(loadMerchantGreeting(),12000,'La lecture du profil prend trop de temps.');
    await withMerchantTimeout(loadMyEstablishments(),18000,'Le chargement de votre établissement prend trop de temps. Vérifiez Internet puis appuyez sur Rafraîchir.');
    await withMerchantTimeout(loadStockHistory(),12000,'Le chargement du stock prend trop de temps.');
    fillStockProductSelect();
  } catch(error) {
    console.error('ColiGo merchant startup:',error);
    const sel=q('est-select');
    if(sel && (sel.options.length===0 || sel.options[0]?.textContent==='Chargement...')) {
      sel.innerHTML='<option value="">Chargement interrompu — appuyez sur Rafraîchir</option>';
    }
    const products=q('products-box');
    if(products && products.textContent.trim()==='Chargement...') products.textContent='Le catalogue n’a pas pu être chargé. Vérifiez la connexion puis appuyez sur Rafraîchir.';
    setMsg(error.message||'Impossible de charger cet espace. Vérifiez Internet puis réessayez.','err');
  }
}

// wrap loadProducts to also refresh stock select
const _loadProducts = loadProducts;
loadProducts = async function(){ await _loadProducts(); fillStockProductSelect(); };

let merchantRealtimeRefreshTimer = null;
let merchantRealtimeRefreshBusy = false;
const MERCHANT_LIVE_TABLES = new Set(['establishments','products','product_stock_movements','orders','merchant_wallets','merchant_wallet_transactions','withdrawal_requests']);
async function refreshMerchantLive() {
  if (document.hidden || merchantRealtimeRefreshBusy) return;
  merchantRealtimeRefreshBusy = true;
  try {
    await loadMyEstablishments();
    // loadMyEstablishments -> selectEst already reloads products, orders and finance.
    // Only the stock movement history needs an additional refresh here.
    if (currentEst) await loadStockHistory();
  } catch (error) { console.warn('ColiGo merchant live refresh:', error); }
  finally { merchantRealtimeRefreshBusy = false; }
}
window.addEventListener('coligo:db-change', event => {
  if (!MERCHANT_LIVE_TABLES.has(event.detail?.table)) return;
  clearTimeout(merchantRealtimeRefreshTimer);
  merchantRealtimeRefreshTimer = setTimeout(refreshMerchantLive, 300);
});
window.addEventListener('coligo:live-fallback', refreshMerchantLive);

await main();
