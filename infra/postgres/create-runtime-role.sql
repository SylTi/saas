-- Create the database role the API connects as, so that PostgreSQL enforces RLS.
--
-- Run it once per database, after the migrations, as the role that runs the migrations
-- (DB_USER). It must be allowed to create roles. psql prompts for the password:
--
--   psql "host=... dbname=... user=<DB_USER>" -v role=app_user \
--     -f infra/postgres/create-runtime-role.sql
--
-- Then configure the API and restart it:
--
--   DB_ENFORCE_RLS=true
--   DB_APP_USER=app_user
--   DB_APP_PASSWORD=<the password>
--
-- DB_USER stays the owner of the tables. From then on, run migrations with it:
--
--   node ace migration:run --connection=postgres_admin
--
-- To go back, remove DB_ENFORCE_RLS and restart.

\set ON_ERROR_STOP on

\prompt 'Password for the new role: ' password

BEGIN;

-- New roles are neither superuser nor BYPASSRLS; the function below verifies it
CREATE ROLE :"role" WITH LOGIN PASSWORD :'password';
SELECT app.grant_runtime_role(:'role');

COMMIT;
