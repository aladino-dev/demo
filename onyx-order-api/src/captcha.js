/**
 * Vérification anti-robot Cloudflare Turnstile (invisible pour la plupart des clients).
 * Active seulement si TURNSTILE_SECRET_KEY est renseigné dans .env (sinon : aucune vérification, comme avant).
 * Si Cloudflare ne répond pas, la commande passe quand même (on ne perd pas de vente) ; les autres
 * protections (limites, piège, blocage) restent actives.
 */
const VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

export const captchaEnabled = () => Boolean(process.env.TURNSTILE_SECRET_KEY);

/** Renvoie true si le jeton est valide (ou si la vérification est désactivée / Cloudflare injoignable). */
export async function verifyCaptcha(token, ip) {
  if (!captchaEnabled()) return true;
  if (!token || typeof token !== 'string' || token.length > 2048) return false;
  const body = new URLSearchParams({ secret: process.env.TURNSTILE_SECRET_KEY, response: token });
  if (ip) body.set('remoteip', ip);
  try {
    const res = await fetch(VERIFY_URL, { method: 'POST', body, signal: AbortSignal.timeout(5000) });
    const data = await res.json();
    if (!data.success) console.warn('[anti-robot] Turnstile refusé :', (data['error-codes'] || []).join(', '));
    return Boolean(data.success);
  } catch (e) {
    console.error('[anti-robot] Turnstile injoignable, commande acceptée sans vérification :', e.message);
    return true;
  }
}
