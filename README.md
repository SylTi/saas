# SaaS Monorepo Starter

Projet SaaS fullstack avec architecture monorepo, TypeScript strict et stack moderne.

## Stack

- **Frontend**: Next.js 16 (App Router) + Tailwind CSS + shadcn/ui
- **Backend**: AdonisJS 7 + Lucid ORM
- **Database**: PostgreSQL (Supabase)
- **Language**: TypeScript partout
- **Package Manager**: pnpm workspaces
- **Tests**: Vitest + @testing-library/jest-dom (front) | Japa + Supertest (back)

## Structure du Projet

```
.
├── apps/
│   ├── web/              # Frontend Next.js
│   └── api/              # Backend AdonisJS
├── packages/
│   ├── shared/           # Types partagés (DTO, interfaces)
│   └── config/           # Configurations partagées (ESLint, TS)
├── infra/
│   └── supabase/         # Migrations SQL et seeds
└── docs/
    ├── architecture.md   # Architecture détaillée
    └── conventions.md    # Conventions de code
```

## Installation

### Prérequis

- Node.js 24
- pnpm (version déclarée dans `package.json`)
- **Docker** (pour les tests avec PostgreSQL local)
- PostgreSQL 14 ou plus récent (via Supabase pour dev/prod)

### Setup Initial

```bash
# Installer les dépendances verrouillées
pnpm install --frozen-lockfile

# Compiler les dépendances des applications
pnpm exec turbo run build --filter=api^... --filter=web^...
```

### Configuration Backend

1. Copier le fichier d'environnement :
```bash
cp apps/api/.env.example apps/api/.env
```

2. Configurer les variables d'environnement dans `apps/api/.env` :
```env
PORT=3333
HOST=localhost
NODE_ENV=development

# Database (Supabase PostgreSQL)
DB_HOST=your-project.supabase.co
DB_PORT=5432
DB_USER=postgres
DB_PASSWORD=your-password
DB_DATABASE=postgres

# Session
APP_KEY=generate-with-node-ace-generate-key
```

3. Générer la clé d'application :
```bash
cd apps/api
node ace generate:key
```

4. Exécuter les migrations :
```bash
node ace migration:run
```

### Configuration Frontend

Le frontend est configuré par défaut pour se connecter à `http://localhost:3333` (backend AdonisJS).

Si nécessaire, créer `apps/web/.env.local` :
```env
NEXT_PUBLIC_API_URL=http://localhost:3333
USER_COOKIE_SECRET=même-valeur-que-dans-apps/api/.env
```

