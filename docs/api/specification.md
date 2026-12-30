# Rentok — API Specification (Phase 0)

REST API, base path `/api/v1`. OpenAPI 3.1 is generated from NestJS DTOs (Swagger UI at `/docs`), exported to `packages/api-contracts/openapi.json`, and the Dart client (`packages/api-client`) is generated from that artifact. This document is the human-readable contract; the generated spec is authoritative for field-level schemas.

## 1. Conventions

### Envelope
Success (including collections):
```json
{ "data": { ... }, "meta": { } }
```
Collection `meta`: `{ "next_cursor": "string|null", "has_more": true|false }` (+ endpoint-specific extras like `total_estimate` only where cheap).

Error:
```json
{ "error": { "code": "VALIDATION_ERROR", "message": "Human readable, safe", "details": [ { "field": "email", "issue": "must be an email" } ] } }
```

### Error codes
| HTTP | Code | When |
|---|---|---|
| 400 | `VALIDATION_ERROR` | DTO/query validation failures |
| 400 | `INVALID_STATE_TRANSITION` | Action not allowed from current status |
| 401 | `UNAUTHORIZED` | Missing/invalid/expired token |
| 403 | `FORBIDDEN` | Not owner/participant/role; `ACCOUNT_SUSPENDED` |
| 404 | `NOT_FOUND` | Missing resource **or** no access (IDOR hiding) |
| 409 | `CONFLICT` | Generic uniqueness conflicts; domain-specific conflict codes are returned directly in `error.code`: `DUPLICATE_VISIT`, `DUPLICATE_APPLICATION`, `TENANCY_CONFLICT`, `ALREADY_EXISTS` |
| 413 | `PAYLOAD_TOO_LARGE` | Upload limits |
| 415 | `UNSUPPORTED_MEDIA_TYPE` | Upload type checks |
| 422 | `BUSINESS_RULE_VIOLATION` | Business-rule violations; domain codes in `error.code` include `SELF_VISIT`, `LISTING_NOT_ACTIVE`, `INVALID_UNIT`, `SELF_APPLICATION`, `MOVE_IN_DATE_UNAVAILABLE`, `UNIT_REQUIRED`, `NO_ACTIVE_UNIT`, `SELF_CONVERSATION`, plus e.g. review before completion, rent record on inactive tenancy |
| 429 | `RATE_LIMITED` | Throttle buckets |
| 500 | `INTERNAL_ERROR` | Sanitized; details only in logs/Sentry |

`details` may carry `{ code, field, issue }` items; never stack traces, SQL, or PII.

### Common rules
- Auth header: `Authorization: Bearer <supabase access token>`. Public endpoints marked `public`.
- IDs: UUID strings. Dates: `YYYY-MM-DD`. Timestamps: ISO-8601 UTC (`Z`). Money: integer paise fields (`*_paise`), `currency: "INR"`.
- Pagination: cursor only. `?limit=` (default 20, max 50) + `?cursor=` (opaque base64url; invalid cursor → 400). Sort-dependent keyset.
- Rate limits (initial): global 120 req/min/IP; `/auth/*` 10 req/min/IP; uploads 20 req/min/user; search 60 req/min/user.
- Every mutation returns the updated resource representation. `DELETE` where present returns `204` or archive result (documented per endpoint).
- Correlation: `x-request-id` accepted/echoed.

### Roles
`T` tenant, `L` landlord, `B` both, `A` admin, `auth` any authenticated user, `public` unauthenticated. A `both` account holds both capability sets; admin UI lives in a separate route area in the app (but same session).

## 2. Authentication (`/auth`)

Proxied to Supabase Auth (GoTrue). Response `data` for login/refresh/register is a session object: `{ access_token, refresh_token, token_type, expires_in, expires_at, user: { id, email, phone, role, profile: {...} } }`.

| Method | Path | Auth | Request → Response notes |
|---|---|---|---|
| POST | `/auth/register` | public | `{ email, password, full_name, phone?, role: "tenant"\|"landlord"\|"both" }` → creates GoTrue user + `users` + `profiles` atomically (compensated). 201 session. 409 if email/phone exists. |
| POST | `/auth/login` | public | `{ email, password }` → session. 401 invalid credentials; 403 `ACCOUNT_SUSPENDED`. |
| POST | `/auth/logout` | auth | Revokes GoTrue session (refresh token invalidated). 204. |
| POST | `/auth/refresh` | public | `{ refresh_token }` → new session. 401 invalid/expired. |
| POST | `/auth/forgot-password` | public | `{ email }` → 202 always (no account enumeration). Sends GoTrue recovery email/log locally. |
| POST | `/auth/reset-password` | public | `{ access_token (from recovery link), new_password }` → 200. |
| POST | `/auth/verify-phone` | auth | `{ phone }` → 202 triggers OTP (GoTrue). Local dev test OTP documented in runbook. |
| POST | `/auth/verify-phone/confirm` | auth | `{ phone, token }` → 200 sets `phone_verified=true`. |

Sessions are stored by Flutter in secure storage; refresh is single-flight on 401. Access tokens are validated by every route's guard (JWKS or local HS256).

