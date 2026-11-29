import path from 'node:path';
import crypto from 'node:crypto';
import dotenv from 'dotenv';
import express from 'express';
import cors from 'cors';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { connect, q, ROOT } from './db.js';
import { getRestaurant, loadMenu, openingStatus } from './menu.js';
import { catalogRouter } from './catalog.js';
import { importRouter } from './menuImport.js';
import { startMailer } from './mailer.js';
import { usesUber, getQuote, validSignature } from './uberDirect.js';
import { rateLimit } from './rateLimit.js';
import { audit } from './audit.js';
import { verifyCaptcha } from './captcha.js';
import { ping, screenOpened, snapshot, device } from './presence.js';
import { opsRouter } from './ops.js';
import { recordEvent } from './events.js';
import { metricsMiddleware } from './metrics.js';
import { bus, createOrder, markSpam,getOrder, listOrders, setStatus, OrderError, findZone } from './orders.js';

dotenv.config({ path: path.join(ROOT, '.env') });
const PHOTOS_DIR = process.env.PHOTOS_DIR || path.join(ROOT, 'photos');
const SECRET =process.env.JWT_SECRET || 'change-moi-en-local';
if (process.env.NODE_ENV === 'production' && SECRET === 'change-moi-en-local') {
  console.error('JWT_SECRET doit être défini en production.');
  process.exit(1);
}

await connect();
const app = express();
app.set('trust proxy', 1);
app.use(metricsMiddleware); // mesures techniques (appels, temps de réponse, erreurs, appels en masse) : écran de supervision
app.use(express.json({ limit: '200kb', verify: (req, res, buf) => { if (req.originalUrl.startsWith('/api/uber/')) req.rawBody = buf; } }));
const origins = (process.env.CORS_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
app.use(cors({ origin: origins.length ? origins : true }));
app.disable('x-powered-by');

// ---------- En-têtes de sécurité (en plus de ceux de Caddy en production) ----------
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',            // le navigateur ne « devine » jamais le type d'un fichier
    'X-Frame-Options': 'DENY',                      // l'API ne s'affiche dans aucune page
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Opener-Policy': 'same-origin',
    // l'API ne sert que des données et des photos : aucun script, aucun cadre
    'Content-Security-Policy': "default-src 'none'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  });
  if (req.secure) res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  // données privées (commandes, clients) : jamais gardées en cache par le navigateur ou un proxy
  if (req.path.startsWith('/api/admin') || req.path.startsWith('/api/auth')) res.set('Cache-Control', 'no-store');
  next();
});

// ---------- Anti-robot : nombre de requêtes limité par adresse IP ----------
const MIN = 60_000;
app.use('/api', rateLimit({ name: 'api', max: Number(process.env.RL_API_PER_MIN || 300), windowMs: MIN }));
const limitOrders = rateLimit({ name: 'commande', max: Number(process.env.RL_ORDERS_PER_10MIN || 8), windowMs: 10 * MIN,
  message: 'Trop de commandes en peu de temps. Merci de réessayer plus tard.' });
// tous visiteurs confondus : un robot qui change d'adresse IP ne peut pas noyer la cuisine
const limitOrdersAll = rateLimit({ name: 'commandes-total', key: () => 'tous', max: Number(process.env.RL_ORDERS_TOTAL_PER_10MIN || 80), windowMs: 10 * MIN,
  message: 'Le restaurant reçoit beaucoup de commandes en ce moment. Merci de réessayer dans quelques minutes.' });
const limitZone = rateLimit({ name: 'zone', max: 30, windowMs: MIN });
const limitLogin = rateLimit({ name: 'connexion', max: 10, windowMs: 15 * MIN,
  message: 'Trop de tentatives de connexion. Réessayez dans 15 minutes.' });
const limitLoginEmail = rateLimit({ name: 'connexion-compte', key: (req) => String(req.body?.email || '').toLowerCase().slice(0, 200), max: 10, windowMs: 15 * MIN,
  message: 'Trop de tentatives de connexion. Réessayez dans 15 minutes.' });

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// ---------- Public (site client) ----------
async function restaurant(req, res, next) {
  const r = await getRestaurant(req.params.slug);
  if (!r) return res.status(404).json({ error: 'Restaurant introuvable.' });
  req.r = r;
  next();
}

