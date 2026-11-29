/**
 * Journal des événements de sécurité et des erreurs, en mémoire (écran de supervision Onyx).
 * Les 200 derniers événements + des compteurs depuis le démarrage de l'API. Rien n'est écrit sur disque.
 */
const MAX = 200;
const list = [];
const counters = {};
export const startedAt = new Date();

export const LABELS = {
  rate_limit: 'Limite de requêtes atteinte',
  honeypot: 'Piège anti-robot rempli',
  captcha: 'Vérification anti-robot échouée',
  blocked_order: 'Commande d’un client bloqué',
  pending_limit: 'Trop de commandes en attente (même téléphone)',
  login_failed: 'Connexion refusée',
  bad_request: 'Requête mal formée',
  webhook_refused: 'Webhook Uber refusé (signature)',
  spam_marked: 'Fausse commande signalée en cuisine',
  burst_ip: 'Appels en masse (une adresse)',
  burst_total: 'Pic de trafic sur l’API',
  server_error: 'Erreur serveur',
};

/** Enregistre un événement : type (clé de LABELS), détail court, IP (raccourcie à l'affichage). */
export function recordEvent(type, detail = '', ip = '') {
  counters[type] = (counters[type] || 0) + 1;
  list.unshift({ type, label: LABELS[type] || type, detail: String(detail).slice(0, 200), ip: String(ip || ''), at: new Date().toISOString() });
  if (list.length > MAX) list.length = MAX;
}

export function eventsSnapshot() {
  return { since: startedAt.toISOString(), counters: { ...counters }, recent: list.slice(0, 80) };
}
