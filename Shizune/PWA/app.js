const API_ROOT = '/api/shizune';
const DATABASE_NAME = 'ohana-shizune';
const STORE_NAME = 'secrets';
const DEVICE_ID_KEY = 'ohana-shizune-device-id';

const state = {
  view: 'home', deviceId: null, token: null, pairing: null,
  summary: null, requests: [], recent: [], activity: [], loading: true, error: null, syncError: null,
  incidentId: null, notice: null, busy: false, lastSyncAt: null,
  system: null, systemError: null, systemConfirm: false, systemFollowUntil: 0,
};

const escapeHtml = value => String(value ?? '')
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;').replaceAll("'", '&#039;');

const countLabel = (count, singular, plural) => `${count} ${count === 1 ? singular : plural}`;

const openVault = () => new Promise((resolve, reject) => {
  const request = indexedDB.open(DATABASE_NAME, 1);
  request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME);
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

const vaultTransaction = async (mode, operation) => {
  const database = await openVault();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, mode);
      operation(transaction.objectStore(STORE_NAME), resolve, reject);
      transaction.onerror = () => reject(transaction.error);
    });
  } finally {
    database.close();
  }
};

const vaultGet = key => vaultTransaction('readonly', (store, resolve, reject) => {
  const request = store.get(key);
  request.onsuccess = () => resolve(request.result ?? null);
  request.onerror = () => reject(request.error);
});

const vaultPut = (key, value) => vaultTransaction('readwrite', (store, resolve, reject) => {
  const request = store.put(value, key);
  request.onsuccess = () => resolve();
  request.onerror = () => reject(request.error);
});

const vaultDelete = key => vaultTransaction('readwrite', (store, resolve, reject) => {
  const request = store.delete(key);
  request.onsuccess = () => resolve();
  request.onerror = () => reject(request.error);
});

const saveToken = token => vaultPut('companion-token', token);

const loadToken = async () => {
  const token = await vaultGet('companion-token');
  return typeof token === 'string' && token ? token : null;
};

const randomIdentifier = () => {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
};

const deviceId = () => {
  const existing = localStorage.getItem(DEVICE_ID_KEY);
  if (existing) return existing;
  const identifier = `pwa-${randomIdentifier()}`;
  localStorage.setItem(DEVICE_ID_KEY, identifier);
  return identifier;
};

const apiRequest = async (path, { method = 'GET', body, authenticated = true } = {}) => {
  const headers = { Accept: 'application/json' };
  if (body) headers['Content-Type'] = 'application/json';
  if (authenticated) {
    if (!state.token || !state.deviceId) throw new Error('Session Shizune absente.');
    headers.Authorization = `Bearer ${state.token}`;
    headers['X-Ohana-Companion-Id'] = state.deviceId;
  }
  const response = await fetch(`${API_ROOT}${path}`, {
    method, headers, body: body ? JSON.stringify(body) : undefined, cache: 'no-store',
  }).catch(() => { throw new Error('Vision ne répond pas. Vérifiez le Wi-Fi ou WireGuard.'); });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401 && authenticated) {
      state.token = null;
      await vaultDelete('companion-token');
    }
    throw new Error(payload.detail || payload.error || `Erreur HTTP ${response.status}`);
  }
  return payload;
};

const formatDate = value => {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('fr-FR', {
    day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Paris',
  }).format(date);
};

const activityRows = items => items.length
  ? items.map(item => `<div class="activity-row"><span>${item.kind === 'result' ? '✓' : '⌁'}</span><span>${escapeHtml(item.title)}${item.detail ? `<small>${escapeHtml(item.detail)}</small>` : ''}</span><time>${formatDate(item.occurred_at)}</time></div>`).join('')
  : '<div class="empty compact">Aucune activité récente.</div>';

const CHOICE_DONE = { AUTHORIZE: 'autorisé', REFUSE: 'refusé', CONFIRM: 'confirmé' };
const CHOICE_SENT = {
  AUTHORIZE: 'Autorisation envoyée à Tsunade. L’issue apparaîtra dans « Décisions récentes ».',
  REFUSE: 'Refus enregistré. Tsunade ne fera rien.',
  CONFIRM: 'Confirmation envoyée à Tsunade.',
  LATER: 'Décision reportée. Tsunade vous la représentera plus tard.',
};
const DAY = 24 * 3600 * 1000;

