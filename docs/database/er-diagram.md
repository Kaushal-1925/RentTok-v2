# Rentok — Database Design & ER Diagram (Phase 0)

PostgreSQL 18 + PostGIS 3.6 (Supabase Postgres in hosted environments). Schema authored with Prisma Migrate; extensions, RLS, and storage policies live in versioned SQL.

## 1. Conventions

- Primary keys: `uuid` default `gen_random_uuid()`.
- Timestamps: `timestamptz` (UTC). Date-only fields: `date` (`YYYY-MM-DD`).
- Money: `BIGINT` integer **paise**, column names suffixed `_paise` (e.g. `monthly_rent_paise`). Never floats. Currency `char(3)` default `'INR'`.
- Enums: native PostgreSQL enums (Prisma enums). Statuses use the exact values in the product spec.
- Emails: `citext` unique (case-insensitive). Phones: E.164 strings (`+91…`), unique when present (partial unique index). PIN: `varchar(6)` with check `^[1-9][0-9]{5}$` (India; country field allows future expansion).
- Soft deletion is not used for marketplace entities; `archived`/`cancelled` statuses carry lifecycle. `users.account_status='deleted'` anonymizes PII, keeps audit/referential integrity.
- Every multi-row business operation runs in one transaction and writes its `audit_logs` entries inside it.

## 2. ER diagram

