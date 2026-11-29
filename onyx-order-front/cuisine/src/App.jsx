import { useCallback, useEffect, useRef, useState } from 'react';
import Login from '../../shared/Login.jsx';
import { API, api, getSession, saveSession, eur, time, phone, MODE, STATUS } from '../../shared/session.js';
import Icon from '../../shared/Icon.jsx';

const COLS = ['new', 'preparing', 'ready', 'delivering'];
const NEXT = { new: 'preparing', preparing: 'ready', ready: (o) => (o.mode === 'delivery' ? 'delivering' : 'done'), delivering: 'done' };
const NEXT_LABEL = { preparing: 'Préparer', ready: 'Prête', delivering: 'En livraison', done: 'Terminée' };
// Grosse commande : alarme spéciale + bandeau « Attention » (vérifier avec le client avant de lancer)
const BIG_ORDER_CENTS = 9000;
const isBig = (o) => o.total_cents >= BIG_ORDER_CENTS;
const COL_ICON ={ new: '', preparing: '', ready: '', delivering: '' }; // pas d'emoji : écran de travail sobre

// Âge d'une commande : « 3 min » ; devient orange après 10 min, rouge après 20 min (commande encore en cours)
function age(created, now) {
  const m = Math.max(0, Math.floor((now - new Date(created).getTime()) / 60000));
  return { m, label: m < 1 ? 'À l’instant' : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`, tone: m >= 20 ? 'late' : m >= 10 ? 'warn' : 'ok' };
}

// Sonnerie : bip répété tant qu'il reste une commande « Nouvelle » (son activé par un geste, exigé par les navigateurs)
function useRinger() {
  const ctx = useRef(null);
  const [enabled, setEnabled] = useState(false);
  const enable = () => {
    if (enabled) { setEnabled(false); return; } // 2e appui : couper le son
    try {
      ctx.current = ctx.current || new (window.AudioContext || window.webkitAudioContext)();
      ctx.current.resume();
      setEnabled(true);
      beep(ctx.current);
    } catch {}
  };
  const ring = useCallback(() => { if (enabled && ctx.current) beep(ctx.current); }, [enabled]);
  const alarm = useCallback(() => { if (enabled && ctx.current) siren(ctx.current); }, [enabled]);
  return { enabled, enable, ring, alarm };
}
// Alarme « grosse commande » : sirène grave/aiguë, bien différente du bip habituel
function siren(ac) {
  const t = ac.currentTime;
  for (let i = 0; i < 6; i++) {
    const o = ac.createOscillator(); const g = ac.createGain();
    const d = i * 0.35;
    o.type = 'sawtooth'; o.frequency.value = i % 2 ? 520 : 1040;
    g.gain.setValueAtTime(0.0001, t + d); g.gain.exponentialRampToValueAtTime(0.35, t + d + 0.03); g.gain.exponentialRampToValueAtTime(0.0001, t + d + 0.32);
    o.connect(g).connect(ac.destination); o.start(t + d); o.stop(t + d + 0.34);
  }
}
function beep(ac) {
  const t = ac.currentTime;
  [0, 0.25, 0.5].forEach((d, i) => {
    const o = ac.createOscillator(); const g = ac.createGain();
    o.type = 'square'; o.frequency.value = i === 2 ? 1320 : 880;
    g.gain.setValueAtTime(0.0001, t + d); g.gain.exponentialRampToValueAtTime(0.3, t + d + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + d + 0.2);
    o.connect(g).connect(ac.destination); o.start(t + d); o.stop(t + d + 0.22);
  });
}

export default function App() {
  const [session, setSession] = useState(getSession());
  if (!session) return <Login title="Écran cuisine" onLogged={setSession} />;
  return <Board session={session} onLogout={() => { saveSession(null); setSession(null); }} />;
}

function Board({ session, onLogout }) {
  const [light, setLight] = useState(() => {
    try { return localStorage.getItem('onyx-kitchen-theme') === 'light'; } catch { return false; }
  });
  const toggleTheme = () => {
    const next = !light;
    setLight(next);
    try { localStorage.setItem('onyx-kitchen-theme', next ? 'light' : 'dark'); } catch {}
  };
  const [orders, setOrders] = useState([]);
  const [live, setLive] = useState(false);
  const [ticket, setTicket] = useState(null);
  const [tab, setTab] = useState('new'); // téléphone : une colonne à la fois
  const { enabled, enable, ring, alarm } = useRinger();
  // Rythme du rappel (3 bips à chaque fois) : « fast » toutes les 4 s, « calm » toutes les 30 s ; choix mémorisé sur l'appareil
  const [rhythm, setRhythm] = useState(() => { try { return localStorage.getItem('ringRhythm') === 'calm' ? 'calm' : 'fast'; } catch { return 'fast'; } });
  const toggleRhythm = () => setRhythm((r) => { const n = r === 'fast' ? 'calm' : 'fast'; try { localStorage.setItem('ringRhythm', n); } catch {} return n; });
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30000); return () => clearInterval(t); }, []);

  const load = useCallback(() => api('/api/admin/orders?status=new,preparing,ready,delivering').then(setOrders).catch(() => {}), []);

  useEffect(() => {
    load();
    let es;
    let retry;
    let stopped = false;
    const connect = async () => {
      // ticket à usage unique (60 s) : le jeton de connexion ne passe jamais dans l'adresse du flux
      let ticket;
      try { ({ ticket } = await api('/api/admin/stream-ticket', { method: 'POST' })); } catch { if (!stopped) { setLive(false); retry = setTimeout(connect, 3000); } return; }
      if (stopped) return;
      es = new EventSource(`${API}/api/admin/stream?ticket=${encodeURIComponent(ticket)}`);
      es.onopen = () => { setLive(true); load(); };
      es.onmessage = (m) => {
        const ev = JSON.parse(m.data);
        setOrders((xs) => {
          const rest = xs.filter((x) => x.id !== ev.order.id);
          return COLS.includes(ev.order.status) ? [ev.order, ...rest] : rest;
        });
      };
      es.onerror = () => { setLive(false); es.close(); retry = setTimeout(connect, 3000); };
    };
    connect();
    const poll = setInterval(load, 60000); // filet de sécurité
    return () => { stopped = true; es?.close(); clearTimeout(retry); clearInterval(poll); };
  }, [session.token, load]);

  const newIds = orders.filter((o) => o.status === 'new').map((o) => o.id).sort((a, b) => a - b).join(',');
  const hasNew = newIds !== '';
  const bigNewIds = orders.filter((o) => o.status === 'new' && isBig(o)).map((o) => o.id).sort((a, b) => a - b).join(',');
  const seen = useRef(new Set());
  // Chaque nouvelle commande sonne tout de suite (même si une autre attend déjà), puis rappel au rythme choisi.
  // Une grosse commande en attente déclenche la sirène à la place du bip.
  useEffect(() => {
    if (!hasNew) return;
    const big = bigNewIds !== '';
    const alert = () => {
      if (big) { alarm(); navigator.vibrate?.([500, 150, 500, 150, 500]); }
      else { ring(); navigator.vibrate?.([200, 100, 200]); }
    };
    const ids = newIds.split(',').map(Number);
    const fresh = ids.some((i) => !seen.current.has(i));
    seen.current = new Set(ids);
    if (fresh) alert();
    const t = setInterval(alert, rhythm === 'calm' ? 30000 : 4000);
    return () => clearInterval(t);
  }, [newIds, bigNewIds, hasNew, ring, alarm, rhythm]);
  useEffect(() => { if (!hasNew) seen.current = new Set(); }, [hasNew]);

  const move = async (o, status) => {
    try {
      const u = await api(`/api/admin/orders/${o.id}`, { method: 'PATCH', body: { status } });
      setOrders((xs) => (COLS.includes(u.status) ? xs.map((x) => (x.id === u.id ? u : x)) : xs.filter((x) => x.id !== u.id)));
    } catch (e) { alert(e.message); }
  };

  // Menu « ⋯ » de chaque commande : annulation simple ou fausse commande (client bloqué)
  const [menuFor, setMenuFor] = useState(null); // id de la commande dont le menu est ouvert
  useEffect(() => {
    if (menuFor == null) return;
    const close = () => setMenuFor(null);
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    document.addEventListener('click', close);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('click', close); document.removeEventListener('keydown', onKey); };
  }, [menuFor]);

  const cancel = (o) => {
    setMenuFor(null);
    if (!confirm(`Annuler la commande #${o.number} (${o.customer_name}) ?\n\nLe client pourra recommander.`)) return;
    move(o, 'cancelled');
  };

  const spam = async (o) => {
    setMenuFor(null);
    if (!confirm(`Commande #${o.number} : FAUSSE COMMANDE ?\n\nElle sera annulée et ce numéro de téléphone ne pourra plus commander en ligne.`)) return;
    try {
      await api(`/api/admin/orders/${o.id}/spam`, { method: 'POST' });
      setOrders((xs) => xs.filter((x) => x.id !== o.id));
    } catch (e) { alert(e.message); }
  };

  const print = (o) => { setTicket(o); setTimeout(() => window.print(), 50); };

  return (
    <div className="kitchen" data-theme={light ? 'light' : 'dark'}>
      <header className="kitchen-header">
      <div className="top">
        <h1>{session.restaurant.name} <small>Cuisine</small></h1>
        <span className={`live ${live ? 'on' : 'off'}`}><i />{live ? 'En direct' : 'Reconnexion…'}</span>
        <button type="button" className="theme-toggle" onClick={toggleTheme}>
          {light ? 'Mode sombre' : 'Mode clair'}
        </button>
        <button className={enabled ? 'on' : hasNew ? 'warn' : ''} onClick={enable}><Icon name={enabled ? 'bell' : 'bellOff'} size={18} /><span className="lbl"> {enabled ? 'Son activé · couper' : 'Activer le son'}</span></button>
        <button onClick={toggleRhythm} title="Rythme du rappel tant qu'une commande n'est pas prise en charge"><Icon name="clock" size={18} /><span className="lbl"> Rappel {rhythm === 'calm' ? '30 s' : '4 s'}</span></button>
        <button onClick={onLogout} aria-label="Déconnexion"><Icon name="logout" size={18} /><span className="lbl"> Déconnexion</span></button>
      </div>
      <nav className="tabs" aria-label="Commandes par état">
        {COLS.map((c) => {
          const n = orders.filter((o) => o.status === c).length;
          return (
            <button key={c} className={`tab ${c}${tab === c ? ' on' : ''}${c === 'new' && n ? ' alert' : ''}`} onClick={() => setTab(c)} aria-pressed={tab === c}>
              <span className="ic" aria-hidden="true">{COL_ICON[c]}</span><span className="n">{n}</span><span className="t">{STATUS[c]}</span>
            </button>
          );
        })}
      </nav>
      </header>
      <div className="board">
        {COLS.map((c) => {
          const list = orders.filter((o) => o.status === c).sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
          return (
            <div key={c} className={`col${tab === c ? " is-active" : ""}`}>
              <h2><span className="ci" aria-hidden="true">{COL_ICON[c]}</span>{STATUS[c]} <span className="cnt">{list.length}</span></h2>
              {list.length === 0 && <p className="empty">Aucune commande</p>}
              {list.map((o) => {
                const nx = typeof NEXT[c] === 'function' ? NEXT[c](o) : NEXT[c];
                const a = age(o.created_at, now);
                return (
                  <div key={o.id} className={`ord ${c}${isBig(o) ? ' big' : ''}`}>
                    {isBig(o) && <div className="big-warn" role="alert">ATTENTION : grosse commande ({eur(o.total_cents)}) — vérifiez avec le client avant de lancer</div>}
                    <div className="h"><span className="num">#{o.number}</span><span className={`age ${a.tone}`}><Icon name="clock" size={13} /> {a.label}</span><span className="mode">{MODE[o.mode]}{o.table_label ? ` · Table ${o.table_label}` : ''}</span>
                      {/* menu « ••• » en haut à droite : Annuler / Fausse commande (s'ouvre vers le bas, aligné à droite de la carte) */}
                      <span className="more">
                        <button type="button" aria-label={`Autres actions pour la commande ${o.number}`} aria-haspopup="menu" aria-expanded={menuFor === o.id}
                          onClick={(e) => { e.stopPropagation(); setMenuFor(menuFor === o.id ? null : o.id); }}><span aria-hidden="true">•••</span></button>
                        {menuFor === o.id && (
                          <span className="more-menu" role="menu" onClick={(e) => e.stopPropagation()}>
                            <button type="button" role="menuitem" onClick={() => cancel(o)}>Annuler</button>
                            <button type="button" role="menuitem" className="spam" onClick={() => spam(o)}>Fausse commande</button>
                          </span>
                        )}
                      </span>
                    </div>
                    <div className="who"><strong>{o.customer_name}</strong><span>{time(o.created_at)} · <a href={`tel:${o.customer_phone}`}>{phone(o.customer_phone)}</a></span></div>
                    {o.mode === 'delivery' && <div>{o.address}, {o.postcode} {o.city}</div>}
                    <ul>
                      {o.items.map((i) => (
                        <li key={i.id}>
                          <strong>{i.quantity} × {i.name}</strong>
                          {i.options.length > 0 && <div className="o">{i.options.map((x) => x.label).join(', ')}</div>}
                          {i.note && <div className="o"><Icon name="note" size={14} /> {i.note}</div>}
                        </li>
                      ))}
                    </ul>
                    {o.note && <div className="note"><Icon name="note" size={14} /> {o.note}</div>}
                    <div className="tot"><strong>{eur(o.total_cents)}</strong><span>à régler sur place</span></div>
                    <div className="acts">
                      <button onClick={() => print(o)}><Icon name="printer" size={16} /> Ticket</button>
                      <button className="go" onClick={() => move(o, nx)}>{NEXT_LABEL[nx]}</button>
                    </div>
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
      {ticket && <Ticket o={ticket} name={session.restaurant.name} />}
    </div>
  );
}

function Ticket({ o, name }) {
  return (
    <div id="ticket">
      <div className="c">{name}</div>
      <h1>#{o.number}</h1>
      <div className="c">{MODE[o.mode].toUpperCase()}{o.table_label ? ` · TABLE ${o.table_label}` : ''} · {new Date(o.created_at).toLocaleString('fr-FR', { timeZone: 'Europe/Paris' })}</div>
      <hr />
      <div>{o.customer_name} · {phone(o.customer_phone)}</div>
      {o.mode === 'delivery' && <div>{o.address}, {o.postcode} {o.city}</div>}
      <hr />
      {o.items.map((i) => (
        <div key={i.id} style={{ marginBottom: 4 }}>
          <div className="r"><strong>{i.quantity} x {i.name}</strong><span>{eur(i.unit_price_cents * i.quantity)}</span></div>
          {i.options.map((x, k) => <div key={k}>  - {x.label}{x.price_cents ? ` +${eur(x.price_cents)}` : ''}</div>)}
        </div>
      ))}
      {o.note && (<><hr /><div>NOTE : {o.note}</div></>)}
      <hr />
      {o.discount_cents > 0 && <div className="r"><span>Remise {o.promo_code}</span><span>-{eur(o.discount_cents)}</span></div>}
      {o.fee_cents > 0 && <div className="r"><span>Livraison</span><span>{eur(o.fee_cents)}</span></div>}
      <div className="r" style={{ fontSize: 15 }}><strong>TOTAL</strong><strong>{eur(o.total_cents)}</strong></div>
      <div className="c">Paiement sur place</div>
    </div>
  );
}