// What happened after an answer, read from the Agent's own activity feed (same incident, later).
const decisionOutcome = request => {
  const answeredAt = new Date(request.answered_at).getTime();
  const outcome = state.activity.find(item => item.incident_id === request.incident_id
    && ['action', 'result'].includes(item.kind) && new Date(item.occurred_at).getTime() >= answeredAt);
  if (outcome) return outcome.title;
  return request.answer === 'AUTHORIZE' ? 'Exécution en cours : l’issue sera affichée ici.' : '';
};

const recentDecisions = () => {
  const now = Date.now();
  const items = state.recent.filter(request => request.state !== 'pending'
    && now - new Date(request.answered_at ?? request.expires_at).getTime() < DAY).slice(0, 5);
  if (!items.length) return '';
  return `<section class="section"><h2 class="section-title">Décisions récentes</h2><div class="activity-list">${items.map(request => {
    const done = request.state === 'answered'
      ? `Vous avez ${CHOICE_DONE[request.answer] ?? 'répondu'} le ${formatDate(request.answered_at)}.`
      : request.state === 'expired' ? `Sans réponse : demande expirée le ${formatDate(request.expires_at)}.`
        : 'Le problème a disparu avant votre réponse.';
    const outcome = request.state === 'answered' ? decisionOutcome(request) : '';
    return `<div class="decision-row"><strong>${escapeHtml(request.question)}</strong><small>${done}</small>${outcome ? `<small class="decision-outcome">${escapeHtml(outcome)}</small>` : ''}</div>`;
  }).join('')}</div></section>`;
};

const requestCard = request => `<section class="section decision">
  <h2 class="section-title"><span class="section-icon">⚖</span>${request.kind === 'investigation_authorization' ? 'Collecte complémentaire' : 'Décision requise'}</h2>
  <div class="decision-copy"><span class="shield">♢</span><div><p>${escapeHtml(request.question)}</p><small>${escapeHtml(request.context)}</small></div></div>
  ${request.deferred_until && new Date(request.deferred_until).getTime() > Date.now() ? `<p class="hint">Reportée : Tsunade vous la représentera vers ${formatDate(request.deferred_until)}.</p>` : ''}
  <div class="actions request-actions">${request.choices.map(choice => `<button class="${choice === 'AUTHORIZE' ? 'blue' : choice === 'REFUSE' ? 'danger' : ''}" data-action="respond" data-request-id="${escapeHtml(request.request_id)}" data-choice="${escapeHtml(choice)}">${{ AUTHORIZE: 'Autoriser', REFUSE: 'Refuser', LATER: 'Plus tard', CONFIRM: 'Confirmer' }[choice] ?? escapeHtml(choice)}</button>`).join('')}</div>
</section>`;

// Phase 7 home: state, essential services, logs by equipment, prevention.
const ageLabel = value => {
  const minutes = Math.round((Date.now() - new Date(value).getTime()) / 60000);
  if (!Number.isFinite(minutes) || minutes < 0) return '';
  if (minutes < 2) return 'à l’instant';
  if (minutes < 60) return `il y a ${minutes} min`;
  if (minutes < 48 * 60) return `il y a ${Math.round(minutes / 60)} h`;
  return `il y a ${Math.round(minutes / 1440)} j`;
};

const STATE_LABEL = { healthy: 'Konoha : stable', degraded: 'Konoha : dégradé', critical: 'Konoha : critique' };

const stateSentence = summary => {
  const parts = [];
  if (summary.pending_requests) parts.push(countLabel(summary.pending_requests, 'décision en attente', 'décisions en attente'));
  if (summary.active_count) parts.push(countLabel(summary.active_count, 'sujet suivi', 'sujets suivis'));
  if (parts.length) return parts.join(' · ');
  return summary.konoha_state === 'healthy' ? 'Aucun problème en cours' : 'Tsunade ne fournit pas d’état pour le moment';
};

const stateCard = summary => {
  const tone = STATE_LABEL[summary.konoha_state] ? summary.konoha_state : 'unknown';
  const icon = tone === 'unknown' ? '<span class="state-unknown">?</span>' : `<img src="./health-${tone}.png" alt="" width="64" height="64">`;
  return `<section class="state-card ${tone}" role="status">${icon}<div><h2>${STATE_LABEL[tone] ?? 'Konoha : inconnu'}</h2><p>${escapeHtml(stateSentence(summary))}</p>${summary.pending_requests ? '<button class="link-button" data-action="decisions">Voir les décisions →</button>' : ''}</div></section>`;
};