## 3. Profiles

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/profiles/me` | auth | Own profile + user (`email, phone, role, account_status`) + `notification_preferences` summary. |
| PATCH | `/profiles/me` | auth | `{ full_name?, bio?, avatar? (multipart handled via /profiles/me/avatar later) , role?: "tenant"\|"landlord"\|"both" }` — role change allowed only among tenant/landlord/both; never to admin. |
| GET | `/profiles/:id` | auth | Public card: `{ id, full_name, avatar_url, bio, verification_status, member_since, role_public? ("landlord"\|"tenant"\|""), active_listings_count? }`. No email/phone. |

Public landlord profile payload for listing detail is embedded via `GET /listings/:id` (`landlord: { id, full_name, avatar_url, verification_status, member_since }`).

## 4. Listings

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/listings` | public | Collection for discovery (thin alias of `/search/listings` with defaults). |
| GET | `/listings/:id` | public | Active listing detail (public view). Non-active listings return 404 unless caller is owner/admin (owner gets full view incl. `status`, `rejection_reason`). Increments view counter (async, optional). |
| POST | `/listings` | L/B | Create `draft`. Body: title, description, property_type, listing_category, address fields (address_line, locality, landmark?, city, district, state, postal_code), latitude, longitude, monthly_rent_paise, security_deposit_paise, maintenance_charge_paise, maintenance_frequency, bedrooms?, bathrooms?, furnishing_status, floor_number?, total_floors?, area_sqft?, amenities[], house_rules?, tenant_preferences?, available_from, minimum_stay_months?, occupancy_limit, utilities_included, utilities_notes?, units?[{ label, unit_type, monthly_rent_override_paise?, occupancy_limit? }] (omitted ⇒ auto single unit). 201. |
| PATCH | `/listings/:id` | owner L/B | Update editable fields in `draft`/`pending_review`/`active`/`paused`/`rejected` (other statuses → 400 `INVALID_STATE_TRANSITION`). Commercial fields (property type, category, address/locality/landmark/city/district/state/postal_code, coordinates, rent, deposit, maintenance) edited on an `active` listing send it back to `pending_review` (`requires_review=true`, `published_at=null`); edited on a `paused` listing they set `requires_review=true` so the next `resume` returns it to `pending_review`. Non-commercial edits keep the current status. No-op patches return the current owner DTO. |
| DELETE | `/listings/:id` | owner L/B | `draft`/`rejected` → 204 hard delete (+ stored photo cleanup) unless any tenancy history exists (409 `TENANCY_HISTORY`), including after a `pending_agreement`/`active` tenancy (409 `ACTIVE_TENANCY`) or a `pending`/`under_review` application (409 `OPEN_APPLICATIONS`). `archived` → idempotent 204. `rented` → 204 and row is archived (record kept). `active`/`pending_review`/`paused` → 409 `INVALID_STATE_TRANSITION` (archive instead). |
| PATCH | `/listings/:id/status` | owner L/B (submit, pause, resume, archive) / admin (approve, reject) | Body `{ action: "submit"\|"pause"\|"resume"\|"archive"\|"approve"\|"reject", reason? }`. Invalid transitions → 400 `INVALID_STATE_TRANSITION` (details `code: invalid_transition`). `submit`: draft/rejected/paused→pending_review (requires ≥1 photo else 422 `PHOTOS_REQUIRED`, ≥1 active unit else 422; clears `published_at`/`rejection_reason`). `approve` (admin, DB-verified role): pending_review→active (sets `published_at`, clears `rejection_reason` and `requires_review`). `reject` (admin): pending_review→rejected (`reason` 3–500 chars, required). `pause`: active→paused. `resume`: paused→active, or →pending_review when `requires_review` is set. `archive`: any non-archived status→archived for owners (409 `ACTIVE_TENANCY` when a `pending_agreement`/`active` tenancy exists). `rented` is set by the future tenancy flow; owners may delete it as an archive. Every transition writes an audit log (`listing.submitted`, `listing.paused`, `listing.resumed`, `listing.archived`, `listing.approved`, `listing.rejected`). |
| GET | `/listings/:id/availability` | public | `{ listing_id, status, available_from, units: [ { unit_id, label, unit_type, is_available, next_available_date, effective_rent_paise } ] }` — availability only, no tenancy details. |
| POST | `/listings/:id/photos` | owner L/B | `multipart/form-data` `file` (+ optional `display_order` 0–14). File max 10 MB (`LIMIT_FILE_SIZE` → 413 `PAYLOAD_TOO_LARGE`); bytes sniffed by magic bytes for JPEG/PNG/WebP only (else 415 `UNSUPPORTED_MEDIA_TYPE`); corrupt images rejected 415. Processed **synchronously** with `sharp` into three WebP variants (`{listingId}/{photoId}.webp`, `_medium.webp` 800w, `_thumb.webp` 400w) in the `listing-photos` bucket. Max 15 photos/listing (422 `BUSINESS_RULE_VIOLATION`, details `code: PHOTO_LIMIT_REACHED`); explicit `display_order` already in use → 409 `CONFLICT` (`ALREADY_EXISTS`); omitted → max+1. 201 photo `{ id, listing_id, url, thumb_url, medium_url, display_order }`. Rate limited per user/IP (default 20/min). |
| DELETE | `/listings/:id/photos/:photoId` | owner L/B | Removes row + all three stored variants. 204; 404 when the photo is not on the listing; 400 when the listing status is not editable. |

**File serving (not in OpenAPI — raw binary):** `GET /api/v1/files/public/:bucket/*path` serves public buckets (`listing-photos`, `avatars`) with `Cache-Control: public, max-age=86400` and `X-Content-Type-Options: nosniff`; missing objects → 404. `GET /api/v1/files/signed/:bucket/*path?expires=&signature=` serves private objects via HMAC-SHA256 signed URLs (local driver) or redirects/serves through Supabase signed URLs — tampered/expired links → 403 `FORBIDDEN`.

**Public listing DTO (privacy):** `id, title, description, property_type, listing_category, locality, landmark, city, district, state, postal_code (first 3 digits + "•••"? — no: full PIN is acceptable publicly in India; kept), country, approx_latitude, approx_longitude (3-decimal rounded), monthly_rent_paise, security_deposit_paise, maintenance_charge_paise, maintenance_frequency, currency, bedrooms, bathrooms, furnishing_status, floor_number, total_floors, area_sqft, amenities, house_rules, tenant_preferences, available_from, minimum_stay_months, occupancy_limit, utilities_included, utilities_notes, status, published_at, photos[{ id, listing_id, url, thumb_url, medium_url, display_order }], landlord{...}, units summary, rating_summary{ avg, count }`. Never: `address_line`, exact lat/lng, landlord email/phone.