```mermaid
erDiagram
    USERS ||--|| PROFILES : "has"
    USERS ||--o{ LISTINGS : "landlord publishes"
    LISTINGS ||--o{ LISTING_PHOTOS : "has"
    LISTINGS ||--o{ RENTABLE_UNITS : "offers"
    LISTINGS ||--o{ PROPERTY_VISITS : "receives"
    LISTINGS ||--o{ RENTAL_APPLICATIONS : "receives"
    LISTINGS ||--o{ FAVORITES : "saved in"
    LISTINGS ||--o{ CONVERSATIONS : "about"
    LISTINGS ||--o{ REPORTS : "reported in"
    RENTABLE_UNITS ||--o{ PROPERTY_VISITS : "targets"
    RENTABLE_UNITS ||--o{ RENTAL_APPLICATIONS : "targets"
    RENTABLE_UNITS ||--o{ TENANCIES : "leased by"
    USERS ||--o{ PROPERTY_VISITS : "tenant requests"
    USERS ||--o{ RENTAL_APPLICATIONS : "tenant submits"
    RENTAL_APPLICATIONS ||--o| TENANCIES : "accepted into"
    USERS ||--o{ TENANCIES : "tenant"
    USERS ||--o{ TENANCIES : "landlord"
    TENANCIES ||--o{ RENT_RECORDS : "monthly history"
    RENT_RECORDS ||--o| RENT_RECORDS : "replaces"
    CONVERSATIONS ||--o{ MESSAGES : "contains"
    USERS ||--o{ CONVERSATIONS : "tenant"
    USERS ||--o{ CONVERSATIONS : "landlord"
    USERS ||--o{ MESSAGES : "sends"
    USERS ||--o{ FAVORITES : "saves"
    TENANCIES ||--o{ REVIEWS : "eligible after completion"
    USERS ||--o{ REVIEWS : "writes"
    USERS ||--o{ NOTIFICATIONS : "receives"
    USERS ||--|| NOTIFICATION_PREFERENCES : "configures"
    USERS ||--o{ DEVICE_TOKENS : "registers"
    USERS ||--o{ REPORTS : "files"
    USERS ||--o{ AUDIT_LOGS : "acts in"
    USERS ||--o{ RENT_RECORDS : "reports"

    USERS {
        uuid id PK
        uuid auth_user_id UK "auth.users identity"
        citext email UK
        varchar phone UK "E.164 optional"
        enum role "tenant|landlord|both|admin"
        enum account_status "active|suspended|deleted"
        timestamptz created_at
        timestamptz updated_at
    }
    PROFILES {
        uuid user_id PK "FK -> users"
        varchar full_name
        text avatar_url
        text bio
        bool phone_verified
        bool email_verified
        enum verification_status "unverified|pending|verified|rejected"
        enum verification_document_type "aadhaar|pan|passport|driving_license"
        text verification_document_path
        varchar verification_document_last4 "last 4 chars only"
        timestamptz verification_submitted_at
        timestamptz verification_reviewed_at
        text verification_review_note
        timestamptz created_at
        timestamptz updated_at
    }
    LISTINGS {
        uuid id PK
        uuid landlord_id FK
        varchar title
        text description
        enum property_type
        enum listing_category "private_unit|shared_space|entire_property"
        varchar address_line "PRIVATE"
        varchar locality
        varchar landmark
        varchar city
        varchar district
        varchar state
        varchar postal_code
        char country "IN"
        float8 latitude "approximate in public API"
        float8 longitude "approximate in public API"
        geography location_geometry "Point 4326 GIST"
        bigint monthly_rent_paise
        bigint security_deposit_paise
        bigint maintenance_charge_paise
        enum maintenance_frequency
        char currency "INR"
        smallint bedrooms
        smallint bathrooms
        enum furnishing_status
        smallint floor_number
        smallint total_floors
        int area_sqft
        text_arr amenities "text[]"
        text house_rules
        jsonb tenant_preferences
        date available_from
        smallint minimum_stay_months
        smallint occupancy_limit
        bool utilities_included
        text utilities_notes
        enum status "draft…archived"
        text rejection_reason
        timestamptz published_at
        tsvector search_vector "generated, GIN"
        timestamptz created_at
        timestamptz updated_at
    }
    LISTING_PHOTOS {
        uuid id PK
        uuid listing_id FK
        text storage_path
        smallint display_order
        timestamptz created_at
    }
    RENTABLE_UNITS {
        uuid id PK
        uuid listing_id FK
        varchar label
        enum unit_type "entire_place|room"
        bigint monthly_rent_override_paise "nullable"
        smallint occupancy_limit "nullable"
        bool is_active
        timestamptz created_at
        timestamptz updated_at
    }
    PROPERTY_VISITS {
        uuid id PK
        uuid listing_id FK
        uuid unit_id FK "nullable"
        uuid tenant_id FK
        uuid landlord_id FK
        date requested_date
        varchar requested_time_slot
        date proposed_date "reschedule"
        varchar proposed_time_slot
        enum status "requested|accepted|rejected|rescheduled|cancelled|completed"
        text notes
        timestamptz created_at
        timestamptz updated_at
    }
    RENTAL_APPLICATIONS {
        uuid id PK
        uuid listing_id FK
        uuid unit_id FK "nullable → default unit"
        uuid tenant_id FK
        uuid landlord_id FK
        date proposed_move_in_date
        smallint proposed_duration_months
        bigint proposed_rent_paise
        text tenant_message
        enum application_status "pending|under_review|accepted|rejected|withdrawn|expired"
        text decision_note
        timestamptz decided_at
        timestamptz expires_at
        timestamptz created_at
        timestamptz updated_at
    }
    TENANCIES {
        uuid id PK
        uuid listing_id FK
        uuid unit_id FK
        uuid tenant_id FK
        uuid landlord_id FK
        uuid application_id FK "unique"
        date start_date
        date end_date "nullable = open-ended"
        bigint monthly_rent_paise
        bigint security_deposit_paise
        bigint maintenance_charge_paise
        enum maintenance_frequency
        jsonb terms "notice period, utilities, house rules snapshot"
        text agreement_document_path
        enum agreement_status "not_uploaded|uploaded|signed"
        enum tenancy_status "pending_agreement|active|completed|terminated|disputed"
        timestamptz disputed_at
        text dispute_reason
        timestamptz tenant_confirmed_at
        timestamptz landlord_confirmed_at
        timestamptz activated_at
        timestamptz terminated_at
        text termination_reason
        timestamptz created_at
        timestamptz updated_at
    }
    RENT_RECORDS {
        uuid id PK
        uuid tenancy_id FK
        bigint amount_paise
        char currency
        date rental_period_start
        date rental_period_end
        date payment_date
        enum payment_method "upi|bank_transfer|cash|cheque|other"
        varchar transaction_reference
        text receipt_path "private bucket"
        uuid reported_by FK
        enum acknowledgement_status "reported|acknowledged|disputed|cancelled"
        text notes
        text dispute_note
        uuid acknowledged_by FK "nullable"
        timestamptz acknowledged_at
        uuid replaces_record_id FK "nullable self-ref"
        timestamptz created_at
        timestamptz updated_at
    }
    CONVERSATIONS {
        uuid id PK
        uuid listing_id FK
        uuid tenant_id FK
        uuid landlord_id FK
        timestamptz last_message_at
        timestamptz created_at
    }
    MESSAGES {
        uuid id PK
        uuid conversation_id FK
        uuid sender_id FK
        text body
        text attachment_path "private bucket"
        timestamptz read_at
        timestamptz created_at
    }
    FAVORITES {
        uuid id PK
        uuid user_id FK
        uuid listing_id FK
        timestamptz created_at
    }
    REVIEWS {
        uuid id PK
        uuid tenancy_id FK
        uuid reviewer_id FK
        uuid reviewee_id FK
        smallint rating "1..5"
        text comment
        timestamptz created_at
    }
    NOTIFICATIONS {
        uuid id PK
        uuid user_id FK
        varchar type
        varchar title
        text body
        jsonb payload
        timestamptz read_at
        timestamptz created_at
    }
    NOTIFICATION_PREFERENCES {
        uuid user_id PK "FK -> users"
        jsonb prefs "per type: in_app, push"
        timestamptz updated_at
    }
    DEVICE_TOKENS {
        uuid id PK
        uuid user_id FK
        text token UK "FCM registration token"
        varchar platform "android|windows|macos|linux|ios"
        timestamptz created_at
        timestamptz updated_at
    }
    REPORTS {
        uuid id PK
        uuid reporter_id FK
        uuid listing_id FK "nullable"
        uuid reported_user_id FK "nullable"
        enum reason
        text description
        enum status "open|under_review|resolved|dismissed"
        text resolution_note
        uuid resolved_by FK "nullable"
        timestamptz created_at
        timestamptz updated_at
    }
    AUDIT_LOGS {
        uuid id PK
        uuid actor_id FK "nullable for system"
        varchar action
        varchar resource_type
        uuid resource_id
        jsonb metadata
        varchar request_id
        timestamptz created_at
    }
```

