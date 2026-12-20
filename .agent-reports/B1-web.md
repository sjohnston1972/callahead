# Milestone B1-web Report: Table Booking in the Same Call (Track W)

Branch: `track/web` (uncommitted in `C:\cloudflare_projects\CallAhead-wt-web`)
Spec: `docs/superpowers/specs/2026-12-19-table-booking-design.md`
Plan: `docs/superpowers/plans/2026-12-19-table-booking.md` (Task 7)

## What changed

### New booking feature modules (`apps/web/src/features/booking/`)
- `apps/web/src/features/booking/bookingForm.ts`:
  - Restaurant time zone date/time helpers (`getVenueDateYmd`, `getVenueDateTimeParts`, `addCalendarDaysYmd`, `getBookingDateBounds`, `formatBookingDateInWords`, `formatVenueTimeZoneShort`, `venueLocalToUtcMs`, `checkBookingDateTime`, `getDefaultBookingDateTime`) using `Intl.DateTimeFormat` with `branch.timeZone` and pure UTC calendar math so device time zones never shift dates or bounds (today to +90 days, future only, DST spring-forward gap rejection).
  - Neutral auto-generated restaurant note (`generateDefaultBookingNote`) synced from selected topics with no medical severity claims and never the word "safe".
  - Real (`validateRealBookingDraft`) and demo (`validateDemoBookingDraft`) Zod-backed validation using `BookingRequestSchema`, `DemoBookingRequestSchema`, `PersonNameSchema`, and `PhoneNumberSchema`.
  - Fixed read-only demo contact constants (`Alex Morgan`, `+44 7700 900123`).
- `apps/web/src/features/booking/BookingFields.tsx`:
  - Optional `"Book a table if this goes well"` checkbox (off by default), rendered only when `session.calling.bookings === true`.
  - Restaurant local date/time/party size (1 to 12), first/last name and E.164 country picker on Ask, fixed read-only demo contact (`data-testid="booking-demo-fixed-contact"`) on Demo, editable/clearable note with character counter, and exact verbatim design notices.
- `apps/web/src/features/booking/BookingOffer.tsx`:
  - `all_met`: modal dialog (`role="dialog"`, focus on heading, Tab focus trap, Escape ignored, never green tick or "booked", `"Nothing is booked yet. You decide now."`, primary `"Book this table"` button first beside day in words, time with venue zone, and party size).
  - `not_all_met`: prominent on-page panel (`data-testid="booking-offer-panel"`, not a dialog) showing concerns first, then `"Book anyway"` and `"Not now"`.
  - `change: true`: side-by-side `"You asked for"` vs `"Restaurant offered"` comparison with staff condition badge.
  - Text countdown plus reduced-motion progress bar; assertive screen reader announcement once on open and once at 10 seconds left (no per-second spam); shows `"Waiting for the restaurant..."` and leaves both buttons enabled if the local clock expires before the server closes the offer.
  - Live status banners for `requested`, `booking` (`"Asking the restaurant for your table..."`), and `checking`.
- `apps/web/src/features/booking/BookingLeaveGuard.tsx`:
  - `beforeunload` handler plus capturing in-app link interceptor opening an accessible `"Leave this call?"` dialog while a booking is `requested`, `offered`, or `booking` on an active call.
- `apps/web/src/features/booking/BookingResult.tsx`:
  - Top-of-summary result card covering every `BookingStatus` (`confirmed`, `unconfirmed`, `not_booked`, `checking`, active) and all 11 `BookingReason` values.
  - Renders `lateWarning` first with a `tel:` link to the restaurant.
  - Renders `noteConfirmed === false` reminder, `emailStatus` (`sending`, `sent`, `failed`, `no_address`), and green tick / `"Table booked"` badge only when `status === 'confirmed'`.

