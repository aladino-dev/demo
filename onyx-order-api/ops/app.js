// Onyx · centre de supervision.
// Sécurité : tout texte venant du serveur passe par textContent (jamais innerHTML), y compris les e-mails
// saisis par des robots à la connexion : aucune injection de code possible dans cette page.
(() => {
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const NS = 'http://www.w3.org/2000/svg';
  const svg = (tag, attrs = {}, text) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); if (text != null) e.textContent = text; return e; };
  const KEY = 'onyx-ops-key';
  let key = '';
  try { key = sessionStorage.getItem(KEY) || ''; } catch {}
  let timer;

  const TZ = { timeZone: 'Europe/Paris' };
  const eur = (c) => (c / 100).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';
  const hm = (d) => new Date(d).toLocaleTimeString('fr-FR', { ...TZ, hour: '2-digit', minute: '2-digit' });
  const stamp = (d) => {
    const x = new Date(d);
    const sameDay = x.toLocaleDateString('fr-FR', TZ) === new Date().toLocaleDateString('fr-FR', TZ);
    return sameDay ? x.toLocaleTimeString('fr-FR', { ...TZ, hour: '2-digit', minute: '2-digit', second: '2-digit' })
      : x.toLocaleString('fr-FR', { ...TZ, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  };
  const ago = (d) => {
    const min = Math.round((Date.now() - new Date(d)) / 60000);
    return min < 1 ? "à l'instant" : min < 60 ? `il y a ${min} min` : min < 1440 ? `il y a ${Math.floor(min / 60)} h` : `il y a ${Math.floor(min / 1440)} j`;
  };
  const dur = (s) => (s < 3600 ? `${Math.floor(s / 60)} min` : s < 86400 ? `${Math.floor(s / 3600)} h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}` : `${Math.floor(s / 86400)} j ${Math.floor((s % 86400) / 3600)} h`);
  const STATUS = { new: 'Nouvelle', preparing: 'Préparation', ready: 'Prête', delivering: 'Livraison', done: 'Terminée', cancelled: 'Annulée' };
  const MODE = { pickup: 'Retrait', delivery: 'Livraison', dine_in: 'Sur place' };

  // ---------- Horloge ----------
  const tick = () => {
    const now = new Date();
    $('clock').textContent = now.toLocaleTimeString('fr-FR', { ...TZ, hour: '2-digit', minute: '2-digit', second: '2-digit' });
    $('date').textContent = now.toLocaleDateString('fr-FR', { ...TZ, weekday: 'long', day: 'numeric', month: 'long' });
  };
  tick();
  setInterval(tick, 1000);

  // ---------- Réacteur : anneau des visiteurs (carte / panier / suivi) ----------
  const R = 86;
  const C = 2 * Math.PI * R;
  const segs = {};
  (function buildRing() {
    const ring = $('ring');
    ring.append(
      svg('circle', { class: 'orbit', cx: 110, cy: 110, r: 106 }),
      svg('circle', { class: 'orbit rev', cx: 110, cy: 110, r: 70 }),
      svg('circle', { class: 'ticks', cx: 110, cy: 110, r: 100 }),
      svg('circle', { class: 'track', cx: 110, cy: 110, r: R }),
    );
    for (const k of ['menu', 'cart', 'track']) {
      segs[k] = svg('circle', { class: `seg s-${k}`, cx: 110, cy: 110, r: R, transform: 'rotate(-90 110 110)', 'stroke-dasharray': `0 ${C}` });
      ring.append(segs[k]);
    }
  })();
  function drawRing(v) {
    const full = Math.max(10, v.total); // l'anneau est plein à 10 visiteurs (ou plus s'il y en a davantage)
    let offset = 0;
    for (const [k, n] of [['menu', v.menu], ['cart', v.cart], ['track', v.tracking]]) {
      const len = (n / full) * C;
      segs[k].setAttribute('stroke-dasharray', `${Math.max(len - (len > 4 ? 3 : 0), 0)} ${C}`);
      segs[k].setAttribute('stroke-dashoffset', String(-offset));
      offset += len;
    }
  }

  // ---------- Courbe : visiteurs sur la dernière heure ----------
  function drawSpark(hist, current) {
    const s = $('spark');
    const pts = [...hist.map((h) => h.n), current];
    s.replaceChildren();
    if (pts.length < 2 || Math.max(...pts) === 0) {
      s.append(svg('line', { class: 'flat', x1: 0, y1: 46, x2: 300, y2: 46 }),
        svg('text', { class: 'spark-msg', x: 150, y: 28, 'text-anchor': 'middle' }, pts.length < 2 ? 'Collecte en cours (1 point par minute)…' : 'Aucun visiteur sur la dernière heure'));
      return;
    }
    const max = Math.max(...pts, 1);
    const x = (i) => (i / (pts.length - 1)) * 300;
    const y = (n) => 46 - (n / max) * 40;
    const line = pts.map((n, i) => `${x(i).toFixed(1)},${y(n).toFixed(1)}`).join(' ');
    s.append(svg('polygon', { class: 'area', points: `0,50 ${line} 300,50` }), svg('polyline', { class: 'lineS', points: line }));
  }

  // ---------- Histogramme : commandes heure par heure aujourd'hui ----------
  function drawHours(byHour) {
    const h = $('hours');
    h.replaceChildren();
    const nowH = Number(new Date().toLocaleString('fr-FR', { ...TZ, hour: '2-digit', hour12: false }));
    const max = Math.max(...byHour.map((b) => b.n), 1);
    const W = 480; const top = 14; const base = 146; const bw = W / 24;
    h.append(svg('line', { class: 'base', x1: 0, y1: base + 0.5, x2: W, y2: base + 0.5 }));
    let total = 0; let ca = 0;
    for (const b of byHour) {
      total += b.n; ca += b.ca;
      const hgt = b.n ? Math.max((b.n / max) * (base - top), 3) : 2;
      const r = svg('rect', { class: `bar${b.h === nowH ? ' now' : ''}${b.n ? '' : ' zero'}`, x: (b.h * bw + 3).toFixed(1), y: (base - hgt).toFixed(1), width: (bw - 6).toFixed(1), height: hgt.toFixed(1) });
      r.append(svg('title', {}, `${String(b.h).padStart(2, '0')} h : ${b.n} commande(s), ${eur(b.ca)}`));
      h.append(r);
      if (b.n) h.append(svg('text', { class: 'val', x: (b.h * bw + bw / 2).toFixed(1), y: (base - hgt - 4).toFixed(1), 'text-anchor': 'middle' }, String(b.n)));
      if (b.h % 3 === 0) h.append(svg('text', { class: 'axis', x: (b.h * bw + bw / 2).toFixed(1), y: base + 16, 'text-anchor': 'middle' }, `${String(b.h).padStart(2, '0')}h`));
    }
    $('hoursTotal').textContent = `${total} aujourd'hui · ${eur(ca)}`;
  }

  // ---------- Alertes : ce qui demande une action, du plus grave au moins grave ----------
  function alerts(d) {
    const a = [];
    for (const r of d.restaurants) {
      if (r.waiting_late) a.push(['bad', `${r.name} : ${r.waiting_late} commande(s) en attente depuis plus de 10 min`]);
      if (r.waiting && !d.screens.length) a.push(['bad', `${r.name} : ${r.waiting} commande(s) en attente, aucun écran cuisine ouvert`]);
    }
    const c = d.events.counters;
    if (c.server_error) a.push(['bad', `${c.server_error} erreur(s) serveur depuis le démarrage`]);
    if (d.emails.failed) a.push(['warn', `${d.emails.failed} e-mail(s) client en échec`]);
    if (!d.smtp && d.emails.pending) a.push(['warn', `${d.emails.pending} e-mail(s) bloqué(s) : SMTP non configuré`]);
    const attacks = (c.honeypot || 0) + (c.captcha || 0) + (c.rate_limit || 0) + (c.blocked_order || 0) + (c.bad_request || 0) + (c.webhook_refused || 0);
    if (attacks) a.push(['warn', `${attacks} tentative(s) bloquée(s) par l'anti-robot`]);
    if ((c.login_failed || 0) >= 5) a.push(['warn', `${c.login_failed} connexions refusées`]);
    if (d.system.ignore_hours) a.push(['info', 'Mode démo : horaires ignorés (IGNORE_HOURS=true)']);
    if (!d.system.captcha) a.push(['info', 'Anti-robot Cloudflare inactif (prévu à la mise en service)']);
    const serious = a.filter(([t]) => t === 'bad' || t === 'warn').length;
    if (!serious) a.unshift(['ok', 'Tous les systèmes sont nominaux']);
    $('alertCount').textContent = serious;
    $('alerts').replaceChildren(...a.map(([tone, text]) => el('li', tone, text)));
  }

  function vitals(d) {
    const s = d.system;
    const item = (label, value, tone, pct) => {
      const li = el('li', tone);
      const top = el('div');
      top.append(el('span', null, label), el('b', null, value));
      li.append(top);
      if (pct != null) { const m = el('div', 'meter'); const i = el('i'); i.style.width = `${Math.min(Math.max(pct, 2), 100)}%`; m.append(i); li.append(m); }
      return li;
    };
    $('system').replaceChildren(
      item('API', `en ligne · ${dur(s.uptime_s)}`, 'ok'),
      item('Mémoire API', `${s.memory_mb} Mo`, s.memory_mb > 300 ? 'warn' : '', (s.memory_mb / 384) * 100),
      item('Base de données', `${s.db_mb} Mo`, '', (s.db_mb / 1024) * 100),
      item('E-mails envoyés', String(d.emails.sent || 0), ''),
      item('E-mails en attente', String(d.emails.pending || 0), d.emails.pending ? 'warn' : ''),
      item('E-mails en échec', String(d.emails.failed || 0), d.emails.failed ? 'bad' : ''),
      item('Envoi e-mail (SMTP)', d.smtp ? 'Configuré' : 'Non configuré', d.smtp ? 'ok' : 'warn'),
      item('Anti-robot Cloudflare', s.captcha ? 'Actif' : 'Inactif', s.captcha ? 'ok' : ''),
      item('Moteur', `Node ${s.node}`, ''),
    );
  }

  function restaurants(d) {
    $('restos').replaceChildren(...d.restaurants.map((r) => {
      const p = el('article', 'panel');
      const head = el('div', 'resto-head');
      head.append(el('h3', null, r.name), el('small', null, r.last_order_at ? `Dernière commande ${ago(r.last_order_at)}` : 'Aucune commande'));
      const k = el('div', 'kpis');
      const kpi = (label, value, tone) => { const x = el('div', `kpi${tone ? ' ' + tone : ''}`); x.append(el('span', null, label), el('b', null, String(value))); return x; };
      k.append(
        kpi("Commandes aujourd'hui", r.orders_today, 'hot'),
        kpi("Chiffre d'affaires", eur(r.revenue_today), 'hot'),
        kpi('En attente', r.waiting, r.waiting_late ? 'bad' : r.waiting ? 'warn' : ''),
        kpi('En cours', r.in_progress),
        kpi('Annulées (jour)', r.cancelled_today),
        kpi('Clients bloqués', r.blocked, r.blocked ? 'warn' : ''),
      );
      p.append(head, k);
      return p;
    }));
  }

  function logList(id, emptyId, items) {
    $(id).replaceChildren(...items.map(([at, text, extra, tone]) => {
      const li = el('li', tone);
      const t = el('time', null, stamp(at));
      t.setAttribute('datetime', at);
      const s = el('span', null, text);
      if (extra) { s.append(' '); s.append(el('em', null, extra)); }
      li.append(t, s);
      return li;
    }));
    $(id).hidden = !items.length;
    $(emptyId).hidden = items.length > 0;
  }

  function showLogin(msg = '') {
    clearInterval(timer);
    $('board').hidden = true;
    $('login').hidden = false;
    $('loginErr').textContent = msg;
    $('state').textContent = 'Verrouillé';
    $('state').className = 'state';
    $('key').focus();
  }

  async function load() {
    let res;
    try {
      res = await fetch('data', { headers: { Authorization: `Ops ${key}` }, cache: 'no-store' });
    } catch {
      $('state').textContent = 'Liaison perdue'; $('state').className = 'state off'; return;
    }
    if (res.status === 401 || res.status === 429) {
      try { sessionStorage.removeItem(KEY); } catch {}
      key = '';
      showLogin(res.status === 429 ? 'Trop d’essais. Réessayez dans une minute.' : 'Clé refusée.');
      return;
    }
    if (!res.ok) { $('state').textContent = 'Erreur'; $('state').className = 'state off'; return; }
    const d = await res.json();
    $('login').hidden = true;
    $('board').hidden = false;
    $('state').textContent = 'Liaison active'; $('state').className = 'state on';
    $('resto').textContent = d.restaurants.map((r) => r.name).join(' · ');

    alerts(d);
    vitals(d);
    restaurants(d);

    $('vTotal').textContent = d.visitors.total;
    $('vMenu').textContent = d.visitors.menu;
    $('vCart').textContent = d.visitors.cart;
    $('vTrack').textContent = d.visitors.tracking;
    drawRing(d.visitors);
    drawSpark(d.visitorsHistory || [], d.visitors.total);
    drawHours(d.byHour || []);

    $('sCount').textContent = d.screens.length;
    $('screens').replaceChildren(...d.screens.map((s) => {
      const li = el('li');
      const who = el('div');
      who.append(el('b', null, s.email), el('small', null, s.device));
      li.append(el('i'), who, el('span', null, `depuis ${hm(s.since)}`));
      return li;
    }));
    $('screens').hidden = !d.screens.length;
    $('sEmpty').hidden = d.screens.length > 0;

    $('evSince').textContent = `depuis ${ago(d.events.since).replace('il y a ', '')}`;
    const label = {};
    for (const e of d.events.recent) label[e.type] = e.label;
    $('evCounters').replaceChildren(...Object.entries(d.events.counters).sort((x, y) => y[1] - x[1]).map(([t, n]) => el('span', 'chip', `${label[t] || t} × ${n}`)));
    logList('events', 'evEmpty', d.events.recent.map((e) => [e.at, e.label, [e.detail, e.ip].filter(Boolean).join(' · '), e.type === 'server_error' ? 'bad' : 'warn']));
    logList('logins', 'lEmpty', d.logins.map((l) => [l.created_at, `${l.success ? 'ACCÈS' : 'REFUS'} ${l.email}`, [l.device, l.ip].filter(Boolean).join(' · '), l.success ? 'ok' : 'bad']));

    $('orders').tBodies[0].replaceChildren(...d.recentOrders.map((o) => {
      const r = d.restaurants.find((x) => x.slug === o.slug);
      const tr = el('tr', o.status === 'cancelled' ? 'dim' : '');
      const st = el('td'); st.append(el('span', `st ${o.status}`, STATUS[o.status] || o.status));
      tr.append(el('td', null, stamp(o.created_at)), el('td', null, r ? r.name : o.slug), el('td', null, `#${o.number}`), el('td', null, MODE[o.mode] || o.mode), st, el('td', 'num', eur(o.total_cents)));
      return tr;
    }));
    $('at').textContent = `Synchronisé ${new Date(d.at).toLocaleTimeString('fr-FR', TZ)} · actualisation toutes les 10 s`;
  }

  $('login').addEventListener('submit', (e) => {
    e.preventDefault();
    key = $('key').value.trim();
    $('key').value = '';
    try { sessionStorage.setItem(KEY, key); } catch {}
    start();
  });
  $('logout').addEventListener('click', () => { try { sessionStorage.removeItem(KEY); } catch {} key = ''; showLogin(); });

  function start() {
    clearInterval(timer);
    load();
    timer = setInterval(() => { if (document.visibilityState === 'visible') load(); }, 10000);
  }
  if (key) start(); else showLogin();
})();