const MARK = { healthy: ['good', '✓'], degraded: ['wa', '!'], critical: ['bad', '✕'], unknown: ['unk', '?'], ok: ['good', '✓'], decision: ['wa', '!'], attention: ['wa', '!'], analyzing: ['inf', 'i'], watch: ['inf', 'i'] };
const LOG_TAG = { ok: ['to', 'OK'], decision: ['tw', 'Attente décision'], attention: ['tw', 'À examiner'], analyzing: ['ti', 'Analyse en cours'], watch: ['ti', 'Surveillé'], unknown: ['tw', 'Non vérifié'] };
const mark = status => { const [tone, glyph] = MARK[status] ?? MARK.unknown; return `<span class="ic ${tone}">${glyph}</span>`; };

const servicesCard = services => {
  if (!services?.items?.length) return '';
  return `<section class="section"><div class="block-title"><h2>Services essentiels</h2>${services.checked_at ? `<small>${ageLabel(services.checked_at)}</small>` : ''}</div>
    <div class="tiles">${services.items.map(item => `<div class="tile">${mark(item.status)}<div><strong>${escapeHtml(item.label)}</strong>${item.detail ? `<small>${escapeHtml(item.detail)}</small>` : ''}</div></div>`).join('')}</div></section>`;
};

// How the latest daily log check ended; an older Agent sends only `checked_at`.
const logCheckLine = logs => {
  const at = value => formatDate(value).replace(/,?\s+/, ' à ');
  const lastOk = logs.checked_at ? `dernier réussi le ${at(logs.checked_at)}` : 'aucun contrôle réussi connu';
  const check = logs.last_check;
  if (!check) return {text: logs.checked_at ? `Dernier contrôle : ${at(logs.checked_at)}` : 'Aucun contrôle terminé pour le moment', alert: false};
  if (check.state === 'succeeded') return {text: `Dernier contrôle réussi : ${at(check.at)}`, alert: false};
  if (check.state === 'failed') return {text: `Dernier contrôle en échec : ${at(check.at)} · ${lastOk}`, alert: true};
  if (check.state === 'running') return {text: `Contrôle en cours depuis ${at(check.at)} · ${lastOk}`, alert: false};
  if (check.state === 'waiting') return {text: `Contrôle en attente de démarrage · ${lastOk}`, alert: false};
  return {text: 'Aucun contrôle effectué pour le moment', alert: false};
};

const logsCard = logs => {
  if (!logs?.equipments?.length) return '';
  const line = logCheckLine(logs);
  return `<section class="section"><div class="block-title"><h2>Journaux par équipement</h2></div><p class="block-sub${line.alert ? ' urgent' : ''}">${escapeHtml(line.text)}</p>
    ${logs.equipments.map(item => {
      const [tagTone, tagText] = LOG_TAG[item.status] ?? LOG_TAG.attention;
      const body = `${mark(item.status)}<span class="tx"><strong>${escapeHtml(item.label)}</strong><small>${escapeHtml(item.detail)}</small></span><span class="tag ${tagTone}">${tagText}</span>${item.incident_id ? '<span class="chev">›</span>' : ''}`;
      return item.incident_id
        ? `<button class="log-row" data-action="incident" data-incident-id="${escapeHtml(item.incident_id)}">${body}</button>`
        : `<div class="log-row">${body}</div>`;
    }).join('')}</section>`;
};

// Phase 4: only the essential; the rules and their evidence stay in Vision.
const preventiveCard = preventive => {
  if (!preventive) return '';
  const watch = preventive.watch ?? [];
  return `<section class="section preventive"><div class="block-title"><h2>Prévention</h2></div>
    ${watch.map(item => `<div class="log-row"><span class="ic inf">◷</span><span class="tx"><strong>À surveiller</strong><small class="${item.urgent ? 'urgent' : ''}">${escapeHtml(item.title)}</small></span></div>`).join('')}
    <div class="log-row">${mark(watch.some(item => item.urgent) ? 'attention' : 'ok')}<span class="tx"><strong>${escapeHtml(preventive.conclusion)}</strong>${watch.length ? '' : '<small>Aucune dérive détectée</small>'}</span></div>
    <p class="hint">Le détail des tendances est disponible dans Vision.</p>
  </section>`;
};

