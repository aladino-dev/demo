// Génère une page imprimable avec un QR code par table.
// Usage : npm run qr:tables -- <slug> <nombre de tables> <adresse du site> [nom affiché]
//   ex. : npm run qr:tables -- nsgrill 10 https://nsgrill.byonyx.fr
// Résultat : onyx-order/qr-tables/<slug>.html (ouvrir dans le navigateur, puis Imprimer / PDF).
// Chaque QR ouvre le site avec ?table=N : le client arrive en « Sur place », table verrouillée.
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';

const [slug, count, site, ...nameParts] = process.argv.slice(2);
const n = parseInt(count, 10);
if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug || '') || !(n >= 1 && n <= 200) || !/^https?:\/\//.test(site || '')) {
  console.error('Usage : npm run qr:tables -- <slug> <nombre de tables 1-200> <adresse du site> [nom affiché]');
  console.error('ex.   : npm run qr:tables -- nsgrill 10 https://nsgrill.byonyx.fr');
  process.exit(1);
}
const base = site.replace(/\/+$/, '');
const name = (nameParts.join(' ') || slug).toUpperCase();
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// QR « design » : points ronds, yeux arrondis (contraste fort conservé pour un scan fiable).
function fancySvg(text) {
  const qr = QRCode.create(text, { errorCorrectionLevel: 'H' });
  const size = qr.modules.size, data = qr.modules.data, q = 2, full = size + q * 2;
  const inEye = (x, y) => (x < 7 && y < 7) || (x >= size - 7 && y < 7) || (x < 7 && y >= size - 7);
  let dots = '';
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    if (data[y * size + x] && !inEye(x, y)) dots += `<circle cx="${x + q + .5}" cy="${y + q + .5}" r=".46"/>`;
  }
  const eye = (ex, ey) => `<rect x="${ex + q + .5}" y="${ey + q + .5}" width="6" height="6" rx="1.8" fill="none" stroke="#111" stroke-width="1"/><rect x="${ex + q + 2}" y="${ey + q + 2}" width="3" height="3" rx="1" fill="#DD2424"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${full} ${full}"><g fill="#111">${dots}</g>${eye(0, 0)}${eye(size - 7, 0)}${eye(0, size - 7)}</svg>`;
}

const cards = [];
for (let t = 1; t <= n; t++) {
  const url = `${base}/?table=${t}`;
  cards.push(`<section class="card"><div class="brand">${esc(name)}</div><div class="qr">${fancySvg(url)}</div><div class="tbl"><small>TABLE</small>${t}</div></section>`);
}

const html = `<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><title>QR codes des tables – ${esc(name)}</title>
<link href="https://fonts.googleapis.com/css2?family=Bebas+Neue&family=Poppins:wght@500;700&display=swap" rel="stylesheet">
<style>
  @page { size: A4; margin: 10mm; }
  * { box-sizing: border-box; margin: 0; }
  body { font-family: 'Poppins', sans-serif; background: #fff; color: #000; }
  .bar { padding: 12px 16px; background: #000; color: #fff; font-size: 14px; }
  .bar button { margin-left: 12px; padding: 8px 16px; border: 0; border-radius: 4px; background: #DD2424; color: #fff; font: 700 13px 'Poppins'; cursor: pointer; }
  .grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8mm; padding: 8mm; }
  .card { background: linear-gradient(160deg, #1b1b1b, #000); color: #fff; border-radius: 6mm; padding: 7mm 6mm 6mm; text-align: center; break-inside: avoid; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .brand { font: 400 30px 'Bebas Neue'; letter-spacing: .18em; color: #fff; }
  .brand::after { content: ''; display: block; width: 14mm; height: 2px; background: #DD2424; margin: 2mm auto 0; border-radius: 2px; }
  .qr { background: #fff; border-radius: 5mm; padding: 3mm; margin: 5mm auto 4mm; width: 62mm; box-shadow: 0 0 0 1.2mm #DD2424; }
  .qr svg { width: 100%; height: auto; display: block; }
  .tbl { font: 400 58px/1 'Bebas Neue'; letter-spacing: .04em; color: #fff; }
  .tbl small { display: block; font: 700 12px 'Poppins'; letter-spacing: .4em; color: #DD2424; margin-bottom: 1mm; }
  @media print { .bar { display: none; } .grid { padding: 0; } }
</style></head><body>
<div class="bar">${n} tables · ${esc(base)} <button onclick="print()">Imprimer / PDF</button></div>
<div class="grid">${cards.join('\n')}</div>
</body></html>`;

const out = resolve(dirname(fileURLToPath(import.meta.url)), '../../../qr-tables');
mkdirSync(out, { recursive: true });
const file = resolve(out, `${slug}.html`);
writeFileSync(file, html);
console.log(`OK : ${n} QR codes -> ${file}`);
