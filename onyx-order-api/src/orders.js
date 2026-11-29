import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { q, tx } from './db.js';
import { loadMenu, openingStatus } from './menu.js';
import { usesUber, checkQuote, dispatch, cancel as cancelCourier } from './uberDirect.js';

export const bus = new EventEmitter();
bus.setMaxListeners(100);

export const STATUSES = ['new', 'preparing', 'ready', 'delivering', 'done', 'cancelled'];

export class OrderError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** Zone de livraison : une zone qui précise la ville passe avant une zone « tout le code postal ». */
export async function findZone(restaurantId, postcode, city) {
  const { rows } = await q('SELECT * FROM delivery_zones WHERE restaurant_id = $1 ORDER BY sort, id', [restaurantId]);
  const pc = String(postcode || '').trim();
  const c = norm(city);
  const matches = rows.filter((z) => z.postcodes.includes(pc));
  return matches.find((z) => z.cities.some((x) => norm(x) === c)) || matches.find((z) => !z.cities.length) || null;
}

/** Nombre maximum d'articles (quantités cumulées) dans une commande en ligne. */
const MAX_ARTICLES = Number(process.env.ORDER_MAX_ARTICLES || 60);

/** Texte saisi par le client : sans caractères de contrôle (sauf retour à la ligne), espaces réduits, longueur bornée. */
export function clean(v, max) {
  return String(v ?? '').replace(/[\u0000-\u0009\u000B-\u001F\u007F​-‏‪-‮⁦-⁩]/g, '')
    .replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, max);
}

/** Téléphone :« +33 6… » / « 0033 6… » ramenés à « 06… » ; numéros étrangers gardés en « +XX… ». */
export function normPhone(v) {
  let p = String(v || '').replace(/[^\d+]/g, '');
  if (p.startsWith('00')) p = '+' + p.slice(2);
  if (/^\+33\d{9}$/.test(p)) p = '0' + p.slice(3);
  return p;
}
/** Numéro plausible : français à 10 chiffres (01 à 09) ou international ; refuse 0000000000, 0612345678, 0101010101… */
export function validPhone(p) {
  if (!/^0[1-9]\d{8}$/.test(p) && !/^\+[1-9]\d{7,14}$/.test(p)) return false;
  const d = p.replace('+', '');
  if (/^(\d)\1+$/.test(d.slice(1)) || /^(\d\d)\1+$/.test(d)) return false; // chiffres répétés
  if (/(0123456789|123456789|12345678|98765432)/.test(d)) return false;     // suites évidentes
  return true;
}

/** « Fausse commande » signalée en cuisine : annulée, téléphone bloqué, adresse IP bloquée 24 h. */
// Blocage et annulation dans UNE transaction : soit tout est fait, soit rien (jamais un client bloqué avec sa commande encore active).
export async function markSpam(restaurantId, id, author) {
  await tx(async (c) => {
    const { rows: [o] } = await c.query('SELECT id, customer_phone, ip FROM orders WHERE restaurant_id = $1 AND id = $2 FOR UPDATE', [restaurantId, id]);
    if (!o) throw new OrderError('Commande introuvable.', 404);
    await blockClient(c, restaurantId, o, author);
    await writeStatus(c, restaurantId, id, 'cancelled', `${author} (fausse commande)`);
  });
  return afterStatus(restaurantId, id, 'cancelled');
}

async function blockClient(c, restaurantId, o, author) {
  const q = (text, params) => c.query(text, params);
  await q(`INSERT INTO blocked_clients (restaurant_id, kind, value, order_id, author) VALUES ($1,'phone',$2,$3,$4)
           ON CONFLICT (restaurant_id, kind, value) DO UPDATE SET expires_at = NULL, created_at = now(), order_id = EXCLUDED.order_id, author = EXCLUDED.author, unblocked_at = NULL, unblocked_by = NULL`, [restaurantId, o.customer_phone, o.id, author]);
  if (o.ip) {
    await q(`INSERT INTO blocked_clients (restaurant_id, kind, value, order_id, author, expires_at) VALUES ($1,'ip',$2,$3,$4, now() + interval '24 hours')
             ON CONFLICT (restaurant_id, kind, value) DO UPDATE SET expires_at = now() + interval '24 hours', created_at = now(), order_id = EXCLUDED.order_id, author = EXCLUDED.author, unblocked_at = NULL, unblocked_by = NULL`, [restaurantId, o.ip, o.id, author]);
  }
}

