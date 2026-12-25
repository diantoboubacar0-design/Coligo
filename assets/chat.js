import { supabase } from './supabase-client.js';

const root = document.getElementById('coligo-chat');
const workspacePage = new URLSearchParams(location.search).get('page') || 'accueil';
const isWorkspaceRoute = document.body.classList.contains('client-space') || !!document.body.dataset.merchantSpace || location.pathname.indexOf('/livreur/') !== -1;
const isRestaurantMessagesPage = document.body.dataset.merchantSpace === 'restaurant' && workspacePage === 'messages';
if (root && (!isWorkspaceRoute || workspacePage === 'messagerie' || document.body.dataset.merchantSpace === 'restaurant')) {
  const isRestaurantChat = document.body.dataset.merchantSpace === 'restaurant';
  root.innerHTML = `
    <div class="panel-h"><div><h2>Messagerie ColiGo</h2><p>${isRestaurantChat ? 'Échangez avec vos clients et vos livreurs privés, commande par commande.' : 'Échange privé lié à une commande ou une livraison.'}</p></div><button class="btn btn-outline btn-sm" type="button" id="coligo-chat-refresh">Actualiser</button></div>
    <p id="coligo-chat-status" class="muted" role="status">Chargement de vos conversations…</p>
    <input id="coligo-chat-search" type="search" aria-label="Rechercher une conversation" placeholder="Rechercher un nom, une commande ou un message…" style="width:100%;margin:8px 0;padding:10px;border:1px solid #dbe2ea;border-radius:10px"><div id="coligo-chat-filters" role="group" aria-label="Filtrer les conversations" style="display:flex;gap:6px;flex-wrap:wrap;margin:8px 0"><button type="button" class="btn btn-primary btn-sm" data-chat-filter="all">Toutes</button>${isRestaurantChat ? '<button type="button" class="btn btn-outline btn-sm" data-chat-filter="shop">Clients</button><button type="button" class="btn btn-outline btn-sm" data-chat-filter="courier">Livreurs</button>' : ''}<button type="button" class="btn btn-outline btn-sm" data-chat-filter="unread">Non lus</button><button type="button" class="btn btn-outline btn-sm" data-chat-filter="read">Lus</button><button type="button" class="btn btn-outline btn-sm" data-chat-filter="recent">Récents</button><button type="button" class="btn btn-outline btn-sm" data-chat-filter="archived">Archivés</button></div>${isRestaurantChat ? '<div id="coligo-chat-courier-shortcuts" style="display:grid;gap:8px;margin:8px 0"></div>' : ''}
    <div id="coligo-chat-conversations" aria-label="Mes conversations" style="display:grid;gap:8px;margin:10px 0">Chargement des conversations…</div>
    <div id="coligo-chat-messages" aria-live="polite" style="max-height:360px;overflow:auto;border:1px solid #e5e7eb;border-radius:12px;padding:10px;margin:10px 0">Sélectionnez une conversation.</div>
    <div id="coligo-chat-compose-hint" class="muted" style="font-size:12px;margin:4px 0">Sélectionnez une conversation pour écrire.</div>
    ${isRestaurantChat ? '<div id="coligo-chat-quick-replies" style="display:flex;gap:6px;flex-wrap:wrap;margin:8px 0"><button type="button" class="btn btn-outline btn-sm" data-quick-reply="Bonjour, nous avons bien reçu votre message.">Accueil</button><button type="button" class="btn btn-outline btn-sm" data-quick-reply="Votre commande est en préparation.">En préparation</button><button type="button" class="btn btn-outline btn-sm" data-quick-reply="Votre commande est prête.">Commande prête</button><button type="button" class="btn btn-outline btn-sm" data-quick-reply="Le livreur est en route.">Livreur en route</button></div>' : ''}
    <form id="coligo-chat-form" style="display:flex;gap:8px;flex-wrap:wrap">
      <textarea id="coligo-chat-body" rows="2" maxlength="2000" required placeholder="Écrire un message…" aria-label="Votre message" style="flex:1;min-width:220px" disabled></textarea>
      <button class="btn btn-primary" id="coligo-chat-send" type="submit" disabled>Envoyer</button>
    </form>
    <small id="coligo-chat-counter" class="muted">0 / 2 000</small>`;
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
  let conversationRows = [];
  let activeFilter = 'all';
  let settingsByConversation = new Map();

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
    for (const row of rows) {
      const unreadCount = unreadByConversation.get(row.id) || 0;
      const settings = settingsByConversation.get(row.id) || {};
      if (activeFilter === 'shop' && row.kind !== 'shop') continue;
      if (activeFilter === 'courier' && row.kind !== 'courier') continue;
      if (activeFilter === 'unread' && unreadCount === 0 && !settings.manual_unread_at) continue;
      if (activeFilter === 'read' && (unreadCount > 0 || settings.manual_unread_at)) continue;
      if (activeFilter === 'archived' && !settings.is_archived) continue;
      if (activeFilter !== 'archived' && settings.is_archived) continue;
      const targetId = row.kind === 'shop' ? row.order_id : row.delivery_mission_id;
      const order = row.kind === 'shop'
        ? orderById.get(row.order_id)
        : orderById.get(missionById.get(row.delivery_mission_id)?.order_id);
      const label = row.kind === 'shop'
        ? (isRestaurantChat ? 'Client · ' : 'Boutique / Restaurant · ') + (order?.reference || 'Commande')
        : (isRestaurantChat ? 'Livreur privé · ' : 'Livreur · ') + (order?.reference || 'Livraison personnelle');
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
      button.addEventListener('click', () => openConversation(row.kind, targetId, label));
      const actions = document.createElement('div'); actions.style.cssText = 'display:flex;gap:5px;flex-wrap:wrap;margin:3px 0 8px';
      const addAction = (caption, key, value) => { const b=document.createElement('button'); b.type='button'; b.className='btn btn-outline btn-sm'; b.textContent=caption; b.addEventListener('click',async ev=>{ev.stopPropagation();const {error:e}=await supabase.from('coligo_conversation_settings').upsert({conversation_id:row.id,user_id:user.id,[key]:value},{onConflict:'conversation_id,user_id'});if(e)setStatus('Action impossible : '+e.message,true);else renderConversationList();}); actions.append(b); };
      addAction(settings.is_pinned ? 'Désépingler' : 'Épingler','is_pinned',!settings.is_pinned);
      addAction(settings.is_muted ? 'Réactiver' : 'Sourdine','is_muted',!settings.is_muted);
      addAction(settings.is_archived ? 'Désarchiver' : 'Archiver','is_archived',!settings.is_archived);
      addAction('Marquer non lu','manual_unread_at',new Date().toISOString());
      conversations.append(button,actions);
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
      .select('id,sender_user_id,body,created_at')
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
        card.style.cssText = 'padding:8px 10px;margin:6px 0;border-radius:10px;background:' + (item.sender_user_id === currentUserId ? '#eef2ff' : '#f1f5f9');
        const who = document.createElement('strong');
        who.textContent = item.sender_user_id === currentUserId ? 'Vous' : 'Votre interlocuteur';
        const date = document.createElement('small');
        date.textContent = ' · ' + fmt(item.created_at);
        const content = document.createElement('p');
        content.style.cssText = 'margin:6px 0 0;white-space:pre-wrap;overflow-wrap:anywhere';
        content.textContent = item.body;
        card.append(who, date, content);
        const tools = document.createElement('div');
        tools.style.cssText = 'display:flex;gap:6px;justify-content:flex-end;margin-top:6px';
        const copy = document.createElement('button');
        copy.type = 'button'; copy.className = 'btn btn-outline btn-sm'; copy.textContent = 'Copier';
        copy.addEventListener('click', async () => { try { await navigator.clipboard.writeText(item.body || ''); setStatus('Message copié.'); } catch (_) { setStatus('Copie non disponible sur cet appareil.', true); } });
        tools.append(copy); card.append(tools);
        messages.append(card);
      }
    }
    messages.scrollTop = messages.scrollHeight;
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
      send.disabled = false;
      body.disabled = false;
      if (composeHint) composeHint.textContent = label || 'Conversation ouverte';
      root.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      await loadMessages();
      await renderConversationList();
      setStatus(kind === 'shop' ? 'Conversation avec la Boutique / le Restaurant ouverte.' : 'Conversation avec le livreur ouverte.');
    } catch (error) {
      conversationId = null;
      send.disabled = true;
      body.disabled = true;
      if (composeHint) composeHint.textContent = 'Sélectionnez une conversation pour écrire.';
      setStatus(error.message || 'Ouverture impossible.', true);
    }
  }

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
      [...conversations.children].forEach(item => {
        if (item.tagName === 'BUTTON') item.hidden = !!term && !(item.dataset.searchText || '').includes(term);
      });
    });
  }
  body.addEventListener('input', () => {
    if (counter) counter.textContent = body.value.length + ' / 2 000';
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
  if (isRestaurantChat && isRestaurantMessagesPage) {
    const params = new URLSearchParams(location.search);
    const kind = params.get('chat_kind');
    const target = params.get('chat_target');
    if ((kind === 'shop' || kind === 'courier') && target) {
      openConversation(kind, target, kind === 'shop' ? 'Client · Commande' : 'Livreur privé · Livraison');
    }
  }
  document.getElementById('coligo-chat-form').addEventListener('submit', async event => {
    event.preventDefault();
    const message = body.value.trim();
    if (!conversationId || !message || message.length > 2000) return;
    send.disabled = true;
    try {
      const { error } = await supabase.from('coligo_messages').insert({
        conversation_id: conversationId,
        sender_user_id: currentUserId,
        body: message
      });
      if (error) throw error;
      body.value = '';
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
