# Rentok — Product Requirements (Phase 0)

## 1. Vision

Rentok is an India-first marketplace connecting people searching for monthly, long-term accommodation with landlords and property owners, plus lightweight post-agreement rental management (tenancies, optional rent records, rental history, reviews).

Rentok is a **marketplace and rental management platform** — not a bank, payment processor or legal authority.

## 2. Users and roles

| Role | Summary |
|---|---|
| Tenant | Searches, saves, contacts, books visits, applies, manages tenancies, records direct rent payments, reviews |
| Landlord | Publishes and manages listings, handles inquiries/visits/applications, manages tenancies, acknowledges or disputes rent records |
| Both | One account acting as tenant and landlord, with one-tap mode switch in the app |
| Administrator | Moderates listings, reviews reports and verification, suspends accounts, reads audit logs, views stats |

One account = one `users` row + one Supabase Auth identity. `role` is stored in the database and never taken from client input or JWT claims.

## 3. Rental model

- Monthly / long-term rentals only. No nightly or hotel-style booking.
- Property types: single room, shared room, PG-style accommodation, independent room, flat/apartment, shared flat, entire residential property.
- A listing describes a property; its rentable inventory is modelled as one or more **rentable units** (a flat, a specific room, a bed-space group). Single-unit listings get one implicit unit automatically. Tenancies always attach to a unit — this is how "one flat vs. each room inside it" never gets mixed up.
- Listing pricing fields: monthly rent, security deposit (one-time), maintenance charge + frequency (`none | monthly | quarterly | semi_annual | annual | one_time`), utilities included flag + notes. Recurring charges are always distinguished from one-time charges in the model and UI.
- Tenant-side preferences: bedrooms, furnishing (unfurnished / semi-furnished / furnished), amenities, available-from date, minimum stay, occupancy limit, preferred tenant types and house rules.
- Tenant-type / lifestyle preferences are limited to legally defensible fields (family / bachelor / student / working professional / any, occupancy limit) plus free-text house rules. Any further lifestyle-based filtering is deliberately excluded pending legal review.
- All monetary values are stored as integer **paise** (BIGINT); currency defaults to `INR`.

## 4. Core user journeys

1. Landlord registers → completes profile → creates listing (draft) → uploads photos → submits for review → admin approves → listing becomes `active`.
2. Tenant registers → searches by city/locality/PIN/map radius/budget/filters → views listing details (approximate location only) → saves favourites.
3. Tenant contacts landlord (conversation created per listing/tenant/landlord) and/or requests a property visit.
4. Tenant submits a rental application (proposed move-in date, duration, proposed rent, message).
5. Landlord reviews → accepts or rejects. Acceptance creates a **pending tenancy** with proposed terms (never an active tenancy).
6. Both parties confirm agreed terms (move-in date, duration, rent, deposit, maintenance, utilities, notice period, house rules); agreement document may be uploaded.
7. Tenancy becomes `active`. The unit is locked against overlapping tenancies.
8. Tenant pays rent directly to landlord. Tenant may record a payment (amount, period, date, method, reference, optional receipt). Landlord may acknowledge or dispute it. Records are explicitly unverified statements, not payment processing.
9. Tenancy is completed or terminated; both parties may review each other after a completed tenancy.
10. Listing goes `rented` / `paused` / `archived` as appropriate.

## 5. Payment model (hard constraints)

Rentok must **never**: collect rent, hold deposits, transfer funds, run escrow, charge rent via payment gateway, auto-debit, promise refunds, or claim to verify bank transfers.

Rent records are optional bookkeeping. States: `reported` (by tenant or landlord) → `acknowledged` | `disputed`; `cancelled` (by reporter or correction). A correction creates a replacement record linked to the cancelled original. Receipt uploads are tenant/landlord-supplied documents and are labelled as unverified. Recording rent is never a prerequisite for renting.

Mandatory UI disclaimer (verbatim baseline, shown in rent-record screens and forms):
> "Rentok does not process, collect or guarantee rent payments. Payments happen directly between tenant and landlord. Records here are self-reported and are not independently verified."

## 6. Business rules

### 6.1 Listing lifecycle

`draft → pending_review → active | rejected`; `active ↔ paused`; `active | paused → rented`; any non-archived → `archived`; `rejected → draft` (resubmission). Only `active` listings appear in public search. Edits to key commercial fields (rent, deposit, address) on an active listing require re-review.

### 6.2 Availability & conflict prevention

- A listing stays open for inquiries/applications while available; it may receive many applications.
- A unit can have at most one overlapping tenancy in `pending_agreement` or `active` status, enforced by a PostgreSQL exclusion constraint (`btree_gist` + `daterange`, open-ended = `infinity`) and by a transaction with row locking in the accept flow.
- Two simultaneous applications for the same unit: the first acceptance that commits wins; the second receives `409 TENANCY_CONFLICT`; losing pending applications stay actionable for other listings only, and the affected landlord sees conflicts explicitly.

