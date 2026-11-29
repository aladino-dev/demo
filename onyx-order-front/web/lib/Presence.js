'use client';
import { useEffect, useRef } from 'react';
import { usePathname } from 'next/navigation';
import { API, SLUG } from './api';

// Compteur « visiteurs en ce moment » (écran de supervision Onyx).
// Anonyme : identifiant tiré au hasard à l'ouverture de l'onglet, gardé en mémoire seulement
// (ni cookie, ni stockage, ni nom). Signal toutes les 30 s, seulement quand la page est affichée.
const URL_PRESENCE = process.env.NEXT_PUBLIC_USE_LOCAL_API_PROXY === '1' ? `/commande-api/${SLUG}/presence` : `${API}/api/r/${SLUG}/presence`;
let tabId;
const newId = () => {
  const a = new Uint8Array(12);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(36).padStart(2, '0')).join('').slice(0, 20);
};
const pageOf = (p) => (p.startsWith('/suivi') ? 'tracking' : p.startsWith('/commande') ? 'cart' : 'menu');

export default function Presence() {
  const pathname = usePathname() || '/';
  const page = useRef(pageOf(pathname));
  page.current = pageOf(pathname);

  useEffect(() => {
    tabId = tabId || newId();
    const send = () => {
      if (document.visibilityState !== 'visible') return;
      fetch(URL_PRESENCE, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, keepalive: true,
        body: JSON.stringify({ id: tabId, page: page.current }),
      }).catch(() => {});
    };
    send();
    const t = setInterval(send, 30000);
    const onVisible = () => { if (document.visibilityState === 'visible') send(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', onVisible); };
  }, []);

  // changement de page (carte → panier → suivi) : signal tout de suite
  useEffect(() => {
    if (!tabId || document.visibilityState !== 'visible') return;
    fetch(URL_PRESENCE, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: tabId, page: page.current }) }).catch(() => {});
  }, [pathname]);

  return null;
}
