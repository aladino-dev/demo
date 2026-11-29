# Onyx Order – architecture et où modifier quoi

Mis à jour le 11/11/2026. Complète `CLAUDE.md` (contexte, règles) et `docs/SPEC-BACKOFFICE.md` (spécification).

## 1. Vue d'ensemble

Un restaurant = **une installation séparée** (base, API, site, limites CPU/mémoire, ports, sauvegarde). Un incident ou un gros client ne touche pas les autres.

```
Client (téléphone)  ──►  Caddy (HTTPS)  ──►  site Next.js (web)      port FRONT_PORT
Cuisine / Admin     ──►  /cuisine, /admin (Vite, servis par web)
                         /api/*, /photos/*  ──►  API Express          port API_PORT  ──►  PostgreSQL (db)
```

- **Un seul domaine par restaurant** : le site, `/cuisine`, `/admin`, `/api` et `/photos` passent par la même adresse (fichier Caddy du restaurant).
- **Multi-restaurant dans le schéma** : toutes les tables portent `restaurant_id`, ce qui permet d'avoir plusieurs restaurants dans une base en local. Sur le serveur, chaque installation n'en contient qu'un.

## 2. Les deux projets

### `onyx-order-api/` (Express 5 + PostgreSQL, port 4000)
| Fichier | Rôle |
|---|---|
| `src/index.js` | routes publiques `/api/r/:slug/*`, connexion `/api/auth/login`, auth JWT (`rid`, `uid`, `role`), commandes `/api/admin/orders`, flux temps réel SSE `/api/admin/stream` |
| `src/menu.js` | construit la carte du site. **Les listes d'options obligatoires passent avant les facultatives** (fonction `obligatoiresD`) |
| `src/orders.js` | validation et calcul d'une commande (min/max des options, prix = produit + options, un prix d'option **peut être négatif** : « sans boisson ») |
| `src/catalog.js` | back-office de la carte : catégories, produits, listes d'options, photos. Rien ne se supprime : archivage (`archived_at`). `signedCents` autorise un prix d'option négatif |
| `src/audit.js` | journal des modifications (`audit_log`) |
| `src/mailer.js` | e-mails client (file `email_queue`), SMTP dans `.env` ; sans `SMTP_HOST` ils restent en attente |
| `src/menuImport.js` | import de carte par IA (désactivé sans `ANTHROPIC_API_KEY`) |
| `src/db.js` | connexion ; en local lance un PostgreSQL intégré (port 5433, dossier `.pgdata`) |
| `db/schema.sql` | schéma, appliqué à chaque démarrage (idempotent). Prix en centimes |

### `onyx-order-front/` (workspaces npm)
| Dossier | Rôle |
|---|---|
| `web/` | site client Next.js 16. **Mobile d'abord** (90 % des commandes). Le restaurant est choisi par `NEXT_PUBLIC_RESTAURANT` (voir §4) |
| `cuisine/` | écran cuisine (Vite + React). **Version téléphone** : onglets par état (Nouvelles / En préparation / Prêtes / En livraison), une colonne à la fois, gros boutons ; sur grand écran, 4 colonnes. Styles : `cuisine/src/style.css` (bloc « Téléphone » en bas) |
| `admin/` | back-office (Vite + React) : Carte, Options (dont « Photos en lot »), Importer ma carte, Archivés |
| `shared/` | code commun : `Login.jsx` (champ **Identifiant**, pas forcément un e-mail), `session.js`, `base.css`, aperçu produit |

## 3. Outils génériques (aucun code propre à un restaurant)

Tout se règle par des fichiers de configuration dans `onyx-order-api/data/`. Commandes `npm run …` dans `onyx-order-api` :