**Owner DTO** adds: full `address_line`, exact `latitude/longitude`, `rejection_reason`, `requires_review`, `views_count`, `favorites_count`, and all `units` (including inactive ones).
**Participants of an accepted application/active tenancy** receive exact address via the tenancy/application detail payload.

## 5. Search

`GET /search/listings` — public, cursor paginated.

| Param | Type | Notes |
|---|---|---|
| `q` | string | FTS over title/locality/city/description (websearch_to_tsquery, simple config) |
| `city`, `locality`, `postal_code` | string | Exact/trigram locality matching |
| `latitude`, `longitude`, `radius_km` | number | All three required together; PostGIS `ST_DWithin` (1–50 km) |
| `min_rent_paise`, `max_rent_paise` | int | Inclusive |
| `property_type` | enum, repeatable | e.g. `flat,independent_room` |
| `bedrooms` | int, repeatable | `0` allowed (studio/1RK) |
| `furnishing` | enum, repeatable | |
| `amenities` | string, repeatable | Must contain all (`@>`) |
| `available_from` | date | Listings available on/before date |
| `tenant_type` | enum | `family\|bachelor\|student\|working_professional` (matches `any` too) |
| `sort` | enum | `relevance` (default when `q`), `newest` (default otherwise), `price_asc`, `price_desc`, `distance` (requires lat/lng) |
| `limit`, `cursor` | | Pagination |

Only `status='active'` listings. Response items = public listing DTO + `distance_km?`. Invalid combos (e.g. lat without lng) → 400. `meta.facets` optional in v1.1 — not in initial contract.

## 6. Property visits

| Method | Path | Auth | Notes |
|---|---|---|---|
| POST | `/visits` | T/B | `{ listing_id, unit_id?, requested_date, requested_time_slot, notes? }` → `requested`. Listing must be active (`422 LISTING_NOT_ACTIVE`); tenant cannot be the landlord (`422 SELF_VISIT`); date not in past (`422` detail on `requested_date`); unit auto-resolved when the listing has a single active unit, optional otherwise (`422 INVALID_UNIT` for foreign/inactive units); no duplicate `requested` visit for same tenant+listing+date+slot (`409 DUPLICATE_VISIT`, enforced by partial unique index `property_visits_open_slot_idx`). 201. Landlord notified (`visit_created`). |
| GET | `/visits` | auth | Caller's visits (as tenant or landlord). Filters: `role=tenant\|landlord`, `status`, `listing_id`; cursor pagination on `(requested_date DESC, id DESC)` with `limit` (default 20, max 50). |
| GET | `/visits/:id` | participant | Full detail incl. `tenant`, `landlord`, `counterpart` public cards, `response_note` (reject reason or reschedule note) and `cancellation_reason`. Non-participant → 404. |
| PATCH | `/visits/:id` | participant | Landlord: `{ action: "accept" }` → `accepted`; `{ action: "reject", reason? }` → `rejected` (reason stored in `response_note`); `{ action: "reschedule", proposed_date, proposed_time_slot, note? }` → `rescheduled` (date not in past; note stored in `response_note`). Tenant: `{ action: "accept_reschedule" }` → `accepted` (adopts proposed date/slot into `requested_date`/`requested_time_slot` and clears proposed fields). Either participant: `{ action: "complete" }` on `accepted` → `completed`. Participant wrong role → 403; invalid transition → 400 `INVALID_STATE_TRANSITION`. |
| POST | `/visits/:id/cancel` | participant | Allowed from `requested/accepted/rescheduled` → `cancelled`. Optional `reason` stored in `cancellation_reason`. Returns 200 with updated visit. |

State machine: `requested → accepted | rejected | rescheduled | cancelled`; `rescheduled → accepted | rejected | cancelled`; `accepted → completed | cancelled`. Each transition: realtime `visit:updated` to both user rooms + in-app notification (preference-gated) + audit log (`visit.created|accepted|rejected|rescheduled|reschedule_accepted|completed|cancelled`). Responses use `response_note: string | null` and `cancellation_reason: string | null`; tenant notes remain in `notes`.

## 7. Rental applications

