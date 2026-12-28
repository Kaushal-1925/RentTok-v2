# Rentok — Design System & UI/UX Plan (Phase 0)

## 1. Brand direction

**Essence:** *Calm confidence in finding home.* Rentok should feel like a trustworthy, modern Indian consumer product — editorial warmth (premium serif headlines) balanced with crisp utility (clean sans body, generous spacing, soft tonal surfaces). Nothing generic, nothing loud. Trust is designed in through honest microcopy, clear statuses, verified badges only when actually verified, and payment disclaimers that are visible without being alarming.

- **Name:** Rentok
- **Tagline:** *Rent right.*
- **Voice:** direct, warm, plain English; no hype; never claims unverified facts ("Payment reported", not "Payment received/verified").
- **Mark:** "R" monogram formed by a doorway/keyhole silhouette (dark teal on marigold disc for app icon; single-colour variants for small sizes). Delivered as vector asset in Phase 1/8.

## 2. Color system (Material 3, custom tokens)

Light theme (default) — "Warm Paper":

| Token | Hex | Usage |
|---|---|---|
| `primary` (Peacock Teal) | `#0E5E56` | Primary actions, active states, tenant surface brand |
| `onPrimary` | `#FFFFFF` | Text/icons on primary |
| `primaryContainer` | `#C9EFE8` | Chips, highlights, selected nav indicator |
| `onPrimaryContainer` | `#04231F` | Text on primary container |
| `secondary` (Marigold) | `#C97A00` | Accent CTAs (Apply, Request visit), highlights; accessible on light (AA large + AA normal for bold) |
| `onSecondary` | `#FFFFFF` | |
| `secondaryContainer` | `#FFE7C2` | Warm badges, "New" pills |
| `onSecondaryContainer` | `#3A2200` | |
| `tertiary` (Indigo Ink) | `#33417A` | Landlord workspace identity, trust accents |
| `tertiaryContainer` | `#DDE2FF` | Landlord mode chips/surfaces |
| `surface` | `#FBF9F5` | App background |
| `surfaceContainerLow` | `#F5F2EC` | Cards, sheets |
| `surfaceContainer` | `#EFEBE3` | Inputs, segmented backgrounds |
| `surfaceContainerHigh` | `#E8E3D9` | Hover/elevated |
| `onSurface` | `#1C1B18` | Primary text |
| `onSurfaceVariant` | `#5E5A52` | Secondary text, metadata |
| `outline` | `#8C877C` | Borders |
| `outlineVariant` | `#D9D4C8` | Dividers |
| `success` | `#1B7F4B` | Acknowledged, completed, verified |
| `warning` | `#A05A00` | Pending review, deposit notes |
| `error` | `#B3261E` | Errors, rejected, disputed |
| `info` | `#2A5DB0` | Informational banners |
| `scrim` | `#000000` @ 40% | Modals |

Dark theme — "Late Evening": surfaces `#121412` / `#1B1E1B` / `#242824`; primary `#8FD5C9`; onPrimary `#00332E`; secondary `#F3B24F`; onSecondary `#3B2600`; tertiary `#B8C3FF`; text `#E7E5DF`; error `#F2B8B5`. Every pairing checked for WCAG AA (4.5:1 body, 3:1 large/UI).

Mode cue: tenant surface uses Peacock Teal accents; landlord workspace leans on Indigo Ink (`tertiary`) so mode is felt, not just labelled.

## 3. Typography

| Role | Family | Weight / size / line height |
|---|---|---|
| Display | Fraunces (OFL, bundled) | 600 — 40/48 (hero), 32/40 (desktop hero) |
| Headline | Fraunces | 600 — 28/36, 24/32 |
| Title | Manrope (OFL, bundled) | 700 — 20/28 (screen/card titles), 600 — 16/24 (section titles) |
| Body | Manrope | 400/500 — 16/24 (default), 14/22 (secondary) |
| Label | Manrope | 600 — 14/20, 12/16 (badges, overline caps tracking +0.4) |
| Price | Manrope tabular numerals | 700 — 22/28 (card), 32/40 (detail) |