### API, reducer, screens, and copy
- `apps/web/src/api/calls.ts` & `apps/web/src/api/index.ts`: Added `answerOffer(callId, request, signal?)` for `POST /calls/:id/booking` (no `Idempotency-Key` header), parsed with `BookingAnswerRequestSchema` and `BookingAnswerResponseSchema`.
- `apps/web/src/features/live/liveCallReducer.ts`: Added `booking`, `previousBookingTerms`, `booking_answer_applied`, snapshot hydration, and `event.type === 'booking'` handling (preserving owner-only `name`, `restaurantPhone`, and `emailStatus` from snapshot and capturing previous terms for `change: true` offers).
- `apps/web/src/features/ask/askReducer.ts`: Added optional `booking` payload to `buildStartCallPayload` and included it in `fingerprintStartCallPayload`.
- `apps/web/src/features/ask/AskRestaurantScreen.tsx`: Connected `BookingFields` gated on `session.calling.bookings === true`, auto-synced note until edited, Step 2 Review booking summary (`data-testid="ask-review-booking"`), and server `400 invalid_request` field routing (note, firstName, lastName, phoneNumber, date/time) returning to Step 1 and moving focus to the offending field while preserving typed text. Private fields live only in component state and reset on sign-out/account switch.
- `apps/web/src/features/demo/DemoScreen.tsx`: Connected `BookingFields` (`mode="demo"`, `timeZone="Europe/Lisbon"`) gated on `session?.calling.bookings === true`, demo booking validation, and server note/date/time error routing.
- `apps/web/src/features/live/LiveCallScreen.tsx`: Connected `answerOffer` mutation with auth-epoch guard (`409` -> `"This offer has ended."` + snapshot refetch; network error keeps offer open for retry), `<BookingOffer />`, and `<BookingLeaveGuard />`.
- `apps/web/src/features/summary/CallSummaryScreen.tsx`: Connected `<BookingResult />`, 3-second polling capped at 30 seconds while `emailStatus === 'sending'` or `status === 'checking'`, and `"We deleted this part of the call to protect your details."` in Captions when a booking conversation occurred.
- `apps/web/src/i18n/en-GB.ts`: Added `booking.*` copy block with zero em-dashes and zero uses of "safe".

### Strict mocks and tests
- `apps/web/src/mocks/fixtures/lisbon.ts`: Added `bookings: true` to `createInitialSession().calling`.
- `apps/web/src/mocks/callEngine.ts`: Implemented all 8 simulated booking scenarios (`all_met_booked`, `not_all_met_booked`, `declined`, `time_ran_out`, `change_offered`, `full`, `unconfirmed`, `late_warning`), strict `answerMockBookingOffer` (owner-only 404, same decision 200 idempotent, different decision or old/expired offer 409), 30s offer timeout (`no_answer`), `[your name]` live booking captions scrubbed after post-call check, and `emailStatus` progression.
- `apps/web/src/mocks/handlers.ts`: Added `session.calling.bookings` flag (`503 calls_disabled` when off), restaurant time zone date/time and note screening in `POST /calls` and `POST /demo/calls`, and `POST /calls/:id/booking` handler (CSRF + auth + Zod validation, no `Idempotency-Key` required).
- `apps/web/test/booking.test.tsx`: 26 unit & integration tests covering timezone bounds, DST gaps, international names, Ask/Demo fields, unfit-note and name error focus, `BookingOffer` popup/panel/change/fake-timer countdown, reload recovery, leave guard, `409`/network errors, all statuses and all 11 reasons, email polling, deleted captions notice, and all 8 simulated scenarios + strict endpoint rules.
- `apps/web/e2e/booking.spec.ts`: 5 Playwright E2E tests covering `all_met` keyboard-only flow + privacy audit + confirmed summary, `not_all_met` panel + leave guard, `change_offered` side-by-side comparison, `late_warning` summary, Demo fixed contact + `bookings=false` hiding + 200% text on 320px, axe WCAG 2.2 AA checks, zero horizontal overflow across 320/390/768/1440 px, and screenshot capture.

## Commands run and real results

1. Copy check on `apps/web/src/i18n/en-GB.ts`:
   - `Select-String -Path C:/cloudflare_projects/CallAhead-wt-web/apps/web/src/i18n/en-GB.ts -Pattern "—|\bsafe\b"` -> **0 matches (exit 0)**
2. Typecheck:
   - `pnpm --filter @callahead/web typecheck` -> **PASS (exit 0)**
3. Lint:
   - `pnpm lint` -> **PASS (exit 0, 0 errors, 0 warnings)**