| Method | Path | Auth | Notes |
|---|---|---|---|
| POST | `/applications` | T/B (not the listing's landlord) | `{ listing_id, unit_id?, proposed_move_in_date, proposed_duration_months (1–60), proposed_rent_paise, tenant_message? (≤1500 chars) }` → `pending` with `expires_at = now + APPLICATION_VALIDITY_DAYS` (default 14). Listing active (`422 LISTING_NOT_ACTIVE`); self-application → `422 SELF_APPLICATION`; unit resolved (single active unit auto; multi-unit requires `unit_id` → `422 UNIT_REQUIRED`; no active unit → `422 NO_ACTIVE_UNIT`; foreign/inactive unit → `422 INVALID_UNIT`); `proposed_move_in_date >= max(today, available_from)` else `422 MOVE_IN_DATE_UNAVAILABLE`; duplicate active application for same tenant+unit → 409 `DUPLICATE_APPLICATION` (partial unique index + pre-check). 201; landlord notified (`application_created`); realtime `application:created`; audit `application.created`. |
| GET | `/applications` | auth | Caller's applications (as tenant and/or landlord). Filters: `role=tenant\|landlord`, `status`, `listing_id`; cursor on `(created_at DESC, id DESC)`. List items never include `exact_address`. |
| GET | `/applications/:id` | participant | Detail incl. listing summary, `tenant`/`landlord`/`counterpart` public cards, `tenant_message` (always for participants), and `exact_address` (full address + exact coordinates) only when `accepted` and caller is participant (else `null`). Non-participant → 404. |
| PATCH | `/applications/:id` | tenant (message/terms while `pending` only); landlord (mark `under_review`) | Tenant: `{ tenant_message?, proposed_move_in_date?, proposed_duration_months?, proposed_rent_paise? }` while `pending` only; non-pending edit → 400 `INVALID_STATE_TRANSITION`; cannot send `action`. Landlord: `{ action: "start_review" }` `pending → under_review` (and nothing else; tenant sending `start_review` → 403). |
| POST | `/applications/:id/accept` | listing landlord | Single transaction (`maxWait` 10s / timeout 20s): lock unit row (`FOR UPDATE`) → lock application row → re-verify state (`pending\|under_review`; else 400 `INVALID_STATE_TRANSITION`) → conflict check (tenancy on same unit with status `pending_agreement\|active` overlapping `[proposed_move_in_date, end_date]`, open-ended end counts) → application `accepted`, `decided_at` → create tenancy `pending_agreement` snapshotting terms (`start_date=proposed_move_in_date`, `end_date = leaseEndDate(start, duration)` = inclusive start + N months − 1 day, rent = unit override ?? listing rent, deposit/maintenance from listing, `terms = { house_rules, utilities_included, utilities_notes, minimum_stay_months, occupancy_limit, proposed_duration_months }`) → audit (`application.accepted`, `tenancy.created`) → notify tenant (`application_updated`, `tenancy_updated`) → realtime `application:updated` + `tenancy:updated`. Other applications remain as-is until tenant withdraws or they expire. Returns `{ application, tenancy }`. 409 `TENANCY_CONFLICT` on overlap or exclusion-constraint (`23P01`) violation. |
| POST | `/applications/:id/reject` | listing landlord | `{ reason? }` (stored in `decision_note`); from `pending\|under_review` → `rejected`. Tenant notified (`application_updated`); audit `application.rejected`. Returns 200 updated application. |
| POST | `/applications/:id/withdraw` | applicant tenant | From `pending\|under_review` → `withdrawn`. Landlord notified; audit `application.withdrawn`. Returns 200 updated application. |

Only the listing's landlord can accept/reject; tenant can never accept or reject (403; tested). Non-participants receive 404 on every application endpoint. Overdue `pending`/`under_review` applications are flipped to `expired` by the BullMQ expiry job (`audit application.expired`, actor null; idempotent).

State machine: `pending → under_review | accepted | rejected | withdrawn | expired`; `under_review → accepted | rejected | withdrawn | expired`. Audit actions: `application.created|updated|review_started|accepted|rejected|withdrawn|expired`.

## 8. Tenancies

**Phase 5 status: implemented** (`src/tenancies`, `GET /admin/tenancies`, expiry job). `POST /tenancies` is not exposed: tenancies arise only from `POST /applications/:id/accept` (documented deviation from the Phase 0 outline to guarantee the business invariant).

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/tenancies` | auth | Caller's tenancies (as tenant and/or landlord). Filters: `role=tenant\|landlord`, `status`; cursor `(created_at DESC, id DESC)`, `limit` default 20/max 50, `meta: { next_cursor, has_more, limit }`. Items are list-shape `TenancyDto`: listing summary, `unit_id`, `unit_label`, `monthly_rent_paise`, `security_deposit_paise`, `maintenance_charge_paise`, `maintenance_frequency`, `terms`, `start_date`/`end_date` (`null` = open-ended), `agreement_status`, `tenancy_status`, confirmation/activation/termination timestamps + `termination_reason`. Never includes exact address, contacts or agreement URL. A cursor not owned by the caller → 400 `VALIDATION_ERROR` (`invalid_cursor`). |
| GET | `/tenancies/:id` | participant or admin (DB role) | `TenancyDetailDto` = list fields + `exact_address`, `unit { id, label, unit_type }`, `tenant`/`landlord` public cards, `counterpart` (other party relative to caller; `null` for a non-party admin), `tenant_contact`/`landlord_contact` (`{ phone, email }`; phone is revealed once the tenancy exists), `counterpart_contact` (`null` for a non-party admin), `agreement_document_url` (short-lived signed URL, TTL 300 s; `null` when no document), and `rent_record_summary { total_count, total_amount_paise (all rows incl. cancelled), by_status { reported, acknowledged, disputed, cancelled } }`. Non-participant non-admin → 404. |
| PATCH | `/tenancies/:id` | participant (admin non-participant → 404) | Body may contain any of `start_date`, `end_date` (`YYYY-MM-DD` or `null`), `monthly_rent_paise`, `security_deposit_paise`, `maintenance_charge_paise`, `maintenance_frequency`, `terms` (object ≤ 10 KB). Empty body → 400 `VALIDATION_ERROR`; explicit `null` on non-nullable fields → 400. **`pending_agreement`:** updates editable terms; `end_date` must be after `start_date` or `null` (open-ended). Only actual value changes count — a no-op returns the current detail unchanged (no confirmation reset, audit, notification or realtime event); any real change clears both confirmations (`tenant_confirmed_at`, `landlord_confirmed_at`), audits `tenancy.updated` (`changed_fields`, `previous`, `new`, `confirmations_reset: true`), notifies the counterpart (`tenancy_updated`), emits realtime `tenancy:updated`, and returns the updated detail. Overlap with another `pending_agreement\|active` tenancy on the same unit → 409 `TENANCY_CONFLICT` (details field `start_date`). **`active`:** only `end_date` extension — must be non-null and later than the current end (null/equal/earlier → 400; open-ended tenancy → 422 `BUSINESS_RULE_VIOLATION` with `details[].code='open_ended'`; any other field → 400 `INVALID_STATE_TRANSITION` with field `tenancy_status`). Does not reset confirmations; audits `tenancy.updated` (`confirmations_reset: false`), notifies the counterpart (`Tenancy end date extended`), emits realtime. Overlap → 409 `TENANCY_CONFLICT` (details field `end_date`). `completed`/`terminated`/`disputed` → 400 `INVALID_STATE_TRANSITION`. Overlap pre-checks are inclusive (`[start_date, end_date]`), matching accept and the DB exclusion constraint (`[start_date, COALESCE(end_date,'infinity'))`, `23P01` mapped to the same 409). |
| POST | `/tenancies/:id/confirm-terms` | participant | `pending_agreement` only (else 400 `INVALID_STATE_TRANSITION`). Accepts JSON/empty body or `multipart/form-data` with optional `agreement` PDF (≤ 15 MB; magic bytes `%PDF-`; wrong type → 415 `UNSUPPORTED_MEDIA_TYPE`, too large → 413 `PAYLOAD_TOO_LARGE`, empty upload → 400 `VALIDATION_ERROR`). Document is stored privately at `agreement-documents/{tenancyId}/{uuid}.pdf` (`agreement_status='uploaded'`); re-uploading replaces it (previous object deleted after commit, newly written object removed on transaction failure). Sets caller's `tenant_confirmed_at`\|`landlord_confirmed_at`. When both are confirmed: `tenancy_status='active'`, `activated_at=now()`, `agreement_status='signed'` if a document exists (uploaded now or previously) else remains `not_uploaded`, and the listing moves to `rented` when all of its active units are locked. Notifications: counterpart `Tenancy terms confirmed` on the first confirmation, both parties `Tenancy activated` on activation. Audits `tenancy.terms_confirmed`, plus `tenancy.agreement_uploaded` when a document is uploaded and `tenancy.activated` on activation. Realtime `tenancy:updated` to both participants. 200. |
| POST | `/tenancies/:id/terminate` | participant | `{ reason }` trimmed 3–500 chars (else 400 `VALIDATION_ERROR`). From `active` (notification `Tenancy terminated`) or `pending_agreement` (cancel; notification `Tenancy cancelled`); other statuses → 400 `INVALID_STATE_TRANSITION`. Sets `tenancy_status='terminated'`, `terminated_at`, `termination_reason`; releases the listing `rented → active` when at least one active unit is free; notifies both parties; audit `tenancy.terminated` (reason, previous/status, `listing_status_change`); realtime. The other party may be notified without prior consent — one participant may terminate/cancel with a recorded reason. 200. |
| POST | `/tenancies/:id/complete` | participant | `active` only (else 400 `INVALID_STATE_TRANSITION`). Sets `tenancy_status='completed'` and `end_date = LEAST(today UTC, planned end)` (or today when open-ended; a completed early ending may be on/before `start_date`). Releases the listing like terminate; both parties notified (`Tenancy completed`); audit `tenancy.completed`; realtime. Enables reviews (Phase 7). 200. |

State machine: `pending_agreement → active` (both confirm) `| terminated` (cancel/expiry); `active → completed | terminated`. Phase 7 adds admin-only `active|completed → disputed` (`POST /admin/tenancies/:id/dispute`) and `disputed → active|completed|terminated` (`POST /admin/tenancies/:id/resolve`); restoring `active` re-checks unit overlap and listing occupancy, while `completed|terminated` release the listing. `TenancyDto`/`TenancyDetailDto` expose `disputed_at` and `dispute_reason`.

**Confirmation expiry job:** BullMQ scheduler `expiry:tenancies` enqueues job `expire-tenancies` every 10 minutes (in-process worker; disabled when `NODE_ENV=test` or `RENTOK_EXPORT=1`). `TenanciesService.expireUnconfirmedTenancies(now?)` terminates `pending_agreement` tenancies with `created_at <= now - TENANCY_CONFIRMATION_TTL_DAYS` (default 7) while either confirmation is null: `tenancy_status='terminated'`, `terminated_at=now`, `termination_reason='confirmation_expired'`; releases the listing if available; notifies both parties (`Tenancy confirmation expired`); audit `tenancy.expired` (actor null; metadata includes `cutoff` and `listing_status_change`); idempotent via conditional `updateMany`, returns the expired count. Realtime events are emitted after commit.

**Audit actions:** `tenancy.updated`, `tenancy.terms_confirmed`, `tenancy.agreement_uploaded`, `tenancy.activated`, `tenancy.terminated`, `tenancy.completed`, `tenancy.expired`. All tenancy notifications use type `tenancy_updated`; realtime `tenancy:updated` carries `{ tenancy: TenancyDto }` to both participants' `user:{id}` rooms.

## 9. Rent records

All endpoints under tenancy for creation/listing, top-level for item actions. Participation required on every call.

| Method | Path | Auth | Notes |
|---|---|---|---|
| POST | `/tenancies/:id/rent-records` | participant of tenancy (status `active` or `completed`) | `{ amount_paise > 0, rental_period_start, rental_period_end (≥ start), payment_date (not future), payment_method, transaction_reference?, notes?, receipt? (multipart optional PDF/JPG/PNG) }` → `reported`, `reported_by=caller`. Counterpart notified (`rent_record_updated`). 201. |
| GET | `/tenancies/:id/rent-records` | participant | List, cursor `(rental_period_start DESC, id DESC)`, optional `status` filter. |
| GET | `/rent-records/:id` | participant | Detail incl. signed receipt URL (short-lived). |
| POST | `/rent-records/:id/acknowledge` | participant who is **not** `reported_by` | `reported|disputed → acknowledged`; sets `acknowledged_by/at`. Notifies reporter. |
| POST | `/rent-records/:id/dispute` | participant who is **not** `reported_by` | `{ note (required) }`; `reported → disputed`. Reporter notified. |
| POST | `/rent-records/:id/correct` | original reporter | `{ ...same fields as create, notes required }` → original `cancelled`, new record `reported` with `replaces_record_id`. Notifies counterpart. |

No payment-collection/verification endpoints exist. Every rent-record detail includes the verbatim `disclaimer`: `Rentok does not process, collect or guarantee rent payments. Payments happen directly between tenant and landlord. Records here are self-reported and are not independently verified.` The API never returns a `verified` flag; status is limited to `acknowledgement_status` (`reported|acknowledged|disputed|cancelled`). `receipt_url` is a 300 s signed URL; private `rent-receipts` objects are only reachable through it. A `POST /rent-records/:id/correct` response is `200` with the replacement record (`replaces_record_id` set); the original row becomes `cancelled`.

## 10. Conversations & messages

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/conversations` | auth | Caller's conversations, cursor `(last_message_at DESC NULLS LAST, id DESC)` (manual keyset, `NULLS LAST`); items: listing summary, counterpart public card, last message preview (`body` collapsed/truncated to 160 chars incl. `…`), unread count. `meta` includes `limit`. |
| POST | `/conversations` | T/B (tenant side) | `{ listing_id, message? }` → find-or-create by unique `(listing_id, tenant_id, landlord_id)`; tenant must not be listing landlord (`422 SELF_CONVERSATION`); new conversation requires active listing + active landlord (`422 LISTING_NOT_ACTIVE` where applicable). Optional first message (1..4000 trimmed chars) persisted + notification/event. Existing conversation returned 200 even if the listing is no longer active; any `message` in the repeat request is ignored. 201 created / 200 existing. Audit `conversation.created`. |
| GET | `/conversations/:id/messages` | participant | Cursor history by default `(created_at DESC, id DESC)`, `limit` default 50 max 100, `meta.direction: "desc"`; supports `?after=<messageId>` (or ascending cursor) for reconnect resync returning messages after the anchor ascending (`meta.direction: "asc"`). Both `after` and `cursor` together, or an unknown anchor, → 400 `VALIDATION_ERROR`. Non-participant → 404. |
| POST | `/conversations/:id/messages` | participant | **Phase 4 body-only:** `{ body: string }` (1..4000 chars after trim; whitespace-only → 400) → persists, updates `last_message_at`, notifies counterpart (`message_new`, preference-gated), emits realtime `message:new` + `notification:new`. 201 message `{ id, conversation_id, sender_id, body, attachment_path: null, read_at, created_at, is_read }`. Attachments (multipart to `chat-attachments`) are deferred. |
| POST | `/conversations/:id/read` | participant | Marks counterpart messages in the conversation as read (optionally up to `message_id`; unknown anchor → 400 `VALIDATION_ERROR`); emits `message:read` after commit. Returns `{ unread_count }` = caller's remaining unread messages (not necessarily 0 after a partial read). 200. |

Conversation list/message reads are participant-scoped (non-participant 404). Each message does not write an audit log; only `conversation.created` is audited.

Socket.IO (namespace `/chat`): handshake JWT in `auth.token` (or `Authorization: Bearer` header), verified with the same HTTP JWT verifier; suspended accounts are rejected with `{ code: "ACCOUNT_SUSPENDED", status: 403 }`, missing/invalid/expired tokens are rejected. On connect the socket joins `user:{userId}`. Client emits `conversation:join { conversationId }` (UUID) — server checks DB participation and acks `{ ok: true, conversation_id }` (validation error `{ ok: false, error: { code, message } }`, non-participant/unknown `NOT_FOUND`). Joined sockets receive `message:new` and `message:read`; `typing:start|stop { conversationId }` (participation re-checked in DB, join not required) is relayed to the other room members as `{ conversation_id, user_id }` excluding the sender. Reconnect = re-auth → rejoin conversation → REST resync via `GET /conversations/:id/messages?after=<lastMessageId>`.

## 11. Favorites

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/favorites` | auth | Caller's saved listings as public listing DTOs + `favorited_at` + `is_available` (true when the listing is `active` and its landlord is active; paused/rejected/etc. favorites remain listed with `is_available=false`); cursor `(created_at DESC, id DESC)` keyed on the favorite id, limit default 20/max 50. A foreign or malformed cursor → 400 (`invalid_cursor`). |
| POST | `/favorites/:listingId` | auth | Idempotent: creates (201) or returns existing (200). Listing must exist and be publicly visible (`active` with active landlord) — otherwise 404; owners may also save their own unpublished listings (returned with `is_available=false`). |
| DELETE | `/favorites/:listingId` | auth | Idempotent 204. |

## 12. Reviews

| Method | Path | Auth | Notes |
|---|---|---|---|
| POST | `/reviews` | participant of a `completed` tenancy | `{ tenancy_id, rating (1–5), comment? (≤1000) }`; reviewee derived server-side (the other party) — never client-supplied. Duplicate → 409. Tenancy not completed → 422 `BUSINESS_RULE_VIOLATION`. 201. |
| GET | `/listings/:id/reviews` | public | Reviews received by the listing's landlord, cursor `(created_at DESC, id DESC)`; items: rating, comment, reviewer public card (`first name + initial` style: `full_name` shortened client-side? API returns `reviewer: { display_name, avatar_url? }`), created_at, tenancy duration months. |
| GET | `/users/:id/reviews` | auth | Reviews received by a user (rental history reputation). |

## 13. Notifications

**Phase 6 status (implemented):** `NotificationsService.create(input, tx)` persists rows inside the caller's transaction, skipping when `notification_preferences.prefs[type].in_app` is false (default true). After commit, `NotificationsService.deliver(notification)` emits `notification:new` via the realtime bridge and enqueues a BullMQ `push` job (`send-push`); the worker re-checks the recipient's push preference (default true), sends through FCM (HTTP v1, RS256 service account from `FCM_SERVICE_ACCOUNT_JSON`) or the log driver when FCM is not configured, and removes invalid FCM tokens scoped to the user. Push enqueue/worker is disabled in tests and OpenAPI export. All notification REST endpoints are caller-scoped; `payload` is returned as an object or `null`.

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/notifications` | auth | Caller's notifications, cursor `(created_at DESC, id DESC)`, limit default 20/max 50; optional strict-boolean `?unread=true`, `?after=<id>` resync (ascending, `meta.direction: "asc"` vs `"desc"`). `after` + `cursor` → 400 field `after` code `conflict`; invalid/foreign anchor → 400 code `invalid_after`; malformed cursor → `invalid_cursor`. Resync pagination must pass only `cursor`. |
| GET | `/notifications/unread-count` | auth | `{ count }` for badges. |
| POST | `/notifications/:id/read` | owner | Sets `read_at` (idempotent). Returns updated item; unknown/foreign → 404. |
| POST | `/notifications/read-all` | auth | Marks all unread read. Returns `{ updated }`. |
| GET | `/notifications/preferences` | auth | `{ defaults, types: { "<type>": { in_app, push } } }` for the caller (stored values merged over defaults, partial flags preserved). |
| PATCH | `/notifications/preferences` | auth | Partial upsert of per-type flags. Validation: unknown type `types.<key>` `unknown_type`, non-object `invalid_type`, unknown flag `types.<key>.<prop>` `unknown_field`, non-boolean `invalid_type`, empty type object `empty`; `types: {}` is a 200 no-op. |
| POST | `/notifications/device-tokens` | auth | `{ token, platform }` upsert by unique token; reassigns ownership/platform. Platforms: `android`, `ios`, `web`, `windows`, `macos`, `linux`. 201 new / 200 existing. |
| DELETE | `/notifications/device-tokens/:token` | owner | 204 idempotent; scoped to caller's tokens. |

Socket.IO namespace `/notifications`: server emits `notification:new` to `user:{id}` room. Namespace `/applications`: `application:created`, `application:updated`, `visit:updated`, `tenancy:updated` to participant `user:{id}` rooms. Both namespaces require the same JWT handshake auth/suspension checks as `/chat`, auto-join `user:{id}`, accept no client joins, and fan out events published on Redis channel `rentok:realtime:events` (persist-then-broadcast).

## 14. Reports

| Method | Path | Auth | Notes |
|---|---|---|---|
| POST | `/reports` | auth | `{ listing_id? , reported_user_id?, reason: "fraud"\|"spam"\|"misleading"\|"harassment"\|"inappropriate"\|"other", description (10..2000) }` — at least one target, not self, target exists. 201. |
| GET | `/reports/me` | auth | Caller's submitted reports with status (cursor). |

## 15. Administration (`/admin`, all `A` + audit-logged)

| Method | Path | Notes |
|---|---|---|
| GET | `/admin/stats` | `{ users{total,active,suspended}, listings{total,active,pending_review}, applications{total,by_status}, tenancies{active,completed}, reports{open}, new_users_7d, new_listings_7d }` |
| GET | `/admin/users` | Filters `role, status, q(email/phone/name)`; cursor. Never returns password/auth secrets; exposes `auth_user_id` only to admin UI for support. |
| GET | `/admin/users/:id` | Detail + recent audit entries. |
| POST | `/admin/users/:id/suspend` | `{ reason }` (not self, not other admins). Kills sessions (GoTrue admin) + blocks API. |
| POST | `/admin/users/:id/reactivate` | Clears suspension. |
| POST | `/admin/users/:id/role` | `{ role: "tenant"\|"landlord"\|"both" }` — never grants/removes `admin` via API; admin role managed by seed/ops. `PATCH` is supported as an alias. |
| GET | `/admin/listings` | Filters `status` (default `pending_review`), `city` (case-insensitive exact), `q` (contains over title/description/locality); cursor `(created_at DESC, id DESC)`; full owner view incl. exact address; admin role re-checked from DB. |
| POST | `/admin/listings/:id/approve` | 200 owner DTO; `pending_review → active` (sets `published_at`, clears `requires_review`/`rejection_reason`). |
| POST | `/admin/listings/:id/reject` | 200 owner DTO; `{ reason }` 3–500 chars required; `pending_review → rejected` (sets `rejection_reason`, clears `published_at`). |
| POST | `/admin/listings/:id/archive` | 200 owner DTO; emergency takedown `{ reason }` 3–500 chars; any non-archived → `archived` (400 `INVALID_STATE_TRANSITION` when already archived); audit `listing.archived` with `by: admin`. |
| GET | `/admin/verifications` | Pending verification queue, oldest submission first, cursor paginated. Each item includes a fresh 300 s signed `document_url` for the private `verification-documents` object (never a public URL). |
| POST | `/admin/verifications/:userId/review` | `{ decision: "verified"\|"rejected", note? }`; only pending profiles; audits `verification.reviewed` and notifies the user (`account_action`). Documents are viewed through short-lived signed URLs only. |
| GET | `/admin/reports` | Filter `status, reason`; cursor. |
| PATCH | `/admin/reports/:id` | `{ status: "under_review"\|"resolved"\|"dismissed", resolution_note? }`; may chain suspend/archive actions manually. |
| GET | `/admin/audit-logs` | Filters `actor_id, resource_type, resource_id, action, from, to`; cursor `(created_at DESC, id DESC)`. |
| GET | `/admin/tenancies` | Read-only overview (implemented in Phase 5): filters `status` (all statuses when omitted); cursor `(created_at DESC, id DESC)`, limit default 20/max 50; returns list-shape `TenancyDto` (no exact address/contacts/agreement URL); admin role re-checked from DB (non-admin → 403). |
| POST | `/admin/tenancies/:id/dispute` | `{ reason }` required (3–500 chars); `active`\|`completed` → `disputed`, stores `disputed_at`/`dispute_reason`, notifies both parties, audit `tenancy.disputed`, realtime. Returns `TenancyDetailDto`. |
| POST | `/admin/tenancies/:id/resolve` | `{ status: "active"\|"completed"\|"terminated", note? }`; only from `disputed`; restoring `active` re-checks unit overlap (409 `TENANCY_CONFLICT`) and listing occupancy; `completed`/`terminated` release the listing; notifies both parties, audit `tenancy.resolved`, realtime. Returns `TenancyDetailDto`. |

Every admin mutation runs in a transaction with its `audit_logs` insert. Admin routes assert `role='admin'` from DB.

## 16. Verification & documents (user-facing)

| Method | Path | Auth | Notes |
|---|---|---|---|
| POST | `/profiles/me/verification` | auth | Submit/resubmit a verification request as multipart `document_type` (`aadhaar`\|`pan`\|`passport`\|`driving_license`), `document` (PDF/JPG/PNG ≤ 15 MB, stored privately under `verification-documents/{userId}/{uuid}.{ext}`), and optional `document_number` (only the last 4 alphanumeric characters are stored). Sets `verification_status='pending'`, clears prior review metadata, replaces the previous document after commit, and rejects resubmission once `verified` (400). 200 `MyProfileDto`; audit `verification.submitted`. `MyProfileDto` exposes `verification_document_type`, `verification_document_last4`, `verification_submitted_at`, `verification_reviewed_at` and `verification_review_note`; admin user detail exposes the same metadata. |

## 17. Realtime event payloads (Socket.IO)

| Event | Namespace → room | Payload |
|---|---|---|
| `message:new` | `/chat` → `conversation:{id}` | `{ message: Message, conversation_id }` |
| `message:read` | `/chat` → `conversation:{id}` | `{ conversation_id, reader_id, up_to_message_id, read_at }` |
| `typing:start` / `typing:stop` | `/chat` → `conversation:{id}` (broadcast excl. sender) | `{ conversation_id, user_id }` |
| `application:created` | `/applications` → `user:{landlordId}` | `{ application: ApplicationSummary }` |
| `application:updated` | `/applications` → `user:{tenantId}` (and landlord copy) | `{ application: ApplicationSummary, tenancy_id? }` |
| `visit:updated` | `/applications` → `user:{tenantId}`, `user:{landlordId}` | `{ visit: VisitSummary }` |
| `tenancy:updated` | `/applications` → both parties | `{ tenancy: TenancyDto }` (list shape with listing summary) |
| `notification:new` | `/notifications` → `user:{id}` | `{ notification: Notification }` |

All events are emitted **after** the DB commit. Clients treat events as hints: canonical state comes from REST; reconnect flow = re-auth → rejoin rooms → REST resync (`after`/`updated_at` cursors).

**Phase 6 status (implemented):** `RealtimeService` publishes all of the above events after the DB commit to Redis channel `rentok:realtime:events` as JSON `{ namespace: "chat"|"applications"|"notifications", event, rooms: string[], payload, emitted_at }` (fire-and-forget; publish failures are logged and never fail the request; skipped during OpenAPI export). Authenticated Socket.IO gateways `/chat`, `/applications` and `/notifications` use a Socket.IO Redis adapter and a `RealtimeBridgeService` subscriber that validates bridge events and emits to the requested rooms (`namespace.local.to(room)`), ensuring each event is delivered once per API instance via the adapter. Bridge subscription/Redis adapter are only installed when `configureWebSockets(app)` (bootstrap/main) runs and not during export/tests using the default adapter. Payload key differences at hook level: `visit:updated` carries `{ visit }`, `application:created` `{ application }`, `application:updated` `{ application, tenancy_id? }`, `tenancy:updated` `{ tenancy }` where `tenancy` is the list-shape `TenancyDto` (emitted by PATCH, confirm-terms, terminate, complete and expiry to both participants), `message:new` `{ message, conversation_id }`, `message:read` `{ conversation_id, reader_id, up_to_message_id, read_at }`, `notification:new` `{ notification }` (also sent through `NotificationsService.deliver` alongside push enqueue).

## 18. OpenAPI & client generation workflow

1. NestJS boots with `@nestjs/swagger` CLI plugin (DTO metadata from decorators).
2. `pnpm --filter api openapi:export` writes `packages/api-contracts/openapi.json` (deterministic, sorted keys).
3. `packages/api-client`: `openapi-generator-cli` (dart-dio template; Dio-based) generates typed API classes + Freezed/json_serializable models; `build_runner` executes codegen. Output committed.
4. CI: regenerate and fail on diff (`git diff --exit-code`) → no contract drift. Contract-breaking changes require versioned endpoint additions (`/api/v1` stays backward compatible; breaking changes → `/api/v2`).
5. Flutter only consumes `packages/api-client` + `api-contracts`; no hand-written duplicate DTOs.

## 19. Critical security scenarios mapped to contract/tests

| # | Scenario | Enforcement |
|---|---|---|
| 1 | Tenant cannot accept their own application | `POST /applications/:id/accept` requires caller = listing landlord |
| 2 | Landlord cannot modify another landlord's listing | `PATCH/DELETE/photos/status` ownership check → 404 for non-owner (no existence leak) |
| 3 | Tenant cannot read another tenant's application | `GET /applications/:id` participant check |
| 4 | No access to private tenancy document without authorization | Private `agreement-documents` bucket + 300 s signed URL issued only through participant/admin tenancy detail; public/signed routes enforce expiry/signature and tenancy endpoints return 404 to outsiders (tested) |
| 5 | Two applications cannot create conflicting tenancies | Row lock + conflict check + exclusion constraint; also enforced on `PATCH /tenancies/:id` (pending edits + active extensions) with `23P01` backstop |
| 6 | Tenant cannot record payment on another's tenancy | `POST /tenancies/:id/rent-records` participation check |
| 7 | Landlord cannot acknowledge another landlord's rent record | Acknowledge requires participation and `reported_by <> caller` |
| 8 | Reported payment never auto-verified | No verified state exists; tests assert `acknowledgement_status` stays `reported` until counterpart acts |
| 9 | Duplicate applications handled | Partial unique index + 409 `DUPLICATE_APPLICATION` |
| 10 | Socket cannot join unauthorized rooms | Server-side room join authorization against DB participation |