Fonts bundled as assets (no runtime Google Fonts fetch → deterministic offline rendering). Fallback: platform sans/serif. Text scaling respected up to 200%; layouts use flexible heights, no fixed-height text containers.

## 4. Spacing, shape, elevation, motion

- Spacing scale: 4, 8, 12, 16, 20, 24, 32, 48, 64 (dp). Base grid 4.
- Radius: xs 8 (badges/chips), sm 12 (inputs, small cards), md 16 (cards, sheets), lg 24 (hero sheets, dialogs on desktop), pill 999 (primary buttons, filter chips).
- Elevation: tonal surfaces first; shadow only for floating nav/menus: `0 1 2 rgba(28,27,24,.08)` (level1), `0 4 12 rgba(28,27,24,.12)` (level2). No heavy drop shadows.
- Iconography: Material Symbols Rounded, 20/24 dp, weight 400–500.
- Motion: 180–240 ms standard emphasized curves; list→detail shared hero on property image; reduced-motion respected (`MediaQuery.disableAnimations`).
- Illustrations: none mandatory; empty states use line icons in tinted circles — consistent, quiet, original.

## 5. Core component library (`lib/core/design`)

| Component | Notes |
|---|---|
| `RkButton` | primary (filled pill), secondary (tonal), outline, text, danger; loading spinner state; min height 48 dp phone / 40 dp desktop dense |
| `RkTextField` | label, helper, error, prefix/suffix, char counter; 12 dp radius; semantic error announcement |
| `RkPriceField` | ₹ prefix, Indian number grouping parsing, paise-safe integer handling, numeric keyboard |
| `RkChip` / `RkFilterPill` | selectable, with count/close variants |
| `RkPropertyCard` | compact (phone list: image 16:10, price row, title, locality, beds/bath/area chips, favourite button), grid (tablet/desktop), map-preview variant (small + horizontal) |
| `RkStatusBadge` | tone-mapped pill for every status enum (listing, application, visit, tenancy, rent record) with human labels |
| `RkImageGallery` | paged full-screen viewer, pinch zoom, counter, thumbnail strip (auto-hides), keyboard arrows on desktop |
| `RkAvatar` | initials fallback with deterministic tint |
| `RkRatingStars` | readonly + input mode |
| `RkEmptyState` / `RkErrorState` / `RkSkeleton` | consistent empty/error/loading patterns (skeletons for cards, lists, detail) |
| `RkSectionHeader` | title + action link |
| `RkBanner` | info/warning/disclaimer (used for the mandatory payment disclaimer) |
| `RkBottomSheet` / `RkDialog` | adaptive: bottom sheet on compact/medium, centered dialog on expanded |
| `RkStepper` | horizontal progress for multi-step forms (listing wizard, application) |
| `RkTimeline` | application/tenancy state history |
| `RkAmountText` | paise → `₹12,500` / `₹1,25,000` Indian grouping; `/mo` suffix; tabular figures |
| `RkNavShell` | bottom bar (compact) / rail (medium) / extended sidebar (expanded) |

All components have widget tests for default/loading/error/disabled and dark-mode rendering.

## 6. Information architecture & navigation

### Tenant surface — primary destinations
Home · Explore (search results + map) · Favorites · Messages · Profile
(Plus stack routes: listing detail, gallery, landlord profile, visit request, applications & tracking, tenancy detail, rent history, notifications, settings, reports.)

### Landlord workspace — primary destinations
Dashboard · Properties · Applications · Visits · Tenancies · Messages · Profile
(Inquiries are surfaced in Dashboard + Messages with a per-listing filter; "Leads" tab groups Applications + Visits on compact screens to keep the bottom bar ≤ 5 items.)

- **Compact (<600 dp):** NavigationBar with 5 items; landlord workspace uses 5: Dashboard, Properties, Leads (Applications/Visits segmented), Messages, Profile.
- **Medium (600–839 dp):** NavigationRail (collapsed labels) 7 items.
- **Expanded (≥840 dp):** extended sidebar 240–280 dp with mode header; content max width 1280 dp centered; dialogs replace bottom sheets.
- **Mode switch:** avatar menu + persistent switch chip in sidebar header ("Switch to Landlord mode" / "Switch to Tenant mode"), only for roles that allow it. Switching swaps the shell and landing route; no state loss (separate state namespaces per mode).
- **Deep links:** `rentok://listing/:id`, `rentok://conversation/:id`, `rentok://application/:id`, `rentok://tenancy/:id`, `rentok://notifications` map from notification payloads; web-style paths used by GoRouter.

