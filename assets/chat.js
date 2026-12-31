import { supabase } from './supabase-client.js';

const root = document.getElementById('coligo-chat');
const workspacePage = new URLSearchParams(location.search).get('page') || 'accueil';
const isWorkspaceRoute = document.body.classList.contains('client-space') || !!document.body.dataset.merchantSpace || location.pathname.indexOf('/livreur/') !== -1;
const isRestaurantMessagesPage = document.body.dataset.merchantSpace === 'restaurant' && workspacePage === 'messages';
if (root && (!isWorkspaceRoute || workspacePage === 'messagerie' || location.pathname.indexOf('/livreur/') !== -1 || document.body.dataset.merchantSpace === 'restaurant')) {
  const isRestaurantChat = document.body.dataset.merchantSpace === 'restaurant';
  const isDriverChat = location.pathname.indexOf('/livreur/') !== -1;
  root.innerHTML = `
    <div class="panel-h"><div><h2>Messagerie ColiGo</h2><p>${isRestaurantChat ? 'Échangez avec vos clients et vos livreurs privés, commande par commande.' : 'Vos échanges privés avec les clients liés à vos livraisons.'}</p></div><button class="btn btn-outline btn-sm" type="button" id="coligo-chat-refresh">Actualiser</button></div>
    <p id="coligo-chat-status" class="muted" role="status">Chargement de vos conversations…</p>
    <input id="coligo-chat-search" type="search" aria-label="Rechercher une conversation" placeholder="Rechercher un client, une commande ou un message…" style="width:100%;margin:8px 0;padding:10px;border:1px solid #dbe2ea;border-radius:10px">
    <div id="coligo-chat-filters" role="group" aria-label="Filtrer les conversations" style="display:flex;gap:6px;flex-wrap:wrap;margin:8px 0"><button type="button" class="btn btn-primary btn-sm" data-chat-filter="all">Toutes</button>${isRestaurantChat ? '<button type="button" class="btn btn-outline btn-sm" data-chat-filter="shop">Clients</button><button type="button" class="btn btn-outline btn-sm" data-chat-filter="courier">Livreurs</button>' : ''}<button type="button" class="btn btn-outline btn-sm" data-chat-filter="unread">Non lus</button><button type="button" class="btn btn-outline btn-sm" data-chat-filter="read">Lus</button><button type="button" class="btn btn-outline btn-sm" data-chat-filter="recent">Récents</button><button type="button" class="btn btn-outline btn-sm" data-chat-filter="archived">Archivés</button></div>
    ${isRestaurantChat ? '<div id="coligo-chat-courier-shortcuts" style="display:grid;gap:8px;margin:8px 0"></div>' : ''}
    <style>
      #coligo-chat-workspace{display:grid;grid-template-columns:minmax(250px,.85fr) minmax(0,1.6fr);gap:14px;align-items:start;margin-top:12px}
      #coligo-chat-list-panel,#coligo-chat-thread-panel{border:1px solid #e2e8f0;border-radius:14px;padding:12px;min-width:0;background:var(--panel,#fff)}
      #coligo-chat-conversations{display:grid;gap:8px;max-height:620px;overflow:auto}
      #coligo-chat-messages{height:420px;max-height:60vh;overflow:auto;display:flex;flex-direction:column;align-items:stretch;border:1px solid #e5e7eb;border-radius:12px;padding:12px;margin:8px 0;background:var(--surface,#f8fafc)}\n      #coligo-chat-messages>.coligo-chat-message-bubble{display:block;box-sizing:border-box;width:fit-content;min-width:0;max-width:min(72%,420px);flex:0 1 auto;overflow:visible}\n      #coligo-chat-messages .coligo-chat-message-text{display:block;box-sizing:border-box;width:100%;min-width:0;max-width:100%;height:auto;white-space:pre-wrap;overflow:visible;overflow-wrap:anywhere;word-break:normal;line-height:1.55;text-align:left}\n      #coligo-chat-messages .coligo-chat-message-actions{display:flex;flex-wrap:wrap;gap:6px;justify-content:flex-start;max-width:100%;min-width:0}
      #coligo-chat-conversations>button{min-height:64px}
      #coligo-chat-thread-heading{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
      #coligo-chat-back{display:none}
      @media(max-width:760px){
        #coligo-chat-workspace{display:block;margin-top:8px}
        #coligo-chat-list-panel,#coligo-chat-thread-panel{padding:10px;border-radius:12px}
        #coligo-chat-conversations{max-height:none;overflow:visible;gap:7px}
        #coligo-chat-conversations>button{min-height:58px;padding:10px!important;font-size:14px;white-space:normal}
        #coligo-chat-filters{flex-wrap:nowrap!important;overflow-x:auto;padding:2px 0 8px;scrollbar-width:thin}
        #coligo-chat-filters button{flex:0 0 auto;min-height:36px}
        #coligo-chat-search{box-sizing:border-box;min-height:42px;font-size:16px}
        #coligo-chat-thread-panel{display:none}
        #coligo-chat-workspace.chat-thread-active #coligo-chat-list-panel{display:none}
        #coligo-chat-workspace.chat-thread-active #coligo-chat-thread-panel{display:block}
        #coligo-chat-back{display:inline-flex;min-height:38px}
        #coligo-chat-messages{height:calc(100dvh - 330px);min-height:220px;max-height:52vh;padding:9px;margin:8px 0}
        #coligo-chat-messages>.coligo-chat-message-bubble{display:block;width:fit-content!important;max-width:66%!important;min-width:0!important;padding:5px 7px!important;font-size:12px;overflow:visible}\n        #coligo-chat-messages .coligo-chat-message-text{display:block;width:100%;min-width:0;max-width:100%;height:auto;max-height:none;font-size:13px;line-height:1.4;white-space:pre-wrap;overflow:visible;overflow-wrap:anywhere;word-break:normal;text-overflow:clip}\n        #coligo-chat-messages .coligo-chat-message-actions{display:flex;flex-wrap:wrap!important;justify-content:flex-start!important;min-width:0}\n        #coligo-chat-messages>div button{max-width:100%;white-space:normal;overflow-wrap:anywhere}
        #coligo-chat-form{display:grid!important;grid-template-columns:minmax(0,1fr) auto;align-items:end;gap:6px!important}
        #coligo-chat-body{box-sizing:border-box;width:100%;min-width:0!important;min-height:44px;max-height:112px;font-size:16px;padding:10px}
        #coligo-chat-send{min-height:44px;padding:0 14px}
        #coligo-chat-thread-panel .btn{min-height:36px}
        #coligo-chat-thread-panel label.btn{display:inline-flex;align-items:center}
        #coligo-chat-thread-panel #coligo-chat-private-note-wrap textarea{box-sizing:border-box;width:100%;font-size:16px}
        #coligo-chat-thread-panel #coligo-chat-quick-replies{overflow-x:auto;flex-wrap:nowrap!important;padding-bottom:4px}
        #coligo-chat-thread-panel #coligo-chat-quick-replies button{flex:0 0 auto}
        #coligo-chat-status{font-size:12px}
      }
    </style>
    <div id="coligo-chat-workspace">
      <section id="coligo-chat-list-panel" aria-label="Liste des conversations"><h3 style="margin:0 0 8px">Conversations</h3><div id="coligo-chat-conversations">Chargement des conversations…</div></section>
      <section id="coligo-chat-thread-panel" aria-label="Discussion en cours">
        <div id="coligo-chat-thread-heading"><button type="button" class="btn btn-outline btn-sm" id="coligo-chat-back">← Conversations</button><h3 style="margin:0 0 8px">Discussion</h3></div>
        <div id="coligo-chat-compose-hint" class="muted" style="font-size:13px;margin:4px 0">Sélectionnez une conversation pour afficher les messages.</div>
        <div id="coligo-chat-messages" aria-live="polite">Aucune discussion sélectionnée.</div>
        <div id="coligo-chat-private-note-wrap" style="display:none;margin:8px 0"><label for="coligo-chat-private-note">Note privée (visible uniquement par vous)</label><textarea id="coligo-chat-private-note" rows="2" maxlength="2000" style="width:100%" placeholder="Ajouter une note privée…"></textarea><button type="button" class="btn btn-outline btn-sm" id="coligo-chat-note-save">Enregistrer la note</button></div>
        ${isRestaurantChat ? '<div id="coligo-chat-quick-replies" style="display:flex;gap:6px;flex-wrap:wrap;margin:8px 0"><button type="button" class="btn btn-outline btn-sm" data-quick-reply="Bonjour, nous avons bien reçu votre message.">Accueil</button><button type="button" class="btn btn-outline btn-sm" data-quick-reply="Votre commande est en préparation.">En préparation</button><button type="button" class="btn btn-outline btn-sm" data-quick-reply="Votre commande est prête.">Commande prête</button><button type="button" class="btn btn-outline btn-sm" data-quick-reply="Le livreur est en route.">Livreur en route</button></div>' : ''}
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin:8px 0"><label class="btn btn-outline btn-sm" for="coligo-chat-file">Joindre photo/PDF</label><input id="coligo-chat-file" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" hidden disabled><label style="font-size:12px"><input id="coligo-chat-sound" type="checkbox"> Son des nouveaux messages</label><button type="button" class="btn btn-outline btn-sm" id="coligo-chat-report" disabled>Signaler</button></div><div id="coligo-chat-attachment-preview" class="muted" style="font-size:12px"></div>
        <form id="coligo-chat-form" style="display:flex;gap:8px;flex-wrap:wrap">
          <textarea id="coligo-chat-body" rows="2" maxlength="2000" placeholder="Écrire un message…" aria-label="Votre message" style="flex:1;min-width:180px" disabled></textarea>
          <button class="btn btn-primary" id="coligo-chat-send" type="submit" disabled>Envoyer</button>
        </form>
        <small id="coligo-chat-counter" class="muted">0 / 2 000</small>
      </section>
    </div>`;

  let conversationId = null;
  let currentUserId = null;
  const status = document.getElementById('coligo-chat-status');
  const conversations = document.getElementById('coligo-chat-conversations');
  const messages = document.getElementById('coligo-chat-messages');
  const send = document.getElementById('coligo-chat-send');
  const body = document.getElementById('coligo-chat-body');
  const refresh = document.getElementById('coligo-chat-refresh');
  const searchInput = document.getElementById('coligo-chat-search');
  const composeHint = document.getElementById('coligo-chat-compose-hint');
  const counter = document.getElementById('coligo-chat-counter');
  const fileInput = document.getElementById('coligo-chat-file');
  const filePreview = document.getElementById('coligo-chat-attachment-preview');
  const privateNote = document.getElementById('coligo-chat-private-note');
  const noteWrap = document.getElementById('coligo-chat-private-note-wrap');
  const soundToggle = document.getElementById('coligo-chat-sound');
  const reportButton = document.getElementById('coligo-chat-report');
  let selectedFile = null;
  soundToggle.checked = localStorage.getItem('coligo-chat-sound') === 'on';
  let conversationRows = [];
  let activeFilter = 'all';
  let settingsByConversation = new Map();
  let chatChannel = null;
  let lastIncomingMessageId = null;

  const setStatus = (value, error=false) => {
    status.textContent = value;
    status.style.color = error ? '#b91c1c' : '#475569';
  };
  const fmt = value => new Date(value).toLocaleString('fr-FR');
  async function renderConversationList() {
    const { data: { user }, error: userError } = await supabase.auth.getUser();
    if (userError || !user) {
      conversations.textContent = 'Session expirée. Reconnectez-vous pour voir vos conversations.';
      return;
    }
    currentUserId = user.id;
    const { data: rows, error } = await supabase.from('coligo_conversations')
      .select('id,kind,order_id,delivery_mission_id,created_at')
      .order('created_at', { ascending: false })
      .limit(50);
    if (error) {
      conversations.textContent = 'Conversations indisponibles : ' + error.message;
      return;
    }
    conversationRows = rows || [];
    const orderIds = [...new Set(rows.map(row => row.order_id).filter(Boolean))];
    const missionIds = [...new Set(rows.map(row => row.delivery_mission_id).filter(Boolean))];
    const [ordersResult, missionsResult, unreadResult, latestResult, courierMissionsResult, settingsResult] = await Promise.all([
      orderIds.length
        ? supabase.from('orders').select('id,reference').in('id', orderIds)
        : Promise.resolve({ data: [], error: null }),
      missionIds.length
        ? supabase.from('delivery_missions').select('id,order_id,created_at').in('id', missionIds)
        : Promise.resolve({ data: [], error: null }),
      rows.length
        ? supabase.from('coligo_messages').select('conversation_id')
          .in('conversation_id', rows.map(row => row.id))
          .neq('sender_user_id', user.id).is('read_at', null).limit(1000)
        : Promise.resolve({ data: [], error: null }),
      rows.length
        ? supabase.from('coligo_messages').select('conversation_id,body,sender_user_id,created_at')
          .in('conversation_id', rows.map(row => row.id))
          .order('created_at', { ascending: false }).limit(1000)
        : Promise.resolve({ data: [], error: null }),
      isRestaurantChat
        ? supabase.rpc('restaurant_list_chat_missions')
        : Promise.resolve({ data: [], error: null }),
      rows.length ? supabase.from('coligo_conversation_settings').select('conversation_id,is_pinned,is_archived,is_muted,manual_unread_at,private_note').eq('user_id', user.id).in('conversation_id', rows.map(row => row.id)) : Promise.resolve({ data: [], error: null })
    ]);
    if (ordersResult.error || missionsResult.error) {
      conversations.textContent = 'Détails des conversations indisponibles.';
      return;
    }
    const orderById = new Map((ordersResult.data || []).map(order => [order.id, order]));
    const missionById = new Map((missionsResult.data || []).map(mission => [mission.id, mission]));
    const unreadByConversation = new Map();
    const latestByConversation = new Map();
    settingsByConversation = new Map((settingsResult.data || []).map(item => [item.conversation_id, item]));
    if (!latestResult.error) {
      for (const item of latestResult.data || []) {
        if (!latestByConversation.has(item.conversation_id)) latestByConversation.set(item.conversation_id, item);
      }
    }
    if (!unreadResult.error) {
      for (const item of unreadResult.data || []) {
        unreadByConversation.set(item.conversation_id, (unreadByConversation.get(item.conversation_id) || 0) + 1);
      }
    }
    const totalUnread = [...unreadByConversation.values()].reduce((sum, value) => sum + value, 0);
    document.querySelectorAll('.side-link').forEach(link => { if (/messages|messagerie/i.test(link.textContent || '')) { let badge=link.querySelector('[data-chat-unread-badge]'); if(!badge){badge=document.createElement('span');badge.dataset.chatUnreadBadge='true';badge.style.cssText='margin-left:8px;font-size:11px;font-weight:700;border-radius:999px;padding:2px 7px;background:#ff6b00;color:#fff';link.append(badge);} badge.textContent=totalUnread>0?String(totalUnread):''; badge.hidden=totalUnread===0; } });
    conversations.replaceChildren();
    const courierShortcuts = document.getElementById('coligo-chat-courier-shortcuts');
    if (courierShortcuts) {
      courierShortcuts.replaceChildren();
      if (courierMissionsResult.error) {
        const note = document.createElement('small');
        note.className = 'muted';
        note.textContent = 'Les livreurs en livraison active ne sont pas disponibles pour le moment.';
        courierShortcuts.append(note);
      } else {
        for (const mission of courierMissionsResult.data || []) {
          const action = document.createElement('button');
          action.type = 'button';
          action.className = 'btn btn-outline btn-sm';
          action.textContent = 'Contacter le livreur privé · ' + (mission.order_reference || 'Commande') + ' · ' + mission.status;
          action.addEventListener('click', () => openConversation('courier', mission.mission_id, 'Livreur privé · ' + (mission.order_reference || 'Livraison')));
          courierShortcuts.append(action);
        }
      }
    }
    if (!rows.length) {
      conversations.textContent = 'Aucune conversation pour le moment. Utilisez « Contacter le client » depuis une commande pour démarrer un échange.';
    }
    const orderedRows = [...rows].sort((a,b) => { const pinned=Number(!!settingsByConversation.get(b.id)?.is_pinned)-Number(!!settingsByConversation.get(a.id)?.is_pinned); if(pinned)return pinned; const ta=new Date(latestByConversation.get(a.id)?.created_at||a.created_at).getTime(); const tb=new Date(latestByConversation.get(b.id)?.created_at||b.created_at).getTime(); return tb-ta; });
    for (const row of orderedRows) {
      const unreadCount = unreadByConversation.get(row.id) || 0;
      const settings = settingsByConversation.get(row.id) || {};
      if (activeFilter === 'shop' && row.kind !== 'shop') continue;
      if (activeFilter === 'courier' && row.kind !== 'courier') continue;
      if (activeFilter === 'unread' && unreadCount === 0 && !settings.manual_unread_at) continue;
      if (activeFilter === 'read' && (unreadCount > 0 || settings.manual_unread_at)) continue;
      if (activeFilter === 'archived' && !settings.is_archived) continue;
      if (activeFilter !== 'archived' && settings.is_archived) continue;
      if (activeFilter === 'recent' && new Date(latestByConversation.get(row.id)?.created_at || row.created_at) < new Date(Date.now()-7*86400000)) continue;
      const targetId = row.kind === 'shop' ? row.order_id : row.delivery_mission_id;
      const order = row.kind === 'shop'
        ? orderById.get(row.order_id)
        : orderById.get(missionById.get(row.delivery_mission_id)?.order_id);
      const label = row.kind === 'shop'
        ? (isRestaurantChat ? 'Client · ' : 'Boutique / Restaurant · ') + (order?.reference || 'Commande')
        : (isDriverChat ? 'Client · ' : isRestaurantChat ? 'Livreur privé · ' : 'Livreur · ') + (order?.reference || 'Livraison');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn btn-outline btn-sm';
      button.style.cssText = 'display:flex;justify-content:space-between;align-items:center;gap:10px;width:100%;text-align:left';
      const titleWrap = document.createElement('span');
      titleWrap.style.cssText = 'display:grid;gap:3px;min-width:0';
      const title = document.createElement('strong');
      title.textContent = label;
      titleWrap.append(title);
      const latest = latestByConversation.get(row.id);
      if (latest) {
        const preview = document.createElement('small');
        preview.className = 'muted';
        preview.textContent = (latest.sender_user_id === user.id ? 'Vous : ' : '') + String(latest.body || '').slice(0, 72);
        titleWrap.append(preview);
      } else {
        const preview = document.createElement('small');
        preview.className = 'muted';
        preview.textContent = 'Aucun message · ' + fmt(row.created_at);
        titleWrap.append(preview);
      }
      button.append(titleWrap);
      const unread = unreadCount;
      if (unread > 0) {
        const badge = document.createElement('span');
        badge.className = 'pill warn';
        badge.textContent = unread + ' non lu(s)';
        button.append(badge);
      }
      button.dataset.searchText = (label + ' ' + (latest?.body || '')).toLocaleLowerCase('fr');
      button.dataset.conversationId = row.id;
      button.addEventListener('click', () => openConversation(row.kind, targetId, label));
      const rowWrap = document.createElement('div');
      rowWrap.style.cssText = 'display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:start;gap:6px;margin:3px 0 8px';
      const actions = document.createElement('div');
      actions.style.cssText = 'position:relative;display:flex;flex-direction:column;align-items:flex-end;min-width:34px';
      const menuToggle = document.createElement('button');
      menuToggle.type = 'button';
      menuToggle.className = 'btn btn-outline btn-sm';
      menuToggle.textContent = '⋮';
      menuToggle.title = 'Actions de la conversation';
      menuToggle.setAttribute('aria-label','Actions de la conversation');
      menuToggle.setAttribute('aria-expanded','false');
      menuToggle.style.cssText = 'min-width:34px;min-height:36px;padding:4px 8px;font-size:20px;line-height:1';
      const menuPanel = document.createElement('div');
      menuPanel.hidden = true;
      menuPanel.style.cssText = 'display:none;position:absolute;right:0;top:38px;z-index:30;flex-direction:column;gap:6px;width:165px;padding:8px;background:#fff;border:1px solid #cbd5e1;border-radius:10px;box-shadow:0 4px 14px rgba(15,23,42,.18)';
      menuToggle.addEventListener('click', ev => {
        ev.stopPropagation();
        const opening = menuPanel.style.display === 'none';
        menuPanel.style.display = opening ? 'flex' : 'none';
        menuPanel.hidden = !opening;
        menuToggle.setAttribute('aria-expanded',String(opening));
      });
      const addAction = (caption, key, value) => {
        const b=document.createElement('button');
        b.type='button'; b.className='btn btn-outline btn-sm'; b.textContent=caption;
        b.style.cssText='width:100%;min-height:36px;text-align:left;white-space:nowrap';
        b.addEventListener('click',async ev=>{
          ev.stopPropagation();
          menuPanel.hidden=true; menuPanel.style.display='none'; menuToggle.setAttribute('aria-expanded','false');
          const {error:e}=await supabase.from('coligo_conversation_settings').upsert({conversation_id:row.id,user_id:user.id,[key]:value},{onConflict:'conversation_id,user_id'});
          if(e)setStatus('Action impossible : '+e.message,true);else renderConversationList();
        });
        menuPanel.append(b);
      };
      addAction(settings.is_pinned ? 'Désépingler' : 'Épingler','is_pinned',!settings.is_pinned);
      addAction(settings.is_muted ? 'Réactiver' : 'Sourdine','is_muted',!settings.is_muted);
      addAction(settings.is_archived ? 'Désarchiver' : 'Archiver','is_archived',!settings.is_archived);
      addAction('Marquer non lu','manual_unread_at',new Date().toISOString());
      actions.append(menuToggle,menuPanel);
      rowWrap.append(button,actions);
      conversations.append(rowWrap);
    }
    if (unreadResult.error) {
      const note = document.createElement('small');
      note.className = 'muted';
      note.textContent = 'Le détail des messages non lus est momentanément indisponible.';
      conversations.append(note);
    }
  }


  async function loadMessages() {
    if (!conversationId) return;
    const { data, error } = await supabase.from('coligo_messages')
      .select('id,sender_user_id,body,created_at,read_at,edited_at,deleted_at,reply_to_message_id,attachment_path,attachment_name,attachment_mime')
      .eq('conversation_id', conversationId)
      .order('created_at', { ascending: false })
      .limit(100);
    if (error) { setStatus('Messages indisponibles : ' + error.message, true); return; }
    messages.replaceChildren();
    if (!data?.length) {
      messages.textContent = 'Aucun message. Vous pouvez commencer la conversation.';
    } else {
      for (const item of [...data].reverse()) {
        const card = document.createElement('div');
        const isOwnMessage = item.sender_user_id === currentUserId;
        card.className = 'coligo-chat-message-bubble';
        card.style.cssText = 'box-sizing:border-box;width:fit-content;min-width:0;max-width:84%;padding:8px 10px;margin:4px 0;border-radius:12px;align-self:' + (isOwnMessage ? 'flex-end' : 'flex-start') + ';background:' + (isOwnMessage ? '#e7f0ff' : '#f1f5f9') + ';border:1px solid ' + (isOwnMessage ? '#c7dcff' : '#e2e8f0') + ';overflow:visible;overflow-wrap:anywhere;word-break:break-word';

        const who = document.createElement('strong');
        who.textContent = item.sender_user_id === currentUserId ? 'Vous' : (isDriverChat ? 'Client' : 'Votre interlocuteur');
        const date = document.createElement('small');
        date.textContent = ' · ' + fmt(item.created_at);
        const content = document.createElement('p');
        content.className = 'coligo-chat-message-text';
        content.style.cssText = 'display:block;box-sizing:border-box;width:100%;min-width:0;max-width:100%;height:auto;max-height:none;overflow:visible;margin:6px 0 0;white-space:pre-wrap;overflow-wrap:anywhere;word-break:normal;line-height:1.6;text-align:left;text-overflow:clip';
        content.textContent = item.body;
        if (item.edited_at && !item.deleted_at) date.append(document.createTextNode(' · modifié'));
        if (item.deleted_at) content.style.fontStyle = 'italic';
        card.append(who, date, content);
        if (item.attachment_path) { const {data:signed}=await supabase.storage.from('coligo-chat-attachments').createSignedUrl(item.attachment_path,300); if(signed?.signedUrl){const link=document.createElement('a');link.href=signed.signedUrl;link.target='_blank';link.rel='noopener';link.textContent=item.attachment_name||'Ouvrir la pièce jointe';link.className='btn btn-outline btn-sm';card.append(link);if((item.attachment_mime||'').startsWith('image/')){const img=document.createElement('img');img.src=signed.signedUrl;img.alt='Image jointe';img.style.cssText='display:block;max-width:180px;max-height:160px;border-radius:8px;margin-top:6px';card.append(img);}}}
        const tools = document.createElement('div');
        tools.className = 'coligo-chat-message-actions';
        tools.style.cssText = 'display:flex;justify-content:flex-start;max-width:100%;min-width:0;margin-top:5px;position:relative';
        const menu = document.createElement('div');
        menu.className = 'coligo-chat-message-menu';
        menu.style.cssText = 'position:relative;display:flex;flex-direction:column;align-items:flex-start;max-width:100%;overflow:visible';
        const menuToggle = document.createElement('button');
        menuToggle.type = 'button';
        menuToggle.textContent = '⋮';
        menuToggle.setAttribute('aria-label', 'Actions du message');
        menuToggle.title = 'Actions du message';
        menuToggle.style.cssText = 'cursor:pointer;display:grid;place-items:center;width:28px;height:25px;border:1px solid #dbe2ea;border-radius:8px;color:#64748b;background:transparent;font-size:20px;font-weight:700;line-height:1';
        const menuPanel = document.createElement('div');
        menuPanel.hidden = true;
        menuPanel.style.cssText = 'display:none;flex-direction:column;align-items:stretch;gap:6px;width:165px;min-width:165px;box-sizing:border-box;margin-top:5px;padding:8px;background:#fff;color:#0f172a;border:1px solid #cbd5e1;border-radius:10px;box-shadow:0 4px 14px rgba(15,23,42,.18);overflow:visible;z-index:20';
        menuToggle.setAttribute('aria-expanded', 'false');
        menuToggle.addEventListener('click', () => {
          const opening = menuPanel.style.display === 'none';
          menuPanel.style.display = opening ? 'flex' : 'none';
          menuPanel.hidden = !opening;
          menuToggle.setAttribute('aria-expanded', opening ? 'true' : 'false');
        });
        const addMenuAction = (label, handler) => {
          const action = document.createElement('button');
          action.type = 'button';
          action.textContent = label;
          action.style.cssText = 'display:block;width:100%;min-height:36px;padding:7px 9px;text-align:left;white-space:nowrap;border:1px solid #e2e8f0;border-radius:7px;background:#f8fafc;color:#0f172a;font-size:14px;cursor:pointer';
          action.addEventListener('click', async () => { menuPanel.hidden = true; menuPanel.style.display = 'none'; menuToggle.setAttribute('aria-expanded', 'false'); await handler(); });
          menuPanel.append(action);
          return action;
        };
        addMenuAction('Répondre', () => { body.dataset.replyTo=item.id; body.placeholder='Répondre à ce message…'; body.focus(); });
        const stickers = document.createElement('div');
        stickers.style.cssText = 'display:flex;align-items:center;justify-content:space-around;gap:4px;padding:4px 0;border-top:1px solid #e2e8f0;border-bottom:1px solid #e2e8f0';
        for (const emoji of ['👍','❤️','😂','✅']) {
          const react=document.createElement('button');
          react.type='button'; react.textContent=emoji; react.title='Réagir '+emoji; react.setAttribute('aria-label','Réagir '+emoji);
          react.style.cssText='display:inline-grid;place-items:center;min-width:30px;min-height:32px;border:1px solid #e2e8f0;background:#fff;color:#0f172a;border-radius:7px;padding:3px;font-size:19px;cursor:pointer';
          react.addEventListener('click',async()=>{menuPanel.hidden=true;menuPanel.style.display='none';menuToggle.setAttribute('aria-expanded','false');const {error:e}=await supabase.from('coligo_message_reactions').insert({message_id:item.id,conversation_id:conversationId,user_id:currentUserId,reaction:emoji});if(e && e.code!=='23505')setStatus('Réaction impossible : '+e.message,true);});
          stickers.append(react);
        }
        menuPanel.append(stickers);
        if(item.sender_user_id===currentUserId&&!item.deleted_at){
          addMenuAction('Modifier',async()=>{const next=prompt('Modifier votre message',item.body);if(next===null||!next.trim())return;const {error:e}=await supabase.from('coligo_messages').update({body:next.trim()}).eq('id',item.id);if(e)setStatus('Modification impossible : '+e.message,true);else loadMessages();});
          addMenuAction('Supprimer',async()=>{if(!confirm('Supprimer ce message ?'))return;const {data,error:e}=await supabase.rpc('delete_coligo_message',{p_message_id:item.id});if(e){setStatus('Suppression impossible : '+e.message,true);return;}if(data!==true){setStatus('Le message n’a pas été supprimé. Vérifie que tu es bien son auteur.',true);return;}setStatus('Message supprimé.');await loadMessages();});
        }
        addMenuAction('Copier',async()=>{try{await navigator.clipboard.writeText(item.body||'');setStatus('Message copié.');}catch(_){setStatus('Copie non disponible sur cet appareil.',true);}});
        menu.append(menuToggle,menuPanel);
        tools.append(menu);
        if(item.sender_user_id===currentUserId&&item.read_at)date.append(document.createTextNode(' · Lu'));
        card.append(tools);
        messages.append(card);
      }
    }
    messages.scrollTop = messages.scrollHeight;
    const newestIncoming=[...(data||[])].find(m=>m.sender_user_id!==currentUserId);
    if(newestIncoming&&lastIncomingMessageId&&newestIncoming.id!==lastIncomingMessageId){if(soundToggle.checked){try{const AudioCtx=window.AudioContext||window.webkitAudioContext;if(AudioCtx){const ctx=new AudioCtx();const osc=ctx.createOscillator();const gain=ctx.createGain();osc.connect(gain);gain.connect(ctx.destination);osc.frequency.value=880;gain.gain.value=0.035;osc.start();osc.stop(ctx.currentTime+0.12);}}catch(_){}}if('Notification'in window&&Notification.permission==='granted'&&!document.hasFocus())new Notification('Nouveau message ColiGo',{body:String(newestIncoming.body||'').slice(0,100)});}
    if(newestIncoming)lastIncomingMessageId=newestIncoming.id;
    const visibleUnreadIds = (data || [])
      .filter(item => item.sender_user_id !== currentUserId)
      .map(item => item.id);
    if (visibleUnreadIds.length) {
      const { error: readError } = await supabase.from('coligo_messages')
        .update({ read_at: new Date().toISOString() })
        .in('id', visibleUnreadIds)
        .is('read_at', null);
      if (readError) {
        console.warn('ColiGo: impossible de marquer les messages affichés comme lus.', readError);
      } else {
        await supabase.from('coligo_conversation_settings').upsert({conversation_id:conversationId,user_id:currentUserId,manual_unread_at:null},{onConflict:'conversation_id,user_id'});
        window.dispatchEvent(new Event('coligo:stats-refresh'));
      }
    }
  }

  async function openConversation(kind, targetId, label) {
    try {
      send.disabled = true;
      body.disabled = true;
      setStatus('Ouverture de la conversation...');
      const { data: { user }, error: userError } = await supabase.auth.getUser();
      if (userError || !user) throw userError || new Error('Session expirée.');
      currentUserId = user.id;
      const args = kind === 'shop'
        ? { p_kind: 'shop', p_order_id: targetId, p_delivery_mission_id: null }
        : { p_kind: 'courier', p_order_id: null, p_delivery_mission_id: targetId };
      const { data, error } = await supabase.rpc('get_or_create_coligo_conversation', args);
      if (error) throw error;
      conversationId = data;
      document.getElementById('coligo-chat-workspace')?.classList.add('chat-thread-active');
      if (chatChannel) await supabase.removeChannel(chatChannel);
      chatChannel = supabase.channel('coligo-chat-presence-' + conversationId, { config: { presence: { key: currentUserId } } });
      chatChannel.on('presence', { event: 'sync' }, () => { const peers=Object.keys(chatChannel.presenceState()).filter(id=>id!==currentUserId); if(peers.length)setStatus('Votre interlocuteur est en ligne.'); });
      chatChannel.on('broadcast', { event: 'typing' }, () => { setStatus('Votre interlocuteur écrit…'); });
      chatChannel.subscribe(async state => { if(state==='SUBSCRIBED') await chatChannel.track({online_at:new Date().toISOString()}); });
      send.disabled = false;
      body.disabled = false;
      fileInput.disabled = false; reportButton.disabled = false; noteWrap.style.display='block';
      const {data:noteData}=await supabase.from('coligo_conversation_settings').select('private_note').eq('conversation_id',conversationId).eq('user_id',currentUserId).maybeSingle(); privateNote.value=noteData?.private_note||'';
      if (composeHint) composeHint.textContent = isDriverChat ? 'Discussion avec le client · Livraison' : (label || 'Conversation ouverte');
      root.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      await loadMessages();
      await renderConversationList();
      setStatus(kind === 'shop' ? 'Conversation avec la Boutique / le Restaurant ouverte.' : (isDriverChat ? 'Conversation avec le client ouverte.' : 'Conversation avec le livreur ouverte.'));
    } catch (error) {
      conversationId = null;
      send.disabled = true;
      body.disabled = true;
      fileInput.disabled = true; reportButton.disabled = true; noteWrap.style.display='none';
      if (composeHint) composeHint.textContent = 'Sélectionnez une conversation pour écrire.';
      setStatus(error.message || 'Ouverture impossible.', true);
    }
  }

  window.addEventListener('coligo:open-chat', event => {
    const detail = event.detail || {};
    if ((detail.kind === 'courier' || detail.kind === 'shop') && detail.targetId) {
      openConversation(detail.kind, detail.targetId, detail.label || 'Conversation client');
    }
  });
  document.addEventListener('click', event => {
    const button = event.target.closest('[data-coligo-chat-kind][data-coligo-chat-target]');
    if (!button) return;
    event.preventDefault();
    if (isRestaurantChat && workspacePage !== 'messages') {
      const next = new URLSearchParams({ page: 'messages', chat_kind: button.dataset.coligoChatKind, chat_target: button.dataset.coligoChatTarget });
      location.href = '?' + next.toString();
      return;
    }
    openConversation(button.dataset.coligoChatKind, button.dataset.coligoChatTarget);
  });
  document.getElementById('coligo-chat-back')?.addEventListener('click', () => {
    document.getElementById('coligo-chat-workspace')?.classList.remove('chat-thread-active');
    root.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  refresh.addEventListener('click', async () => {
    refresh.disabled = true;
    try {
      await Promise.all([loadMessages(), renderConversationList()]);
      setStatus('Messagerie actualisée.');
    } finally {
      refresh.disabled = false;
    }
  });
  {
    const filters = document.getElementById('coligo-chat-filters');
    filters?.addEventListener('click', event => {
      const button = event.target.closest('[data-chat-filter]');
      if (!button) return;
      activeFilter = button.dataset.chatFilter || 'all';
      filters.querySelectorAll('[data-chat-filter]').forEach(item => {
        const active = item === button;
        item.classList.toggle('btn-primary', active);
        item.classList.toggle('btn-outline', !active);
        item.setAttribute('aria-pressed', String(active));
      });
      renderConversationList();
    });
    document.getElementById('coligo-chat-quick-replies')?.addEventListener('click', event => {
      const button = event.target.closest('[data-quick-reply]');
      if (!button || !conversationId) return;
      body.value = button.dataset.quickReply || '';
      body.dispatchEvent(new Event('input', { bubbles: true }));
      body.focus();
    });
  }
  if (searchInput) {
    searchInput.addEventListener('input', () => {
      const term = searchInput.value.trim().toLocaleLowerCase('fr');
      [...conversations.children].forEach(item => { if (item.tagName === 'BUTTON') item.hidden = !!term && !(item.dataset.searchText || '').includes(term); });
      if(term.length>=2){supabase.from('coligo_messages').select('conversation_id').ilike('body','%'+term+'%').limit(500).then(({data})=>{const matches=new Set((data||[]).map(x=>x.conversation_id));[...conversations.children].forEach(item=>{if(item.tagName==='BUTTON'&&matches.has(item.dataset.conversationId))item.hidden=false;});});}
    });
  }
  fileInput.addEventListener('change',()=>{selectedFile=fileInput.files?.[0]||null;if(selectedFile&&(selectedFile.size>5*1024*1024||!['image/jpeg','image/png','image/webp','application/pdf'].includes(selectedFile.type))){setStatus('Fichier refusé : image JPG/PNG/WebP ou PDF de 5 Mo maximum.',true);fileInput.value='';selectedFile=null;filePreview.textContent='';return;}filePreview.replaceChildren();if(selectedFile){filePreview.textContent='Fichier prêt : '+selectedFile.name;if(selectedFile.type.startsWith('image/')){const preview=document.createElement('img');preview.src=URL.createObjectURL(selectedFile);preview.alt='Aperçu avant envoi';preview.style.cssText='display:block;max-width:160px;max-height:120px;border-radius:8px;margin-top:6px';filePreview.append(preview);}}});
  soundToggle.addEventListener('change',()=>{localStorage.setItem('coligo-chat-sound',soundToggle.checked?'on':'off');if(soundToggle.checked&&'Notification'in window&&Notification.permission==='default')Notification.requestPermission();});
  document.getElementById('coligo-chat-note-save').addEventListener('click',async()=>{if(!conversationId)return;const {error}=await supabase.from('coligo_conversation_settings').upsert({conversation_id:conversationId,user_id:currentUserId,private_note:privateNote.value.trim()},{onConflict:'conversation_id,user_id'});setStatus(error?'Note non enregistrée : '+error.message:'Note privée enregistrée.',!!error);});
  reportButton.addEventListener('click',async()=>{if(!conversationId||!confirm('Signaler cette conversation à ColiGo ?'))return;const reason=prompt('Motif du signalement');if(!reason||reason.trim().length<3)return;const {error}=await supabase.from('coligo_conversation_reports').insert({conversation_id:conversationId,reporter_user_id:currentUserId,reason:reason.trim().slice(0,500)});setStatus(error?'Signalement impossible : '+error.message:'Signalement envoyé.',!!error);});
  body.addEventListener('input', () => {
    if (counter) counter.textContent = body.value.length + ' / 2 000';
    if(chatChannel) chatChannel.send({type:'broadcast',event:'typing',payload:{user_id:currentUserId}});
  });
  body.addEventListener('keydown', event => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      document.getElementById('coligo-chat-form').requestSubmit();
    }
  });
  let liveChatRefreshTimer = null;
  let liveChatRefreshBusy = false;
  async function refreshChatFromRealtime() {
    if (document.hidden || liveChatRefreshBusy) return;
    liveChatRefreshBusy = true;
    try {
      if (conversationId) await loadMessages();
      await renderConversationList();
    } finally {
      liveChatRefreshBusy = false;
    }
  }
  window.addEventListener('coligo:db-change', event => {
    if (!['coligo_messages', 'coligo_conversations'].includes(event.detail?.table)) return;
    clearTimeout(liveChatRefreshTimer);
    liveChatRefreshTimer = setTimeout(refreshChatFromRealtime, 180);
  });
  window.addEventListener('coligo:live-fallback', refreshChatFromRealtime);
  renderConversationList();
  const chatRouteParams = new URLSearchParams(location.search);
  const routeChatKind = chatRouteParams.get('chat_kind');
  const routeChatTarget = chatRouteParams.get('chat_target');
  const isDriverMessagesPage = location.pathname.indexOf('/livreur/') !== -1 && workspacePage === 'messagerie';
  if (isDriverMessagesPage && routeChatKind === 'courier' && routeChatTarget) {
    openConversation('courier', routeChatTarget, 'Client · Livraison');
  } else if (isRestaurantChat && isRestaurantMessagesPage) {
    const kind = routeChatKind;
    const target = routeChatTarget;
    if ((kind === 'shop' || kind === 'courier') && target) {
      openConversation(kind, target, kind === 'shop' ? 'Client · Commande' : 'Livreur privé · Livraison');
    }
  }
  document.getElementById('coligo-chat-form').addEventListener('submit', async event => {
    event.preventDefault();
    const message = body.value.trim();
    if (!conversationId || (!message && !selectedFile) || message.length > 2000) return;
    send.disabled = true;
    try {
      let attachment={};
      if(selectedFile){const safeName=selectedFile.name.replace(/[^a-zA-Z0-9._-]/g,'_').slice(-100);const path=conversationId+'/'+currentUserId+'/'+crypto.randomUUID()+'-'+safeName;const {error:uploadError}=await supabase.storage.from('coligo-chat-attachments').upload(path,selectedFile,{contentType:selectedFile.type,upsert:false});if(uploadError)throw uploadError;attachment={attachment_path:path,attachment_name:selectedFile.name,attachment_mime:selectedFile.type};}
      const payload={conversation_id:conversationId,sender_user_id: currentUserId,body:message||'Pièce jointe',...attachment};if(body.dataset.replyTo)payload.reply_to_message_id=body.dataset.replyTo;
      const { error } = await supabase.from('coligo_messages').insert(payload);
      if (error) throw error;
      body.value = ''; delete body.dataset.replyTo; body.placeholder='Écrire un message…'; selectedFile=null; fileInput.value=''; filePreview.textContent='';
      if (counter) counter.textContent = '0 / 2 000';
      await loadMessages();
      await renderConversationList();
      setStatus('Message envoyé.');
    } catch (error) {
      setStatus(error.message || 'Envoi impossible.', true);
    } finally {
      send.disabled = !conversationId;
    }
  });
}
