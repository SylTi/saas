# Supabase Infrastructure

Ce dossier contient les migrations SQL et la configuration Supabase pour le projet.

## Structure

- `migrations/` : Fichiers SQL de migration ordonnés chronologiquement
- `seed.sql` : Données de départ pour le développement

## Configuration de la connexion

Le backend AdonisJS se connecte directement à PostgreSQL via Supabase.

Variables d'environnement nécessaires dans `apps/api/.env`:

```env
DB_HOST=<votre-projet>.supabase.co
DB_PORT=5432
DB_USER=postgres
DB_PASSWORD=<votre-mot-de-passe>
DB_DATABASE=postgres
DB_SSL=true
DB_SSL_CA=<certificat CA du projet, sur une ligne avec des \n>
```

Le rôle `postgres` contourne la RLS : l'API l'indique dans un avertissement au démarrage. Pour que PostgreSQL applique
l'isolation entre tenants, créer un rôle restreint avec `infra/postgres/create-runtime-role.sql` et activer
`DB_ENFORCE_RLS` (voir le README principal).

## Data API

Les migrations retirent aux rôles `anon` et `authenticated` tout accès au schéma `public`. L'application n'utilise que
l'API AdonisJS. Un client qui interroge la Data API de Supabase avec la clé publique n'a plus accès aux tables.

## Exécuter les migrations

Les migrations doivent être exécutées via:
- Supabase CLI : `supabase db push`
- Manuellement via le SQL Editor de Supabase
- Via AdonisJS Lucid (si besoin de synchroniser)
