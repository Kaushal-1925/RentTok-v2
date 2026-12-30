-- Phase 7: private verification document metadata (path kept private; only the last four
-- characters of an optional ID number are stored) and admin tenancy dispute bookkeeping.
CREATE TYPE "verification_document_type" AS ENUM ('aadhaar', 'pan', 'passport', 'driving_license');

ALTER TABLE "profiles"
  ADD COLUMN "verification_document_type" "verification_document_type",
  ADD COLUMN "verification_document_path" TEXT,
  ADD COLUMN "verification_document_last4" VARCHAR(4),
  ADD COLUMN "verification_submitted_at" TIMESTAMPTZ(6),
  ADD COLUMN "verification_reviewed_at" TIMESTAMPTZ(6),
  ADD COLUMN "verification_review_note" TEXT;

ALTER TABLE "tenancies"
  ADD COLUMN "disputed_at" TIMESTAMPTZ(6),
  ADD COLUMN "dispute_reason" TEXT;