## 3. Table notes, constraints and indexes

### users / profiles
- `users.auth_user_id` unique, references the Supabase Auth user id (no cross-schema FK so local GoTrue and hosted Supabase both work; integrity enforced by provisioning flow + unique constraint). Index on `auth_user_id`.
- `users.email` unique (`citext`), `users.phone` partial unique where not null.
- `profiles.user_id` PK = FK → `users.id` ON DELETE CASCADE.
- `users.role`: `tenant | landlord | both | admin`. New registrations may choose `tenant` or `landlord` or `both`; `admin` set only via seed/system.

### listings
- FKs: `landlord_id → users.id` (RESTRICT). Partial index `(landlord_id, status)`.
- `status` enum: `draft | pending_review | active | paused | rented | rejected | archived`.
- Moderation counters (migration `20261229000000_listing_moderation_counters`): `view_count int NOT NULL DEFAULT 0` (incremented asynchronously on public detail reads) and `requires_review boolean NOT NULL DEFAULT false` (set when commercial fields are edited on an `active`/`paused` listing; cleared on admin approval; `resume` moves a paused listing back to `pending_review` while it is set).
- Checks: rent ≥ 0, deposit ≥ 0, maintenance ≥ 0, bedrooms ≥ 0, `area_sqft > 0` when present, `postal_code ~ '^[1-9][0-9]{5}$'` when country = 'IN', `minimum_stay_months >= 1` when present, `occupancy_limit >= 1`.
- `search_vector` is a stored generated column: `setweight(to_tsvector('simple', coalesce(title,'')),'A') || setweight(to_tsvector('simple', coalesce(locality,'')||' '||coalesce(city,'')||' '||coalesce(landmark,'')),'B') || setweight(to_tsvector('simple', coalesce(description,'')),'C')`. Not expressible in Prisma schema → added via raw SQL in the Prisma migration (`Unsupported("tsvector")` field in schema).
- Indexes: `GIN(search_vector)`, `GIN(amenities)`, `GIN(locality gin_trgm_ops)`, `GIN(city gin_trgm_ops)`, `GIST(location_geometry)`, btree `(status, city, monthly_rent_paise)`, `(status, available_from)`, `(status, property_type)`, `(status, created_at DESC, id DESC)` for keyset newest sort.
- `location_geometry geography(Point,4326)` maintained together with `latitude/longitude` in the listing service (raw SQL update) — `Unsupported("geography(Point,4326)")` in Prisma.
- `listing_category`: `private_unit | shared_space | entire_property` — describes the rental arrangement, complementing physical `property_type`.
- `property_type`: `single_room | shared_room | pg | independent_room | flat | shared_flat | entire_property` (configurable enum; UI maps labels).
- `amenities`: `text[]` validated against a server-side allowlist enum in DTOs; GIN containment queries.
- `tenant_preferences` jsonb shape: `{ preferred_tenant_types: ("family"|"bachelor"|"student"|"working_professional"|"any")[], notes?: string }`. Validated by DTO; no additional lifestyle flags.
- `maintenance_frequency`: `none | monthly | quarterly | semi_annual | annual | one_time`. `none` ⇒ maintenance not charged.

