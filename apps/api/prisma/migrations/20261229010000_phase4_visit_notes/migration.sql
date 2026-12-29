-- Phase 4: optional reason/note recorded on visit rejection, reschedule and cancellation.
ALTER TABLE "property_visits"
  ADD COLUMN "response_note" TEXT,
  ADD COLUMN "cancellation_reason" TEXT;

-- One open (requested) visit per tenant for the same listing, date and slot.
CREATE UNIQUE INDEX "property_visits_open_slot_idx"
  ON "property_visits" ("tenant_id", "listing_id", "requested_date", "requested_time_slot")
  WHERE "status" = 'requested';