// INFRA-01 system updates: the Agent's verdict and the two requests it accepts.
const SYSTEM_MARK = { up_to_date: 'ok', updates_available: 'watch', security_updates: 'attention', reboot_required: 'attention', stale_lists: 'unknown' };
const HELPER_LABEL = { refresh: 'Actualisation des listes', upgrade: 'Installation des mises à jour', reboot: 'Redémarrage d’INFRA-01' };

const systemRunning = system => ['refresh', 'upgrade', 'reboot'].some(action => system?.helper?.[action]?.state === 'running');

const helperLines = helper => ['refresh', 'upgrade', 'reboot'].map(action => {
  const run = helper?.[action];
  const at = value => formatDate(value).replace(/,?\s+/, ' à ');
  if (run?.state === 'running') return `<p class="block-sub">${HELPER_LABEL[action]} en cours depuis ${at(run.started_at)}…</p>`;
  if (run?.state === 'succeeded') return `<p class="block-sub">${HELPER_LABEL[action]} : réussie le ${at(run.finished_at)}</p>`;
  if (run?.state === 'failed') return `<p class="block-sub urgent">${HELPER_LABEL[action]} : en échec le ${at(run.finished_at)}</p>`;
  return '';
}).join('');

const systemActions = (system, confirming) => {
  if (system.helper?.installed !== true) return '<p class="hint">Les assistants de mise à jour ne sont pas installés sur INFRA-01 : la mise à jour ne peut pas être lancée d’ici.</p>';
  if (systemRunning(system)) return '<p class="hint">Une opération est en cours : l’état se met à jour tout seul.</p>';
  const count = countLabel(system.pending_count ?? 0, 'mise à jour', 'mises à jour');
  if (confirming === 'reboot') return '<p><strong>Redémarrer INFRA-01 maintenant ?</strong></p><p class="hint">Le redémarrage est immédiat : l’Agent et les services d’INFRA-01 sont interrompus quelques minutes, Shizune ne pourra pas lire l’état pendant ce temps.</p><div class="actions"><button class="blue" data-action="system-reboot">Redémarrer</button><button data-action="system-cancel">Annuler</button></div>';
  if (confirming) return `<p><strong>Installer ${count} sur INFRA-01 ?</strong></p><p class="hint">Les paquets déjà installés sont mis à jour. La mise à jour ne redémarre pas INFRA-01.</p><div class="actions"><button class="blue" data-action="system-apply">Confirmer</button><button data-action="system-cancel">Annuler</button></div>`;
  const canApply = (system.pending_count ?? 0) > 0 && !system.lists_stale;
  const canReboot = system.reboot_required === true && system.helper.reboot_installed === true;
  return `<div class="actions"><button data-action="system-refresh">Vérifier maintenant</button>${canApply ? '<button class="blue" data-action="system-confirm">Mettre à jour</button>' : ''}${canReboot ? '<button class="blue" data-action="system-reboot-confirm">Redémarrer INFRA-01</button>' : ''}</div>${system.lists_stale ? '<p class="hint">Les listes sont périmées : vérifier d’abord, la mise à jour sera proposée ensuite.</p>' : ''}`;
};