### 6.3 Rental application lifecycle

`pending → under_review → accepted | rejected`; tenant may `withdraw` while `pending/under_review`; `expired` via background job when past validity (default 14 days, configurable). One active (`pending | under_review`) application per tenant per listing+unit — partial unique index; duplicates return `409 DUPLICATE_APPLICATION`.

Accepting an application (single DB transaction): verify caller is the listing's landlord → verify application state → lock unit → check conflicting tenancies → mark accepted → create `tenancies` row with `pending_agreement`, snapshotting proposed terms → notify tenant (persist then broadcast) → audit log.

### 6.4 Tenancy lifecycle

`pending_agreement → active → completed | terminated`; `disputed` reserved for unresolved payment/term disputes raised via admin. A pending tenancy activates only when **both** tenant and landlord have confirmed the stored terms (`tenant_confirmed_at`, `landlord_confirmed_at`). Changes to terms before activation reset both confirmations. Agreement documents are uploaded to private storage. On activation: unit is locked, listing may be marked `rented` when no other unit is available. Notice period, utility responsibilities and house rules are stored as terms, with state-specific legal requirements left configurable (no hardcoded state law).

### 6.5 Rent records

Reported by tenant or landlord of an active/completed tenancy. Landlord or tenant counterparty may acknowledge or dispute, never themselves. Dispute requires a note. Correction creates a new linked record and cancels the old one. Nothing here changes tenancy status automatically; disputes can be escalated to admin moderation.

### 6.6 Visits

Tenant requests date + slot; landlord accepts, rejects or proposes reschedule; tenant or landlord may cancel; either may mark completed. Only the two participants (and admin for moderation) can read a visit.

### 6.7 Reviews

Only after a tenancy reaches `completed`. One review per reviewer per tenancy, rating 1–5 + comment, reviewer and reviewee must be the tenancy's two parties. Public listing reviews show reviews where the reviewee is the listing's landlord.

### 6.8 Reports & moderation

Any authenticated user can report a listing or user (reason + description). Admin triages `open → under_review → resolved | dismissed` with an action note. All admin actions write `audit_logs` rows.

## 7. India-first localization

- Currency INR (₹), Indian digit grouping (`en_IN`), paise arithmetic.
- Phone `+91` validation (10-digit mobile, optional leading 0/+91), PIN code 6-digit validation (first digit 1–9).
- Structured address: house/flat, street, locality, landmark, city, district, state, PIN, country default `IN`. State/city data is data-driven (seeded master list), not hardcoded to one city.
- Timestamps stored UTC (`timestamptz`), displayed IST; dates as `YYYY-MM-DD`.
- Area in sq ft (sq m shown as secondary where helpful).
- No state-specific legal rules baked into code; notice period, deposit terms, agreement duration, maintenance and utility responsibility are configurable fields.

## 8. Non-goals (initial product)

- No payment processing, escrow, payouts, auto-debit or bank verification.
- No nightly/short-stay booking.
- No separate Next.js/web frontend; Flutter is the only client and targets **Android, iOS and Web** (plus optional desktop builds) from the same codebase.
- No independent legal validity of agreements on-platform; uploaded documents are records between parties.
- No lifestyle/discrimination-prone filters beyond lawful tenant-type fields.
- No in-app calls/voice; text chat only.

## 9. External dependencies (production only; local stubs provided)

| Capability | Production | Local development |
|---|---|---|
| Auth | Supabase Auth (hosted) | GoTrue native binary |
| SMS OTP | Indian SMS provider via Supabase Auth hooks | GoTrue test OTP / autoconfirm flag |
| Push | Firebase Cloud Messaging | Log-driver notification dispatch |
| Error monitoring | Sentry | Disabled (no DSN) |
| Object storage | Supabase Storage | Local disk driver with signed URLs |
| Database | Supabase Postgres + PostGIS | Portable Postgres + PostGIS (native process) |

## 10. Compliance checklist before public launch (not claims of compliance)

- Digital Personal Data Protection Act: notice/consent, data-retention schedule, grievance contact, breach process.
- Applicable state rent-control/tenancy law and stamp-duty/registration rules — informational only, state-configurable.
- Consumer protection and IT intermediary obligations (grievance officer, takedown process).
- Document handling/retention policy for ID proofs and agreements.
- Legal review of tenant-preference fields.

## 11. Assumptions awaiting confirmation

1. Listings require admin approval before going live (statuses `pending_review`/`rejected` imply this). A seeded admin account is provided for local development.
2. Application validity default 14 days, configurable by environment.
3. Phone OTP in local development uses GoTrue's test/autoconfirm mode; production SMS is out of scope for the initial build.
4. Seed data (clearly labelled demo accounts with test-only passwords) is allowed for local development and tests only.
