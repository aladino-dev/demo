/**
 * Mesures techniques de l'API, en mémoire (écran de supervision Onyx) :
 * appels par route (nombre, temps de réponse moyen / p95 / max, codes 2xx-5xx), requêtes par minute
 * sur la dernière heure, adresses IP les plus actives (5 dernières minutes), dernières erreurs,
 * et détection des appels en masse (une IP ou l'ensemble du trafic qui s'emballe).
 * Tout repart de zéro au redémarrage de l'API. Taille mémoire bornée.
 */
import { recordEvent } from './events.js';

const IP_BURST = Number(process.env.OPS_BURST_IP_PER_MIN || 120);     // une IP au-delà : alerte « appels en masse »
const TOTAL_BURST = Number(process.env.OPS_BURST_TOTAL_PER_MIN || 1500); // tout le trafic au-delà : alerte
const MAX_ROUTES = 300;
const SAMPLES = 300; // temps de réponse gardés par route pour le p95

const routes = new Map();   // "GET /api/r/:slug/menu" -> { n, ms, max, s2, s3, s4, s5, samples[] }
const minutes = [];         // [{ t, n, e4, e5, ms }] une case par minute, 60 dernières minutes
const ipMinutes = [];       // [{ t, ips: Map(ip -> n) }] 5 dernières minutes
const errors = [];          // 80 dernières erreurs (codes 400+, hors 401/404 de robots trop bavards ? non : on garde tout)
const bursts = new Map();   // ip -> minute déjà signalée (une alerte par IP et par minute)
let totalBurstMinute = 0;

const minuteNow = () => Math.floor(Date.now() / 60000);

function minuteSlot() {
  const t = minuteNow();
  let m = minutes[minutes.length - 1];
  if (!m || m.t !== t) {
    m = { t, n: 0, e4: 0, e5: 0, ms: 0 };
    minutes.push(m);
    while (minutes.length > 60) minutes.shift();
  }
  let im = ipMinutes[ipMinutes.length - 1];
  if (!im || im.t !== t) {
    im = { t, ips: new Map() };
    ipMinutes.push(im);
    while (ipMinutes.length > 5) ipMinutes.shift();
  }
  return [m, im];
}

/** Nom de route stable : « GET /api/r/:slug/orders/:token » plutôt que l'adresse réelle (pas de jeton client dans les mesures). */
function routeKey(req) {
  if (req.route?.path) {
    const p = Array.isArray(req.route.path) ? req.route.path[0] : req.route.path;
    return `${req.method} ${req.baseUrl || ''}${p}`;
  }
  const path = (req.originalUrl || '').split('?')[0];
  if (path.startsWith('/photos/')) return `${req.method} /photos/*`;
  return `${req.method} ${path.replace(/\/\d+(?=\/|$)/g, '/:id').replace(/\/[A-Za-z0-9_-]{16,}(?=\/|$)/g, '/:token').slice(0, 80)} (sans route)`;
}

/** Middleware : mesure chaque requête quand la réponse est terminée. */
export function metricsMiddleware(req, res, next) {
  if (req.path.startsWith('/api/ops')) return next(); // l'écran de supervision ne se mesure pas lui-même
  const start = process.hrtime.bigint();
  res.on('finish', () => {
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    const key = routeKey(req);
    const st = res.statusCode;
    let r = routes.get(key);
    if (!r) {
      if (routes.size >= MAX_ROUTES) return;
      r = { n: 0, ms: 0, max: 0, s2: 0, s3: 0, s4: 0, s5: 0, samples: [] };
      routes.set(key, r);
    }
    r.n += 1; r.ms += ms; r.max = Math.max(r.max, ms);
    r[`s${Math.min(Math.max(Math.floor(st / 100), 2), 5)}`] += 1;
    r.samples.push(ms);
    if (r.samples.length > SAMPLES) r.samples.shift();

    const [m, im] = minuteSlot();
    m.n += 1; m.ms += ms;
    if (st >= 500) m.e5 += 1; else if (st >= 400) m.e4 += 1;
    const ip = req.ip || '?';
    const c = (im.ips.get(ip) || 0) + 1;
    if (im.ips.size < 5000 || im.ips.has(ip)) im.ips.set(ip, c);

    // appels en masse : une seule alerte par IP et par minute, idem pour le trafic total
    if (c > IP_BURST && bursts.get(ip) !== im.t) {
      bursts.set(ip, im.t);
      if (bursts.size > 1000) bursts.clear();
      recordEvent('burst_ip', `${c} requêtes en moins d'une minute (dernière : ${key})`, ip);
    }
    if (m.n > TOTAL_BURST && totalBurstMinute !== m.t) {
      totalBurstMinute = m.t;
      recordEvent('burst_total', `${m.n} requêtes en moins d'une minute sur l'API`, '');
    }

    if (st >= 400) {
      errors.unshift({ at: new Date().toISOString(), route: key, status: st, ms: Math.round(ms), ip });
      if (errors.length > 80) errors.length = 80;
    }
  });
  next();
}

const p95 = (arr) => { if (!arr.length) return 0; const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(s.length * 0.95))]; };

export function metricsSnapshot() {
  const now = minuteNow();
  // 60 cases pleines (minutes sans trafic = 0), de la plus ancienne à la plus récente
  const byT = new Map(minutes.map((m) => [m.t, m]));
  const timeline = Array.from({ length: 60 }, (_, i) => {
    const t = now - 59 + i;
    const m = byT.get(t);
    return { t: new Date(t * 60000).toISOString(), n: m?.n || 0, e4: m?.e4 || 0, e5: m?.e5 || 0, avg: m?.n ? Math.round(m.ms / m.n) : 0 };
  });
  const lastHour = timeline.reduce((a, m) => ({ n: a.n + m.n, e4: a.e4 + m.e4, e5: a.e5 + m.e5 }), { n: 0, e4: 0, e5: 0 });
  const all = [];
  const top = [...routes.entries()].map(([route, r]) => {
    all.push(...r.samples);
    return { route, n: r.n, avg: Math.round(r.ms / r.n), p95: Math.round(p95(r.samples)), max: Math.round(r.max), s2: r.s2, s3: r.s3, s4: r.s4, s5: r.s5 };
  }).sort((a, b) => b.n - a.n);
  const ipTotals = new Map();
  const ipPeak = new Map(); // plus grand nombre de requêtes en une minute, sur les 5 dernières minutes
  for (const im of ipMinutes) {
    if (im.t <= now - 5) continue;
    for (const [ip, n] of im.ips) { ipTotals.set(ip, (ipTotals.get(ip) || 0) + n); ipPeak.set(ip, Math.max(ipPeak.get(ip) || 0, n)); }
  }
  const cur = ipMinutes[ipMinutes.length - 1];
  const topIps = [...ipTotals.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12)
    .map(([ip, n]) => ({ ip, n5: n, n1: cur?.t === now ? cur.ips.get(ip) || 0 : 0, peak: ipPeak.get(ip) || 0 }));
  return {
    rpm: timeline[59].n,
    lastHour,
    p95: Math.round(p95(all)),
    routes: top.slice(0, 40),
    totalCalls: top.reduce((a, r) => a + r.n, 0),
    timeline,
    topIps,
    errors: errors.slice(0, 50),
    thresholds: { ip: IP_BURST, total: TOTAL_BURST },
  };
}
