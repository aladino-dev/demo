import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { q, ROOT } from './db.js';
import { eventsSnapshot } from './events.js';
import { metricsSnapshot } from './metrics.js';

/**
 * Supervision Onyx : écran réservé à l'éditeur (Alaeddine), jamais aux restaurateurs.
 * Adresse : <site du restaurant>/api/ops/ — clé : OPS_KEY dans le .env de l'installation (32 caractères minimum).
 * Sans OPS_KEY, toutes les adresses /api/ops répondent 404 : l'écran n'existe pas.
 */
const DIR = path.join(ROOT, 'ops');
const FILES = { '/': ['index.html', 'text/html; charset=utf-8'], '/app.js': ['app.js', 'text/javascript; charset=utf-8'], '/app.css': ['app.css', 'text/css; charset=utf-8'] };

function keyOk(header) {
  const key = process.env.OPS_KEY || '';
  const given = String(header || '').startsWith('Ops ') ? String(header).slice(4) : '';
  const a = crypto.createHash('sha256').update(key).digest();
  const b = crypto.createHash('sha256').update(given).digest();
  return key.length >= 32 && crypto.timingSafeEqual(a, b);
}

// IP raccourcie (« 92.184.x.x ») : assez pour repérer un inconnu sans afficher l'adresse complète
const shortIp = (ip) => {
  const v4 = String(ip || '').replace(/^::ffff:/, '');
  if (/^\d+\.\d+\.\d+\.\d+$/.test(v4)) return v4.split('.').slice(0, 2).join('.') + '.x.x';
  return v4 ? v4.split(':').slice(0, 3).join(':') + ':…' : '';
};

// Partie technique : un chiffre de plus (« 92.184.10.x ») pour distinguer deux adresses voisines lors d'une attaque
const midIp = (ip) => {
  const v4 = String(ip || '').replace(/^::ffff:/, '');
  if (/^\d+\.\d+\.\d+\.\d+$/.test(v4)) return v4.split('.').slice(0, 3).join('.') + '.x';
  return shortIp(ip);
};

export function opsRouter({ rateLimit, wrap, snapshot }) {
  const r = express.Router();
  r.use((req, res, next) => {
    if ((process.env.OPS_KEY || '').length < 32) return res.status(404).json({ error: 'Introuvable.' });
    res.set({ 'X-Robots-Tag': 'noindex, nofollow', 'Cache-Control': 'no-store' });
    next();
  });
  // fichiers de la page (aucune donnée dedans : les chiffres ne viennent qu'avec la clé)
  r.get(['/', '/app.js', '/app.css'], (req, res) => {
    if (req.originalUrl.replace(/\?.*$/, '') === '/api/ops') return res.redirect(301, '/api/ops/');
    const [file, type] = FILES[req.path];
    res.set({ 'Content-Type': type, 'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'" });
    res.send(fs.readFileSync(path.join(DIR, file)));
  });
  // données : clé obligatoire ; 20 essais par minute et par IP (une mauvaise clé ne se devine pas à la chaîne)
  r.get('/data', rateLimit({ name: 'ops', max: 20, windowMs: 60_000 }), wrap(async (req, res) => {
    if (!keyOk(req.get('authorization'))) return res.status(401).json({ error: 'Clé incorrecte.' });
    // « aujourd'hui » = depuis minuit heure de Paris
    const today = "date_trunc('day', now() AT TIME ZONE 'Europe/Paris') AT TIME ZONE 'Europe/Paris'";
    const [{ rows: restos }, { rows: logins }, { rows: recent }, { rows: mails }, { rows: [db] }] = await Promise.all([
      q(`SELECT r.name, r.slug,
            count(o.*) FILTER (WHERE o.created_at >= ${today})::int AS orders_today,
            coalesce(sum(o.total_cents) FILTER (WHERE o.created_at >= ${today} AND o.status <> 'cancelled'), 0)::int AS revenue_today,
            count(o.*) FILTER (WHERE o.created_at >= ${today} AND o.status = 'cancelled')::int AS cancelled_today,
            count(o.*) FILTER (WHERE o.status = 'new')::int AS waiting,
            count(o.*) FILTER (WHERE o.status IN ('preparing','ready','delivering'))::int AS in_progress,
            count(o.*) FILTER (WHERE o.status = 'new' AND o.created_at < now() - interval '10 minutes')::int AS waiting_late,
            max(o.created_at) AS last_order_at,
            (SELECT count(*)::int FROM blocked_clients b WHERE b.restaurant_id = r.id AND (b.expires_at IS NULL OR b.expires_at > now())) AS blocked
          FROM restaurants r LEFT JOIN orders o ON o.restaurant_id = r.id GROUP BY r.id ORDER BY r.id`),
      q(`SELECT l.email, l.success, l.ip, l.device, l.created_at, r.slug FROM login_log l JOIN restaurants r ON r.id = l.restaurant_id
          ORDER BY l.created_at DESC LIMIT 60`),
      q(`SELECT o.number, o.status, o.mode, o.total_cents, o.created_at, r.slug FROM orders o JOIN restaurants r ON r.id = o.restaurant_id
          ORDER BY o.created_at DESC LIMIT 15`),
      q('SELECT status, count(*)::int n FROM email_queue GROUP BY status'),
      q('SELECT pg_database_size(current_database())::bigint AS size'),
    ]);
    // commandes du jour heure par heure (heure de Paris), tous restaurants confondus
    const { rows: hours } = await q(
      `SELECT extract(hour FROM created_at AT TIME ZONE 'Europe/Paris')::int AS h, count(*)::int AS n,
              coalesce(sum(total_cents) FILTER (WHERE status <> 'cancelled'), 0)::int AS ca
         FROM orders WHERE created_at >= ${today} GROUP BY 1`);
    const byHour = Array.from({ length: 24 }, (_, h) => ({ h, n: 0, ca: 0 }));
    for (const r of hours) byHour[r.h] = r;
    const mem = process.memoryUsage();
    res.json({
      at: new Date().toISOString(),
      restaurants: restos,
      ...snapshot(),
      logins: logins.map((l) => ({ ...l, ip: shortIp(l.ip) })),
      recentOrders: recent,
      byHour,
      emails: Object.fromEntries(mails.map((m) => [m.status, m.n])),
      smtp: Boolean(process.env.SMTP_HOST),
      system: {
        uptime_s: Math.round(process.uptime()),
        memory_mb: Math.round(mem.rss / 1048576),
        db_mb: Math.round(Number(db.size) / 1048576),
        node: process.version,
        captcha: Boolean(process.env.TURNSTILE_SECRET_KEY),
        ignore_hours: String(process.env.IGNORE_HOURS || '').toLowerCase() === 'true',
      },
      events: (({ recent: ev, ...rest }) => ({ ...rest, recent: ev.map((e) => ({ ...e, ip: midIp(e.ip) })) }))(eventsSnapshot()),
      api: (({ topIps, errors, ...rest }) => ({ ...rest, topIps: topIps.map((x) => ({ ...x, ip: midIp(x.ip) })), errors: errors.map((e) => ({ ...e, ip: midIp(e.ip) })) }))(metricsSnapshot()),
    });
  }));
  return r;
}
