'use client';
import { use, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { apiGet, eur } from '../../../lib/api';
import Icon from '../../../lib/Icon';
import { forgetOrder, isFinished, rememberOrder } from '../../../lib/order-tracking';

const STEPS = {
  pickup: [['new', 'Commande reçue'], ['preparing', 'En préparation'], ['ready', 'Prête à retirer'], ['done', 'Terminée']],
  delivery: [['new', 'Commande reçue'], ['preparing', 'En préparation'], ['ready', 'Prête'], ['delivering', 'En livraison'], ['done', 'Livrée']],
  dine_in: [['new', 'Commande reçue'], ['preparing', 'En préparation'], ['ready', 'Prête'], ['done', 'Terminée']],
};

// Icône et libellé court de chaque étape (barre de progression)
const ICON = { new: 'receipt', preparing: 'chef', ready: 'bag', delivering: 'scooter', done: 'check' };
const SHORT = { new: 'Reçue', preparing: 'En cuisine', ready: 'Prête', delivering: 'En route', done: 'Terminée' };
const HEAD = { new: 'Commande reçue !', preparing: 'On s’en occupe…', ready: 'C’est prêt !', delivering: 'En route vers vous', done: 'Bon appétit !', cancelled: 'Commande annulée' };

// Message affiché (et notifié) à chaque changement de statut
function message(status, mode) {
  if (status === 'new') return 'Commande reçue : le restaurant va la préparer.';
  if (status === 'preparing') return 'Votre commande est en préparation.';
  if (status === 'ready') return mode === 'delivery' ? 'Votre commande est prête : le livreur va partir.' : mode === 'dine_in' ? 'Votre commande est prête : on vous l\'apporte à table !' : 'Votre commande est prête : vous pouvez venir la retirer !';
  if (status === 'delivering') return 'Votre commande est en route !';
  if (status === 'done') return mode === 'delivery' ? 'Votre commande a été livrée. Bon appétit !' : 'Commande terminée. Merci et bon appétit !';
  if (status === 'cancelled') return 'Votre commande a été annulée. Contactez le restaurant.';
  return '';
}

export default function Suivi({ params }) {
  const { token } = use(params);
  const [o, setO] = useState(null);
  const [err, setErr] = useState('');
  const [flash, setFlash] = useState('');
  const [resto, setResto] = useState(null); // nom et téléphone du restaurant, toujours affichés
  const [perm, setPerm] = useState('unsupported');
  const prev = useRef(null);
  const baseTitle = useRef('');

  useEffect(() => {
    baseTitle.current = document.title;
    if (typeof Notification !== 'undefined') setPerm(Notification.permission);
    let stop = false;
    let checking = false;
    const load = async () => {
      if (checking) return;
      checking = true;
      try {
        const order = await apiGet(`/orders/${encodeURIComponent(token)}`);
        if (stop) return;
        if (isFinished(order.status)) forgetOrder(token);
        else rememberOrder(token, order.number);
        setO(order);
        setErr('');
      } catch (error) {
        if (stop) return;
        if (error.status === 404) { forgetOrder(token); setO(null); }
        setErr(error.message);
      } finally {
        checking = false;
      }
    };
    apiGet('').then((r) => !stop && setResto(r)).catch(() => {});
    load();
    const t = setInterval(load, 8000);
    const onVisible = () => { if (document.visibilityState === 'visible') load(); }; // retour sur la page : mise à jour tout de suite
    document.addEventListener('visibilitychange', onVisible);
    return () => { stop = true; clearInterval(t); document.removeEventListener('visibilitychange', onVisible); };
  }, [token]);

  // alerte au changement de statut : bandeau, titre de l'onglet, vibration et notification du navigateur
  useEffect(() => {
    if (!o) return;
    if (prev.current && prev.current !== o.status) {
      const msg = message(o.status, o.mode);
      setFlash(msg);
      document.title = `${resto?.name ? resto.name + ' · ' : ''}N°${o.number} : ${msg}`;
      try { navigator.vibrate?.([250, 120, 250]); } catch { /* non supporté */ }
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted' && document.visibilityState !== 'visible') {
        try { new Notification(`${resto?.name ? resto.name + ' · ' : ''}Commande n°${o.number}`, { body: msg, tag: `order-${o.number}` }); } catch { /* ignoré */ }
      }
    }
    prev.current = o.status;
  }, [o]);

  // le titre normal revient quand le client regarde la page
  useEffect(() => {
    const back = () => { if (document.visibilityState === 'visible' && baseTitle.current) document.title = baseTitle.current; };
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, []);

  const enableNotifs = async () => { try { setPerm(await Notification.requestPermission()); } catch { /* ignoré */ } };

  if (!o) return (
    <main className="wrap tracking">
      <Link className="back-link" href="/">← Retour à la carte</Link>
      <section className="trk-placeholder" role={err ? 'alert' : 'status'} aria-busy={!err}>
        <h1>Suivi de commande</h1>
        <p>{err || 'Chargement de votre commande…'}</p>
      </section>
    </main>
  );
  const steps = STEPS[o.mode] || STEPS.pickup;
  const idx = steps.findIndex(([s]) => s === o.status);
  const now = message(o.status, o.mode);
  const finished = isFinished(o.status);
  const modeLabel = { delivery: 'Livraison', dine_in: 'Sur place', pickup: 'Retrait au restaurant' }[o.mode] || 'Retrait au restaurant';
  const location = o.mode === 'delivery' ? [o.address, [o.postcode, o.city].filter(Boolean).join(' ')].filter(Boolean).join(', ')
    : o.mode === 'dine_in' ? (o.table_label ? `Table ${o.table_label}` : '')
    : [resto?.address, resto?.city].filter(Boolean).join(', ');

  return (
    <main className="wrap tracking">
      <header className="trk-page-head">
        <Link className="back-link" href="/">← Retour à la carte</Link>
        {resto?.name && <span>{resto.name}</span>}
      </header>
      {flash && (
        <div className="flash" role="status" aria-live="polite" onClick={() => setFlash('')}>
          <span><Icon name="bell" size={18} /> {flash}</span><button type="button" aria-label="Fermer" onClick={() => setFlash('')}>×</button>
        </div>
      )}
      <div className="trk-layout">
        <div className="trk-flow">
          <section className={`trk-hero st-${o.status}`} aria-live="polite">
            <div className="trk-hero-meta">
              <span>{modeLabel}</span>
              <span className="trk-chip">N° {o.number}</span>
            </div>
            <div className="trk-orb" key={o.status} aria-hidden="true">
              {o.status !== 'cancelled' && (
                <svg className="trk-ring" viewBox="0 0 120 120">
                  <circle cx="60" cy="60" r="54" className="trk-ring-bg" />
                  <circle cx="60" cy="60" r="54" className="trk-ring-fg" style={{ strokeDashoffset: 339.3 * (1 - (Math.max(idx, 0) + 1) / steps.length) }} />
                </svg>
              )}
              <span className="trk-orb-ic"><Icon name={o.status === 'cancelled' ? 'ban' : ICON[o.status] || 'receipt'} size={46} stroke={1.5} /></span>
            </div>
            <h1 className="trk-title">{HEAD[o.status] || now}</h1>
            <p className="trk-sub">{now}</p>
          </section>
          {o.status !== 'cancelled' && (
            <section className="trk-section" aria-labelledby="trk-progress-title">
              <div className="trk-section-head">
                <h2 id="trk-progress-title">Suivi</h2>
                {!finished && <span className="trk-live">Mise à jour automatique</span>}
              </div>
              <ol className="trk-bar" style={{ '--n': steps.length, '--p': Math.max(idx, 0) }}>
                <li className="trk-line" aria-hidden="true"><i /></li>
                {steps.map(([s, label], i) => (
                  <li key={s} className={`trk-step ${i < idx ? 'done' : i === idx ? 'cur' : ''}`} aria-current={i === idx ? 'step' : undefined}>
                    <span className="trk-ic" aria-hidden="true"><Icon name={i < idx ? 'check' : ICON[s]} size={20} stroke={2} /></span>
                    <small>{s === 'done' && o.mode === 'delivery' ? label : SHORT[s] || label}</small>
                  </li>
                ))}
              </ol>
            </section>
          )}
          <section className="trk-section trk-service" aria-label="Informations pratiques">
            <div className="trk-service-location">
              <span className="trk-service-icon"><Icon name={o.mode === 'delivery' ? 'pin' : o.mode === 'dine_in' ? 'plate' : 'store'} size={20} /></span>
              <div><strong>{modeLabel}</strong>{location && <p>{location}</p>}</div>
            </div>
            {resto?.phone && <a className="trk-tel" href={`tel:${resto.phone.replace(/[^\d+]/g, '')}`}><Icon name="phone" size={16} /> Appeler</a>}
          </section>
          {(o.status === 'done' && resto?.settings?.google_review_url || !finished && (o.tracking_url || ['default', 'granted'].includes(perm))) && <section className="trk-section trk-actions" aria-label="Actions">
            {o.status === 'done' && resto?.settings?.google_review_url && (
              <div className="trk-review">
                <p><b>Un petit mot nous aide beaucoup</b><br />Votre avis aide {resto.name} à se faire connaître.</p>
                <a className="btn center" href={resto.settings.google_review_url} target="_blank" rel="noopener noreferrer"><Icon name="star" size={18} /> Laisser un avis Google</a>
              </div>
            )}
            {o.tracking_url && !finished && (
              <a className="btn center" href={o.tracking_url} target="_blank" rel="noopener noreferrer">Suivre le coursier</a>
            )}
            {perm === 'default' && !finished && (
              <button type="button" className="trk-tel" onClick={enableNotifs}><Icon name="bell" size={18} /> Activer les notifications</button>
            )}
            {perm === 'granted' && !['done', 'cancelled'].includes(o.status) && (
              <p className="note">Notifications activées : gardez cette page ouverte, nous vous prévenons.</p>
            )}
          </section>}
        </div>
        <section className="trk-section trk-receipt" aria-labelledby="trk-receipt-title">
          <div className="trk-section-head"><h2 id="trk-receipt-title">Votre commande</h2><Icon name="receipt" size={24} /></div>
          {o.items.map((i) => (
            <div key={i.id} className="trk-receipt-item">
              <span className="trk-qty">{i.quantity}×</span>
              <div>
                <strong>{i.name}</strong>
                {i.options.length > 0 && <p>{i.options.map((x) => x.label).join(', ')}</p>}
              </div>
              <div>{eur(i.unit_price_cents * i.quantity)}</div>
            </div>
          ))}
          <div className="trk-totals">
            <div className="tot"><span>Sous-total</span><span>{eur(o.subtotal_cents)}</span></div>
            {o.discount_cents > 0 && <div className="tot"><span>Remise ({o.promo_code})</span><span>−{eur(o.discount_cents)}</span></div>}
            {o.fee_cents > 0 && <div className="tot"><span>Livraison</span><span>{eur(o.fee_cents)}</span></div>}
            <div className="tot big"><span>{finished ? 'Total' : o.mode === 'delivery' ? 'Total à régler' : 'Total à régler sur place'}</span><span>{eur(o.total_cents)}</span></div>
          </div>
        </section>
      </div>
    </main>
  );
}
