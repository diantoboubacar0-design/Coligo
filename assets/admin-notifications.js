import { supabase } from './supabase-client.js';
import { guardPage, bindLogout } from './guard.js';
import { enableColigoPush, registerColigoPushIfAllowed } from './push-notifications.js';

const $ = id => document.getElementById(id);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const status = (message, ok=true) => { const el=$('notification-status'); if(el){el.textContent=message;el.style.color=ok?'#166534':'#b91c1c';} };

const guard = await guardPage({loginPath:'../connexion/',rolesAllowed:['admin'],requireApprovedRole:true,requireAAL2:true});
if(guard){
  bindLogout('#logout-btn');
  const topActions=document.querySelector('.admin-top-actions');
  if(topActions){
    const pushButton=document.createElement('button');pushButton.type='button';pushButton.className='btn btn-outline btn-sm';pushButton.textContent='Activer les notifications';
    pushButton.addEventListener('click',async()=>{pushButton.disabled=true;pushButton.textContent='Activation…';try{await enableColigoPush();pushButton.textContent='Notifications activées';}catch(e){pushButton.textContent='Réessayer';status(e?.message||String(e),false);}finally{pushButton.disabled=false;}});
    topActions.append(pushButton);void registerColigoPushIfAllowed().then(ok=>{if(ok)pushButton.textContent='Notifications activées';});
  }
  $('admin-who').textContent=guard.user.email||guard.user.id;
  $('admin-aal').textContent=(guard.aal||'').toUpperCase()||'AAL?';
  const historyBody=$('notification-history-body');
  const groupLabels={all:'Tous les utilisateurs',user:'Compte individuel',client:'Clients',livreur:'Livreurs',boutique:'Boutiques',restaurant:'Restaurants'};
  const fmtDate=value=>{const d=new Date(value);return Number.isNaN(d.getTime())?'—':d.toLocaleString('fr-FR',{dateStyle:'short',timeStyle:'short'});};
  async function loadHistory(){
    if(!historyBody)return;
    historyBody.innerHTML='<tr><td colspan="5">Chargement de l’historique…</td></tr>';
    const {data,error}=await supabase.rpc('admin_list_notification_campaigns');
    if(error){historyBody.innerHTML='<tr><td colspan="5">Historique indisponible : '+esc(error.message)+'</td></tr>';return;}
    if(!data?.length){historyBody.innerHTML='<tr><td colspan="5">Aucun envoi administratif pour le moment.</td></tr>';return;}
    historyBody.innerHTML=data.map(item=>{const sent=Number(item.recipient_count||0),read=Number(item.read_count||0),pct=sent?Math.round(read/sent*100):0;return '<tr><td><strong>'+esc(item.title)+'</strong><small>'+esc(item.body)+'</small></td><td>'+esc(groupLabels[item.target_type]||item.target_type)+'</td><td>'+sent+'</td><td>'+read+' / '+sent+' ('+pct+' %)</td><td>'+fmtDate(item.created_at)+'</td></tr>';}).join('');
  }
  loadHistory();
  const recipient=$('notification-recipient');
  const {data:users,error}=await supabase.rpc('admin_list_users');
  if(error){
    recipient.innerHTML='<option value="all">Tous les utilisateurs</option><optgroup label="Espaces ColiGo"><option value="group:client">Tous les clients</option><option value="group:livreur">Tous les livreurs</option><option value="group:boutique">Toutes les boutiques</option><option value="group:restaurant">Tous les restaurants</option></optgroup>';
    status('Liste des comptes indisponible : '+error.message,false);
  }else{
    const sorted=(users||[]).slice().sort((a,b)=>String(a.display_name||a.email||'').localeCompare(String(b.display_name||b.email||''),'fr'));
    recipient.innerHTML='<option value="all">Tous les utilisateurs ('+sorted.length+' comptes chargés)</option><optgroup label="Espaces ColiGo"><option value="group:client">Tous les clients</option><option value="group:livreur">Tous les livreurs</option><option value="group:boutique">Toutes les boutiques</option><option value="group:restaurant">Tous les restaurants</option></optgroup><optgroup label="Compte individuel">'+sorted.map(u=>{
      const label=(u.display_name||u.email||u.user_id)+' · '+(u.email||u.user_id);
      return '<option value="'+esc(u.user_id)+'">'+esc(label)+'</option>';
    }).join('')+'</optgroup>';
  }
  $('admin-notification-form').addEventListener('submit',async event=>{
    event.preventDefault();
    const title=$('notification-title').value.trim();
    const body=$('notification-body').value.trim();
    const selected=recipient.value;
    const group=selected.startsWith('group:')?selected.slice(6):null;
    const target=selected==='all'||group?null:selected;
    const link=$('notification-link').value;
    if(!title||!body){status('Le titre et le message sont obligatoires.',false);return;}
    const label=group?({client:'tous les clients',livreur:'tous les livreurs',boutique:'toutes les boutiques',restaurant:'tous les restaurants'}[group]):(target?'cet utilisateur':'tous les utilisateurs');
    if(!confirm('Confirmer l’envoi de cette notification à '+label+' ?'))return;
    const button=$('notification-send');button.disabled=true;status('Envoi en cours…');
    try{
      const {data,error}=group
        ?await supabase.rpc('admin_send_user_notification_group',{p_title:title,p_body:body,p_target_group:group,p_deep_link:link})
        :await supabase.rpc('admin_send_user_notification',{p_title:title,p_body:body,p_target_user:target,p_deep_link:link});
      if(error)throw error;
      status('Notification envoyée à '+Number(data||0)+' compte(s).');
      $('notification-title').value='';$('notification-body').value='';
      await loadHistory();
    }catch(error){status('Échec de l’envoi : '+(error?.message||String(error)),false);}
    finally{button.disabled=false;}
  });
}