// Photos des produits (dossier persistant : volume du pod en production)
app.use('/photos', express.static(PHOTOS_DIR, { maxAge: '7d', fallthrough: false }));

app.get('/api/health', (req, res) => res.json({ ok: true }));

app.get('/api/r/:slug', wrap(restaurant), wrap(async (req, res) => {
  const r = req.r;
  const { rows: zones } = await q(
    'SELECT name, postcodes, cities, fee_cents, min_order_cents FROM delivery_zones WHERE restaurant_id = $1 ORDER BY fee_cents, sort', [r.id]);
  res.json({
    name: r.name, slug: r.slug, address: r.address, postcode: r.postcode, city: r.city, phone: r.phone,
    settings: r.settings, status: await openingStatus(r), zones,
  });
}));

app.get('/api/r/:slug/menu', wrap(restaurant), wrap(async (req, res) => {
  res.json((await loadMenu(req.r.id)).categories);
}));

app.get('/api/r/:slug/zone', limitZone, wrap(restaurant), wrap(async (req, res) => {
  if (usesUber(req.r)) {
    // livraison par coursier Uber : le prix vient d'un devis Uber pour cette adresse
    const line = String(req.query.line || '').trim();
    if (line.length < 5 || !/^\d{5}$/.test(String(req.query.postcode || ''))) return res.json({ pending: true });
    const qt = await getQuote(req.r, { line, postcode: req.query.postcode, city: String(req.query.city || '') }).catch((e) => { console.error('Uber Direct :', e.message); return undefined; });
    if (qt === undefined) return res.status(503).json({ error: 'Livraison momentanément indisponible.' });
    return res.json(qt ? { name: 'Livraison par coursier', provider: 'uber', quote_id: qt.quote_id, fee_cents: qt.fee_cents, min_order_cents: 0 } : null);
  }
  const z = await findZone(req.r.id, req.query.postcode, req.query.city);
  res.json(z ? { name: z.name, fee_cents: z.fee_cents, min_order_cents: z.min_order_cents } : null);
}));

app.post('/api/r/:slug/orders', limitOrders, limitOrdersAll, wrap(restaurant), wrap(async (req, res) => {
  if (req.body?.website) { recordEvent('honeypot', req.r.slug, req.ip); return res.status(400).json({ error: 'Commande refusée.' }); } // piège : inutile d'interroger Cloudflare
  if (!(await verifyCaptcha(req.body?.captcha, req.ip))) {
    recordEvent('captcha', req.r.slug, req.ip);
    return res.status(400).json({ error: 'La vérification anti-robot a échoué. Rechargez la page et réessayez.', captcha: true });
  }
  const o = await createOrder(req.r, req.body || {}, req.ip);
  res.status(201).json({ number: o.number, token: o.token, total_cents: o.total_cents });
}));

// Suivi client : seul le lien secret donne accès, et la réponse ne contient QUE ce que la page affiche
// (jamais l'IP, le téléphone, l'e-mail, les erreurs internes ni l'e-mail de l'équipe qui a changé le statut).
const limitTracking = rateLimit({ name: 'suivi', max: 60, windowMs: MIN });
app.get('/api/r/:slug/orders/:token', limitTracking, wrap(restaurant), wrap(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const token = String(req.params.token);
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(token)) return res.status(404).json({ error: 'Commande introuvable.' });
  const { rows: [row] } = await q('SELECT id FROM orders WHERE restaurant_id = $1 AND token = $2', [req.r.id, token]);
  if (!row) return res.status(404).json({ error: 'Commande introuvable.' });
  const o = await getOrder(req.r.id, row.id);
  res.json({
    token: o.token, number: o.number, status: o.status, mode: o.mode, table_label: o.table_label,
    address: o.address, postcode: o.postcode, city: o.city, slot: o.slot, created_at: o.created_at,
    subtotal_cents: o.subtotal_cents, discount_cents: o.discount_cents, fee_cents: o.fee_cents, total_cents: o.total_cents,
    promo_code: o.promo_code, tracking_url: o.tracking_url,
    items: o.items.map((i) => ({ id: i.id, name: i.name, quantity: i.quantity, unit_price_cents: i.unit_price_cents, note: i.note,
      options: i.options.map((x) => ({ group_title: x.group_title, label: x.label, price_cents: x.price_cents })) })),
    events: o.events.map((e) => ({ status: e.status, created_at: e.created_at })),
  });
}));