### listing_photos
- `UNIQUE (listing_id, display_order)` deferrable not needed — reordering done in transaction with temporary offset.
- Index `(listing_id, display_order)`.

### rentable_units (added table — required by business rule §9.1)
- Every listing has ≥ 1 unit; single-unit listings auto-create one `entire_place` unit labelled "Default" (hidden in UI unless multi-unit).
- `UNIQUE (listing_id, label)`.
- Effective rent = `COALESCE(unit.monthly_rent_override_paise, listing.monthly_rent_paise)`. Snapshot into applications/tenancies at creation.

### property_visits
- FKs to listing, optional unit, tenant (users), landlord (users); CHECK tenant_id <> landlord_id.
- Indexes: `(tenant_id, status, requested_date)`, `(landlord_id, status, requested_date)`, `(listing_id, created_at)`.
- Time slots: validated string enum (`morning_0900_1200`, `afternoon_1200_1500`, `evening_1500_1800`, `flexible`) — display labels in app.
- Migration `20261229010000_phase4_visit_notes`: `response_note text` (landlord rejection reason or reschedule note) and `cancellation_reason text` (optional cancel reason); tenant notes stay in `notes`. Partial unique index `property_visits_open_slot_idx` on `(tenant_id, listing_id, requested_date, requested_time_slot) WHERE status = 'requested'` prevents duplicate open visit requests (409 `DUPLICATE_VISIT`). The service also pre-checks and maps unique conflicts.

### rental_applications
- `unit_id` nullable; service resolves to the listing's default unit when the listing has exactly one unit, and requires an explicit unit choice when multi-unit.
- **Partial unique index** `UNIQUE (tenant_id, listing_id, COALESCE(unit_id, listing_id)) WHERE application_status IN ('pending','under_review')` — one active application per tenant per rentable unit. (Expression index with COALESCE; unit_id resolved before insert, so effectively `(tenant_id, unit_id)`.)
- Indexes: `(landlord_id, application_status, created_at DESC)`, `(tenant_id, created_at DESC)`, `(listing_id, application_status)`.
- `expires_at` set at creation (`now + APPLICATION_VALIDITY_DAYS`, default 14). Expiry job flips stale `pending|under_review` → `expired`.
- CHECK `proposed_duration_months >= 1`, `proposed_rent_paise >= 0`.

### tenancies
- `unit_id` NOT NULL, `application_id` UNIQUE (one tenancy per application).
- **Exclusion constraint** (raw SQL, requires `btree_gist`):
  ```sql
  ALTER TABLE tenancies ADD CONSTRAINT tenancies_unit_no_overlap
    EXCLUDE USING gist (
      unit_id WITH =,
      daterange(start_date, COALESCE(end_date, 'infinity'::date), '[)') WITH &&
    ) WHERE (tenancy_status IN ('pending_agreement','active'));
  ```
  Guarantees no overlapping pending or active tenancies on the same unit, including open-ended ones (`end_date IS NULL` → infinity). Conflicts surface as `23P01 exclusion_violation` (Prisma raises `PrismaClientUnknownRequestError` with `23P01` / `tenancies_unit_no_overlap` in the message; the service also handles Prisma known error codes P2002/P2004/P2010 for unique conflicts) → mapped to `409 TENANCY_CONFLICT` by `isTenancyConflictError`.
