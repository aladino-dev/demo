/**
 * « Qui est connecté » (en mémoire : une installation = un restaurant = un processus).
 * - Visiteurs du site : anonymes. Le navigateur envoie toutes les 30 s un identifiant tiré au hasard
 *   à l'ouverture de l'onglet (ni cookie, ni stockage, ni nom, ni adresse IP conservée).
 *   Un visiteur disparaît 75 s après son dernier signal.
 * - Écrans cuisine : chaque flux temps réel ouvert (compte, depuis quand, type d'appareil).
 */
const VISITOR_TTL = 75_000;
const MAX_VISITORS = 5000; // protection mémoire contre un robot qui inventerait des identifiants
const PAGES = new Set(['menu', 'cart', 'tracking']);

const visitors = new Map(); // id -> { page, first, last, device, pages }
const screens = new Map();  // n° -> { email, role, since, device }
const ended = [];           // visites terminées (500 dernières) : { at, s } durée en secondes
let nextScreen = 1;

setInterval(() => {
  const limit = Date.now() - VISITOR_TTL;
  for (const [k, v] of visitors) {
    if (v.last < limit) {
      ended.push({ at: v.last, s: Math.round((v.last - v.first) / 1000) });
      if (ended.length > 500) ended.shift();
      visitors.delete(k);
    }
  }
}, 30_000).unref();

// Historique : nombre de visiteurs relevé chaque minute, sur la dernière heure (courbe de l'écran de supervision)
const history = [];
setInterval(() => {
  history.push({ at: new Date().toISOString(), n: snapshot().visitors.total });
  if (history.length > 60) history.shift();
}, 60_000).unref();

/** Signal d'un visiteur ; renvoie false si la requête est invalide. */
export function ping(id, page, ua) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{8,40}$/.test(id) || !PAGES.has(page)) return false;
  const now = Date.now();
  const v = visitors.get(id);
  if (v) {
    if (v.page !== page) v.pages += 1;
    v.page = page; v.last = now;
    return true;
  }
  if (visitors.size >= MAX_VISITORS) return true; // on ignore sans erreur
  visitors.set(id, { page, first: now, last: now, device: device(ua), pages: 1 });
  return true;
}

/** Appareil lisible à partir du navigateur (rien de plus précis n'est gardé). */
export function device(ua = '') {
  const kind = /iPad|Tablet|Android(?!.*Mobile)/i.test(ua) ? 'Tablette' : /Mobi|iPhone|Android/i.test(ua) ? 'Téléphone' : 'Ordinateur';
  const os = /iPhone|iPad|Mac OS/i.test(ua) ? 'Apple' : /Android/i.test(ua) ? 'Android' : /Windows/i.test(ua) ? 'Windows' : '';
  return os ? `${kind} ${os}` : kind;
}

/** Écran cuisine ouvert ; renvoie la fonction à appeler à sa fermeture. */
export function screenOpened(user, ua) {
  const n = nextScreen++;
  screens.set(n, { email: user.email, role: user.role, since: new Date().toISOString(), device: device(ua) });
  return () => screens.delete(n);
}

export function snapshot() {
  const limit = Date.now() - VISITOR_TTL;
  const byPage = { menu: 0, cart: 0, tracking: 0 };
  let total = 0;
  const now = Date.now();
  const live = [];
  for (const v of visitors.values()) {
    if (v.last < limit) continue;
    total += 1; byPage[v.page] += 1;
    live.push({ page: v.page, device: v.device, pages: v.pages, duration_s: Math.round((v.last - v.first) / 1000), idle_s: Math.round((now - v.last) / 1000) });
  }
  live.sort((a, b) => b.duration_s - a.duration_s);
  // durées des visites terminées dans la dernière heure
  const hour = ended.filter((e) => e.at > now - 3600_000).map((e) => e.s).sort((a, b) => a - b);
  const avg = (a) => (a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length) : 0);
  return {
    visitors: { total, ...byPage },
    sessions: {
      live: live.slice(0, 40),
      avg_live_s: avg(live.map((l) => l.duration_s)),
      ended_last_hour: hour.length,
      avg_ended_s: avg(hour),
      median_ended_s: hour.length ? hour[Math.floor(hour.length / 2)] : 0,
      longest_s: Math.max(0, ...live.map((l) => l.duration_s), ...hour),
    },
    screens: [...screens.values()].sort((a, b) => a.since.localeCompare(b.since)),
    visitorsHistory: history.slice(),
  };
}
