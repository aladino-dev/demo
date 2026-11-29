// Met une liste d'options en PREMIÈRE position sur tous les produits où elle est liée (aucun code propre à un restaurant).
// Usage : npm run menu:options-top -- --slug nsgrill --group pain-galette
// Les autres listes de chaque produit sont décalées d'un cran, leur ordre relatif est conservé.
import path from 'node:path';
import dotenv from 'dotenv';
import { connect, tx, close, ROOT } from '../src/db.js';

dotenv.config({ path: path.join(ROOT, '.env') });

const a = {};
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) a[argv[i].slice(2)] = argv[++i];
const fail = (m) => { console.error(`Erreur : ${m}`); process.exit(1); };
if (!a.slug || !a.group) fail('--slug et --group (clé de la liste) obligatoires.');

await connect();
const n = await tx(async (c) => {
  const { rows: [r] } = await c.query('SELECT id FROM restaurants WHERE slug = $1', [a.slug]);
  if (!r) fail(`restaurant « ${a.slug} » introuvable.`);
  const { rows: [g] } = await c.query('SELECT id FROM option_groups WHERE restaurant_id = $1 AND key = $2 AND archived_at IS NULL', [r.id, a.group]);
  if (!g) fail(`liste « ${a.group} » introuvable.`);
  const { rows: links } = await c.query('SELECT product_id FROM option_group_links WHERE restaurant_id = $1 AND group_id = $2 AND product_id IS NOT NULL', [r.id, g.id]);
  const ids = links.map((l) => l.product_id);
  if (!ids.length) fail('cette liste n\'est liée à aucun produit.');
  await c.query('UPDATE option_group_links SET sort = sort + 1 WHERE restaurant_id = $1 AND product_id = ANY($2) AND group_id <> $3', [r.id, ids, g.id]);
  await c.query('UPDATE option_group_links SET sort = 0 WHERE restaurant_id = $1 AND product_id = ANY($2) AND group_id = $3', [r.id, ids, g.id]);
  return ids.length;
});
console.log(`Liste « ${a.group} » placée en premier sur ${n} produit(s).`);
await close();