| Besoin | Commande | Fichier de config |
|---|---|---|
| Créer un restaurant vide + propriétaire | `restaurant:create -- --slug … --name … --owner …` | options en ligne de commande |
| Importer une carte (catégories, produits, prix) | `menu:csv -- --slug X --file data/menu-X.csv` | CSV `Categorie,Article,Prix` |
| Listes d'options et liens aux produits | `menu:options -- --slug X --file data/options-X.json` | JSON : `groups`, `links` (`category`, `only`, `except`), `expand` |
| Importer un dossier de photos | `menu:import-photos -- --slug X --dir <dossier> --file data/photos-X.json` | JSON `fichier -> produit(s)` ou option(s) ; WebP 800 px |
| Réutiliser les photos d'un autre restaurant | `menu:photos -- --from A --slug X --file …` | JSON `produit cible -> produit source` |
| Exporter / importer un restaurant entier | `node scripts/restaurant-export.js` / `restaurant-import.js` | JSON (carte + options + horaires, sans commandes ni secrets) |
| Changer un mot de passe | `password -- <identifiant> [motdepasse]` | – |

Règles : ces scripts **refusent d'écraser** (carte déjà présente, liste déjà existante). Photos : le même fichier peut servir plusieurs produits (`"fichier": ["Produit A", "Produit B"]`).
Un prix d'option négatif réduit le prix (exemple NS Grill : produit au tarif « menu », option « Sans boisson » à −1,00 €).

## 4. Tester un restaurant en local

1. API : `cd onyx-order-api && npm run dev` (PostgreSQL intégré démarré tout seul).
2. Site d'**un** restaurant : `cd onyx-order-front/web && npm run dev:restaurant -- <slug> <port>` (un dossier de build `.next-<slug>` par restaurant : plusieurs sites côte à côte). Le port 3000 (`npm run dev`) sert le restaurant de `onyx-order-front/.env`.
3. Cuisine `:5173`, back-office `:5174` (connectez-vous avec un compte du restaurant voulu). Sur téléphone : adresse du PC sur le réseau local, par exemple `http://192.168.x.x:5173`.

## 5. Déployer (serveur OVH)

Détails : `deploy/README.md` et la note mémoire « serveur OVH ». Résumé :