// Visiteur du site présent (anonyme, toutes les 30 s) : sert au compteur « en ce moment » du back-office
const limitPresence = rateLimit({ name: 'presence', max: 20, windowMs: MIN });
app.post('/api/r/:slug/presence', limitPresence, wrap(restaurant), (req, res) => {
  if (!ping(req.body?.id, req.body?.page, req.get('user-agent'))) return res.status(400).end();
  res.status(204).end();
});

// Mises à jour envoyées par Uber (coursier en route, livré…). Le restaurant est retrouvé par la course.
app.post('/api/uber/webhook', wrap(async (req, res) => {
  const sig = req.get('x-postmates-signature') || req.get('x-uber-signature');
  if (!validSignature(req.rawBody || Buffer.alloc(0), sig)) { recordEvent('webhook_refused', '', req.ip); return res.status(401).end(); }
  const b = req.body || {};
  const deliveryId = b.delivery_id || b.data?.id;
  const st = b.status || b.data?.status;
  if (!deliveryId || !st) return res.status(200).end();
  const { rows: [o] } = await q('SELECT id, restaurant_id FROM orders WHERE uber_delivery_id = $1', [deliveryId]);
  if (!o) return res.status(200).end();
  await q('UPDATE orders SET courier_status = $2, tracking_url = coalesce($3, tracking_url) WHERE id = $1', [o.id, st, b.tracking_url || b.data?.tracking_url || null]);
  if (st === 'pickup_complete') await setStatus(o.restaurant_id, o.id, 'delivering', 'uber');
  else if (st === 'delivered') await setStatus(o.restaurant_id, o.id, 'done', 'uber');
  else bus.emit(`r${o.restaurant_id}`, { type: 'status', order: await getOrder(o.restaurant_id, o.id) });
  res.status(200).end();
}));

// ---------- Connexion cuisine / back-office ----------
app.post('/api/auth/login', limitLogin, limitLoginEmail, wrap(async (req, res) => {
  const { restaurant: slug, email, password } = req.body || {};
  const r = await getRestaurant(slug || process.env.DEFAULT_RESTAURANT || 'fastcamion');
  if (!r) return res.status(401).json({ error: 'Identifiants incorrects.' });
  const { rows: [u] } = await q('SELECT * FROM users WHERE restaurant_id = $1 AND lower(email) = lower($2)', [r.id, email || '']);
  const ok = Boolean(u && (await bcrypt.compare(password || '', u.password_hash)));
  // historique des connexions (réussies et refusées) : visible par le propriétaire dans le back-office
  const tried = String(email || '').trim().toLowerCase().slice(0, 200);
  if (tried) {
    q('INSERT INTO login_log (restaurant_id, email, success, ip, device) VALUES ($1,$2,$3,$4,$5)', [r.id, tried, ok, req.ip, device(req.get('user-agent'))])
      .catch((e) => console.error('[connexions]', e.message));
  }
  if (!ok) { recordEvent('login_failed', tried, req.ip); return res.status(401).json({ error: 'Identifiants incorrects.' }); }
  const token = jwt.sign({ uid: u.id, rid: r.id, role: u.role, email: u.email, tv: u.token_version }, SECRET, { expiresIn: '14d', algorithm: 'HS256' });
  res.json({ token, role: u.role, restaurant: { name: r.name, slug: r.slug } });
}));

// Le compte du jeton doit toujours exister : après une remise à zéro (démo) ou la suppression d'un compte,
// un ancien jeton pointerait vers un restaurant disparu et l'écran resterait vide sans erreur.
// Il doit aussi avoir la même « version » que le compte : un changement de mot de passe déconnecte les anciennes sessions.
const knownUsers = new Map(); // « uid:rid:tv » -> échéance du cache (30 s), uniquement pour les sessions valides
async function userStillExists({ uid, rid, tv }) {
  const key = `${uid}:${rid}:${tv}`;
  if ((knownUsers.get(key) || 0) > Date.now()) return true;
  const { rows: [u] } = await q('SELECT token_version FROM users WHERE id = $1 AND restaurant_id = $2', [uid, rid]);
  if (!u || u.token_version !== (tv ?? 0)) return false; // jeton d'avant le changement de mot de passe
  knownUsers.set(key, Date.now() + 30_000);
  return true;
}