function checkGroups(product, selectedIds) {
  const chosen = [];
  const allowed = new Map();
  for (const g of product.option_groups) for (const o of g.options) allowed.set(o.id, { g, o });
  for (const id of selectedIds) {
    if (!allowed.has(id)) throw new OrderError(`Option invalide pour « ${product.name} ».`);
  }
  for (const g of product.option_groups) {
    const n = selectedIds.filter((id) => allowed.get(id).g.id === g.id).length;
    const min = Math.max(g.min || 0, g.required ? 1 : 0);
    if (n < min) throw new OrderError(`« ${product.name} » : « ${g.title} » — ${min} choix minimum.`);
    if (g.max != null && n > g.max) throw new OrderError(`« ${product.name} » : « ${g.title} » — ${g.max} choix maximum.`);
    // plusieurs doses d'une même option : limité par « max_per_option » du groupe (1 par défaut)
    const perMax = Math.max(g.max_per_option || 1, 1);
    for (const o of g.options) {
      if (selectedIds.filter((id) => id === o.id).length > perMax) {
        throw new OrderError(`« ${product.name} » : « ${g.title} » — ${perMax} dose${perMax > 1 ? 's' : ''} maximum de « ${o.label} ».`);
      }
    }
  }
  for (const id of selectedIds) chosen.push(allowed.get(id));
  return chosen;
}