1. `powershell -ExecutionPolicy Bypass -File deploy\package.ps1` → archives dans `..\onyx-order-deploy\` (code, photos).
2. `scp` vers `ubuntu@serveur` (alias `ssh onyx`), extraire dans `/srv/onyx` (`tar … --warning=no-unknown-keyword`).
3. Mise à jour d'un restaurant : `docker compose -p onyx-<slug> --env-file deploy/restaurants/<slug>/.env up -d --build`.
4. Nouveau restaurant : `node deploy/new-restaurant.mjs …` (secrets aléatoires, ports libres), envoyer son `.env` et son `.caddy`, `up -d --build`, puis `restaurant-import.js` avec le JSON exporté, copier les photos dans `/data/photos/<slug>/` du conteneur API, copier le `.caddy` dans `/etc/caddy/sites/` et recharger Caddy.
5. Sauvegarde : `deploy/backup.sh <slug>` (cron 03:15). Faire une sauvegarde avant toute mise à jour.

Pièges connus : voir la note mémoire (`docker compose exec` dans un script envoyé par `ssh bash -s` avale la suite : ajouter `</dev/null` ; ne pas réécrire un `.sh` avec `Set-Content`, fins de ligne Windows).

## 6. Réglages par installation (`deploy/restaurants/<slug>/.env`, jamais dans Git)

`SITE_URL`, `API_URL`, ports, limites de ressources, SMTP (`SMTP_*`), `ANTHROPIC_*`, `TURNSTILE_SITE_KEY` / `TURNSTILE_SECRET_KEY` (anti-robot Cloudflare, vides = désactivé), **`OPS_KEY`** (clé de la supervision Onyx, propre à chaque restaurant, jamais donnée au restaurateur), seuils facultatifs `RL_*`, `ORDER_MAX_ARTICLES`, `OPS_BURST_IP_PER_MIN` / `OPS_BURST_TOTAL_PER_MIN`, **`IGNORE_HOURS`** (`true` pour une démo testable à toute heure ; à remettre à `false` en service réel), et dans la base `restaurants.settings` : `modes`, `payment`, `demo` (bandeau « Démonstration »), `noindex`.

## 7. Où modifier quoi

| Je veux… | Je modifie |
|---|---|
| Changer l'ordre ou l'aspect des options sur le site | `web/app/Menu.js`, `web/app/globals.css` ; ordre des listes : `src/menu.js` |
| Règle de prix / contrôle de commande | `src/orders.js` |
| Écran cuisine (mobile ou grand écran) | `cuisine/src/App.jsx` et `style.css` |
| Écran de connexion | `shared/Login.jsx` |
| Une nouvelle table ou colonne | `db/schema.sql` (ALTER … IF NOT EXISTS), puis export/import si elle doit voyager (`restaurant-export.js` / `restaurant-import.js`) |
| Ajouter un restaurant | §3 et §5 ; aucun code à écrire |
| Limites anti-robot, blocage, fausse commande | `src/rateLimit.js`, `src/orders.js` (`markSpam`, `validPhone`), `src/index.js` |
| Écran de supervision (alertes, graphiques, technique) | `onyx-order-api/ops/` (page), `src/ops.js` (données), `src/metrics.js`, `src/presence.js`, `src/events.js` |
| Un restaurant précis | sa carte, ses options et ses photos par fichiers de `data/` ; jamais du code spécifique |

## 7 bis. Livraison par coursiers Uber (option)

Pour les restaurants sans livreur : `onyx-order-api/src/uberDirect.js`, activé par `settings.delivery_provider = 'uber'`. Fonctionnement, réglages, compte de test et démo : `docs/UBER-DIRECT.md`.

## 7 ter. Sécurité et anti-robot

- **Limites par adresse IP** (`src/rateLimit.js`, en mémoire) : 300 requêtes/min sur l'API, 8 commandes/10 min, 80 commandes/10 min tous visiteurs confondus, 30 devis livraison/min, 60 consultations de suivi/min, 10 essais de connexion/15 min (par IP et par compte). Réglables : `RL_API_PER_MIN`, `RL_ORDERS_PER_10MIN`, `RL_ORDERS_TOTAL_PER_10MIN`.
- **Commande** (`src/orders.js`) : prix toujours recalculés en base ; seuls les produits visibles (produit ET catégorie) sont commandables ; total jamais négatif ; 60 articles max (`ORDER_MAX_ARTICLES`, même limite dans `web/lib/cart.js`) ; textes nettoyés et bornés ; téléphone plausible obligatoire ; 2 commandes « Nouvelle » max par téléphone ; champ piège `website`.
- **Fausses commandes** : menu « ⋯ » de l'écran cuisine → `POST /api/admin/orders/:id/spam` : annulée, téléphone bloqué, IP bloquée 24 h (table `blocked_clients`). Liste et déblocage : back-office, Commandes → « Clients bloqués » (rien n'est supprimé).
- **Cloudflare Turnstile** (`src/captcha.js`, `web/lib/Turnstile.js`) : actif seulement si `TURNSTILE_SITE_KEY` + `TURNSTILE_SECRET_KEY` sont renseignés (en local : `NEXT_PUBLIC_TURNSTILE_SITE_KEY` dans `onyx-order-front/.env`, `TURNSTILE_SECRET_KEY` dans `onyx-order-api/.env`). Si Cloudflare ne répond pas, la commande passe.
- **Suivi client** : la réponse de `/orders/:token` ne contient que ce que la page affiche (liste blanche), `Cache-Control: no-store`, page non indexée et sans referrer.
- **Sessions** : jeton signé HS256 ; changer un mot de passe déconnecte les anciennes sessions (`users.token_version`, déclencheur en base). Le flux cuisine (SSE) utilise un ticket à usage unique (`POST /api/admin/stream-ticket`), jamais le jeton dans l'adresse : **API et écran cuisine doivent être déployés ensemble**.
- **En-têtes** : API (`nosniff`, `X-Frame-Options: DENY`, CSP stricte, HSTS derrière HTTPS) et site (`next.config.mjs`), en plus de Caddy.
- **Alerte grosse commande** : à partir de 90 € (`BIG_ORDER_CENTS` dans `cuisine/src/App.jsx`), sirène et bandeau rouge en cuisine.

## 7 quater. Supervision Onyx (réservée à l'éditeur, jamais au restaurateur)

Adresse : `<site du restaurant>/api/ops/` (ex. https://nsgrill.byonyx.fr/api/ops/, https://commande.byonyx.fr/api/ops/ ; en local http://localhost:4000/api/ops/).

- **Accès** : clé `OPS_KEY` du `.env` de l'installation (32 caractères min., une clé par restaurant). Sans clé configurée, toutes les adresses `/api/ops` répondent 404. Mauvaise clé : refus, 20 essais par minute et par IP. La clé n'est gardée que dans l'onglet (sessionStorage). Lire la clé d'un restaurant : `ssh onyx "sudo grep OPS_KEY /srv/onyx/deploy/restaurants/<slug>/.env"`.
- **Fichiers** : page `onyx-order-api/ops/` (`index.html`, `app.css`, `app.js` ; aucune donnée dedans), données `src/ops.js` (`GET /api/ops/data`), mesures `src/metrics.js` (middleware sur toutes les requêtes sauf `/api/ops`), présence `src/presence.js` (+ `web/lib/Presence.js` côté site), événements `src/events.js`, connexions table `login_log`.
- **Ce qu'elle montre** (actualisé toutes les 10 s) :
  - alertes (CRIT / ATTN / INFO) : commandes en attente > 10 min, commandes sans écran cuisine ouvert, erreurs serveur, e-mails en échec ou bloqués, tentatives anti-robot, appels en masse (5 dernières minutes), taux d'erreur > 10 %, API lente, mode démo ;
  - par restaurant : commandes et chiffre d'affaires du jour, en attente, en cours, annulées, clients bloqués, dernière commande ;
  - présence : visiteurs du site en ce moment (carte / panier / suivi), courbe sur la dernière heure, visites en cours (durée, pages vues, appareil, inactivité), durée moyenne et médiane des visites terminées ;
  - écrans cuisine ouverts (compte, appareil, depuis quand) ;
  - technique API : requêtes / minute, requêtes sur 1 h, taux d'erreur, temps de réponse p95, trafic minute par minute (réussies / 4xx / 5xx), appels les plus fréquents par route (nombre, part, moyenne, p95, max, 4xx, 5xx), adresses les plus actives sur 5 min avec pic par minute, journal des erreurs API ;
  - flux sécurité (piège rempli, limites atteintes, client bloqué, requêtes mal formées, connexions refusées, fausses commandes, appels en masse), connexions cuisine / back-office, dernières commandes, système (mémoire, base, e-mails, SMTP, anti-robot).
- **Appels en masse** : alerte quand une adresse dépasse `OPS_BURST_IP_PER_MIN` (défaut 120 / min) ou tout le trafic `OPS_BURST_TOTAL_PER_MIN` (défaut 1 500 / min).
- **Vie privée** : visiteurs anonymes (identifiant tiré au hasard à l'ouverture de l'onglet, en mémoire, ni cookie ni nom) ; adresses IP raccourcies à l'affichage (`92.184.10.x`). Mesures, événements et visites en mémoire : remis à zéro à chaque redémarrage de l'API (donc à chaque mise en ligne). Seul l'historique des connexions (`login_log`) est en base : **durée de conservation à décider** (RGPD).
- **Sécurité de la page** : CSP stricte (aucun script externe), tout texte affiché via `textContent`, page non indexée, jamais en cache.

## 8. Ce qui reste à construire

Copie des sauvegardes hors du serveur et sauvegarde des photos, anonymisation des commandes après 24 mois, configuration SMTP, paiement en ligne, CRM et fidélité, CI/CD léger. Détails et décisions commerciales : `docs/` et la mémoire du projet.