4. Unit tests (three consecutive runs):
   - Run 1: `pnpm --filter @callahead/web test` -> **PASS: 14 test files passed (14), 146 tests passed (146)** (55.86s)
   - Run 2: `pnpm --filter @callahead/web test` -> **PASS: 14 test files passed (14), 146 tests passed (146)** (56.50s)
   - Run 3: `pnpm --filter @callahead/web test` -> **PASS: 14 test files passed (14), 146 tests passed (146)** (55.62s)
5. Full Playwright suite (W1, W2, W3, and new B1 booking tests):
   - `$env:CAPTURE_B1_SCREENSHOTS='true'; pnpm --filter @callahead/web exec playwright test` -> **PASS: 51 passed (2.0m, exit 0)**

## Screenshots inspected (`.agent-reports/B1-screenshots/`)

All 12 screenshots were opened and visually checked at 390 px and 1440 px:
- `booking-fields-390.png`, `booking-fields-1440.png`
- `booking-popup-390.png`, `booking-popup-1440.png`
- `booking-panel-390.png`, `booking-panel-1440.png`
- `booking-change-390.png`, `booking-change-1440.png`
- `booking-result-confirmed-390.png`, `booking-result-confirmed-1440.png`
- `booking-result-late-warning-390.png`, `booking-result-late-warning-1440.png`

Visual issues caught during inspection and fixed before final verification:
1. On `booking-fields-1440.png`, the wrapped `"Time (Restaurant's local time)"` label pushed the time input lower than Date and Number of people. Added `sm:items-end` to the 3-column grid and re-verified clean baseline alignment.
2. On `booking-popup-390.png` and `booking-popup-1440.png`, the heading focus ring touched `"Nothing is booked yet. You decide now."`. Increased wrapper spacing from `space-y-1` to `space-y-2.5` and re-verified clear separation.

## Decisions and open questions

- **Reload during a `change: true` offer:** `BookingDetails` in the frozen contract stores the current offered `date`, `time`, `partySize`, and `condition`, not the prior requested terms. In-session transitions capture `previousBookingTerms` in `liveCallReducer` and display old vs new side by side; after a hard browser reload mid-change-offer, `BookingOffer` gracefully displays the `"Restaurant offered"` card with its condition without crashing. If side-by-side comparison must survive a hard page reload, a future contract addition (e.g. `previousTerms` on `BookingOffer`) would be needed.
- **No contract or dependency changes needed:** Everything parses strictly against `@callahead/contract` with no new libraries and no edits to `apps/web/package.json`.
- **Unfinished / untested items:** None. All Task 7 requirements, mock scenarios, accessibility checks, and screenshot inspections are complete.

## After the review

Fixed all 7 issues from Codex's review (each verified with failing tests first in `apps/web/test/booking-review-fixes.test.tsx`):

1. **Late HTTP answer and stale snapshot protection (`liveCallReducer.ts`, `LiveCallScreen.tsx`):**
   - `booking_answer_applied` now carries `offerId` and is applied only when `state.booking.status === 'offered'` and `state.booking.offer?.id === action.offerId`. A slow HTTP reply to offer 1 can no longer hide offer 2.
   - `hydrate_snapshot` now rejects any snapshot with `snapshot.lastSeq < state.lastSeq` (both active and terminal), preventing older refetched snapshots from overwriting newer live events.
   - Proved by: `test/booking-review-fixes.test.tsx` (`ignores booking_answer_applied when screen already moved on to offer 2`, `rejects a refetched snapshot whose lastSeq is older than the newest live event (including terminal)`).

2. **Server-measured countdown clamped to 30 seconds (`api/client.ts`, `api/calls.ts`, `liveCallReducer.ts`, `LiveCallScreen.tsx`, `BookingOffer.tsx`, `mocks/handlers.ts`):**
   - Added optional `onResponse` observer on `apiRequest` and `getCallSnapshotWithMeta` to read the HTTP `Date` header on snapshot fetches (mocks now also send `Date`).
   - Live SSE `booking` events compute remaining time from `Date.parse(offer.expiresAt) - Date.parse(event.at)` anchored to local arrival time (`receivedAtMs`). Reloaded snapshots compute remaining time from `offer.expiresAt` minus the `Date` header. Both are strictly clamped to `[0, 30_000]` ms so the countdown never shows more than 30 seconds regardless of device clock skew.
   - Proved by: `test/booking-review-fixes.test.tsx` (device clock 2 minutes slow shows 30s not 150s; device clock 2 minutes fast on reload uses `Date` header and shows 25s; expiresAt 45s ahead clamps to 30s).