## 7. Screen inventory (26 required screens → implementation map)

| # | Screen | Key UX requirements | Responsive notes |
|---|---|---|---|
| 1 | Splash | Brand mark, session restore, silent token refresh, route decision | centered all sizes |
| 2 | Onboarding | 3 pages: *Find home that fits* / *Visit & apply with confidence* / *Rent, directly & clearly* (payment honesty on page 3); skip | horizontal pages with dots; expanded shows side illustration panel |
| 3 | Registration | email, password + strength, full name, phone (+91, optional), role choice cards (Tenant / Landlord / Both), terms checkbox | two-column on expanded (form + brand/value panel) |
| 4 | Login | email + password, forgot link, loading/error states | same split layout |
| 5 | Home (tenant) | Greeting, search entry (city/locality/PIN), quick filters chips, "Freshly listed" carousel, "Near you" (if location kind allowed) / "Popular cities" (seeded master list) — no fake data: sections render real API results or hide gracefully | 2-col grid medium, 3-col expanded, max 6 per section |
| 6 | Location search | City picker (master list + search), locality autocomplete from existing listings, current-location radius option with permission rationale, recent searches (local) | centered 640 dp column |
| 7 | Property discovery | Result list/grid, sort menu, filter bar button with active count, result count, skeleton/empty/error states, map toggle | list on compact; grid medium; **split list+map** expanded |
| 8 | Filters | Bottom sheet (compact) / side panel (expanded): rent range slider + inputs, property type, bedrooms, furnishing, amenities multi-select, available-from date, tenant type, Clear all / Apply | sheet with sticky footer; side panel applies live |
| 9 | Map view | Flutter `google_maps_flutter` (Android) + `google_maps_flutter_platform_interface` desktop fallback (static tile map via `flutter_map` alternative — decision at Phase 3 based on API keys; abstracted behind `MapView` widget with list-sync) | split view expanded, cluster markers, approximate listing pins |
| 10 | Property details | Gallery hero, price block, key facts row, description, amenities, house rules, tenant preferences, availability, landlord card with verification badge only if verified, location card (approx + locality), reviews section, sticky CTA bar (Contact / Request visit / Apply) | expanded: 2-column (gallery/content left, sticky action card right) |
| 11 | Image gallery | Full-screen swipe, pinch zoom, counter, thumbnails, keyboard nav | — |
| 12 | Landlord profile | Public card, verification status, member since, active listings grid, reviews received | 2/3-col grid |
| 13 | Favorites | Saved listings grid/list, per-item remove with undo snackbar, unavailable marker | grid medium/expanded |
| 14 | Visit requests | Tabs Requests/Upcoming/History (or single list with status badges), request form (date picker, slot chips, notes), accept/reschedule/reject/cancel actions with confirmation | compact list; expanded table-ish rows |
| 15 | Rental application | Form: move-in date, duration stepper, proposed rent (defaults to asking), message; summary card of terms incl. deposit + maintenance + one-time vs recurring breakdown; honesty note that Rentok doesn't collect payments | 2-column expanded (form + summary) |
| 16 | Application tracking | Tenant list (status chips, timeline detail with withdraw); landlord review screen (applicant card, tenant message, accept → conflict-aware confirmation sheet listing tenancy terms snapshot, reject with reason) | detail side-by-side with listing summary on expanded |
| 17 | Messaging | Conversation list (unread badges, last message, listing context) + chat thread (bubbles, day separators, read ticks, typing indicator, attachment thumbnails, optimistic send with failure retry — never fake success); connection banner on socket loss | split view expanded (list + thread), master-detail |
| 18 | Tenant dashboard | Active/pending tenancies cards, next rent period reminder (from rent records — informational, not a payment), upcoming visits, active applications, quick actions | 2-col widget grid medium/expanded |
| 19 | Landlord dashboard | Stat tiles (Active listings, New leads, Unread messages, Rent records needing attention), action queue (pending review listings, new applications, visit requests), recent activity | 3–4 col tiles expanded; two-column body |
| 20 | Property creation | Stepper: Basics → Location (address + map pin + privacy hint) → Pricing & charges (recurring vs one-time clearly grouped) → Details & amenities → Preferences & rules → Photos → Review & submit. Draft autosave (server-side draft PATCH), validation per step | centered 720 dp column expanded |
| 21 | Property management | Owner's listings with status filters, quick actions (submit, pause, resume, archive, edit, delete draft), rejection reason display, per-listing performance counts | table on expanded, cards compact |
| 22 | Tenancy details | Status header + both-party confirmation progress (pending_agreement), terms panel (editable → resets confirmations with warning), agreement upload (private PDF), address reveal, counterpart contact, lifecycle actions (activate via confirm, terminate, complete), timeline | 2-column expanded (terms + actions/agreement) |
| 23 | Rent history | Monthly list by rental period with acknowledgement badges, add-record sheet/form (amount, period, date, method, reference, receipt upload), acknowledge/dispute (note required), correct flow creating replacement; persistent disclaimer banner; no "Pay" button anywhere | table-ish rows expanded; detail panel |
| 24 | Profile & settings | Profile edit (name, bio, avatar), contact info with verification state, role management (add landlord/tenant capability), notification preferences, security (password reset via email), sign out, legal (terms/privacy placeholders linked), delete-account request info | centered settings column; sectioned sidebar on expanded |
| 25 | Notifications | Grouped list (Today/Earlier), unread indicator, mark-read on tap → deep link, read-all, empty state | centered list expanded |
| 26 | Admin management | Separate `/admin` area: Overview stats, Moderation queue (listing review with full details + approve/reject reason), Users (search, suspend/reactivate), Reports queue, Verification queue (signed-URL document viewer), Audit log viewer (filters) | sidebar layout on all sizes; dense tables on expanded |

