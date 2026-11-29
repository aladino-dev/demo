/**
 * Limiteur de requêtes en mémoire (par adresse IP) : empêche un robot de saturer l'API
 * en envoyant des commandes, des connexions ou des devis en rafale.
 * Une installation = un restaurant = un processus : la mémoire locale suffit.
 */
import { recordEvent } from './events.js';

export function rateLimit({ name, max, windowMs, key = (req) => req.ip, message = 'Trop de requêtes. Merci de réessayer dans quelques minutes.' }) {
  const hits = new Map(); // clé -> { n, reset }
  setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits) if (v.reset <= now) hits.delete(k);
  }, Math.min(windowMs, 60_000)).unref();
  return (req, res, next) => {
    const k = `${name}:${key(req)}`;
    const now = Date.now();
    let h = hits.get(k);
    if (!h || h.reset <= now) { h = { n: 0, reset: now + windowMs }; hits.set(k, h); }
    h.n += 1;
    if (h.n > max) {
      res.set('Retry-After', String(Math.ceil((h.reset - now) / 1000)));
      if (h.n === max + 1) { console.warn(`[anti-robot] ${name} : limite atteinte pour ${key(req)}`); recordEvent('rate_limit', name, req.ip); }
      return res.status(429).json({ error: message });
    }
    next();
  };
}