function auth(...roles) {
  return async (req, res, next) => {
    const h = req.headers.authorization || '';
    const t = h.startsWith('Bearer ') ? h.slice(7) : ''; // jamais de jeton dans l'adresse (il finirait dans les journaux)
    try {
      req.user = jwt.verify(String(t || ''), SECRET, { algorithms: ['HS256'] });
    } catch {
      return res.status(401).json({ error: 'Session expirée, reconnectez-vous.' });
    }
    if (roles.length && !roles.includes(req.user.role)) return res.status(403).json({ error: 'Accès refusé.' });
    try {
      if (!(await userStillExists(req.user))) return res.status(401).json({ error: 'Session expirée, reconnectez-vous.' });
    } catch (e) {
      return next(e);
    }
    next();
  };
}

// ---------- Cuisine ----------
app.get('/api/admin/orders', auth(), wrap(async (req, res) => {
  const since = req.query.since || new Date(Date.now() - 24 * 3600e3).toISOString();
  res.json(await listOrders(req.user.rid, { since, status: req.query.status, search: req.query.search }));
}));

app.patch('/api/admin/orders/:id', auth(), wrap(async (req, res) => {
  res.json(await setStatus(req.user.rid, Number(req.params.id), req.body?.status, req.user.email));
}));

// Fausse commande : annulée + téléphone bloqué + IP bloquée 24 h
app.post('/api/admin/orders/:id/spam', auth(), wrap(async (req, res) => {
  const o = await markSpam(req.user.rid, Number(req.params.id), req.user.email);
  recordEvent('spam_marked', `#${o.number} par ${req.user.email}`, req.ip);
  res.json(o);
}));

// Flux temps réel. EventSource ne peut pas envoyer d'en-tête : l'écran demande d'abord un « ticket »
// (connexion normale par en-tête), valable 60 s et une seule fois, puis ouvre le flux avec ?ticket=.
// Le vrai jeton de connexion n'apparaît donc jamais dans une adresse ni dans les journaux du serveur.
const streamTickets = new Map(); // ticket -> { user, exp }
setInterval(() => { const now = Date.now(); for (const [k, v] of streamTickets) if (v.exp < now) streamTickets.delete(k); }, 60_000).unref();
app.post('/api/admin/stream-ticket', auth(), (req, res) => {
  const ticket = crypto.randomBytes(24).toString('base64url');
  streamTickets.set(ticket, { user: req.user, exp: Date.now() + 60_000 });
  res.json({ ticket });
});
function streamAuth(req, res, next) {
  const k = String(req.query.ticket || '');
  const t = streamTickets.get(k);
  streamTickets.delete(k); // usage unique
  if (!t || t.exp < Date.now()) return res.status(401).json({ error: 'Session expirée, reconnectez-vous.' });
  req.user = t.user;
  next();
}
app.get('/api/admin/stream', streamAuth, (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  const send = (ev) => res.write(`data: ${JSON.stringify(ev)}\n\n`);
  const ping = setInterval(() => res.write(': ping\n\n'), 25000);
  bus.on(`r${req.user.rid}`, send);
  const closed = screenOpened(req.user, req.get('user-agent')); // « écrans cuisine en ligne » du back-office
  req.on('close', () => { clearInterval(ping); bus.off(`r${req.user.rid}`, send); closed(); });
});

// ---------- Back-office ----------
const owner = auth('owner', 'manager');

app.get('/api/admin/menu', owner, wrap(async (req, res) => {
  res.json(await loadMenu(req.user.rid, { includeHidden: true }));
}));

// Gestion de la carte : catégories, produits, options, photos (voir catalog.js)
app.use('/api/admin', catalogRouter({ owner, wrap, photosDir: PHOTOS_DIR }));
// Import de la carte par IA (brouillon à valider ; nécessite ANTHROPIC_API_KEY)
app.use('/api/admin', importRouter({ owner, wrap }));