const systemCard = (system, {error = null, confirming = false} = {}) => {
  const back = '<button class="inline-secondary" data-action="home">← L’essentiel</button>';
  if (!system) return `${back}<section class="section${error ? ' error' : ''}"><h2 class="section-title">Mise à jour d’INFRA-01</h2>${error ? `<p>Lecture impossible : ${escapeHtml(error)}</p><button class="inline-primary" data-action="system">Réessayer</button>` : '<div class="empty">Lecture de l’état des mises à jour… Cela peut prendre jusqu’à 30 secondes.</div>'}</section>`;
  const details = [];
  if (system.pending_count) details.push(`${countLabel(system.pending_count, 'paquet', 'paquets')} en attente, dont ${system.security_count ?? 0} de sécurité`);
  details.push(system.lists_refreshed_at ? `Listes de paquets actualisées ${ageLabel(system.lists_refreshed_at)}` : 'Listes de paquets jamais actualisées');
  if (system.kernel_pending) details.push('Un nouveau noyau sera installé : il demandera un redémarrage');
  if (system.reboot_required) details.push(system.helper?.reboot_installed === true
    ? 'Redémarrage requis : Ohana ne redémarre INFRA-01 que sur votre demande'
    : 'Redémarrage requis : à faire à la main, l’assistant de redémarrage n’est pas installé sur INFRA-01');
  return `${back}<section class="section"><div class="block-title"><h2>Mise à jour d’INFRA-01</h2>${system.read_at ? `<small>${ageLabel(system.read_at)}</small>` : ''}</div>
    <div class="log-row">${mark(SYSTEM_MARK[system.status] ?? 'unknown')}<span class="tx"><strong>${escapeHtml(system.message ?? 'État inconnu')}</strong>${details.map(line => `<small>${escapeHtml(line)}</small>`).join('')}</span></div>
    ${helperLines(system.helper)}${error ? `<p class="block-sub urgent">Dernière lecture impossible : ${escapeHtml(error)}</p>` : ''}
    ${systemActions(system, confirming)}
    <p class="hint">La liste des paquets est dans Vision, page « Mise à jour système ».</p>
  </section>`;
};

const connectionRequired = () => `<section class="section"><h2 class="section-title">Connexion à Konoha</h2><div class="empty">Shizune doit être associée à Tsunade avant d’afficher l’état réel.<br><button class="inline-primary" data-action="pair">Associer cet iPhone</button></div></section>`;

const home = () => {
  if (!state.token) return connectionRequired();
  if (!state.summary) return '<section class="section"><div class="empty">Synchronisation avec Tsunade…</div></section>';
  const summary = state.summary;
  return `
    ${stateCard(summary)}
    ${servicesCard(summary.services)}
    ${logsCard(summary.logs)}
    ${preventiveCard(summary.preventive)}
    ${summary.attention_truncated ? '<p class="hint">Les incidents prioritaires sont présentés ici. Le dossier complet est disponible dans Vision.</p>' : ''}
    <button class="inline-secondary" data-action="incidents">Voir tous les sujets suivis →</button>
    <button class="inline-secondary" data-action="system">Mise à jour d’INFRA-01 →</button>
    <button class="inline-secondary" data-action="refresh">Actualiser</button>`;
};

const incidentCard = (item, prominent = false) => {
  const assessment = item.assessment ?? {};
  const label = assessment.label ?? 'Incident à examiner';
  return `<article class="${prominent ? 'section priority-incident' : 'incident-row'} ${item.severity === 'critical' ? 'critical' : ''}">
    <span class="assessment-label">${escapeHtml(label)}</span>
    <h3>${escapeHtml(assessment.title ?? item.equipment)}</h3>
    <p>${assessment.finding_count != null ? `${assessment.finding_count} anomalies regroupées au dernier contrôle.` : escapeHtml(item.message)}</p>
    <button class="${prominent ? 'inline-primary' : 'inline-secondary'}" data-action="incident" data-incident-id="${escapeHtml(item.incident_id)}">Voir le problème →</button>
  </article>`;
};

