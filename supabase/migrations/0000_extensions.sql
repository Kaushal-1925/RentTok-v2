-- 0000_extensions.sql
-- Required PostgreSQL extensions. Idempotent. Must run as a superuser (postgis is not a trusted extension).
-- Applied by infra/scripts/db-migrate.sh (or Supabase SQL editor / supabase db push on hosted environments).

CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- Supabase role names (created by the local bootstrap; native on hosted Supabase).
-- Keeps the RLS layer functional even if the `public` schema was recreated.
GRANT USAGE ON SCHEMA public TO authenticated, anon;
