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