// ---------- Clients bloqués (fausses commandes) ----------
app.get('/api/admin/blocked', owner, wrap(async (req, res) => {
  const { rows } = await q(
    `SELECT b.id, b.kind, b.value, b.author, b.created_at, b.expires_at, o.number AS order_number, o.customer_name
       FROM blocked_clients b LEFT JOIN orders o ON o.id = b.order_id
      WHERE b.restaurant_id = $1 AND (b.expires_at IS NULL OR b.expires_at > now())
      ORDER BY b.created_at DESC LIMIT 500`, [req.user.rid]);
  res.json(rows);
}));
// Débloquer : rien n'est supprimé (on garde qui et quand), le blocage cesse tout de suite
app.post('/api/admin/blocked/:id/unblock', owner, wrap(async (req, res) => {
  const { rows: [b] } = await q(
    `UPDATE blocked_clients SET expires_at = now(), unblocked_at = now(), unblocked_by = $3
      WHERE restaurant_id = $1 AND id = $2 AND (expires_at IS NULL OR expires_at > now()) RETURNING id, kind, value`,
    [req.user.rid, Number(req.params.id), req.user.email]);
  if (!b) return res.status(404).json({ error: 'Ce client n\'est plus bloqué.' });
  await audit(req, 'blocked_client', b.id, 'unblock', { kind: b.kind, value: b.value }, null);
  res.json({ ok: true });
}));

app.get('/api/admin/orders.csv', owner, wrap(async (req, res) => {
  const since = req.query.since || new Date(Date.now() - 31 * 24 * 3600e3).toISOString();
  const orders = await listOrders(req.user.rid, { since, limit: 5000 });
  // « '= … » : un texte saisi par le client ne doit jamais être lu comme une formule par Excel / LibreOffice
  const esc = (v) => {
    let s = String(v ?? '');
    if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return `"${s.replace(/"/g, '""')}"`;
  };
  const eur = (c) => (c / 100).toFixed(2).replace('.', ',');
  const lines = [['Numéro', 'Date', 'Mode', 'Statut', 'Client', 'Téléphone', 'Ville', 'Articles', 'Sous-total', 'Remise', 'Frais', 'Total'].join(';')];
  for (const o of orders) {
    lines.push([o.number, new Date(o.created_at).toLocaleString('fr-FR', { timeZone: 'Europe/Paris' }), o.mode, o.status,
      o.customer_name, o.customer_phone, o.city || '', o.items.map((i) => `${i.quantity}x ${i.name}`).join(' | '),
      eur(o.subtotal_cents), eur(o.discount_cents), eur(o.fee_cents), eur(o.total_cents)].map(esc).join(';'));
  }
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', 'attachment; filename="commandes.csv"');
  res.send('﻿' + lines.join('\n'));
}));

// ---------- Supervision Onyx (réservée à l'éditeur, PAS aux restaurateurs) ----------
// Page /api/ops/ : visiteurs du site en ce moment, écrans cuisine ouverts, connexions récentes.
// Protégée par OPS_KEY (.env, 32 caractères minimum). Sans clé configurée : tout répond 404, la page n'existe pas.
app.use('/api/ops', opsRouter({ rateLimit, wrap, snapshot }));

// ---------- Erreurs ----------
app.use((err, req, res, next) => {
  if (err instanceof OrderError) {
    if (err.status === 403) recordEvent('blocked_order', err.message, req.ip);
    else if (err.status === 429) recordEvent('pending_limit', err.message, req.ip);
    return res.status(err.status).json({ error: err.message });
  }
  // requête mal formée ou trop grosse (robot, script) : refus simple, sans remplir les journaux d'erreurs
  if (err.type === 'entity.parse.failed') { recordEvent('bad_request', req.path, req.ip); return res.status(400).json({ error: 'Requête invalide.' }); }
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Requête trop volumineuse.' });
  console.error(err);
  recordEvent('server_error', `${req.method} ${req.path} : ${err.message}`, req.ip);
  res.status(500).json({ error: 'Erreur serveur.' });
});

const port = Number(process.env.API_PORT || 4000);
app.listen(port, () => {
  console.log(`[api] Onyx Order API prête sur http://localhost:${port}`);
  startMailer();
});