/** Calcule et enregistre une commande. Les prix viennent de la base, jamais du navigateur. */
export async function createOrder(r, body, ip) {
  if (body.website) throw new OrderError('Commande refusée.', 400); // champ piège anti-robot
  const status = await openingStatus(r);
  if (!status.open) throw new OrderError('Le restaurant est fermé, les commandes en ligne sont suspendues.', 409);

  const s = r.settings || {};
  const ab = s.anti_bot || { max_orders: 5, window_minutes: 15 };
  const { rows: [{ n }] } = await q(
    `SELECT count(*)::int n FROM orders WHERE restaurant_id = $1 AND ip = $2 AND created_at > now() - make_interval(mins => $3)`,
    [r.id, ip, ab.window_minutes]);
  if (n >= ab.max_orders) throw new OrderError('Trop de commandes en peu de temps. Merci de réessayer plus tard.', 429);

  const mode = body.mode;
  if (!(s.modes || ['pickup']).includes(mode)) throw new OrderError('Mode de commande indisponible.');
  const name = clean(body.customer?.name, 80);
  const phone = normPhone(body.customer?.phone);
  const email = String(body.customer?.email || '').trim().slice(0, 200) || null;
  if (name.length < 2 || name.length > 80) throw new OrderError('Indiquez votre nom.');
  if (!validPhone(phone)) throw new OrderError('Indiquez un numéro de téléphone valide.');

  // client bloqué après une fausse commande (téléphone, ou adresse IP pendant 24 h)
  const { rows: blocked } = await q(
    `SELECT 1 FROM blocked_clients WHERE restaurant_id = $1 AND ((kind = 'phone' AND value = $2) OR (kind = 'ip' AND value = $3))
       AND (expires_at IS NULL OR expires_at > now()) LIMIT 1`, [r.id, phone, ip]);
  if (blocked.length) throw new OrderError('Commande en ligne impossible. Merci d\'appeler le restaurant.', 403);
  // un même téléphone ne peut pas avoir plus de 2 commandes en attente d'acceptation
  const { rows: [{ waiting }] } = await q(
    `SELECT count(*)::int waiting FROM orders WHERE restaurant_id = $1 AND customer_phone = $2 AND status = 'new'`, [r.id, phone]);
  if (waiting >= 2) throw new OrderError('Vous avez déjà des commandes en attente. Merci de patienter qu\'elles soient acceptées.', 429);
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new OrderError('Adresse e-mail invalide.');

  // sur place : numéro de table (lettres, chiffres, tiret ; 12 caractères max)
  const tableLabel = mode === 'dine_in' ? String(body.table || '').trim().slice(0, 12) : null;
  if (mode === 'dine_in' && !/^[\p{L}\p{N}][\p{L}\p{N} -]*$/u.test(tableLabel || '')) throw new OrderError('Indiquez votre numéro de table.');

  // panier mal formé (envoyé par un robot) : refusé proprement au lieu de provoquer une erreur serveur
  const items = Array.isArray(body.items) ? body.items.filter((it) => it && typeof it === 'object') : [];
  if (!items.length || items.length > 50) throw new OrderError('Votre panier est vide.');

  const menu = await loadMenu(r.id);
  // seuls les produits réellement visibles sur le site (produit ET catégorie visibles) peuvent être commandés
  const pById = new Map(menu.categories.flatMap((c) => c.products).map((p) => [p.id, p]));
  const totalQty = items.reduce((a, it) => a + Math.min(Math.max(parseInt(it?.quantity, 10) || 1, 1), 20), 0);
  if (totalQty > MAX_ARTICLES) throw new OrderError(`Commande limitée à ${MAX_ARTICLES} articles en ligne. Pour une commande de groupe, appelez le restaurant.`);
  const lines = items.map((it) => {
    const p = pById.get(Number(it.product_id));
    if (!p) throw new OrderError('Un produit du panier n\'est plus disponible.');
    if (p.sold_out) throw new OrderError(`« ${p.name} » est épuisé aujourd'hui.`);
    const qty = Math.min(Math.max(parseInt(it.quantity, 10) || 1, 1), 20);
    const ids = (Array.isArray(it.options) ? it.options : []).slice(0, 40).map(Number); // une même option peut revenir (plusieurs doses) : contrôlé dans checkGroups
    const chosen = checkGroups(p, ids);
    // une option à prix négatif (« sans frites ») ne peut jamais rendre un article gratuit… ou payé au client
    const unit = Math.max(p.price_cents + chosen.reduce((a, c) => a + c.o.price_cents, 0), 0);
    return { p, qty, unit, chosen, note: clean(it.note, 200) || null };
  });
  const subtotal = lines.reduce((a, l) => a + l.unit * l.qty, 0);

  let zone = null;
  let fee = 0;
  let address = null;
  let uberQuoteId = null;
  if (mode === 'delivery') {
    const rawLine = clean(body.address?.line, 200); // adresse seule : c'est elle qui sert au devis Uber
    const extra = clean(body.address?.extra, 120); // étage, code, interphone
    address = rawLine + (extra ? `, ${extra}` : '');
    if (rawLine.length < 5) throw new OrderError('Indiquez l\'adresse de livraison.');
    if (!/^\d{5}$/.test(String(body.address?.postcode || ''))) throw new OrderError('Code postal invalide.');
    body.address.city = clean(body.address?.city, 80);
    if (body.address.city.length < 2) throw new OrderError('Indiquez la ville.');
    if (usesUber(r)) {
      // livraison par coursier Uber : le prix est celui du devis présenté au client (gardé côté serveur)
      const qt = checkQuote(r, body.quote_id, { line: rawLine, postcode: body.address?.postcode, city: body.address?.city });
      if (!qt) throw new OrderError("Le prix de livraison a expiré ou l'adresse a changé. Vérifiez l'adresse pour obtenir un nouveau prix.", 409);
      fee = qt.fee_cents;
      uberQuoteId = qt.uber_quote_id;
    } else {
      zone = await findZone(r.id, body.address?.postcode, body.address?.city);
      if (!zone) throw new OrderError('Nous ne livrons pas cette adresse. Le retrait au restaurant reste possible.');
      if (subtotal < zone.min_order_cents) throw new OrderError(`Minimum de commande pour ${zone.name} : ${(zone.min_order_cents / 100).toFixed(2).replace('.', ',')} €.`);
      fee = zone.fee_cents;
    }
  }

  let discount = 0;
  let promo = null;
  const promoInput = String(body.promo_code || '').trim().toLowerCase();
  if (promoInput) {
    const code = promoInput;
    const { rows: [pc] } = await q(
      `SELECT * FROM promo_codes WHERE restaurant_id = $1 AND lower(code) = $2 AND active
         AND (valid_from IS NULL OR valid_from <= now()) AND (valid_until IS NULL OR valid_until >= now())`, [r.id, code]);
    if (!pc) throw new OrderError('Code promo inconnu ou expiré.');
    const { rows: [{ prev, used }] } = await q(
      `SELECT count(*)::int prev, count(*) FILTER (WHERE lower(promo_code) = $3)::int used
         FROM orders WHERE restaurant_id = $1 AND customer_phone = $2 AND status <> 'cancelled'`, [r.id, phone, code]);
    if (pc.first_order_only && prev > 0) throw new OrderError('Ce code est réservé à la première commande.');
    if (pc.per_customer_limit && used >= pc.per_customer_limit) throw new OrderError('Ce code a déjà été utilisé.');
    discount = pc.kind === 'percent' ? Math.round(subtotal * pc.value / 100) : pc.value;
    discount = Math.min(Math.max(discount, 0), subtotal); // jamais plus que le panier, jamais négatif
    promo = pc.code;
  }
  const total = Math.max(subtotal - discount + fee, 0);

  const order = await tx(async (c) => {
    await c.query('SELECT pg_advisory_xact_lock($1)', [r.id]);
    // nouveau comptage APRÈS le verrou : deux envois simultanés ne peuvent pas dépasser ensemble la limite
    const { rows: [{ waitingNow }] } = await c.query(
      `SELECT count(*)::int "waitingNow" FROM orders WHERE restaurant_id = $1 AND customer_phone = $2 AND status = 'new'`, [r.id, phone]);
    if (waitingNow >= 2) throw new OrderError('Vous avez déjà des commandes en attente. Merci de patienter qu\'elles soient acceptées.', 429);
    const { rows: [{ next }] } = await c.query('SELECT coalesce(max(number), 0) + 1 AS next FROM orders WHERE restaurant_id = $1', [r.id]);
    const token = crypto.randomBytes(12).toString('base64url');
    const { rows: [o] } = await c.query(
      `INSERT INTO orders (restaurant_id, number, token, mode, customer_name, customer_phone, customer_email,
          address, postcode, city, zone_id, subtotal_cents, discount_cents, fee_cents, total_cents, promo_code, slot, note, ip, uber_quote_id, table_label)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21) RETURNING *`,
      [r.id, next, token, mode, name, phone, email, address, mode === 'delivery' ? body.address.postcode : null,
        mode === 'delivery' ? body.address.city : null, zone?.id ?? null, subtotal, discount, fee, total, promo,
        clean(body.slot, 60) || 'Dès que possible', clean(body.note, 500) || null, ip, uberQuoteId, tableLabel]);
    for (const l of lines) {
      const { rows: [it] } = await c.query(
        `INSERT INTO order_items (restaurant_id, order_id, product_id, name, quantity, unit_price_cents, note)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [r.id, o.id, l.p.id, l.p.name, l.qty, l.unit, l.note]);
      for (const ch of l.chosen) {
        await c.query(
          `INSERT INTO order_item_options (restaurant_id, order_item_id, group_title, label, price_cents) VALUES ($1,$2,$3,$4,$5)`,
          [r.id, it.id, ch.g.title, ch.o.label, ch.o.price_cents]);
      }
    }
    await c.query('INSERT INTO order_events (restaurant_id, order_id, status, author) VALUES ($1,$2,$3,$4)', [r.id, o.id, 'new', 'client']);
    if (email) {
      await c.query(`INSERT INTO email_queue (restaurant_id, order_id, recipient, template) VALUES ($1,$2,$3,'confirmation')`, [r.id, o.id, email]);
    }
    return o;
  });
  const full = await getOrder(r.id, order.id);
  bus.emit(`r${r.id}`, { type: 'order', order: full });
  return full;
}

export async function getOrder(restaurantId, id) {
  const { rows: [o] } = await q('SELECT * FROM orders WHERE restaurant_id = $1 AND id = $2', [restaurantId, id]);
  if (!o) return null;
  const { rows: items } = await q(
    'SELECT id, product_id, name, quantity, unit_price_cents, note FROM order_items WHERE order_id = $1 ORDER BY id', [o.id]);
  const { rows: opts } = await q(
    `SELECT order_item_id, group_title, label, price_cents FROM order_item_options
      WHERE order_item_id = ANY($1::int[]) ORDER BY id`, [items.map((i) => i.id)]);
  const { rows: events } = await q('SELECT status, author, created_at FROM order_events WHERE order_id = $1 ORDER BY id', [o.id]);
  // une ligne par dose en base ; à l'affichage on regroupe : « Mayonnaise ×2 » (prix = total des doses)
  for (const i of items) {
    const agg = [];
    for (const r of opts.filter((x) => x.order_item_id === i.id)) {
      const f = agg.find((a) => a.group_title === r.group_title && a.label === r.label && a.unit === r.price_cents);
      if (f) f.n += 1; else agg.push({ group_title: r.group_title, label: r.label, unit: r.price_cents, n: 1 });
    }
    i.options = agg.map((a) => ({ group_title: a.group_title, label: a.n > 1 ? `${a.label} ×${a.n}` : a.label, price_cents: a.unit * a.n }));
  }
  return { ...o, items, events };
}

export async function listOrders(restaurantId, { since, status, search, limit = 200 } = {}) {
  const where = ['restaurant_id = $1'];
  const params = [restaurantId];
  if (since) { params.push(since); where.push(`created_at >= $${params.length}`); }
  if (status) { params.push(status.split(',')); where.push(`status = ANY($${params.length})`); }
  if (search) {
    params.push(`%${search}%`);
    where.push(`(customer_name ILIKE $${params.length} OR customer_phone ILIKE $${params.length} OR number::text = $${params.length + 1})`);
    params.push(String(search).replace('#', ''));
  }
  params.push(limit);
  const { rows } = await q(`SELECT id FROM orders WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT $${params.length}`, params);
  return Promise.all(rows.map((r) => getOrder(restaurantId, r.id)));
}

/** Écritures d'un changement de statut (statut + historique), dans la transaction fournie. */
async function writeStatus(c, restaurantId, id, status, author) {
  if (!STATUSES.includes(status)) throw new OrderError('Statut inconnu.');
  const { rowCount } = await c.query('UPDATE orders SET status = $3 WHERE restaurant_id = $1 AND id = $2', [restaurantId, id, status]);
  if (!rowCount) throw new OrderError('Commande introuvable.', 404);
  await c.query('INSERT INTO order_events (restaurant_id, order_id, status, author) VALUES ($1,$2,$3,$4)', [restaurantId, id, status, author]);
}

export async function setStatus(restaurantId, id, status, author) {
  await tx((c) => writeStatus(c, restaurantId, id, status, author)); // statut et historique : tout ou rien
  return afterStatus(restaurantId, id, status);
}

/** Suites d'un changement de statut, une fois enregistré : e-mail au client, coursier Uber, écrans en direct. */
async function afterStatus(restaurantId, id, status) {
  const o = await getOrder(restaurantId, id);
  // e-mails au client : commande prête, en route, et livrée (pour une livraison ; un retrait terminé n'en envoie pas)
  if (o.customer_email && (['ready', 'delivering'].includes(status) || (status === 'done' && o.mode === 'delivery'))) {
    await q(`INSERT INTO email_queue (restaurant_id, order_id, recipient, template) VALUES ($1,$2,$3,$4)`,
      [restaurantId, id, o.customer_email, `status_${status}`]);
  }
  // livraison Uber : la course est lancée quand le restaurant accepte la commande, annulée si la commande l'est
  if (o.mode === 'delivery' && (o.uber_quote_id || o.uber_delivery_id)) {
    try {
      const { rows: [rest] } = await q('SELECT * FROM restaurants WHERE id = $1', [restaurantId]);
      if (status === 'preparing' && usesUber(rest) && !o.uber_delivery_id) await dispatch(rest, o);
      if (status === 'cancelled' && o.uber_delivery_id) await cancelCourier(o);
    } catch (e) {
      console.error('Uber Direct :', e.message);
      await q('UPDATE orders SET courier_error = $2 WHERE id = $1', [id, String(e.message).slice(0, 300)]);
    }
    const o2 = await getOrder(restaurantId, id);
    bus.emit(`r${restaurantId}`, { type: 'status', order: o2 });
    return o2;
  }
  bus.emit(`r${restaurantId}`, { type: 'status', order: o });
  return o;
}
