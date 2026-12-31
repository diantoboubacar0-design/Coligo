import { enableColigoPush, registerColigoPushIfAllowed } from './push-notifications.js';
import { supabase } from './supabase-client.js';
const body=document.body, merchant=body?.dataset?.merchantSpace||'', path=location.pathname;
const space=merchant||(path.indexOf('/livreur/')!==-1?'livreur':(path.indexOf('/client/')!==-1?'client':''));
if(space){
 const panel=document.getElementById(space==='client'?'notifications-client':space==='livreur'?'notifications-driver':'coligo-notifications');
 const box=document.getElementById(space==='client'?'client-notifications-box':space==='livreur'?'driver-notifications-box':'coligo-notifications-box');
 if(panel&&box){
  const nav=document.querySelector('.sidebar .side-group, .sidebar nav');
  let navLink=nav?.querySelector('a[href*="page=notifications"]');
  if(!navLink&&nav){navLink=document.createElement('a');navLink.className='side-link';navLink.href='?page=notifications';navLink.textContent='Notifications';const sec=[...nav.querySelectorAll('a.side-link')].find(a=>/sécurité/i.test(a.textContent||''));nav.insertBefore(navLink,sec||null);}
  let pushButton=header?.querySelector('[data-coligo-push-enable]');
  if(header&&!pushButton){
    pushButton=document.createElement('button');
    pushButton.type='button';
    pushButton.className='btn btn-outline btn-sm';
    pushButton.dataset.coligoPushEnable='true';
    pushButton.textContent='Activer les notifications sur cet appareil';
    pushButton.style.marginLeft='8px';
    header.append(pushButton);
  }
  if(pushButton){
    if(!('Notification' in window)){pushButton.textContent='Notifications non prises en charge';pushButton.disabled=true;}
    else if(Notification.permission==='denied'){pushButton.textContent='Notifications bloquées par le navigateur';pushButton.disabled=true;}
    else if(Notification.permission==='granted'){pushButton.textContent='Notifications push autorisées';}
    pushButton.addEventListener('click',async()=>{
      pushButton.disabled=true;
      pushButton.textContent='Activation en cours…';
      try{await enableColigoPush();pushButton.textContent='Notifications activées sur cet appareil';}
      catch(error){pushButton.textContent='Réessayer l’activation';box.textContent='Activation des notifications impossible : '+(error?.message||String(error));}
      finally{pushButton.disabled=false;}
    });
    void registerColigoPushIfAllowed().then(ok=>{if(ok&&pushButton)pushButton.textContent='Notifications push autorisées';});
  }
  let badge=navLink?.querySelector('[data-coligo-notification-badge]');
  if(navLink&&!badge){badge=document.createElement('span');badge.dataset.coligoNotificationBadge='true';badge.style.cssText='display:inline-flex;align-items:center;justify-content:center;min-width:18px;height:18px;margin-left:8px;padding:0 5px;border-radius:999px;background:#ff6b00;color:#fff;font-size:11px;font-weight:800;line-height:18px';navLink.append(badge);}
  const header=panel.querySelector('.panel-h');let markAll=header?.querySelector('[data-notifications-read-all]');
  if(header&&!markAll){markAll=document.createElement('button');markAll.type='button';markAll.className='btn btn-outline btn-sm';markAll.textContent='Tout marquer comme lu';markAll.dataset.notificationsReadAll='true';const refresh=header.querySelector('button');header.insertBefore(markAll,refresh||null);}
  const style=document.createElement('style');style.textContent='.coligo-notification-list{display:grid;gap:10px}.coligo-notification-row{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:13px 14px;border:1px solid #e2e8f0;border-radius:13px;background:#fff;min-width:0}.coligo-notification-row.is-unread{border-left:4px solid #ff6b00;background:#fffaf5}.coligo-notification-content{min-width:0;flex:1}.coligo-notification-title{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:14px;font-weight:700;color:#0b1220}.coligo-notification-body{margin:5px 0 7px;font-size:13px;line-height:1.55;color:#475569;overflow-wrap:anywhere}.coligo-notification-meta{display:flex;align-items:center;gap:12px;flex-wrap:wrap;font-size:11px;color:#64748b}@media(max-width:560px){.coligo-notification-row{padding:11px;gap:8px;flex-direction:column}}';document.head.append(style);
  function resolveLink(raw){if(!raw||typeof raw!=='string'||!raw.startsWith('/')||raw.startsWith('//'))return '#';const target=['client','livreur','espace-boutique','espace-restaurant'].find(name=>raw.startsWith('/'+name+'/'));if(!target)return '#';const current=space==='client'?'client':space==='livreur'?'livreur':'espace-'+space;return (target===current?'./':'../'+target+'/')+raw.slice(target.length+2);}
  function render(rows){box.replaceChildren();box.classList.add('coligo-notification-list');if(!rows?.length){box.textContent='Aucune notification pour le moment.';return;}for(const n of rows){const row=document.createElement('article');row.className='coligo-notification-row'+(n.read_at?'':' is-unread');const content=document.createElement('div');content.className='coligo-notification-content';const title=document.createElement('div');title.className='coligo-notification-title';title.append(document.createTextNode(n.title||'Notification'));if(!n.read_at){const tag=document.createElement('span');tag.className='pill warn';tag.textContent='Nouveau';title.append(tag);}const msg=document.createElement('p');msg.className='coligo-notification-body';msg.textContent=n.body||'';const meta=document.createElement('div');meta.className='coligo-notification-meta';const date=document.createElement('span');const d=new Date(n.created_at);date.textContent=Number.isNaN(d.getTime())?'':d.toLocaleString('fr-FR',{dateStyle:'short',timeStyle:'short'});const link=document.createElement('a');link.href=resolveLink(n.deep_link);link.textContent='Ouvrir';meta.append(date,link);content.append(title,msg,meta);row.append(content);if(!n.read_at){const btn=document.createElement('button');btn.type='button';btn.className='btn btn-outline btn-sm';btn.textContent='Marquer comme lue';btn.dataset.notificationRead=n.id;row.append(btn);}box.append(row);}}
  let busy=false;async function load(){if(busy)return;busy=true;try{const {data:auth,error:ae}=await supabase.auth.getUser();if(ae)throw ae;if(!auth?.user){box.textContent='Session expirée. Reconnectez-vous pour consulter vos notifications.';if(badge)badge.hidden=true;return;}const [list,count]=await Promise.all([supabase.from('user_notifications').select('id,title,body,deep_link,read_at,created_at').eq('user_id',auth.user.id).order('created_at',{ascending:false}).limit(50),supabase.from('user_notifications').select('id',{count:'exact',head:true}).eq('user_id',auth.user.id).is('read_at',null)]);if(list.error)throw list.error;if(count.error)throw count.error;const unread=Number(count.count||0);if(badge){badge.textContent=unread>99?'99+':String(unread);badge.hidden=!unread;badge.setAttribute('aria-label',unread+' notification(s) non lue(s)');}if(markAll)markAll.hidden=!unread;render(list.data||[]);}catch(e){box.textContent='Notifications indisponibles : '+(e?.message||String(e));}finally{busy=false;}}
  async function markRead(id=null){const {error}=await supabase.rpc('user_notifications_mark_read',{p_notification_id:id});if(error){box.textContent='Impossible de mettre à jour les notifications : '+error.message;return;}await load();}
  panel.addEventListener('click',e=>{const b=e.target.closest('[data-notification-read]');if(b){b.disabled=true;markRead(b.dataset.notificationRead);return;}if(e.target.closest('[data-notifications-read-all]'))markRead(null);});
  panel.querySelectorAll('#notifications-refresh,#driver-notifications-refresh,#coligo-notifications-refresh').forEach(b=>{b.onclick=null;b.addEventListener('click',load);});
  window.addEventListener('coligo:db-change',e=>{if(e.detail?.table==='user_notifications')load();});window.addEventListener('focus',load);document.addEventListener('visibilitychange',()=>{if(!document.hidden)load();});load();
 }
}