import { supabase } from './supabase-client.js';

const root = document.getElementById('coligo-chat');
const workspacePage = new URLSearchParams(location.search).get('page') || 'accueil';
const isWorkspaceRoute = document.body.classList.contains('client-space') || !!document.body.dataset.merchantSpace || location.pathname.indexOf('/livreur/') !== -1;
if (root && (!isWorkspaceRoute || workspacePage === 'messagerie')) {
  root.innerHTML = `
    <div class="panel-h"><div><h2>Messagerie ColiGo</h2><p>Échange privé lié à une commande ou une livraison.</p></div><button class="btn btn-outline btn-sm" type="button" id="coligo-chat-refresh">Rafraîchir</button></div>
    <p id="coligo-chat-status" class="muted" role="status">Choisissez « Contacter » depuis une commande ou une mission.</p>
    <div id="coligo-chat-messages" aria-live="polite" style="max-height:320px;overflow:auto;border:1px solid #e5e7eb;border-radius:12px;padding:10px;margin:10px 0">Aucune conversation ouverte.</div>
    <form id="coligo-chat-form" style="display:flex;gap:8px;flex-wrap:wrap">
      <textarea id="coligo-chat-body" rows="2" maxlength="2000" required placeholder="Votre message (2 000 caractères maximum)" style="flex:1;min-width:220px"></textarea>
      <button class="btn btn-primary" id="coligo-chat-send" type="submit" disabled>Envoyer</button>
    </form>`;
  let conversationId = null;
  let currentUserId = null;
  const status = document.getElementById('coligo-chat-status');
  const messages = document.getElementById('coligo-chat-messages');
  const send = document.getElementById('coligo-chat-send');
  const body = document.getElementById('coligo-chat-body');
  const refresh = document.getElementById('coligo-chat-refresh');

  const setStatus = (value, error=false) => {
    status.textContent = value;
    status.style.color = error ? '#b91c1c' : '#475569';
  };
  const fmt = value => new Date(value).toLocaleString('fr-FR');

  async function loadMessages() {
    if (!conversationId) return;
    const { data, error } = await supabase.from('coligo_messages')
      .select('id,sender_user_id,body,created_at')
      .eq('conversation_id', conversationId)
      .order('created_at', { ascending: true })
      .limit(100);
    if (error) { setStatus('Messages indisponibles : ' + error.message, true); return; }
    messages.replaceChildren();
    if (!data?.length) {
      messages.textContent = 'Aucun message. Vous pouvez commencer la conversation.';
    } else {
      for (const item of data) {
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
        messages.append(card);
      }
    }
    messages.scrollTop = messages.scrollHeight;
    const { error: readError } = await supabase.rpc('mark_coligo_conversation_read', {
      p_conversation_id: conversationId
    });
    if (readError) {
      console.warn('ColiGo: impossible de marquer les messages comme lus.', readError);
    } else {
      window.dispatchEvent(new Event('coligo:stats-refresh'));
    }
  }

  async function openConversation(kind, targetId) {
    try {
      send.disabled = true;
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
      root.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      await loadMessages();
      setStatus(kind === 'shop' ? 'Conversation avec la Boutique / le Restaurant ouverte.' : 'Conversation avec le livreur ouverte.');
    } catch (error) {
      conversationId = null;
      send.disabled = true;
      setStatus(error.message || 'Ouverture impossible.', true);
    }
  }

  document.addEventListener('click', event => {
    const button = event.target.closest('[data-coligo-chat-kind][data-coligo-chat-target]');
    if (!button) return;
    event.preventDefault();
    openConversation(button.dataset.coligoChatKind, button.dataset.coligoChatTarget);
  });
  refresh.addEventListener('click', loadMessages);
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
      await loadMessages();
      setStatus('Message envoyé.');
    } catch (error) {
      setStatus(error.message || 'Envoi impossible.', true);
    } finally {
      send.disabled = !conversationId;
    }
  });
}