const incidentDetail = () => {
  const item = state.summary?.attention?.find(value => value.incident_id === state.incidentId);
  if (!item) return '<section class="section"><p>Cet incident n’est plus dans la synthèse active.</p><button class="inline-secondary" data-action="home">Retour à l’essentiel</button></section>';
  const a = item.assessment ?? {};
  return `<button class="inline-secondary" data-action="home">← L’essentiel</button>
    <section class="section priority-incident ${item.severity === 'critical' ? 'critical' : ''}">
      <span class="assessment-label">${escapeHtml(a.label ?? 'À examiner')}</span><h2>${escapeHtml(a.title ?? item.equipment)}</h2>
      <p>${escapeHtml(item.message)}</p><p class="hint">Incident ouvert le ${formatDate(item.started_at)} · dernier constat ${formatDate(a.observed_at)}</p>
      ${a.conclusion ? `<div class="incident-conclusion"><h3>${a.decision_current ? 'Conclusion Tsunade' : 'Conclusion précédente'}</h3><p>${escapeHtml(a.conclusion)}</p>${a.reason ? `<p>${escapeHtml(a.reason)}</p>` : ''}<p class="hint">${formatDate(a.decided_at)}${a.confidence != null ? ` · confiance ${Math.round(a.confidence * 100)} %` : ''}</p></div>` : '<p class="incident-conclusion">La cause et l’impact restent à préciser par le diagnostic.</p>'}
      ${a.state === 'stale' ? '<p class="hint">De nouveaux éléments sont disponibles depuis cette conclusion.</p>' : ''}
      ${a.recommended_action ? `<p class="incident-conclusion"><strong>Prochaine étape</strong><br>${escapeHtml(a.recommended_action)}</p>` : ''}
      ${a.next_action === 'diagnose' ? `<button class="inline-primary" data-action="diagnose" data-incident-id="${escapeHtml(item.incident_id)}">${a.state === 'needs_diagnosis' ? 'Demander un diagnostic' : 'Actualiser l’analyse'}</button>` : ''}
      ${a.next_action === 'decisions' ? '<button class="inline-primary" data-action="decisions">Examiner la demande de collecte</button>' : ''}
      ${a.followup?.detail ? `<p class="hint" role="status">${escapeHtml(a.followup.detail)}</p>` : ''}
      <a class="vision-link" href="/ui/?incident=${encodeURIComponent(item.incident_id)}#incidents">Ouvrir le dossier dans Vision →</a>
    </section>`;
};

const profile = () => {
  if (state.pairing) return `<section class="section pairing"><h2 class="section-title">Association en attente</h2><p>Dans Vision, ouvrez <strong>Configuration → Compagnons</strong>, comparez le code et l’empreinte TLS, puis approuvez cet iPhone.</p><div class="pairing-code">${escapeHtml(state.pairing.verification_code)}</div><dl><dt>Empreinte TLS</dt><dd>${escapeHtml(state.pairing.tls_ca_sha256)}</dd><dt>Expiration</dt><dd>${formatDate(state.pairing.expires_at)}</dd></dl><button class="inline-primary" data-action="poll">J’ai approuvé l’association</button></section>`;
  if (!state.token) return connectionRequired();
  return `<section class="section"><h2 class="section-title">Profil</h2><div class="profile-state"><span class="status-dot"></span><div><strong>Session Shizune associée</strong><p>Identité : ${escapeHtml(state.deviceId)}</p></div></div><button class="inline-secondary" data-action="forget">Oublier la session sur cet iPhone</button><p class="hint">La révocation complète reste disponible dans Vision.</p></section>`;
};

const render = () => {
  const app = document.querySelector('#app');
  // Known data stays readable when a refresh fails: only a banner says how old it is.
  const readable = state.token && state.summary;
  if (state.error || (state.syncError && !readable)) {
    app.innerHTML = `<section class="section error"><h2 class="section-title">Connexion indisponible</h2><p>${escapeHtml(state.error ?? state.syncError)}</p><p class="hint">${state.lastSyncAt ? `Dernière synchronisation réussie : ${formatDate(state.lastSyncAt)}.` : 'Aucune synchronisation réussie depuis l’ouverture de Shizune.'}</p><button class="inline-primary" data-action="refresh">Réessayer</button></section>${state.view === 'profile' ? profile() : ''}`;
    return;
  }
  if (state.loading) {
    app.innerHTML = '<section class="section"><div class="empty">Connexion à Tsunade…</div></section>';
    return;
  }
  if (state.view === 'home') app.innerHTML = home();
  else if (state.view === 'incident') app.innerHTML = state.token ? incidentDetail() : connectionRequired();
  else if (state.view === 'incidents') app.innerHTML = state.token ? `<button class="inline-secondary" data-action="home">← L’essentiel</button><section class="section"><h2 class="section-title">Les sujets suivis</h2>${(state.summary?.attention ?? []).map(item => incidentCard(item)).join('')}</section>` : connectionRequired();
  else if (state.view === 'system') app.innerHTML = state.token ? systemCard(state.system, {error: state.systemError, confirming: state.systemConfirm}) : connectionRequired();
  else if (state.view === 'activity') app.innerHTML = state.token ? `<section class="section"><h2 class="section-title">Activité récente</h2><div class="activity-list">${activityRows(state.activity)}</div></section>` : connectionRequired();
  else if (state.view === 'decisions') app.innerHTML = state.token ? `${state.requests.length ? state.requests.map(requestCard).join('') : '<section class="section decision"><h2 class="section-title">Aucune autorisation en attente</h2><p>Aucune action ne demande actuellement votre accord. Les incidents suivis restent accessibles dans l’essentiel.</p><button class="inline-secondary" data-action="home">Voir les incidents</button></section>'}${recentDecisions()}` : connectionRequired();
  else app.innerHTML = profile();
  if (state.syncError) app.insertAdjacentHTML('afterbegin', `<section class="sync-warning" role="status"><p><strong>Connexion indisponible : données du ${formatDate(state.lastSyncAt)}.</strong><br>${escapeHtml(state.syncError)}</p><button class="inline-secondary" data-action="refresh">Réessayer</button></section>`);
  if (state.notice) app.insertAdjacentHTML('afterbegin', `<p class="diagnosis-notice" role="status">${escapeHtml(state.notice)}</p>`);
  document.querySelectorAll('.nav-item').forEach(item => {
    const selected = item.dataset.view === (['incident', 'incidents', 'system'].includes(state.view) ? 'home' : state.view);
    item.classList.toggle('active', selected);
    item.setAttribute('aria-current', selected ? 'page' : 'false');
  });
};