- Indexes: `(tenant_id, tenancy_status)`, `(landlord_id, tenancy_status)`, `(unit_id)` (GIST constraint creates its own), `(listing_id)`.
- `terms` jsonb snapshot: `{ notice_period_days, utilities: { electricity, water, internet }, house_rules, maintenance_included, ... }` — agreed values, versioned by updating before activation and recorded in `audit_logs`.
- CHECK `tenancies_end_date_check` (migration `20261229020000_phase5_tenancy_completion`: `end_date IS NULL OR end_date > start_date OR tenancy_status = 'completed'`; pending/active tenancies must still end strictly after their start date, while a completed tenancy may record an earlier actual end date); `monthly_rent_paise >= 0`, `security_deposit_paise >= 0`.
- Activation rule enforced in service: `tenancy_status='active'` only if both `tenant_confirmed_at` and `landlord_confirmed_at` are set; any terms change clears both before update. Phase 5 actions write `audit_logs` (`tenancy.updated|terms_confirmed|agreement_uploaded|activated|terminated|completed|expired`).

### rent_records
- FKs: `tenancy_id → tenancies`, `reported_by → users`, `acknowledged_by → users` nullable, `replaces_record_id → rent_records` nullable.
- Indexes: `(tenancy_id, rental_period_start DESC)`, `(acknowledgement_status)`.
- CHECK `amount_paise > 0`, `rental_period_end >= rental_period_start`.
- State machine: `reported → acknowledged | disputed | cancelled`; `disputed → acknowledged | cancelled` (admin/correction); `acknowledged` terminal except correction (→ cancelled + replacement). Nothing in the schema or code implies bank verification.

### conversations / messages
- `UNIQUE (listing_id, tenant_id, landlord_id)` on conversations; CHECK `tenant_id <> landlord_id`.
- Indexes: conversations `(tenant_id, last_message_at DESC)`, `(landlord_id, last_message_at DESC)`; messages `(conversation_id, created_at ASC, id)` for replay/cursor.
- Messages immutable (no update/delete endpoints); `read_at` set for recipient's messages on read.

### favorites, reviews
- favorites: `UNIQUE (user_id, listing_id)`, index `(user_id, created_at DESC)`.
- reviews: `UNIQUE (tenancy_id, reviewer_id)`; CHECK `rating BETWEEN 1 AND 5`; CHECK `reviewer_id <> reviewee_id`; service enforces tenancy `completed`, reviewer/reviewee are the tenancy parties. Index `(reviewee_id, created_at DESC)`.

### notifications, preferences, device tokens
- notifications index `(user_id, created_at DESC, id DESC)`, partial index `(user_id) WHERE read_at IS NULL`.
- `notification_preferences.prefs` jsonb: `{ "<type>": { "in_app": bool, "push": bool } }`; missing keys = defaults.
- `device_tokens.token` unique; index `(user_id)`.

### reports, audit_logs
- reports CHECK `listing_id IS NOT NULL OR reported_user_id IS NOT NULL`; indexes `(status, created_at)`, `(reporter_id)`.
- audit_logs indexes `(resource_type, resource_id, created_at DESC)`, `(actor_id, created_at DESC)`, `(created_at DESC)`; append-only (no update/delete code paths; revoke UPDATE/DELETE from API role in prod hardening).

## 4. Migration pipeline (single source of truth, ordered)

