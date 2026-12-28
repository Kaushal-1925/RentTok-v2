-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "user_role" AS ENUM ('tenant', 'landlord', 'both', 'admin');

-- CreateEnum
CREATE TYPE "account_status" AS ENUM ('active', 'suspended', 'deleted');

-- CreateEnum
CREATE TYPE "verification_status" AS ENUM ('unverified', 'pending', 'verified', 'rejected');

-- CreateEnum
CREATE TYPE "property_type" AS ENUM ('single_room', 'shared_room', 'pg', 'independent_room', 'flat', 'shared_flat', 'entire_property');

-- CreateEnum
CREATE TYPE "listing_category" AS ENUM ('private_unit', 'shared_space', 'entire_property');

-- CreateEnum
CREATE TYPE "maintenance_frequency" AS ENUM ('none', 'monthly', 'quarterly', 'semi_annual', 'annual', 'one_time');

-- CreateEnum
CREATE TYPE "furnishing_status" AS ENUM ('unfurnished', 'semi_furnished', 'furnished');

-- CreateEnum
CREATE TYPE "listing_status" AS ENUM ('draft', 'pending_review', 'active', 'paused', 'rented', 'rejected', 'archived');

-- CreateEnum
CREATE TYPE "unit_type" AS ENUM ('entire_place', 'room');

-- CreateEnum
CREATE TYPE "visit_status" AS ENUM ('requested', 'accepted', 'rejected', 'rescheduled', 'cancelled', 'completed');

-- CreateEnum
CREATE TYPE "application_status" AS ENUM ('pending', 'under_review', 'accepted', 'rejected', 'withdrawn', 'expired');

-- CreateEnum
CREATE TYPE "agreement_status" AS ENUM ('not_uploaded', 'uploaded', 'signed');

-- CreateEnum
CREATE TYPE "tenancy_status" AS ENUM ('pending_agreement', 'active', 'completed', 'terminated', 'disputed');

-- CreateEnum
CREATE TYPE "payment_method" AS ENUM ('upi', 'bank_transfer', 'cash', 'cheque', 'other');

-- CreateEnum
CREATE TYPE "rent_acknowledgement_status" AS ENUM ('reported', 'acknowledged', 'disputed', 'cancelled');

-- CreateEnum
CREATE TYPE "report_reason" AS ENUM ('fraud', 'spam', 'misleading', 'harassment', 'inappropriate', 'other');

