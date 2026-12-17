import { supabase } from './supabase-client.js';
import { guardPage } from './guard.js';

const guard = await guardPage({ loginPath: '../connexion/', rolesAllowed: ['admin'], requireApprovedRole: true, requireAAL2: true });

if (guard?.approved?.includes('admin') && guard.aal === 'aal2') {
  const box = document.getElementById('identity-documents-body');
  const precheck = document.getElementById('identity-precheck-body');
  const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[char]));

  const labels = {
    selfie: 'Selfie du responsable / candidat',
    identity_document_front: 'CNIB / passeport — RECTO',
    identity_document_back: 'CNIB / passeport — VERSO',
    driving_license_front: 'Permis de conduire — RECTO',
    driving_license_back: 'Permis de conduire — VERSO',
    identity_document: 'Ancienne pièce (format précédent)',
    driving_license: 'Ancien permis (format précédent)',
    business_registration: 'Document d’existence'
  };

  const roleLabel = role => role.role === 'livreur'
    ? 'Livreur'
    : role.requested_establishment_kind === 'restaurant' ? 'Restaurant' : 'Boutique';

  const statusLabel = status => ({
    pending: 'En attente',
    approved: 'Approuvé',
    rejected: 'Refusé'
  }[status] || status || 'Inconnu');

  const statusClass = status => ({
    pending: 'pending',
    approved: 'approved',
    rejected: 'rejected'
  }[status] || 'unknown');

  const requiredFor = role => {
    if (role.role !== 'livreur' && !(role.role === 'commerce' && ['boutique', 'restaurant'].includes(role.requested_establishment_kind))) return null;
    if (role.role === 'commerce' && role.requested_establishment_kind === 'boutique') return [
      { types: ['selfie'], label: 'Selfie' },
      { types: ['identity_document_front'], label: 'CNIB / passeport — recto' },
      { types: ['identity_document_back'], label: 'CNIB / passeport — verso' }
    ];
    return [
      { types: ['selfie'], label: 'Selfie' },
      { types: ['identity_document_front', 'driving_license_front'], label: 'Pièce — recto' },
      { types: ['identity_document_back', 'driving_license_back'], label: 'Pièce — verso' }
    ];
  };

  async function load() {
    if (!box) return;
    box.innerHTML = '<p class="identity-loading">Chargement des dossiers privés…</p>';

    const [docsResult, rolesResult] = await Promise.all([
      supabase.from('identity_verification_documents')
        .select('id,user_id,document_type,storage_path,status,created_at,reviewed_at,mime_type,file_size_bytes')
        .order('created_at', { ascending: false }).limit(200),
      supabase.from('user_roles')
        .select('user_id,role,status,requested_establishment_kind,requested_vehicle_motorized,requested_at')
        .in('role', ['livreur', 'commerce']).in('status', ['pending', 'approved'])
        .order('requested_at', { ascending: false }).limit(200)
    ]);

    if (docsResult.error) {
      box.innerHTML = '<div class="identity-error">Chargement impossible : ' + esc(docsResult.error.message) + '</div>';
      if (precheck) precheck.innerHTML = '<tr><td colspan="5">Précontrôle indisponible.</td></tr>';
      return;
    }

    const docs = docsResult.data || [];
    const roles = rolesResult.error ? [] : (rolesResult.data || []);
    const ids = [...new Set([...docs.map(doc => doc.user_id), ...roles.map(role => role.user_id)])];
    const profilesResult = ids.length
      ? await supabase.from('profiles').select('id,display_name').in('id', ids)
      : { data: [], error: null };
    const names = new Map((profilesResult.data || []).map(profile => [profile.id, profile.display_name]));
    const latestByUserType = new Map();
    for (const doc of docs) {
      const key = doc.user_id + ':' + doc.document_type;
      if (!latestByUserType.has(key)) latestByUserType.set(key, doc);
    }

    if (precheck) {
      const applicable = roles.map(role => ({ role, required: requiredFor(role) })).filter(item => item.required);
      precheck.innerHTML = applicable.length ? applicable.map(({ role, required }) => {
        const selfie = latestByUserType.get(role.user_id + ':selfie') || null;
        const isBoutique = role.role === 'commerce' && role.requested_establishment_kind === 'boutique';
        const frontCandidates = (isBoutique ? ['identity_document_front'] : ['identity_document_front', 'driving_license_front'])
          .map(type => latestByUserType.get(role.user_id + ':' + type))
          .filter(Boolean).sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
        const front = frontCandidates[0] || null;
        const backType = front?.document_type === 'driving_license_front'
          ? 'driving_license_back'
          : 'identity_document_back';
        const back = front ? latestByUserType.get(role.user_id + ':' + backType) || null : null;
        const checks = [
          { label: 'Selfie', doc: selfie },
          { label: 'Pièce — recto', doc: front },
          { label: 'Pièce — verso (même document)', doc: back }
        ];
        const ready = checks.every(item => item.doc?.status === 'approved');
        const waiting = checks.some(item => !item.doc || item.doc.status === 'pending');
        const state = ready ? (isBoutique ? 'Pièces approuvées — validation automatique si le nom est unique' : 'Dossier prêt pour décision du rôle') : waiting ? 'Pièces en attente / manquantes' : 'Dossier à corriger';
        return '<tr><td>' + esc(names.get(role.user_id) || role.user_id) + '<div class="cell-sub">' + esc(role.user_id) + '</div></td>' +
          '<td>' + esc(roleLabel(role)) + '</td>' +
          '<td>' + checks.map(item => '<div>' + esc(item.label) + ' : <strong>' + esc(statusLabel(item.doc?.status || 'missing')) + '</strong></div>').join('') + '</td>' +
          '<td><strong>' + esc(state) + '</strong></td><td><a href="#identity-documents">Examiner le dossier</a></td></tr>';
      }).join('') : '<tr><td colspan="5">Aucune demande professionnelle à contrôler.</td></tr>';
    }

    if (!docs.length) {
      box.innerHTML = '<div class="identity-empty">Aucun justificatif envoyé.</div>';
      return;
    }

    const grouped = new Map();
    for (const doc of docs) {
      if (!grouped.has(doc.user_id)) grouped.set(doc.user_id, []);
      grouped.get(doc.user_id).push(doc);
    }

    const signedResults = await Promise.all(docs.map(async doc => {
      const result = await supabase.storage.from('identity-verification').createSignedUrl(doc.storage_path, 300);
      return [doc.id, result.error ? null : result.data?.signedUrl || null];
    }));
    const signedUrls = new Map(signedResults);

    box.innerHTML = [...grouped.entries()].map(([userId, userDocs]) => {
      const role = roles.find(item => item.user_id === userId);
      const documentCards = userDocs.map(doc => {
        const isLatest = latestByUserType.get(userId + ':' + doc.document_type)?.id === doc.id;
        const url = signedUrls.get(doc.id);
        const preview = url
          ? '<a class="identity-open" href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">Voir le fichier sécurisé</a>'
          : '<span class="identity-file-unavailable">Aperçu privé indisponible</span>';
        const actions = doc.status === 'pending'
          ? '<div class="identity-review"><div class="identity-buttons"><button class="btn-xs ok" data-review="' + esc(doc.id) + '" data-decision="approved">Approuver cette photo</button>' +
            '<button class="btn-xs ghost" data-review="' + esc(doc.id) + '" data-decision="rejected">Refuser cette photo</button></div>' +
            '<p class="identity-action-message" data-message-for="' + esc(doc.id) + '" role="status"></p></div>'
          : '<p class="identity-review-result">Examiné le ' + esc(doc.reviewed_at ? new Date(doc.reviewed_at).toLocaleString('fr-FR') : '—') + '</p>';
        return '<article class="identity-document">' +
          '<div class="identity-document-heading"><strong>' + esc(labels[doc.document_type] || doc.document_type) + '</strong>' +
          '<span class="identity-status ' + statusClass(doc.status) + '">' + esc(statusLabel(doc.status)) + '</span></div>' +
          '<div class="identity-document-meta">' + esc(new Date(doc.created_at).toLocaleString('fr-FR')) +
          ' · ' + esc(doc.mime_type) + ' · ' + esc(Math.max(1, Math.round((doc.file_size_bytes || 0) / 1024))) + ' Ko' +
          (isLatest ? ' · Dernier dépôt de ce type' : ' · Ancien dépôt') + '</div>' +
          preview + actions + '</article>';
      }).join('');
      return '<section class="identity-account">' +
        '<header class="identity-account-heading"><div><h3>' + esc(names.get(userId) || 'Compte sans nom renseigné') + '</h3>' +
        '<p>' + esc(role ? roleLabel(role) + ' · ' : '') + esc(userId) + '</p></div>' +
        '<span class="identity-count">' + userDocs.length + ' justificatif(s)</span></header>' +
        '<div class="identity-document-grid">' + documentCards + '</div></section>';
    }).join('');

    box.querySelectorAll('[data-review]').forEach(button => {
      button.addEventListener('click', async event => {
        event.preventDefault();
        const id = button.dataset.review;
        const decision = button.dataset.decision;
        const message = box.querySelector('[data-message-for="' + CSS.escape(id) + '"]');
        button.disabled = true;
        const siblingButtons = box.querySelectorAll('[data-review="' + CSS.escape(id) + '"]');
        siblingButtons.forEach(item => item.disabled = true);
        if (message) message.textContent = 'Enregistrement de la décision…';
        const { error } = await supabase.rpc('admin_review_identity_document', {
          p_document_id: id,
          p_decision: decision,
          p_reason: null
        });
        if (error) {
          if (message) message.textContent = 'Échec : ' + error.message;
          siblingButtons.forEach(item => item.disabled = false);
          return;
        }
        await load().catch(loadError => {
          if (message) message.textContent = 'Décision enregistrée, actualisation impossible : ' + loadError.message;
        });
      });
    });
  }

  document.getElementById('identity-refresh')?.addEventListener('click', () => load().catch(error => {
    box.innerHTML = '<div class="identity-error">Erreur : ' + esc(error.message) + '</div>';
  }));
  await load();
}
