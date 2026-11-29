'use client';
import { useEffect, useRef } from 'react';

// Vérification anti-robot Cloudflare Turnstile. Active seulement si NEXT_PUBLIC_TURNSTILE_SITE_KEY est renseigné.
// « interaction-only » : invisible pour la plupart des clients ; une case n'apparaît qu'en cas de doute.
export const TURNSTILE_SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY || '';
const SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

let loading;
function loadScript() {
  if (typeof window === 'undefined') return Promise.reject(new Error('serveur'));
  if (window.turnstile) return Promise.resolve(window.turnstile);
  loading = loading || new Promise((resolve, reject) => {
    const s = Object.assign(document.createElement('script'), { src: SCRIPT, async: true, defer: true });
    s.onload = () => resolve(window.turnstile);
    s.onerror = () => { loading = null; reject(new Error('Turnstile indisponible')); };
    document.head.appendChild(s);
  });
  return loading;
}

/**
 * onToken(jeton | '') est appelé à chaque nouveau jeton (ou quand il expire).
 * Changer resetKey redemande un jeton (un jeton ne sert qu'une fois : après une commande refusée, il en faut un nouveau).
 */
export default function Turnstile({ onToken, resetKey }) {
  const box = useRef(null);
  const widget = useRef(null);
  const cb = useRef(onToken);
  cb.current = onToken;

  useEffect(() => {
    if (!TURNSTILE_SITE_KEY) return undefined;
    let gone = false;
    loadScript().then((ts) => {
      if (gone || !box.current || widget.current != null) return;
      widget.current = ts.render(box.current, {
        sitekey: TURNSTILE_SITE_KEY,
        action: 'commande',
        appearance: 'interaction-only',
        language: 'fr',
        'refresh-expired': 'auto',
        callback: (t) => cb.current(t),
        'expired-callback': () => cb.current(''),
        'error-callback': () => { cb.current(''); return false; },
      });
    }).catch(() => cb.current('')); // Cloudflare injoignable : l'API accepte quand même (voir onyx-order-api/src/captcha.js)
    return () => {
      gone = true;
      if (widget.current != null) { try { window.turnstile?.remove(widget.current); } catch {} widget.current = null; }
    };
  }, []);

  useEffect(() => {
    if (!resetKey || widget.current == null) return;
    cb.current('');
    try { window.turnstile?.reset(widget.current); } catch {}
  }, [resetKey]);

  if (!TURNSTILE_SITE_KEY) return null;
  return <div ref={box} className="turnstile-box" />;
}
