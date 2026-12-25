-- Initialize dev database with non-superuser role for RLS enforcement
-- This script runs automatically when the postgres-dev container starts

-- Create application role (non-superuser)
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
    CREATE ROLE app_user WITH LOGIN PASSWORD 'app_password' NOSUPERUSER NOCREATEDB NOCREATEROLE;
  END IF;
END
$$;

-- Allow it to connect. Table privileges are granted by the migrations, through
-- app.grant_runtime_role(): no TRUNCATE (it ignores RLS) and no right to change the schema.
GRANT CONNECT ON DATABASE saas_dev TO app_user;

-- Log completion
DO $$ BEGIN RAISE NOTICE 'Dev database initialized with app_user role'; END $$;