3. **Popup keyboard trap from the heading in both directions (`BookingOffer.tsx`):**
   - Updated the `all_met` dialog `Tab` / `Shift+Tab` handler so `Shift+Tab` from `dialogHeadingRef` wraps to the last button inside the dialog, `Tab` from `dialogHeadingRef` moves to the first button, and any focus outside the dialog is pulled back in.
   - Proved by: `test/booking-review-fixes.test.tsx` (`wraps Shift+Tab from heading to last button...`) and `e2e/booking.spec.ts` (`Shift+Tab` from heading focuses `"Not now"`).

4. **`offer.previous` used directly, including after reload (`BookingOffer.tsx`, `liveCallReducer.ts`, `LiveCallScreen.tsx`, `mocks/callEngine.ts`):**
   - Removed `previousBookingTerms` and `BookingTermsSnapshot` from `liveCallReducer.ts` and `previousTerms` prop from `BookingOffer.tsx`.
   - `BookingOffer` reads `offer.previous` directly from the contract for `"You asked for"`, so side-by-side comparison works live and after a hard reload. Updated the `change_offered` mock to populate `offer.previous`.
   - Proved by: `test/booking-review-fixes.test.tsx` (`renders You asked for beside Restaurant offered directly from offer.previous on reload`, plus `'previousBookingTerms' in state === false`) and `test/booking.test.tsx`.

5. **Booking date/time used for timezone abbreviations everywhere (`bookingForm.ts`, `BookingFields.tsx`, `AskRestaurantScreen.tsx`, `BookingOffer.tsx`, `BookingResult.tsx`):**
   - Updated `formatVenueTimeZoneShort(timeZone, date, time)` to evaluate `Intl.DateTimeFormat(..., { timeZoneName: 'short' })` at the booking's own local date and time (including separately for `offer.previous` across DST transitions), so summer bookings made in winter show `WEST`/`BST` rather than `WET`/`GMT`.
   - Proved by: `test/booking-review-fixes.test.tsx` (`shows summer WEST/BST for a July booking made in winter across fields, offer, previous terms, and summary`).

6. **Withdrawn/replaced offers and 500 ms tap-misdirection guard (`BookingOffer.tsx`, `i18n/en-GB.ts`, `mocks/callEngine.ts`):**
   - When an active offer disappears into `requested` or `booking` without a diner tap, the popup/panel closes and announces `"We will ask you again in a moment."` once in the assertive live region.
   - A subsequent offer with a new ID gets a fresh countdown, fresh opening announcement, and heading focus (for both dialog and panel).
   - Whenever a new offer replaces a previous offer, button presses within 500 ms are ignored so a tap meant for the old offer never triggers the new one.
   - Added simulated `offer_withdrawn` mock scenario (`[withdrawn]` note hint) that emits offer 1 (`all_met`), withdraws it to `requested`, and emits offer 2 (`not_all_met`).
   - Proved by: `test/booking-review-fixes.test.tsx` (`closes withdrawn offer, announces "We will ask you again in a moment.", focuses new offer, and ignores taps within 500 ms`, plus `supports the simulated offer_withdrawn mock scenario`).

7. **Popup heading focus ring gap at 390 px (`BookingOffer.tsx`, `e2e/booking.spec.ts`):**
   - Replaced `space-y-2.5` (which was overridden by `m-0` on the subtext `<p>`) with `flex flex-col gap-3` and `rounded-md` on the heading.
   - Visually verified in the re-captured 390 px screenshot and asserted in Playwright (`subtextRect.top - (headingRect.bottom + 5) >= 4`).

### Verification after review fixes
- `pnpm --filter @callahead/web typecheck` -> **PASS (exit 0)**
- `pnpm lint` -> **PASS (exit 0, 0 errors, 0 warnings)**
- `pnpm --filter @callahead/web test` (3 consecutive runs):
  - Run 1: **15 passed (15), 157 passed (157)** (80.26s)
  - Run 2: **15 passed (15), 157 passed (157)** (57.87s)
  - Run 3: **15 passed (15), 157 passed (157)** (57.97s)
- `pnpm --filter @callahead/web exec playwright test` -> **51 passed (1.9m, exit 0)**