```
supabase/migrations/0000_extensions.sql        # postgis, pgcrypto, citext, pg_trgm, btree_gist (idempotent)
apps/api/prisma/migrations/<ts>_init/migration.sql   # Prisma Migrate DDL (tables, enums, FKs, uniques, indexes)
   └─ raw-SQL addenda appended in the same migration: generated tsvector + GIN/GIST/trgm indexes,
      CHECK constraints, exclusion constraint (not expressible in Prisma schema)
supabase/migrations/0001_rls.sql               # ENABLE ROW LEVEL SECURITY + policies (all envs)
supabase/migrations/0002_storage.sql           # Supabase Storage buckets + policies (hosted/Supabase envs only)
apps/api/prisma/migrations/20261229000000_listing_moderation_counters/migration.sql  # view_count, requires_review
apps/api/prisma/migrations/20261229010000_phase4_visit_notes/migration.sql  # property_visits.response_note, cancellation_reason, partial unique open-slot index
apps/api/prisma/migrations/20261229020000_phase5_tenancy_completion/migration.sql  # tenancies_end_date_check relaxed for completed early endings
```

- `prisma migrate deploy` applies Prisma migrations; `0000_extensions.sql` and `0001_rls.sql` are applied by `infra/scripts` (native stack, via psql; `0002_storage.sql` is skipped there) or `supabase db push` (Docker/Supabase stack).
- Prisma schema marks non-Prisma objects as `Unsupported(...)` and is never used to author them via `migrate dev` diffing them (documented in runbook; `prisma migrate dev` only for new Prisma-expressible changes, raw SQL edited into migration before commit).
- Seeding: `apps/api/prisma/seed.ts` (`pnpm db:seed`) creates GoTrue users (admin API) + `users`/`profiles` + demo listings in one idempotent run: 3 Bengaluru listings (multi-unit PG, shared flat, 2BHK) plus one active listing for each of the 21 non-Bengaluru cities in `apps/api/prisma/data/indian-cities.ts` (22-city reference list with state, district, PIN, locality, coordinates). All seed listings have deterministic ids (`00000000-0000-4000-8000-0000000011xx` / units `…21xx`). `supabase/seed.sql` contains only extension/bootstrap statements for Supabase CLI; demo passwords are env-driven test-only values.

## 5. RLS policy matrix (defense-in-depth)

RLS is enabled on every table. `rentok_api` (NestJS) owns objects and bypasses RLS. `anon` has **no** table policies. `authenticated` (only relevant if someone uses the Supabase anon key directly) gets read-only, ownership-scoped policies:

| Table | `authenticated` SELECT scope |
|---|---|
| users | own row |
| profiles | own row; other users' public card via curated `public_profiles` view (display name, avatar, verification badge) |
| listings | none directly; curated `public_listings` view (active listings only, no `address_line`/internal counters, coordinates rounded to 3 decimals) |
| listing_photos, rentable_units | rows of active listings via view / none directly |
| applications, visits, tenancies, rent_records | rows where caller is tenant or landlord participant (`auth.uid()` mapped through `users.auth_user_id`) |
| conversations, messages | conversations where caller is tenant or landlord; messages of those conversations |
| favorites, notifications, notification_preferences, device_tokens | own rows only |
| reviews | all (public) |
| reports, audit_logs | own reports only; audit_logs none |
| All tables | **no INSERT/UPDATE/DELETE policies** → direct client writes are impossible |

Storage policies (`0002_storage.sql`): `listing-photos` and `avatars` public read; private buckets have no anon/authenticated policies (signed URLs issued by NestJS only).

Policy verification: integration tests connect as `authenticated`/`anon` roles (set `request.jwt.claims`) and assert the matrix — including the critical scenarios (no cross-tenant application/tenancy/message/rent-record reads).

## 6. Availability invariant (summary)

1. Application accept → `BEGIN` → `SELECT … FROM rentable_units WHERE id = :unit FOR UPDATE` → check no `pending_agreement|active` tenancy overlapping `[start, COALESCE(end,'infinity'))` → update application → insert tenancy → insert audit log → `COMMIT`.
2. Backstop: `tenancies_unit_no_overlap` exclusion constraint. Both paths tested concurrently (two parallel accepts → exactly one commits, other gets `409 TENANCY_CONFLICT`).
3. Unconfirmed `pending_agreement` tenancies expire via job after `TENANCY_CONFIRMATION_TTL_DAYS` (default 7) → status `terminated` with reason `confirmation_expired`, releasing the unit; both parties notified.
