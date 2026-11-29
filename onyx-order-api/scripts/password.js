// Génère un nouveau mot de passe pour un compte (affiché une seule fois dans ce terminal).
// Usage : npm run password -- cuisine@fastcamion.local [motdepasse]   (sans 2e argument : mot de passe aléatoire)
import path from 'node:path';
import crypto from 'node:crypto';
import dotenv from 'dotenv';
import bcrypt from 'bcryptjs';
import { connect, q, close, ROOT } from '../src/db.js';

dotenv.config({ path: path.join(ROOT, '.env') });
const email = process.argv[2];
await connect();
if (!email) {
  const { rows } = await q('SELECT u.email, u.role, r.slug FROM users u JOIN restaurants r ON r.id = u.restaurant_id ORDER BY r.slug, u.role');
  console.log('Indiquez le compte : npm run password -- <e-mail>\nComptes existants :');
  for (const u of rows) console.log(`  ${u.slug}  ${u.role.padEnd(8)} ${u.email}`);
} else {
  // Mot de passe lisible et facile à taper (ex. « Tomate-Piment-4827 ») ; la connexion est bloquée après 10 erreurs
  const WORDS = ['Tomate', 'Piment', 'Olive', 'Citron', 'Basilic', 'Oignon', 'Poivre', 'Cumin', 'Paprika', 'Menthe', 'Orange',
    'Banane', 'Mangue', 'Cerise', 'Fraise', 'Melon', 'Carotte', 'Radis', 'Navet', 'Salade', 'Burger', 'Tacos', 'Pizza', 'Kebab',
    'Frite', 'Sauce', 'Cheddar', 'Grill', 'Braise', 'Four', 'Poulet', 'Steak', 'Panini', 'Crepe', 'Gaufre', 'Sirop', 'Cookie',
    'Muffin', 'Donut', 'Brioche', 'Galette', 'Wrap', 'Falafel', 'Samoussa', 'Curry', 'Safran', 'Vanille', 'Caramel', 'Noisette', 'Amande'];
  const pick = () => WORDS[crypto.randomInt(WORDS.length)];
  const generated = `${pick()}-${pick()}-${String(crypto.randomInt(10000)).padStart(4, '0')}`;
  const password = process.argv[3] || generated; // 2e argument facultatif : mot de passe choisi
  const { rowCount } = await q('UPDATE users SET password_hash = $2 WHERE lower(email) = lower($1)', [email, await bcrypt.hash(password, 10)]);
  console.log(rowCount ? `Nouveau mot de passe pour ${email} : ${password}` : `Compte ${email} introuvable.`);
}
await close();
