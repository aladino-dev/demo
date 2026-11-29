'use client';
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { captureTable } from './table';

const Ctx = createContext(null);
const KEY = 'onyx-cart';

// Mêmes limites que l'API (onyx-order-api/src/orders.js) : le client est prévenu dès l'ajout, pas au paiement
export const MAX_PER_LINE = 20;
export const MAX_ARTICLES = 60;
export const MAX_LINES = 50;
const LIMIT_MSG = `Panier limité à ${MAX_ARTICLES} articles en ligne. Pour une commande de groupe, appelez le restaurant.`;

/** Panier relu depuis le téléphone : on ne garde que des lignes bien formées (stockage abîmé ou modifié à la main). */
function sanitize(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  let count = 0;
  for (const x of raw) {
    if (!x || typeof x !== 'object' || !Number.isInteger(Number(x.product_id))) continue;
    const quantity = Math.min(Math.max(parseInt(x.quantity, 10) || 1, 1), MAX_PER_LINE, MAX_ARTICLES - count);
    if (quantity < 1 || out.length >= MAX_LINES) break;
    out.push({
      ...x,
      product_id: Number(x.product_id),
      quantity,
      unit_cents: Math.max(Number(x.unit_cents) || 0, 0),
      options: Array.isArray(x.options) ? x.options.map(Number).filter(Number.isInteger).slice(0, 40) : [],
      labels: Array.isArray(x.labels) ? x.labels.map(String).slice(0, 40) : [],
      name: String(x.name || '').slice(0, 120),
      note: x.note ? String(x.note).slice(0, 200) : undefined,
      key: x.key ?? Date.now() + Math.random(),
    });
    count += quantity;
  }
  return out;
}

export function CartProvider({ children }) {
  const [items, setItems] = useState([]);
  const [ready, setReady] = useState(false);
  const [notice, setNotice] = useState('');
  const timer = useRef(null);
  useEffect(() => {
    captureTable();
    try { setItems(sanitize(JSON.parse(localStorage.getItem(KEY) || '[]'))); } catch {}
    setReady(true);
  }, []);
  useEffect(() => {
    if (!ready) return;
    try { localStorage.setItem(KEY, JSON.stringify(items)); } catch {}
  }, [items, ready]);

  const warn = (msg) => {
    setNotice(msg);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setNotice(''), 5000);
  };
  const count = items.reduce((a, x) => a + x.quantity, 0);
  const room = Math.max(MAX_ARTICLES - count, 0); // articles encore possibles

  /** Ajoute une ligne ; renvoie false (et affiche un message) si une limite est atteinte. */
  const add = (line) => {
    const qty = Math.min(Math.max(parseInt(line.quantity, 10) || 1, 1), MAX_PER_LINE);
    if (qty > room) { warn(room ? `Encore ${room} article${room > 1 ? 's' : ''} possible${room > 1 ? 's' : ''} : ${LIMIT_MSG}` : LIMIT_MSG); return false; }
    const options = line.options || [];
    const match = items.find((item) => item.product_id === line.product_id
      && !item.note && !line.note
      && item.unit_cents === line.unit_cents
      && item.quantity + qty <= MAX_PER_LINE
      && [...(item.options || [])].sort((a, b) => a - b).join() === [...options].sort((a, b) => a - b).join()); // mêmes options, mêmes doses
    if (!match && items.length >= MAX_LINES) { warn(LIMIT_MSG); return false; }
    const key = Date.now() + Math.random();
    setItems((xs) => (match
      ? xs.map((item) => (item.key === match.key ? { ...item, quantity: item.quantity + qty } : item))
      : [...xs, { ...line, quantity: qty, key }]));
    return true;
  };
  const setQty = (key, q) => {
    const cur = items.find((x) => x.key === key);
    if (cur && q > cur.quantity) {
      if (q > MAX_PER_LINE) { warn(`${MAX_PER_LINE} maximum par article.`); return; }
      if (q - cur.quantity > room) { warn(LIMIT_MSG); return; }
    }
    setItems((xs) => xs.flatMap((x) => (x.key !== key ? [x] : q > 0 ? [{ ...x, quantity: q }] : [])));
  };
  /** Modification d'une ligne (fiche produit rouverte depuis le panier) : même contrôle de quantité. */
  const replaceLine = (key, line) => {
    const cur = items.find((x) => x.key === key);
    const qty = Math.min(Math.max(parseInt(line.quantity, 10) || 1, 1), MAX_PER_LINE);
    if (cur && qty - cur.quantity > room) { warn(LIMIT_MSG); return false; }
    setItems((xs) => xs.map((x) => (x.key === key ? { ...line, quantity: qty, key } : x)));
    return true;
  };
  const clear = () => setItems([]);
  const total = items.reduce((a, x) => a + x.unit_cents * x.quantity, 0);
  return (
    <Ctx.Provider value={{ items, add, setQty, replaceLine, clear, count, total, ready, room }}>
      {children}
      {notice && <div className="cart-notice" role="alert" onClick={() => setNotice('')}>{notice}</div>}
    </Ctx.Provider>
  );
}

export const useCart = () => useContext(Ctx);