const loadDashboard = async () => {
  if (!state.token) return;
  // The follow-up is a convenience: an older gateway without it must not break the essentials.
  const [summary, requests, activity, recent] = await Promise.all([
    apiRequest('/summary'), apiRequest('/requests'), apiRequest('/activity'),
    apiRequest('/requests/recent').catch(() => ({ requests: [] })),
  ]);
  state.summary = summary;
  state.requests = Array.isArray(requests.requests) ? requests.requests : [];
  state.activity = Array.isArray(activity.activity) ? activity.activity : [];
  state.recent = Array.isArray(recent.requests) ? recent.requests : [];
  state.lastSyncAt = new Date().toISOString();
};

const refresh = async ({quiet = false} = {}) => {
  state.loading = !quiet && !state.summary;
  state.error = null;
  if (!quiet) render();
  try {
    await loadDashboard();
    state.syncError = null;
  } catch (error) {
    state.syncError = error.message;
  } finally {
    state.loading = false;
    render();
  }
};

// Read apart from the dashboard: the Agent simulates apt, which is slow.
const loadSystem = async () => {
  const wasRunning = systemRunning(state.system);
  try {
    state.system = await apiRequest('/system/updates');
    state.systemError = null;
    // The operation is over: its announcement is no longer true.
    if (wasRunning && !systemRunning(state.system)) { state.notice = null; state.systemFollowUntil = 0; }
  } catch (error) {
    state.systemError = error.message;
  }
  if (state.view === 'system') render();
};

const requestSystem = async (button, action) => {
  state.busy = true;
  button.disabled = true;
  state.systemConfirm = false;
  try {
    const result = await apiRequest(`/system/updates/${action}`, {method: 'POST', body: {}});
    state.notice = result.busy ? 'Une opération est déjà en cours sur INFRA-01.'
      : action === 'apply' ? 'Mise à jour demandée. L’avancement s’affiche ici.'
        : action === 'reboot' ? 'Redémarrage demandé. INFRA-01 sera indisponible quelques minutes.'
          : 'Vérification demandée. L’état sera relu dans un instant.';
  } catch (error) {
    state.notice = `Demande refusée : ${error.message}`;
  } finally {
    state.busy = false;
  }
  // Follow the request for a minute even before the helper reports running.
  state.systemFollowUntil = Date.now() + (action === 'reboot' ? 300000 : 60000);
  render();
};

const startPairing = async () => {
  state.error = null;
  try {
    const version = await fetch('./version.json', { cache: 'no-store' }).then(response => response.json());
    state.pairing = await apiRequest('/pairings', {
      method: 'POST', authenticated: false,
      body: { protocol_version: 1, device_id: state.deviceId, device_name: 'iPhone Shizune', platform: 'ios', app_version: version.version },
    });
    state.view = 'profile';
  } catch (error) {
    state.error = error.message;
  }
  render();
};

