-- Phase 5: allow a completed tenancy to record an actual end date on or before its
-- planned start date (e.g. completing an early-activated future tenancy). Pending and
-- active tenancies must still end strictly after their start date.
ALTER TABLE "tenancies" DROP CONSTRAINT "tenancies_end_date_check";
ALTER TABLE "tenancies"
  ADD CONSTRAINT "tenancies_end_date_check" CHECK (
    "end_date" IS NULL OR "end_date" > "start_date" OR "tenancy_status" = 'completed'
  );
