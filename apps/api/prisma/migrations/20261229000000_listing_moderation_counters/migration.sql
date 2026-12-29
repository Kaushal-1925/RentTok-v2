-- Phase 3: public listing view counter and commercial-edit re-review flag.
ALTER TABLE "listings"
  ADD COLUMN "view_count" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "requires_review" BOOLEAN NOT NULL DEFAULT false;
