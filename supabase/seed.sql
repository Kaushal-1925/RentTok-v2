-- Rentok seed.sql
--
-- Application data seeding is script-driven (`pnpm db:seed` → apps/api/prisma/seed.ts) because
-- demo accounts must exist in Supabase Auth (GoTrue) before their `users` rows can reference
-- `auth_user_id`. Keeping user seeding in SQL would require duplicating GoTrue's password
-- hashing and identity tables.
--
-- This file is intentionally a no-op for the Supabase CLI seed hook.
SELECT 1;
