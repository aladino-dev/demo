Tu es testeur. Avec les outils Playwright (navigateur), vérifie les protections de sécurité d'Onyx Order **en local uniquement**. Ne modifie aucun fichier de code. Rapport final : un tableau « Test | Attendu | Obtenu | OK/KO » + capture d'écran de chaque KO.

## Contexte
- Site client : http://localhost:3000 (restaurant `fastcamion`). Écran cuisine : http://localhost:3000/cuisine. API : http://localhost:4000.
- Avant de commencer : http://localhost:4000/api/health doit répondre `{"ok":true}`. Si le site affiche « restaurant fermé », arrête-toi et demande-moi de mettre `IGNORE_HOURS=true` dans `onyx-order-api/.env`.
- Compte cuisine : `cuisine@fastcamion.local`. **Ne demande jamais et n'écris jamais le mot de passe** : quand il faut se connecter, ouvre la page de connexion et attends que je le saisisse moi-même.
- Une fausse commande bloque l'adresse IP 24 h et les essais de connexion bloquent 15 min : respecte **l'ordre** des tests.
- Numéros fictifs à utiliser : A = `06 52 18 47 93`, B = `07 81 45 22 10`. Nom : « Test Playwright ». Mode : retrait (« à emporter »).

## Tests (dans cet ordre)
1. **Téléphone invalide** : passe une commande (1 produit) avec le téléphone `0000000000`, puis `06 12 34 56 78`. Attendu : refus « Indiquez un numéro de téléphone valide. », aucune commande créée.
2. **Commande normale (A)** : 1 produit, téléphone A. Attendu : redirection vers `/suivi/<code>`.
3. **Suivi sans fuite de données** : sur la page de suivi, lis la réponse réseau de `GET …/orders/<code>`. Attendu :
   - elle ne contient PAS `customer_phone`, `customer_email`, `ip`, `customer_name`, `courier_error`, `uber_quote_id`, ni de champ `author` dans `events` ;
   - en-tête `Cache-Control: no-store` ;
   - dans le HTML : `<meta name="robots" content="noindex, nofollow">` et `<meta name="referrer" content="no-referrer">`.
4. **Lien de suivi inventé** : ouvre http://localhost:3000/suivi/abcdefghijklmnop. Attendu : « Commande introuvable », pas d'autre information.
5. **Grosse commande (B, 90 € ou plus)** : ajoute des produits jusqu'à un total ≥ 90 €, téléphone B. Puis connecte-toi à l'écran cuisine (j'entre le mot de passe). Attendu : la carte de cette commande a un contour rouge et le bandeau « ATTENTION : grosse commande … ». La commande de A (< 90 €) n'a PAS ce bandeau. (Le son ne peut pas être vérifié : ignore-le.)
6. **2 commandes en attente maximum par téléphone** : sans accepter les commandes en cuisine, passe une 2e commande avec A (acceptée), puis une 3e avec A. Attendu : la 3e est refusée avec « Vous avez déjà des commandes en attente… ».
7. **Bouton « Fausse commande »** : en cuisine, sur la commande de B, clique « Fausse commande ». Attendu : une confirmation s'affiche (accepte-la), la commande disparaît de l'écran. Puis sur le site, nouvelle commande avec B. Attendu : refus « Commande en ligne impossible. Merci d'appeler le restaurant. »
8. **Anti-robot connexion (en dernier)** : déconnecte-toi de la cuisine, puis tente 11 connexions avec `robot@test.fr` / `mauvais`. Attendu : les 10 premières « Identifiants incorrects », la 11e « Trop de tentatives de connexion. Réessayez dans 15 minutes. »

## À la fin
- Liste les numéros des commandes de test créées.
- Ne supprime rien toi-même. Rappelle-moi que l'IP locale et le téléphone B restent bloqués et propose la commande de nettoyage, à lancer seulement avec mon accord (DBeaver, base `onyx`) :
  `DELETE FROM blocked_clients WHERE value IN ('0781452210', '::1', '127.0.0.1', '::ffff:127.0.0.1');`
