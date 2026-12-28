-- 0001_rls.sql
-- Defense-in-depth row-level security for direct Supabase client access (PostgREST / anon key).
-- Rentok's NestJS API connects as the table owner (`rentok_api`), which bypasses RLS and is the
-- only write path. `authenticated` gets read-only, ownership-scoped visibility; `anon` gets none.
-- No INSERT/UPDATE/DELETE policies exist anywhere: direct client writes are impossible.
-- Applied on every environment after Prisma migrations and before 0002_storage.sql.

SET client_min_messages = warning;

-- ---------------------------------------------------------------------------
-- Helper: map auth JWT subject -> public.users.id (security definer avoids RLS recursion)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.current_user_id() RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT id FROM public.users WHERE auth_user_id = auth.uid()
$$;

REVOKE ALL ON FUNCTION public.current_user_id() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.current_user_id() TO authenticated;

-- ---------------------------------------------------------------------------
-- Enable RLS on every application table (18 tables)
-- ---------------------------------------------------------------------------
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.listings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.listing_photos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rentable_units ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.property_visits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rental_applications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenancies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rent_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.favorites ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.device_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------
-- Privileges: explicit per-table (PostGIS tables in `public` are left untouched)
-- ---------------------------------------------------------------------------
REVOKE ALL ON TABLE
  public.users, public.profiles, public.listings, public.listing_photos, public.rentable_units,
  public.property_visits, public.rental_applications, public.tenancies, public.rent_records,
  public.conversations, public.messages, public.favorites, public.reviews, public.notifications,
  public.notification_preferences, public.device_tokens, public.reports, public.audit_logs
FROM anon, authenticated;

-- Tables readable by authenticated users under RLS:
GRANT SELECT ON TABLE
  public.users, public.profiles, public.property_visits, public.rental_applications,
  public.tenancies, public.rent_records, public.conversations, public.messages,
  public.favorites, public.reviews, public.notifications, public.notification_preferences,
  public.device_tokens, public.reports
TO authenticated;

-- Intentionally NOT granted: listings, listing_photos, rentable_units (public data only via
-- curated views below) and audit_logs (never client-readable).

-- ---------------------------------------------------------------------------
-- Own-row policies
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS users_select_own ON public.users;
CREATE POLICY users_select_own ON public.users
  FOR SELECT TO authenticated
  USING (auth_user_id = auth.uid());

DROP POLICY IF EXISTS profiles_select_own ON public.profiles;
CREATE POLICY profiles_select_own ON public.profiles
  FOR SELECT TO authenticated
  USING (user_id = public.current_user_id());

DROP POLICY IF EXISTS favorites_select_own ON public.favorites;
CREATE POLICY favorites_select_own ON public.favorites
  FOR SELECT TO authenticated
  USING (user_id = public.current_user_id());

DROP POLICY IF EXISTS notifications_select_own ON public.notifications;
CREATE POLICY notifications_select_own ON public.notifications
  FOR SELECT TO authenticated
  USING (user_id = public.current_user_id());

DROP POLICY IF EXISTS notification_preferences_select_own ON public.notification_preferences;
CREATE POLICY notification_preferences_select_own ON public.notification_preferences
  FOR SELECT TO authenticated
  USING (user_id = public.current_user_id());

DROP POLICY IF EXISTS device_tokens_select_own ON public.device_tokens;
CREATE POLICY device_tokens_select_own ON public.device_tokens
  FOR SELECT TO authenticated
  USING (user_id = public.current_user_id());

DROP POLICY IF EXISTS reports_select_own ON public.reports;
CREATE POLICY reports_select_own ON public.reports
  FOR SELECT TO authenticated
  USING (reporter_id = public.current_user_id());

-- audit_logs: RLS enabled, no privileges, no policies -> invisible to clients.

-- ---------------------------------------------------------------------------
-- Participant-scoped policies (tenant or landlord of the row)
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS property_visits_select_participant ON public.property_visits;
CREATE POLICY property_visits_select_participant ON public.property_visits
  FOR SELECT TO authenticated
  USING (tenant_id = public.current_user_id() OR landlord_id = public.current_user_id());