## 8. Key flows (UX details that matter)

- **Apply flow honesty:** the confirmation sheet shows rent, deposit (one-time), maintenance (frequency), and states: "Rentok does not collect payments. You pay the landlord directly." No payment fields exist.
- **Conflict-aware accept:** landlord taps *Accept application* → sheet shows tenancy terms snapshot → on 409 `TENANCY_CONFLICT`, explains the unit already has a confirmed/pending tenancy and offers to view it.
- **Pending tenancy activation:** both parties see a checklist (tenant ✓ / landlord ✓). Editing terms shows "Both confirmations will be reset." Agreement upload is optional and clearly labelled private.
- **Rent records states:** badges `Reported` (neutral/info), `Acknowledged` (success), `Disputed` (error), `Cancelled` (muted). Receipt link labelled "Attached by tenant — not verified by Rentok".
- **Empty states everywhere:** explain why it's empty + next action (e.g., Favorites: "Nothing saved yet — browse homes").
- **Error states:** typed failure mapping (offline → retry banner; validation → field errors; forbidden/not found → friendly message without leaking existence).

## 9. Accessibility

- Contrast ≥ 4.5:1 body text, ≥ 3:1 large text and UI boundaries; status never conveyed by colour alone (icon + label).
- Touch targets ≥ 48×48 dp on phone; focus rings 2 dp primary (`FocusNode` visible) for desktop keyboard navigation; logical tab order; `Shortcuts`/`Actions` for `/` (focus search), `Esc` (close sheet/dialog).
- Semantic labels for cards, buttons, images (alt = listing title + photo index); `Semantics(liveRegion)` for form errors and connection banners.
- Text scale to 200% without clipping (verified in widget tests with `MediaQuery.textScaler`).

## 10. Design QA

- Golden-ish layout widget tests at 360×800 (compact), 800×1280 (medium), 1440×900 (expanded) for core screens (Phase 8 exit criterion, run wherever Flutter tooling is available — see local-dev-environment.md).
- Audit checklist per screen: loading, empty, error, offline, dark theme, long text (Telugu/Hindi-length names + long listing titles), 200% scale, keyboard-only (desktop).
