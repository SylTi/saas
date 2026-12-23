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
- PostgreSQL (via Supabase pour dev/prod)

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

En développement, l'API écrit elle-même ces valeurs dans `apps/web/.env.development.local`.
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

Exécuter les migrations **avant** de déployer le nouveau code : l'API lit des colonnes qu'elles créent.

### API

Toutes les variables sont décrites dans `apps/api/.env.example`. Aucune de celles-ci n'est obligatoire,
mais leur valeur par défaut ne convient pas à tous les déploiements :

| Variable | Quand la définir |
|----------|------------------|
| `USER_COOKIE_SECRET` | Recommandé. Sans elle, `APP_KEY` est utilisée : le serveur web détient alors la clé qui protège les sessions de l'API. Même valeur pour l'API et le serveur web. |
| `ENCRYPTION_MASTER_KEY` | Recommandé. Sans elle, `APP_KEY` est utilisée : changer `APP_KEY` rend les données chiffrées illisibles. Sur un déploiement existant, la définir d'abord à la valeur actuelle de `APP_KEY`, puis faire une rotation. Une clé définie de moins de 32 caractères empêche le démarrage. |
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
Ne pas encore l'activer en production : sous un rôle restreint, la page d'un tenant (membres, limites),
l'acceptation d'une invitation et la navigation ne trouvent pas encore toutes leurs lignes.
Les migrations gardent le rôle propriétaire :

```bash
node ace migration:run --connection=postgres_admin
```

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

## Documentation

- [Architecture](./docs/architecture.md) - Vue d'ensemble de l'architecture
- [Conventions](./docs/conventions.md) - Standards de code et bonnes pratiques
- [Testing](./docs/testing.md) - Guide des tests unitaires et fonctionnels
- [Testing Setup](./docs/testing-setup.md) - Configuration détaillée des outils de test
- [Testing Database](./docs/testing-database.md) - **Stratégie DB : Mock vs Docker PostgreSQL**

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