DROP POLICY IF EXISTS rental_applications_select_participant ON public.rental_applications;
CREATE POLICY rental_applications_select_participant ON public.rental_applications
  FOR SELECT TO authenticated
  USING (tenant_id = public.current_user_id() OR landlord_id = public.current_user_id());

DROP POLICY IF EXISTS tenancies_select_participant ON public.tenancies;
CREATE POLICY tenancies_select_participant ON public.tenancies
  FOR SELECT TO authenticated
  USING (tenant_id = public.current_user_id() OR landlord_id = public.current_user_id());

DROP POLICY IF EXISTS rent_records_select_participant ON public.rent_records;
CREATE POLICY rent_records_select_participant ON public.rent_records
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.tenancies t
      WHERE t.id = rent_records.tenancy_id
        AND (
          t.tenant_id = public.current_user_id()
          OR t.landlord_id = public.current_user_id()
        )
    )
  );

DROP POLICY IF EXISTS conversations_select_participant ON public.conversations;
CREATE POLICY conversations_select_participant ON public.conversations
  FOR SELECT TO authenticated
  USING (tenant_id = public.current_user_id() OR landlord_id = public.current_user_id());

DROP POLICY IF EXISTS messages_select_participant ON public.messages;
CREATE POLICY messages_select_participant ON public.messages
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.conversations c
      WHERE c.id = messages.conversation_id
        AND (
          c.tenant_id = public.current_user_id()
          OR c.landlord_id = public.current_user_id()
        )
    )
  );

-- ---------------------------------------------------------------------------
-- Public read for reviews (written only through the API, after tenancy completion)
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS reviews_select_all ON public.reviews;
CREATE POLICY reviews_select_all ON public.reviews
  FOR SELECT TO authenticated
  USING (true);

-- ---------------------------------------------------------------------------
-- Curated views: the only way authenticated clients read public marketplace data
-- (do not expose address_line, exact coordinates, contact details, or non-active listings)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE VIEW public.public_profiles
WITH (security_barrier = true) AS
SELECT
  p.user_id,
  p.full_name,
  p.avatar_url,
  p.verification_status,
  p.created_at
FROM public.profiles p;

CREATE OR REPLACE VIEW public.public_listings
WITH (security_barrier = true) AS
SELECT
  l.id,
  l.landlord_id,
  l.title,
  l.description,
  l.property_type,
  l.listing_category,
  l.locality,
  l.landmark,
  l.city,
  l.district,
  l.state,
  l.postal_code,
  l.country,
  round(l.latitude::numeric, 2)::double precision AS approximate_latitude,
  round(l.longitude::numeric, 2)::double precision AS approximate_longitude,
  l.monthly_rent_paise,
  l.security_deposit_paise,
  l.maintenance_charge_paise,
  l.maintenance_frequency,
  l.currency,
  l.bedrooms,
  l.bathrooms,
  l.furnishing_status,
  l.floor_number,
  l.total_floors,
  l.area_sqft,
  l.amenities,
  l.house_rules,
  l.tenant_preferences,
  l.available_from,
  l.minimum_stay_months,
  l.occupancy_limit,
  l.utilities_included,
  l.utilities_notes,
  l.published_at,
  l.created_at,
  l.updated_at
FROM public.listings l
WHERE l.status = 'active';

CREATE OR REPLACE VIEW public.public_listing_photos
WITH (security_barrier = true) AS
SELECT
  ph.id,
  ph.listing_id,
  ph.storage_path,
  ph.display_order
FROM public.listing_photos ph
JOIN public.listings l ON l.id = ph.listing_id
WHERE l.status = 'active';

CREATE OR REPLACE VIEW public.public_rentable_units
WITH (security_barrier = true) AS
SELECT
  u.id,
  u.listing_id,
  u.label,
  u.unit_type,
  u.monthly_rent_override_paise,
  u.occupancy_limit,
  u.is_active
FROM public.rentable_units u
JOIN public.listings l ON l.id = u.listing_id
WHERE l.status = 'active' AND u.is_active;

REVOKE ALL ON TABLE
  public.public_profiles, public.public_listings, public.public_listing_photos, public.public_rentable_units
FROM anon, authenticated;

GRANT SELECT ON TABLE
  public.public_profiles, public.public_listings, public.public_listing_photos, public.public_rentable_units
TO authenticated;
