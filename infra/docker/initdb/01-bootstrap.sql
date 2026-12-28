-- Docker Compose bootstrap (runs once on first `db` container start):
-- creates the app role, the disposable test database, and the local auth.uid() shim.
-- Mirrors `pg_bootstrap()` in infra/scripts/lib.sh (native stack).

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'rentok_api') THEN
    CREATE ROLE rentok_api LOGIN PASSWORD 'rentok_dev_password';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'authenticated') THEN
    CREATE ROLE authenticated NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'anon') THEN
    CREATE ROLE anon NOLOGIN;
  END IF;
END
$$;

GRANT authenticated, anon TO rentok_api;

SELECT format('CREATE DATABASE %I OWNER %I', 'rentok_test', 'rentok_api')
  WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'rentok_test') \gexec

-- Runs against the default database (`rentok`) first, then the test database.
\c rentok
CREATE SCHEMA IF NOT EXISTS auth;
GRANT USAGE ON SCHEMA public TO authenticated, anon;
GRANT USAGE ON SCHEMA auth TO authenticated, anon;
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT COALESCE(
    NULLIF(current_setting('request.jwt.claim.sub', true), ''),
    (NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
  )::uuid
$$;
GRANT EXECUTE ON FUNCTION auth.uid() TO authenticated, anon;

\c rentok_test
CREATE SCHEMA IF NOT EXISTS auth;
GRANT USAGE ON SCHEMA public TO authenticated, anon;
GRANT USAGE ON SCHEMA auth TO authenticated, anon;
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT COALESCE(
    NULLIF(current_setting('request.jwt.claim.sub', true), ''),
    (NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
  )::uuid
$$;
GRANT EXECUTE ON FUNCTION auth.uid() TO authenticated, anon;