-- CreateEnum
CREATE TYPE "report_status" AS ENUM ('open', 'under_review', 'resolved', 'dismissed');

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "auth_user_id" UUID NOT NULL,
    "email" CITEXT NOT NULL,
    "phone" VARCHAR(16),
    "role" "user_role" NOT NULL DEFAULT 'tenant',
    "account_status" "account_status" NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "profiles" (
    "user_id" UUID NOT NULL,
    "full_name" VARCHAR(120) NOT NULL,
    "avatar_url" TEXT,
    "bio" TEXT,
    "phone_verified" BOOLEAN NOT NULL DEFAULT false,
    "email_verified" BOOLEAN NOT NULL DEFAULT false,
    "verification_status" "verification_status" NOT NULL DEFAULT 'unverified',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "profiles_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "listings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "landlord_id" UUID NOT NULL,
    "title" VARCHAR(160) NOT NULL,
    "description" TEXT NOT NULL,
    "property_type" "property_type" NOT NULL,
    "listing_category" "listing_category" NOT NULL,
    "address_line" VARCHAR(240) NOT NULL,
    "locality" VARCHAR(120) NOT NULL,
    "landmark" VARCHAR(160),
    "city" VARCHAR(120) NOT NULL,
    "district" VARCHAR(120) NOT NULL,
    "state" VARCHAR(120) NOT NULL,
    "postal_code" VARCHAR(10) NOT NULL,
    "country" CHAR(2) NOT NULL DEFAULT 'IN',
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "location_geometry" geography(Point,4326),
    "monthly_rent_paise" BIGINT NOT NULL,
    "security_deposit_paise" BIGINT NOT NULL DEFAULT 0,
    "maintenance_charge_paise" BIGINT NOT NULL DEFAULT 0,
    "maintenance_frequency" "maintenance_frequency" NOT NULL DEFAULT 'none',
    "currency" CHAR(3) NOT NULL DEFAULT 'INR',
    "bedrooms" SMALLINT,
    "bathrooms" SMALLINT,
    "furnishing_status" "furnishing_status" NOT NULL,
    "floor_number" SMALLINT,
    "total_floors" SMALLINT,
    "area_sqft" INTEGER,
    "amenities" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "house_rules" TEXT,
    "tenant_preferences" JSONB,
    "available_from" DATE NOT NULL,
    "minimum_stay_months" SMALLINT,
    "occupancy_limit" SMALLINT NOT NULL,
    "utilities_included" BOOLEAN NOT NULL DEFAULT false,
    "utilities_notes" TEXT,
    "status" "listing_status" NOT NULL DEFAULT 'draft',
    "rejection_reason" TEXT,
    "published_at" TIMESTAMPTZ(6),
    "search_vector" tsvector,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "listings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "listing_photos" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "listing_id" UUID NOT NULL,
    "storage_path" TEXT NOT NULL,
    "display_order" SMALLINT NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "listing_photos_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rentable_units" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "listing_id" UUID NOT NULL,
    "label" VARCHAR(80) NOT NULL,
    "unit_type" "unit_type" NOT NULL,
    "monthly_rent_override_paise" BIGINT,
    "occupancy_limit" SMALLINT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "rentable_units_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "property_visits" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "listing_id" UUID NOT NULL,
    "unit_id" UUID,
    "tenant_id" UUID NOT NULL,
    "landlord_id" UUID NOT NULL,
    "requested_date" DATE NOT NULL,
    "requested_time_slot" VARCHAR(32) NOT NULL,
    "proposed_date" DATE,
    "proposed_time_slot" VARCHAR(32),
    "status" "visit_status" NOT NULL DEFAULT 'requested',
    "notes" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "property_visits_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rental_applications" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "listing_id" UUID NOT NULL,
    "unit_id" UUID,
    "tenant_id" UUID NOT NULL,
    "landlord_id" UUID NOT NULL,
    "proposed_move_in_date" DATE NOT NULL,
    "proposed_duration_months" SMALLINT NOT NULL,
    "proposed_rent_paise" BIGINT NOT NULL,
    "tenant_message" TEXT,
    "application_status" "application_status" NOT NULL DEFAULT 'pending',
    "decision_note" TEXT,
    "decided_at" TIMESTAMPTZ(6),
    "expires_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "rental_applications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tenancies" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "listing_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "landlord_id" UUID NOT NULL,
    "application_id" UUID NOT NULL,
    "start_date" DATE NOT NULL,
    "end_date" DATE,
    "monthly_rent_paise" BIGINT NOT NULL,
    "security_deposit_paise" BIGINT NOT NULL DEFAULT 0,
    "maintenance_charge_paise" BIGINT NOT NULL DEFAULT 0,
    "maintenance_frequency" "maintenance_frequency" NOT NULL DEFAULT 'none',
    "terms" JSONB,
    "agreement_document_path" TEXT,
    "agreement_status" "agreement_status" NOT NULL DEFAULT 'not_uploaded',
    "tenancy_status" "tenancy_status" NOT NULL DEFAULT 'pending_agreement',
    "tenant_confirmed_at" TIMESTAMPTZ(6),
    "landlord_confirmed_at" TIMESTAMPTZ(6),
    "activated_at" TIMESTAMPTZ(6),
    "terminated_at" TIMESTAMPTZ(6),
    "termination_reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "tenancies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rent_records" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenancy_id" UUID NOT NULL,
    "amount_paise" BIGINT NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'INR',
    "rental_period_start" DATE NOT NULL,
    "rental_period_end" DATE NOT NULL,
    "payment_date" DATE NOT NULL,
    "payment_method" "payment_method" NOT NULL,
    "transaction_reference" VARCHAR(120),
    "receipt_path" TEXT,
    "reported_by" UUID NOT NULL,
    "acknowledgement_status" "rent_acknowledgement_status" NOT NULL DEFAULT 'reported',
    "notes" TEXT,
    "dispute_note" TEXT,
    "acknowledged_by" UUID,
    "acknowledged_at" TIMESTAMPTZ(6),
    "replaces_record_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "rent_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "conversations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "listing_id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "landlord_id" UUID NOT NULL,
    "last_message_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "conversations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "messages" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "conversation_id" UUID NOT NULL,
    "sender_id" UUID NOT NULL,
    "body" TEXT NOT NULL,
    "attachment_path" TEXT,
    "read_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "favorites" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "listing_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "favorites_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reviews" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenancy_id" UUID NOT NULL,
    "reviewer_id" UUID NOT NULL,
    "reviewee_id" UUID NOT NULL,
    "rating" SMALLINT NOT NULL,
    "comment" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reviews_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notifications" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "type" VARCHAR(64) NOT NULL,
    "title" VARCHAR(160) NOT NULL,
    "body" TEXT NOT NULL,
    "payload" JSONB,
    "read_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_preferences" (
    "user_id" UUID NOT NULL,
    "prefs" JSONB NOT NULL DEFAULT '{}',
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "notification_preferences_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "device_tokens" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "token" TEXT NOT NULL,
    "platform" VARCHAR(24) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "device_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reports" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "reporter_id" UUID NOT NULL,
    "listing_id" UUID,
    "reported_user_id" UUID,
    "reason" "report_reason" NOT NULL,
    "description" TEXT NOT NULL,
    "status" "report_status" NOT NULL DEFAULT 'open',
    "resolution_note" TEXT,
    "resolved_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "reports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "actor_id" UUID,
    "action" VARCHAR(80) NOT NULL,
    "resource_type" VARCHAR(60) NOT NULL,
    "resource_id" UUID,
    "metadata" JSONB,
    "request_id" VARCHAR(64),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_auth_user_id_key" ON "users"("auth_user_id");

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "users_phone_key" ON "users"("phone");

-- CreateIndex
CREATE INDEX "listings_landlord_id_status_idx" ON "listings"("landlord_id", "status");

-- CreateIndex
CREATE INDEX "listings_status_city_monthly_rent_paise_idx" ON "listings"("status", "city", "monthly_rent_paise");

-- CreateIndex
CREATE INDEX "listings_status_property_type_idx" ON "listings"("status", "property_type");

-- CreateIndex
CREATE INDEX "listings_status_available_from_idx" ON "listings"("status", "available_from");

-- CreateIndex
CREATE INDEX "listings_status_created_at_id_idx" ON "listings"("status", "created_at" DESC, "id");

-- CreateIndex
CREATE INDEX "listings_amenities_idx" ON "listings" USING GIN ("amenities");

-- CreateIndex
CREATE INDEX "listing_photos_listing_id_display_order_idx" ON "listing_photos"("listing_id", "display_order");

-- CreateIndex
CREATE UNIQUE INDEX "listing_photos_listing_id_display_order_key" ON "listing_photos"("listing_id", "display_order");

-- CreateIndex
CREATE INDEX "rentable_units_listing_id_is_active_idx" ON "rentable_units"("listing_id", "is_active");

-- CreateIndex
CREATE UNIQUE INDEX "rentable_units_listing_id_label_key" ON "rentable_units"("listing_id", "label");

-- CreateIndex
CREATE INDEX "property_visits_tenant_id_status_requested_date_idx" ON "property_visits"("tenant_id", "status", "requested_date");

-- CreateIndex
CREATE INDEX "property_visits_landlord_id_status_requested_date_idx" ON "property_visits"("landlord_id", "status", "requested_date");

-- CreateIndex
CREATE INDEX "property_visits_listing_id_created_at_idx" ON "property_visits"("listing_id", "created_at");

-- CreateIndex
CREATE INDEX "rental_applications_landlord_id_application_status_created__idx" ON "rental_applications"("landlord_id", "application_status", "created_at" DESC);

-- CreateIndex
CREATE INDEX "rental_applications_tenant_id_created_at_idx" ON "rental_applications"("tenant_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "rental_applications_listing_id_application_status_idx" ON "rental_applications"("listing_id", "application_status");

-- CreateIndex
CREATE INDEX "rental_applications_unit_id_application_status_idx" ON "rental_applications"("unit_id", "application_status");

-- CreateIndex
CREATE UNIQUE INDEX "tenancies_application_id_key" ON "tenancies"("application_id");

-- CreateIndex
CREATE INDEX "tenancies_tenant_id_tenancy_status_idx" ON "tenancies"("tenant_id", "tenancy_status");

-- CreateIndex
CREATE INDEX "tenancies_landlord_id_tenancy_status_idx" ON "tenancies"("landlord_id", "tenancy_status");

-- CreateIndex
CREATE INDEX "tenancies_listing_id_idx" ON "tenancies"("listing_id");

-- CreateIndex
CREATE INDEX "tenancies_unit_id_idx" ON "tenancies"("unit_id");

-- CreateIndex
CREATE INDEX "rent_records_tenancy_id_rental_period_start_idx" ON "rent_records"("tenancy_id", "rental_period_start" DESC);

-- CreateIndex
CREATE INDEX "rent_records_acknowledgement_status_idx" ON "rent_records"("acknowledgement_status");

-- CreateIndex
CREATE INDEX "conversations_tenant_id_last_message_at_idx" ON "conversations"("tenant_id", "last_message_at" DESC);

-- CreateIndex
CREATE INDEX "conversations_landlord_id_last_message_at_idx" ON "conversations"("landlord_id", "last_message_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "conversations_listing_id_tenant_id_landlord_id_key" ON "conversations"("listing_id", "tenant_id", "landlord_id");

-- CreateIndex
CREATE INDEX "messages_conversation_id_created_at_id_idx" ON "messages"("conversation_id", "created_at", "id");

-- CreateIndex
CREATE INDEX "favorites_user_id_created_at_idx" ON "favorites"("user_id", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "favorites_user_id_listing_id_key" ON "favorites"("user_id", "listing_id");

-- CreateIndex
CREATE INDEX "reviews_reviewee_id_created_at_idx" ON "reviews"("reviewee_id", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "reviews_tenancy_id_reviewer_id_key" ON "reviews"("tenancy_id", "reviewer_id");

-- CreateIndex
CREATE INDEX "notifications_user_id_created_at_id_idx" ON "notifications"("user_id", "created_at" DESC, "id" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "device_tokens_token_key" ON "device_tokens"("token");

-- CreateIndex
CREATE INDEX "device_tokens_user_id_idx" ON "device_tokens"("user_id");

-- CreateIndex
CREATE INDEX "reports_status_created_at_idx" ON "reports"("status", "created_at");

-- CreateIndex
CREATE INDEX "reports_reporter_id_idx" ON "reports"("reporter_id");

-- CreateIndex
CREATE INDEX "audit_logs_resource_type_resource_id_created_at_idx" ON "audit_logs"("resource_type", "resource_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "audit_logs_actor_id_created_at_idx" ON "audit_logs"("actor_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "audit_logs_created_at_idx" ON "audit_logs"("created_at" DESC);

-- AddForeignKey
ALTER TABLE "profiles" ADD CONSTRAINT "profiles_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "listings" ADD CONSTRAINT "listings_landlord_id_fkey" FOREIGN KEY ("landlord_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "listing_photos" ADD CONSTRAINT "listing_photos_listing_id_fkey" FOREIGN KEY ("listing_id") REFERENCES "listings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rentable_units" ADD CONSTRAINT "rentable_units_listing_id_fkey" FOREIGN KEY ("listing_id") REFERENCES "listings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "property_visits" ADD CONSTRAINT "property_visits_listing_id_fkey" FOREIGN KEY ("listing_id") REFERENCES "listings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "property_visits" ADD CONSTRAINT "property_visits_unit_id_fkey" FOREIGN KEY ("unit_id") REFERENCES "rentable_units"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "property_visits" ADD CONSTRAINT "property_visits_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "property_visits" ADD CONSTRAINT "property_visits_landlord_id_fkey" FOREIGN KEY ("landlord_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rental_applications" ADD CONSTRAINT "rental_applications_listing_id_fkey" FOREIGN KEY ("listing_id") REFERENCES "listings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rental_applications" ADD CONSTRAINT "rental_applications_unit_id_fkey" FOREIGN KEY ("unit_id") REFERENCES "rentable_units"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rental_applications" ADD CONSTRAINT "rental_applications_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rental_applications" ADD CONSTRAINT "rental_applications_landlord_id_fkey" FOREIGN KEY ("landlord_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenancies" ADD CONSTRAINT "tenancies_listing_id_fkey" FOREIGN KEY ("listing_id") REFERENCES "listings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenancies" ADD CONSTRAINT "tenancies_unit_id_fkey" FOREIGN KEY ("unit_id") REFERENCES "rentable_units"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenancies" ADD CONSTRAINT "tenancies_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenancies" ADD CONSTRAINT "tenancies_landlord_id_fkey" FOREIGN KEY ("landlord_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenancies" ADD CONSTRAINT "tenancies_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "rental_applications"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rent_records" ADD CONSTRAINT "rent_records_tenancy_id_fkey" FOREIGN KEY ("tenancy_id") REFERENCES "tenancies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rent_records" ADD CONSTRAINT "rent_records_reported_by_fkey" FOREIGN KEY ("reported_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rent_records" ADD CONSTRAINT "rent_records_acknowledged_by_fkey" FOREIGN KEY ("acknowledged_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rent_records" ADD CONSTRAINT "rent_records_replaces_record_id_fkey" FOREIGN KEY ("replaces_record_id") REFERENCES "rent_records"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_listing_id_fkey" FOREIGN KEY ("listing_id") REFERENCES "listings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_landlord_id_fkey" FOREIGN KEY ("landlord_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "messages" ADD CONSTRAINT "messages_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "messages" ADD CONSTRAINT "messages_sender_id_fkey" FOREIGN KEY ("sender_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "favorites" ADD CONSTRAINT "favorites_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "favorites" ADD CONSTRAINT "favorites_listing_id_fkey" FOREIGN KEY ("listing_id") REFERENCES "listings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_tenancy_id_fkey" FOREIGN KEY ("tenancy_id") REFERENCES "tenancies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_reviewer_id_fkey" FOREIGN KEY ("reviewer_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_reviewee_id_fkey" FOREIGN KEY ("reviewee_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "device_tokens" ADD CONSTRAINT "device_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reports" ADD CONSTRAINT "reports_reporter_id_fkey" FOREIGN KEY ("reporter_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reports" ADD CONSTRAINT "reports_listing_id_fkey" FOREIGN KEY ("listing_id") REFERENCES "listings"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reports" ADD CONSTRAINT "reports_reported_user_id_fkey" FOREIGN KEY ("reported_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reports" ADD CONSTRAINT "reports_resolved_by_fkey" FOREIGN KEY ("resolved_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- ============================================================================
-- Rentok raw-SQL addenda — appended to the initial Prisma migration.
-- Objects Prisma cannot express (generated tsvector column, geography sync trigger,
-- GIN/GIST/trgm indexes, CHECK constraints, partial unique index, exclusion constraint).
-- See docs/database/er-diagram.md sections 3–6 for rationale.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Full-text search: stored generated tsvector column + GIN index
-- ----------------------------------------------------------------------------
ALTER TABLE "listings" DROP COLUMN "search_vector";
ALTER TABLE "listings"
  ADD COLUMN "search_vector" tsvector
  GENERATED ALWAYS AS (
    setweight(to_tsvector('simple', coalesce("title", '')), 'A') ||
    setweight(
      to_tsvector(
        'simple',
        coalesce("locality", '') || ' ' || coalesce("city", '') || ' ' || coalesce("landmark", '')
      ),
      'B'
    ) ||
    setweight(to_tsvector('simple', coalesce("description", '')), 'C')
  ) STORED;

CREATE INDEX "listings_search_vector_idx" ON "listings" USING gin ("search_vector");

-- ----------------------------------------------------------------------------
-- 2. Spatial: maintain location_geometry from longitude/latitude + GIST index
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION "listings_sync_location_geometry"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW."location_geometry" := ST_SetSRID(ST_MakePoint(NEW."longitude", NEW."latitude"), 4326)::geography;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "listings_sync_location_geometry_trg"
  BEFORE INSERT OR UPDATE OF "latitude", "longitude" ON "listings"
  FOR EACH ROW EXECUTE FUNCTION "listings_sync_location_geometry"();

CREATE INDEX "listings_location_geometry_gist_idx" ON "listings" USING gist ("location_geometry");

-- ----------------------------------------------------------------------------
-- 3. Trigram indexes for locality/city matching and autocomplete
-- ----------------------------------------------------------------------------
CREATE INDEX "listings_locality_trgm_idx" ON "listings" USING gin ("locality" gin_trgm_ops);
CREATE INDEX "listings_city_trgm_idx" ON "listings" USING gin ("city" gin_trgm_ops);

-- ----------------------------------------------------------------------------
-- 4. CHECK constraints
-- ----------------------------------------------------------------------------
ALTER TABLE "listings"
  ADD CONSTRAINT "listings_monthly_rent_paise_check" CHECK ("monthly_rent_paise" >= 0),
  ADD CONSTRAINT "listings_security_deposit_paise_check" CHECK ("security_deposit_paise" >= 0),
  ADD CONSTRAINT "listings_maintenance_charge_paise_check" CHECK ("maintenance_charge_paise" >= 0),
  ADD CONSTRAINT "listings_bedrooms_check" CHECK ("bedrooms" IS NULL OR "bedrooms" >= 0),
  ADD CONSTRAINT "listings_bathrooms_check" CHECK ("bathrooms" IS NULL OR "bathrooms" >= 0),
  ADD CONSTRAINT "listings_area_sqft_check" CHECK ("area_sqft" IS NULL OR "area_sqft" > 0),
  ADD CONSTRAINT "listings_postal_code_india_check" CHECK ("country" <> 'IN' OR "postal_code" ~ '^[1-9][0-9]{5}$'),
  ADD CONSTRAINT "listings_minimum_stay_months_check" CHECK ("minimum_stay_months" IS NULL OR "minimum_stay_months" >= 1),
  ADD CONSTRAINT "listings_occupancy_limit_check" CHECK ("occupancy_limit" >= 1),
  ADD CONSTRAINT "listings_latitude_check" CHECK ("latitude" BETWEEN -90 AND 90),
  ADD CONSTRAINT "listings_longitude_check" CHECK ("longitude" BETWEEN -180 AND 180);

ALTER TABLE "property_visits"
  ADD CONSTRAINT "property_visits_distinct_parties_check" CHECK ("tenant_id" <> "landlord_id"),
  ADD CONSTRAINT "property_visits_requested_time_slot_check" CHECK (
    "requested_time_slot" IN ('morning_0900_1200', 'afternoon_1200_1500', 'evening_1500_1800', 'flexible')
  ),
  ADD CONSTRAINT "property_visits_proposed_time_slot_check" CHECK (
    "proposed_time_slot" IS NULL
    OR "proposed_time_slot" IN ('morning_0900_1200', 'afternoon_1200_1500', 'evening_1500_1800', 'flexible')
  );

ALTER TABLE "rental_applications"
  ADD CONSTRAINT "rental_applications_proposed_duration_months_check" CHECK ("proposed_duration_months" >= 1),
  ADD CONSTRAINT "rental_applications_proposed_rent_paise_check" CHECK ("proposed_rent_paise" >= 0),
  ADD CONSTRAINT "rental_applications_distinct_parties_check" CHECK ("tenant_id" <> "landlord_id");

-- One active (pending / under_review) application per tenant per rentable unit.
-- Single-unit listings resolve unit_id before insert, so COALESCE(unit_id, listing_id)
-- equals unit_id; the fallback keeps legacy/unit-less rows from bypassing the rule.
CREATE UNIQUE INDEX "rental_applications_active_per_tenant_unit_idx"
  ON "rental_applications" ("tenant_id", "listing_id", COALESCE("unit_id", "listing_id"))
  WHERE "application_status" IN ('pending', 'under_review');

ALTER TABLE "tenancies"
  ADD CONSTRAINT "tenancies_end_date_check" CHECK ("end_date" IS NULL OR "end_date" > "start_date"),
  ADD CONSTRAINT "tenancies_monthly_rent_paise_check" CHECK ("monthly_rent_paise" >= 0),
  ADD CONSTRAINT "tenancies_security_deposit_paise_check" CHECK ("security_deposit_paise" >= 0),
  ADD CONSTRAINT "tenancies_maintenance_charge_paise_check" CHECK ("maintenance_charge_paise" >= 0),
  ADD CONSTRAINT "tenancies_distinct_parties_check" CHECK ("tenant_id" <> "landlord_id");

-- No overlapping pending_agreement/active tenancies on the same rentable unit,
-- including open-ended tenancies (end_date IS NULL -> 'infinity').
ALTER TABLE "tenancies" ADD CONSTRAINT "tenancies_unit_no_overlap"
  EXCLUDE USING gist (
    "unit_id" WITH =,
    daterange("start_date", COALESCE("end_date", 'infinity'::date), '[)') WITH &&
  ) WHERE ("tenancy_status" IN ('pending_agreement', 'active'));

ALTER TABLE "rent_records"
  ADD CONSTRAINT "rent_records_amount_paise_check" CHECK ("amount_paise" > 0),
  ADD CONSTRAINT "rent_records_rental_period_check" CHECK ("rental_period_end" >= "rental_period_start");

ALTER TABLE "conversations"
  ADD CONSTRAINT "conversations_distinct_parties_check" CHECK ("tenant_id" <> "landlord_id");

ALTER TABLE "reviews"
  ADD CONSTRAINT "reviews_rating_check" CHECK ("rating" BETWEEN 1 AND 5),
  ADD CONSTRAINT "reviews_distinct_parties_check" CHECK ("reviewer_id" <> "reviewee_id");

ALTER TABLE "reports"
  ADD CONSTRAINT "reports_target_check" CHECK ("listing_id" IS NOT NULL OR "reported_user_id" IS NOT NULL);

-- ----------------------------------------------------------------------------
-- 5. Partial index: unread notifications per user
-- ----------------------------------------------------------------------------
CREATE INDEX "notifications_user_unread_idx" ON "notifications" ("user_id") WHERE "read_at" IS NULL;
