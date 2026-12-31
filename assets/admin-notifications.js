import { supabase } from './supabase-client.js';
import { guardPage, bindLogout } from './guard.js';

const $ = id => document.getElementById(id);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const status = (message, ok=true) => { const el=$('notification-status'); if(el){el.textContent=message;el.style.color=ok?'#166534':'#b91c1c';} };

const guard = await guardPage({loginPath:'../connexion/',rolesAllowed:['admin'],requireApprovedRole:true,requireAAL2:true});
if(guard){
  bindLogout('#logout-btn');
  $('admin-who').textContent=guard.user.email||guard.user.id;
  $('admin-aal').textContent=(guard.aal||'').toUpperCase()||'AAL?';
  const recipient=$('notification-recipient');
  const {data:users,error}=await supabase.rpc('admin_list_users');
  if(error){
    recipient.innerHTML='<option value="all">Tous les utilisateurs</option>';
    status('Liste des comptes indisponible : '+error.message,false);
  }else{
    const sorted=(users||[]).slice().sort((a,b)=>String(a.display_name||a.email||'').localeCompare(String(b.display_name||b.email||''),'fr'));
    recipient.innerHTML='<option value="all">Tous les utilisateurs ('+sorted.length+' comptes chargés)</option>'+sorted.map(u=>{
      const label=(u.display_name||u.email||u.user_id)+' · '+(u.email||u.user_id);
      return '<option value="'+esc(u.user_id)+'">'+esc(label)+'</option>';
    }).join('');
  }
  $('admin-notification-form').addEventListener('submit',async event=>{
    event.preventDefault();
    const title=$('notification-title').value.trim();
    const body=$('notification-body').value.trim();
    const target=recipient.value==='all'?null:recipient.value;
    const link=$('notification-link').value;
    if(!title||!body){status('Le titre et le message sont obligatoires.',false);return;}
    const label=target?'cet utilisateur':'tous les utilisateurs';
    if(!confirm('Confirmer l’envoi de cette notification à '+label+' ?'))return;
    const button=$('notification-send');button.disabled=true;status('Envoi en cours…');
    try{
      const {data,error}=await supabase.rpc('admin_send_user_notification',{
        p_title:title,p_body:body,p_target_user:target,p_deep_link:link
      });
      if(error)throw error;
      status('Notification envoyée à '+Number(data||0)+' compte(s).');
      $('notification-title').value='';$('notification-body').value='';
    }catch(error){status('Échec de l’envoi : '+(error?.message||String(error)),false);}
    finally{button.disabled=false;}
  });
}