En développement (`NODE_ENV=development`), l'API écrit elle-même ces valeurs dans `apps/web/.env.development.local` (`USER_COOKIE_SECRET` seulement s'il est défini côté API). Les tests de l'API ne touchent pas ce fichier.
Pour la production, voir [Mise en production](#mise-en-production).

## Démarrage

### Développement

```bash
# Terminal 1 - Backend
pnpm run api:dev

# Terminal 2 - Frontend
pnpm run web:dev
```

Ou lancer les deux en même temps :
```bash
pnpm run dev
```

### Accès

- **Frontend**: http://localhost:3000
- **Backend API**: http://localhost:3333
- **API Health Check**: http://localhost:3333/

## Routes API Disponibles

Voir [docs/API.md](./docs/API.md).

## Tests

### ⚠️ Stratégie de Test - IMPORTANT

**RÈGLE ABSOLUE : Ne JAMAIS exécuter de tests contre Supabase cloud**

- **Tests unitaires** : Base de données mockée (pas de connexion DB)
- **Tests d'intégration** : PostgreSQL local via Docker (port 5433)

### Setup PostgreSQL de Test (Docker)

```bash
# Démarrer PostgreSQL pour les tests
docker-compose up -d postgres-test

# Exécuter les migrations sur la DB de test
cd apps/api
NODE_ENV=test node ace migration:run

# Exécuter les tests
pnpm test

# Arrêter PostgreSQL de test
docker-compose down postgres-test
```

### Types de Tests

**Tests Unitaires (DB mockée)**
- Logique métier isolée
- Aucune connexion DB
- Très rapides (< 1s par test)

**Tests d'Intégration (Docker PostgreSQL)**
- Tests d'API complets
- Base locale sur port 5433
- Rollback automatique après chaque test

Voir [Testing Database Guide](./docs/testing-database.md) pour les détails complets.

**Commandes pour lancer les tests et le coverage**
#### Resets test database
pnpm run docker:test:reset

#### Tests unitaires API
cd apps/api && node ace test unit

#### Tests fonctionnels API (nécessite Docker)
pnpm run docker:test:up
cd apps/api && node ace test functional

#### Tous les tests
pnpm test

#### Tous les tests + Coverage
cd apps/api && node ace test --coverage


## Commandes Utiles

### Monorepo
```bash
pnpm run dev         # Démarre tous les workspaces
pnpm run build       # Build tous les workspaces
pnpm run lint        # Lint tous les workspaces
pnpm test            # Exécute tous les tests
```

### Frontend (apps/web)
```bash
pnpm run web:dev     # Démarre Next.js en dev
pnpm run web:build   # Build pour production
pnpm run web:test    # Exécute les tests Vitest
```
3
### Backend (apps/api)
```bash
pnpm run api:dev     # Démarre AdonisJS en dev
pnpm run api:build   # Build pour production
pnpm run api:test    # Exécute les tests Japa
node ace migration:run        # Exécute les migrations
node ace migration:rollback   # Rollback migrations
node ace make:model ModelName # Crée un nouveau modèle
node ace make:controller ControllerName # Crée un controller
```

# Typecheck both apps
```bash
pnpm --filter api run typecheck
pnpm --filter web run typecheck
```
### Running e2e
First shell:
```bash
cd apps/api
NODE_ENV=test node ace db:assert-local --database=saas_test && NODE_ENV=test node ace migration:fresh --seed
NODE_ENV=test node ace serve
```
Second shell:
```bash
pnpm --filter web run e2e
```

The web and API origins come from `apps/web/e2e/setup/targets.ts` (`webOrigin`, `apiOrigin`). They default to `http://localhost:3000` and `http://localhost:3333`. Set `E2E_WEB_URL` and `E2E_API_URL` to run on other ports: Playwright then starts both servers there (it passes `HOST`, `PORT` and `FRONTEND_URL` to the API).
```bash
E2E_WEB_URL=http://localhost:4000 E2E_API_URL=http://localhost:4333 pnpm --filter web run e2e
```
Keep the host `localhost` outside production: the API scopes its cookies to that domain.

Specs read the values a main-app design can change from `apps/web/e2e/setup/design.ts`: `getHomePath()`, where a signed-in user lands after login, `getAppName()`, the brand the header shows (the design's `appTokens().appName`, else the default title), and `getSkeletonText(key, locale = 'en')`, the skeleton UI text for a key (e.g. `auth.login.pageTitle`).

### Running tests
```bash
cd apps/api
NODE_ENV=test node ace db:assert-local --database=saas_test && NODE_ENV=test node ace migration:fresh
NODE_ENV=test node ace db:seed
node ace test functional
```

### Packages
```bash
# Shared types
cd packages/shared
pnpm run build       # Compile les types
pnpm run dev         # Watch mode

# Config
# Pas de build nécessaire (exports directs)
```

## Ajouter des Composants shadcn/ui

```bash
cd apps/web
npx shadcn@latest add [component-name]
```

Exemples :
```bash
npx shadcn@latest add button
npx shadcn@latest add card
npx shadcn@latest add form
```

## Base de Données

### Migrations Supabase

Les migrations SQL sont dans `infra/supabase/migrations/`.

Pour les appliquer :
1. Via Supabase Dashboard > SQL Editor
2. Via Supabase CLI : `supabase db push`
3. Via AdonisJS Lucid (synchronisé avec Supabase)

### Créer une Nouvelle Migration (AdonisJS)

```bash
cd apps/api
node ace make:migration create_table_name
```

Éditer le fichier dans `apps/api/database/migrations/` puis :
```bash
node ace migration:run
```

## Production Build

```bash
# Build tous les packages
pnpm run build

# Les artefacts sont dans :
# - apps/web/.next/
# - apps/api/build/
```

## Mise en production

Exécuter les migrations **avant** de démarrer le nouveau code : l'API lit des colonnes qu'elles créent.
Pour un déploiement existant, suivre [Upgrading](#upgrading).

### API

Toutes les variables sont décrites dans `apps/api/.env.example`. Aucune de celles-ci n'est obligatoire,
mais leur valeur par défaut ne convient pas à tous les déploiements :

| Variable | Quand la définir |
|----------|------------------|
| `USER_COOKIE_SECRET` | Recommandé. Sans elle, `APP_KEY` est utilisée : le serveur web détient alors la clé qui protège les sessions de l'API. Même valeur pour l'API et le serveur web. |
| `ENCRYPTION_MASTER_KEY` | Recommandé. Sans elle, `APP_KEY` est utilisée : changer `APP_KEY` rend les données chiffrées illisibles. Sur un déploiement existant, la définir d'abord à la valeur actuelle de `APP_KEY`, puis faire une rotation avec `node ace encryption:rotate`, qui couvre aussi les clés API du plugin chatbot. Relancer la commande jusqu'à ce qu'elle n'affiche plus aucune ligne mise à jour ni erreur, et seulement ensuite retirer l'ancienne clé. Une clé définie de moins de 32 caractères empêche le démarrage. |
| `TRUST_PROXY` | L'API est derrière un répartiteur de charge sur une autre machine. Sinon tous les clients partagent son adresse et ses limites de débit. |
| `LIMITER_STORE=database` | Plusieurs instances de l'API tournent. Par défaut, les compteurs restent dans la mémoire de chaque processus. |
| `DB_SSL`, `DB_SSL_CA` | La base est jointe par le réseau. Le certificat du serveur est toujours vérifié. |
| `DB_ENFORCE_RLS`, `DB_APP_USER`, `DB_APP_PASSWORD` | Pour que PostgreSQL applique l'isolation entre tenants. Voir ci-dessous. |

Au démarrage en production, l'API écrit un avertissement pour chaque secret remplacé par `APP_KEY` et pour une
`APP_KEY` de moins de 32 caractères.

#### Rôle de base de données

PostgreSQL n'applique pas la RLS aux superusers ni aux rôles `BYPASSRLS`, comme `postgres` sur Docker et Supabase.
Quand l'API se connecte avec un tel rôle, elle l'indique dans un avertissement au démarrage.

Pour appliquer la RLS, créer un rôle restreint avec `infra/postgres/create-runtime-role.sql`, puis définir
`DB_ENFORCE_RLS=true`, `DB_APP_USER` et `DB_APP_PASSWORD`. L'API refuse alors de démarrer si ce rôle contourne la RLS.
Ne pas encore l'activer en production : les lectures connues pour échouer sous un rôle restreint sont corrigées,
mais la suite de tests complète de l'API n'a pas encore été exécutée avec ce réglage. Il reste à :

1. ajouter un contexte système aux fixtures de test qui écrivent sans contexte RLS ;
2. exécuter la suite fonctionnelle avec `DB_ENFORCE_RLS=true` et corriger ce qu'elle révèle ;
3. vérifier de la même façon les plugins et modules ajoutés à ce dépôt.

Les migrations gardent le rôle propriétaire :

```bash
node ace migration:run --connection=postgres_admin
```

#### Tâches planifiées des plugins

L'API n'exécute pas elle-même les tâches de fond des plugins. Lancer cette commande depuis un planificateur externe
(cron, tâche planifiée de l'hébergeur), avec les mêmes variables d'environnement que l'API :

```bash
node ace plugins:run-jobs                                      # toutes les tâches
node ace plugins:run-jobs support support:auto-close-resolved  # une seule tâche d'un plugin
```

Tâches des plugins fournis. Planifier seulement celles des plugins installés :

| Plugin | Commande | Fréquence | Rôle, et maximum par tenant et par exécution |
|--------|----------|-----------|----------------------------------------------|
| support | `node ace plugins:run-jobs support support:auto-close-resolved` | toutes les heures | Ferme les tickets résolus et sans activité (200) |
| webhooks | `node ace plugins:run-jobs webhooks webhooks:dispatch-deliveries` | chaque minute | Envoie les webhooks et leurs nouvelles tentatives (50) |
| workers | `node ace plugins:run-jobs workers workers:dispatch-tasks` | chaque minute | Exécute les tâches en attente (100) |
| calendar | `node ace plugins:run-jobs calendar calendar:send-reminders` | chaque minute | Envoie les rappels d'événements (200) |
| collab | `node ace plugins:run-jobs collab collab:notify-mentions` | chaque minute | Notifie les mentions faites dans les commentaires du wiki (100) |
| mcp | `node ace plugins:run-jobs mcp mcp:cleanup` | chaque jour | Révoque les accès des assistants IA inutilisés depuis 90 jours (200) et supprime les codes et jetons expirés |

**Sans planification, rien n'est envoyé** : ni webhook, ni tâche, ni rappel automatique, ni notification de ces mentions. Les
tickets résolus ne sont jamais fermés.

Exemple de crontab, depuis l'API compilée :

```
0 * * * * cd /srv/app/apps/api/build && node ace plugins:run-jobs support support:auto-close-resolved
* * * * * cd /srv/app/apps/api/build && node ace plugins:run-jobs webhooks webhooks:dispatch-deliveries
* * * * * cd /srv/app/apps/api/build && node ace plugins:run-jobs workers workers:dispatch-tasks
* * * * * cd /srv/app/apps/api/build && node ace plugins:run-jobs calendar calendar:send-reminders
* * * * * cd /srv/app/apps/api/build && node ace plugins:run-jobs collab collab:notify-mentions
30 3 * * * cd /srv/app/apps/api/build && node ace plugins:run-jobs mcp mcp:cleanup
```

- Une tâche peut traiter plusieurs fois le même élément. Le travail d'un tenant est une seule transaction : si l'exécution est interrompue, il est annulé puis refait, alors que des envois sont peut-être déjà partis. Les systèmes qui reçoivent les webhooks et les requêtes des workers doivent ignorer les doublons, grâce aux en-têtes `x-saas-event-id` et `x-saas-task-id`.

- Chaque tâche s'exécute une fois pour chaque tenant qui a activé le plugin, pour 4 tenants à la fois au maximum.
- Une tâche déjà en cours, même sur un autre serveur, est ignorée : la commande peut être planifiée sur plusieurs machines.
- L'échec d'une tâche est journalisé avec le plugin, la tâche et le tenant. Les autres continuent et la commande se termine avec le code 1. C'est aussi le cas si le plugin ou la tâche nommés dans la commande ne peuvent pas s'exécuter (inconnus, plugin en quarantaine).
- Avec un serveur PostgreSQL antérieur à la version 14, la commande échoue : la limite de temps n'y fonctionnerait pas.
- Chaque exécution utilise en général jusqu'à 5 connexions à la base, 10 au maximum, en plus de celles de l'API.
- Une tâche est limitée à 2 minutes par tenant. Au-delà, elle est notée en échec pour ce tenant, sa connexion à la base est fermée et la commande passe au tenant suivant. L'ordre des tenants est aléatoire : une exécution interrompue ne pénalise pas toujours les mêmes. Le code de la tâche ne peut pas être interrompu : il s'arrête seulement quand la commande se termine. Une boucle sans fin bloque la commande : prévoir aussi une limite de temps dans le planificateur.
- Plugin support : les tickets résolus depuis le plus longtemps sont fermés en premier. Le délai avant fermeture repart à chaque activité sur le ticket. Il se règle par tenant, avec `autoCloseAfterDays` dans la configuration du plugin : 7 jours par défaut, `0` pour désactiver la fermeture.

#### Stockage des fichiers (plugin files)

L'opérateur choisit où le plugin files enregistre les fichiers envoyés. Les tenants ne peuvent pas le changer. Sans ces
variables, ou si elles sont invalides, l'API démarre et l'écrit dans ses journaux, mais les envois, les téléchargements
et les suppressions de fichiers répondent `503` `FilesConfigInvalid`.

| Variable | Rôle |
|----------|------|
| `FILES_STORAGE_DRIVER` | `local`, `aws_s3`, `cloudflare_r2`, `backblaze_b2`, `gcs` ou `azure_blob` |
| `FILES_STORAGE_LOCAL_ROOT` | `local` : chemin absolu d'un dossier réservé aux fichiers, créé s'il n'existe pas |
| `FILES_STORAGE_BUCKET`, `FILES_STORAGE_REGION`, `FILES_STORAGE_ACCESS_KEY_ID`, `FILES_STORAGE_SECRET_ACCESS_KEY` | Drivers S3 (`aws_s3`, `cloudflare_r2`, `backblaze_b2`, `gcs`). La région est facultative pour `cloudflare_r2` |
| `FILES_STORAGE_ENDPOINT` | Obligatoire pour `cloudflare_r2` et `backblaze_b2` |
| `FILES_STORAGE_FORCE_PATH_STYLE` | `true` par défaut pour `cloudflare_r2` et `backblaze_b2` |
| `FILES_STORAGE_PREFIX` | Préfixe des clés dans le stockage, facultatif |
| `FILES_STORAGE_AZURE_CONTAINER_URL`, `FILES_STORAGE_AZURE_SAS_TOKEN` | `azure_blob` |
| `FILES_MAX_FILE_SIZE_MB` | Taille maximale qu'un tenant peut autoriser, en Mo (20 par défaut) |

- Ces variables sont lues au démarrage : relancer l'API après une modification.
- Changer de driver ou de dossier ne déplace pas les fichiers déjà enregistrés : les copier avant.
- Avec plusieurs instances de l'API, le dossier de `local` doit être partagé entre elles.
- L'API écrit d'abord chaque fichier envoyé dans le dossier temporaire du système (`TMPDIR`). Le plugin l'y supprime à la fin de l'envoi, mais une requête refusée avant d'atteindre le plugin (sans session, sans tenant, plugin ou fonctionnalité `uploads` désactivés) y laisse son fichier : nettoyer ce dossier régulièrement.
- L'API refuse les requêtes multipart de plus de 20 Mo : augmenter seulement `FILES_MAX_FILE_SIZE_MB` ne suffit pas pour accepter des fichiers plus gros.

### Frontend

| Variable | Lue | Rôle |
|----------|-----|------|
| `NEXT_PUBLIC_API_URL` | au build | URL publique de l'API, compilée dans le code du navigateur |
| `API_URL` | au build et au démarrage | URL de l'API pour le serveur web. Son origine doit figurer dans `apps/web/lib/server/api-base-url.ts`, ou `TRUST_UNLISTED_API_ORIGINS=true` |
| `USER_COOKIE_SECRET` | au démarrage | Même valeur que pour l'API |

Définir `API_URL` et `NEXT_PUBLIC_API_URL` dans l'environnement de la commande de build, pas dans un fichier `.env` :
`pnpm run build` utilise `http://localhost:3333` quand elles en sont absentes, et l'affiche dans un avertissement.

Le serveur web et l'API doivent être servis par le même nom d'hôte public : le navigateur envoie le cookie de
session de l'API aux deux.

### Upgrading

Mise à jour d'un déploiement existant, dans l'ordre :

1. **Sauvegarder la base.** Des migrations modifient des données que leur `down()` ne rétablit pas, notamment les
   abonnements en double et les jetons d'invitation.
2. **Chercher les abonnements en double.** Une migration ne garde que le plus récent des abonnements actifs de
   chaque tenant. Elle n'annule rien chez le fournisseur de paiement. Lister d'abord les doublons, avec un rôle qui
   voit toutes les lignes :

   ```sql
   SELECT id, tenant_id, provider_name, provider_subscription_id, created_at
   FROM subscriptions
   WHERE status = 'active' AND tenant_id IN (
     SELECT tenant_id FROM subscriptions WHERE status = 'active'
     GROUP BY tenant_id HAVING COUNT(*) > 1
   )
   ORDER BY tenant_id, created_at DESC;
   ```

   Pour chaque tenant, la première ligne est conservée. Annuler chez le fournisseur les abonnements des autres
   lignes qui ont un `provider_subscription_id`, sinon ils restent facturés.
3. **Définir les nouveaux réglages.** Voir les tableaux ci-dessus : `USER_COOKIE_SECRET` (API et serveur web),
   `ENCRYPTION_MASTER_KEY` (d'abord la valeur actuelle de `APP_KEY`), `TRUST_PROXY`, `LIMITER_STORE`, `DB_SSL`,
   `DB_SSL_CA`, et `API_URL` avec `NEXT_PUBLIC_API_URL` pour le build web. Laisser `DB_ENFORCE_RLS` désactivé.
4. **Configurer le fournisseur de paiement.** Activer les événements manquants sur le webhook. La liste complète
   est dans `docs/API.md`.

   | Fournisseur | À vérifier |
   |-------------|------------|
   | Stripe | Version d'API `2025-03-31.basil` ou plus récente ; `checkout.session.async_payment_succeeded`, `charge.refunded` |
   | Paddle | `adjustment.created`, `adjustment.updated` |
   | LemonSqueezy | `subscription_created`, `subscription_expired`, `order_refunded` |
   | Polar | `checkout.updated`, `order.paid`, `order.refunded`, `subscription.revoked` ; jeton d'accès avec `discounts:write` |

5. **Arrêter l'ancienne API, exécuter les migrations, démarrer le nouveau code.** Ne pas laisser l'ancien code
   tourner après les migrations : les liens d'invitation échoueraient, et ceux qu'il crée resteraient invalides.

   ```bash
   cd apps/api && node ace migration:run
   ```

   Une migration retire aussi les en-têtes et les cookies de requête que l'ancien code enregistrait dans la
   configuration des plugins. Elle ne s'exécute qu'une fois : une ancienne instance encore active en
   enregistrerait de nouveaux, qui resteraient dans la base.

   Sur Supabase, les migrations retirent à l'API Data (`anon`, `authenticated`) l'accès au schéma `public`.
6. **Prévenir les utilisateurs.** Tout le monde est déconnecté une fois. Les liens d'invitation déjà envoyés
   restent valables.
7. **Surveiller les journaux.** `A replaced subscription is still billed` demande une annulation manuelle chez le
   fournisseur. Un avertissement signale aussi les abonnements dont le renouvellement a plus de trois jours de retard.

## Documentation

- [Architecture](./docs/architecture.md) - Vue d'ensemble de l'architecture
- [Conventions](./docs/conventions.md) - Standards de code et bonnes pratiques
- [Testing](./docs/testing.md) - Guide des tests unitaires et fonctionnels
- [Testing Setup](./docs/testing-setup.md) - Configuration détaillée des outils de test
- [Testing Database](./docs/testing-database.md) - **Stratégie DB : Mock vs Docker PostgreSQL**
- Plugins marketplace dans leurs propres dépôts, installés comme décrit dans [Installing a plugin from its own repository](./docs/plugin-development.md#installing-a-plugin-from-its-own-repository-app-plugins) : [Lead capture](https://github.com/SaasBackbone/plugin-lead-capture) (Tier C, collecte les emails des pages publiques), [MCP](https://github.com/SaasBackbone/plugin-mcp) (Tier C, serveur MCP avec connexion OAuth pour les assistants IA)

## Extensibilité

Ce projet est conçu pour être facilement étendu :

- Ajouter de nouveaux packages dans `packages/`
- Ajouter de nouvelles apps dans `apps/`
- Intégrer Redis, WebSockets, etc.
- Migrer vers microservices si nécessaire

## Points de Vigilance

- Ne jamais commit `.env` (déjà dans `.gitignore`)
- **⚠️ CRITIQUE : Ne JAMAIS exécuter de tests contre Supabase cloud**
- Tests unitaires = DB mockée | Tests d'intégration = Docker PostgreSQL local
- Toujours typer explicitement (pas de `any`)
- Valider les données côté serveur
- Le backend est la source de vérité
- Utiliser les types de `@saas/shared` pour la cohérence

## Support

Pour tout problème :
1. Vérifier la documentation dans `docs/`
2. Vérifier les logs (backend et frontend)
3. Vérifier la connexion à la base de données

## License

MIT