const pollPairing = async () => {
  if (!state.pairing) return;
  try {
    const result = await apiRequest(`/pairings/${encodeURIComponent(state.pairing.pairing_id)}/poll`, {
      method: 'POST', authenticated: false,
      body: { protocol_version: 1, polling_secret: state.pairing.polling_secret },
    });
    if (!result.companion_token) {
      state.error = result.status === 'REJECTED' ? 'L’association a été refusée dans Vision.' : 'L’association n’est pas encore approuvée.';
      render();
      return;
    }
    await saveToken(result.companion_token);
    state.token = result.companion_token;
    state.pairing = null;
    state.view = 'home';
    await refresh();
  } catch (error) {
    state.error = error.message;
    render();
  }
};

const respond = async button => {
  state.busy = true;
  button.disabled = true;
  try {
    await apiRequest(`/requests/${encodeURIComponent(button.dataset.requestId)}/response`, {
      method: 'POST', body: { choice: button.dataset.choice },
    });
    state.notice = CHOICE_SENT[button.dataset.choice] ?? 'Réponse envoyée à Tsunade.';
    await refresh();
  } catch (error) {
    state.notice = `Réponse non confirmée : ${error.message}`;
    render();
  } finally {
    state.busy = false;
  }
};

document.querySelector('#app').addEventListener('click', async event => {
  const button = event.target.closest('[data-action]');
  if (!button) return;
  if (button.dataset.action === 'pair') await startPairing();
  else if (button.dataset.action === 'poll') await pollPairing();
  else if (button.dataset.action === 'respond') await respond(button);
  else if (button.dataset.action === 'refresh') await refresh();
  else if (button.dataset.action === 'incident') {
    state.incidentId = button.dataset.incidentId;
    state.view = 'incident'; state.notice = null; render();
  }
  else if (['home', 'decisions', 'incidents'].includes(button.dataset.action)) {
    state.view = button.dataset.action; state.notice = null; render();
  }
  else if (button.dataset.action === 'system') {
    state.view = 'system'; state.notice = null; state.systemConfirm = false; state.systemError = null;
    render();
    await loadSystem();
  }
  else if (['system-confirm', 'system-reboot-confirm', 'system-cancel'].includes(button.dataset.action)) {
    state.systemConfirm = button.dataset.action === 'system-confirm' ? 'apply'
      : button.dataset.action === 'system-reboot-confirm' ? 'reboot' : false;
    state.notice = null; render();
  }
  else if (button.dataset.action === 'system-refresh') await requestSystem(button, 'refresh');
  else if (button.dataset.action === 'system-apply') await requestSystem(button, 'apply');
  else if (button.dataset.action === 'system-reboot') await requestSystem(button, 'reboot');
  else if (button.dataset.action === 'diagnose') {
    state.busy = true;
    button.disabled = true;
    try {
      const result = await apiRequest(`/incidents/${encodeURIComponent(button.dataset.incidentId)}/diagnose`, {method: 'POST', body: {}});
      state.notice = result.status === 'AI_QUEUED' ? 'Diagnostic demandé à Katsuyu.' : result.status === 'DETERMINISTIC' ? 'Tsunade a actualisé sa conclusion.' : 'Le diagnostic manque encore d’éléments pour aboutir.';
      await refresh();
    } catch (error) {
      state.notice = `Diagnostic non confirmé : ${error.message}`;
      render();
    } finally {
      state.busy = false;
    }
  }
  else if (button.dataset.action === 'forget') {
    await vaultDelete('companion-token');
    state.token = null;
    state.summary = null;
    state.system = null;
    state.requests = [];
    state.recent = [];
    state.activity = [];
    render();
  }
});

document.querySelectorAll('.nav-item').forEach(button => button.addEventListener('click', () => {
  document.querySelectorAll('.nav-item').forEach(item => item.classList.toggle('active', item === button));
  state.view = button.dataset.view;
  state.error = null;
  if (!state.token) state.syncError = null;
  state.notice = null;
  render();
}));

const initialize = async () => {
  state.deviceId = deviceId();
  state.token = await loadToken();
  await refresh();
};

void initialize();
setInterval(() => {
  if (state.token && !document.hidden && !state.loading && !state.busy && state.view !== 'profile') void refresh({quiet: true});
}, 30000);
// While a helper runs, and for a minute (five after a restart) after a request, follow it more closely.
setInterval(() => {
  if (state.token && state.view === 'system' && !document.hidden && !state.busy && !state.systemConfirm
    && (systemRunning(state.system) || Date.now() < state.systemFollowUntil)) void loadSystem();
}, 5000);
if (window.isSecureContext && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js'));
}
