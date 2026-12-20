# Review of Booking Data & API (Track D — Codex)

Reviewer: Antigravity (read-only review; no code files changed)
Spec: `docs/superpowers/specs/2026-12-19-table-booking-design.md`
Plan: `docs/superpowers/plans/2026-12-19-table-booking.md`

---

## Issue #1: `apps/worker/src/api/*` and `apps/worker/migrations/0006_bookings.sql`

Ordered most serious first.

### 1. Privacy: confirmation email copies free-text `booking.condition` from AI-summarised staff speech into unencrypted email
- **Code:** `apps/worker/src/api/bookings.ts:101, 123` (origin of field: `apps/worker/src/voice/booking-desk.ts:104`).
- **Steps:**
  1. Staff offer a table with a condition that mentions the diner's disability or allergy (for example, `"ground-floor table for wheelchair access"` or `"separate nut-free table until 20:00"`).
  2. The voice agent passes that free text to `propose_change.condition`, which is stored in `bookings.condition` (`bookings.ts:73`).
  3. On confirmation, `deliver()` passes `condition: b.condition ?? undefined` (`bookings.ts:123`) into `bookingEmail()`, which prints `'Condition: ' + b.condition` (`bookings.ts:101`) verbatim in both plain text and HTML email.
- **What goes wrong:** The design spec (`docs/superpowers/specs/2026-12-19-table-booking-design.md:82-83`) explicitly excludes allergies and access needs from email (*"because email is less private than the app. They are behind the link, which needs sign-in"*) and omits `condition` from the required email contents; Task 6 (`docs/superpowers/plans/2026-12-19-table-booking.md:191`) also warns *"no need or allergy, no question, and not the condition's reason"*. Sending unscreened AI-generated `condition` text in email can leak health/disability information.

### 2. Diner harm: a transient D1 error or isolate eviction before `sendConfirmation` claims the row silently sends no email and never tells the diner
- **Code:** `apps/worker/src/api/call-store.ts:35-40`, `apps/worker/src/api/bookings.ts:144-156, 163`, `apps/worker/src/api/bookings.ts:67`, `apps/worker/src/voice/call-session.ts:779-780`.
- **Steps:**
  1. A call finishes with `booking.status = 'confirmed'`, and `CallSession.report()` calls `recordCall(env, r)`.
  2. `call-store.ts:35` commits `DB.batch(statements)`: `calls.last_seq` advances, `bookings.status` becomes `'confirmed'`, and `bookings.email_status` remains `NULL`.
  3. `call-store.ts:38` runs `await sendConfirmation(env, r.callId, r.lastSeq).catch(() => undefined)`.
  4. If the claim `UPDATE bookings SET email_status='sending' ...` (`bookings.ts:145-148`) throws a transient D1 error (or the DO isolate is evicted between line 35 and line 145), `recordCall` swallows the failure and returns normally.
  5. `call-session.ts:780` sets `call.unreported = false`, so the DO never retries `recordCall`.
  6. Daily cleanup (`bookings.ts:163`) only updates `WHERE email_status='sending' AND email_started_at<=?`, ignoring `email_status IS NULL`.
- **What goes wrong:** No confirmation email is ever sent, `bookings.email_status` stays `NULL` permanently, `bookingDetails` (`bookings.ts:67`) returns `emailStatus: undefined`, and the Call Summary screen never tells the diner that no email was sent.

### 3. Diner harm: `GET /calls/:id` returns `status: 'confirmed'` with `emailStatus: undefined` right after the call completes, causing the summary screen to stop polling
- **Code:** `apps/worker/src/api/calls.ts:74-77`, `apps/worker/src/api/bookings.ts:67`, `apps/worker/src/voice/call-session.ts:756-759`, `apps/web/src/features/summary/CallSummaryScreen.tsx:78-80`.
- **Steps:**
  1. `CallSession.setState('complete')` (`call-session.ts:756-759`) emits the terminal `state: 'complete'` SSE event and schedules `recordCall` asynchronously via `ctx.waitUntil`.
  2. The browser navigates to `/calls/:id` and fetches `GET /api/v1/calls/:id` before `recordCall` / `sendConfirmation` commits `email_status='sending'` to D1.
  3. In `calls.ts:74-76`, D1's `c.state` is still `'summarising'` (`!isTerminalState(c.state)` is true), so `liveBooking` is `live.booking` (`status: 'confirmed'`).
  4. `bookings.ts:67` reads D1 `row.email_status` (still `NULL`) and returns `{ status: 'confirmed', emailStatus: undefined }`.
- **What goes wrong:** `CallSummaryScreen.tsx:78-80` only polls while `emailStatus === 'sending' || status === 'checking'`. Receiving `confirmed` with `emailStatus: undefined` halts polling immediately, so the diner never sees `"We will email you a confirmation shortly."`, `"We have emailed your confirmation..."`, or `"We could not send the email."` unless they manually reload.

### 4. Diner harm: `deliver()` calls `dailyLimit` inside the retry loop, burning up to 3 email quota slots for 1 email and aborting retries early
- **Code:** `apps/worker/src/api/bookings.ts:132-141`, `apps/worker/src/api/common.ts:69-73`.
- **Steps:**
  1. `deliver()` runs `await dailyLimit(env, 'emails', visitor)` inside `for (let attempt = 0; attempt < 3; attempt++)` before each `fetch('https://api.resend.com/emails', ...)`.
  2. A transient Resend 5xx or network timeout triggers attempts 2 and 3.
- **What goes wrong:**
  - Each retry consumes another slot of both the per-user (`10/day`) and site-wide (`60/day`, shared with magic-link sign-in emails) quotas — up to 3 slots per confirmation email.
  - Near the daily cap (e.g. 58/60 or 59/60 used), attempt 2 or 3 throws `Failure('rate_limited')` inside `deliver()`, which `sendConfirmation` catches as `'failed'` — failing to try twice more as required by the design spec (`docs/superpowers/specs/2026-12-19-table-booking-design.md:84`).
  - Permanent 4xx responses from Resend are also retried 3 times, burning 3 quota slots instead of stopping immediately.

### 5. Diner harm & privacy: abandoned calls before the daily cron return `{ state: 'failed', booking: { status: 'requested', name } }` and retain booking PII until 03:17 UTC
- **Code:** `apps/worker/src/api/calls.ts:44, 70, 88, 110`, `apps/worker/src/api/bookings.ts:57-68`, `apps/worker/migrations/0006_bookings.sql:12-18`, `apps/worker/src/api/cleanup.ts:19`.
- **Steps:**
  1. A call with a booking stalls in `queued` (>10 min) or `connected` (>30 min) so `c.abandoned = 1`, before the daily `03:17 UTC` cron runs `cleanupExpired`.
  2. The diner opens `/calls/:id` (`GET /api/v1/calls/:id`) or taps End call (`POST /api/v1/calls/:id/end`).
  3. `calls.ts:44` synthesises `state: 'failed'` and `calls.ts:70` sets `live = null`, without updating `calls.state` in D1; `calls.ts:110` returns `{ state: 'failed' }` directly without updating D1.
  4. Because `calls.state` was never updated in D1, the `close_booking` trigger (`0006_bookings.sql:12-18`) does not fire.
  5. `bookings.ts:57-68` returns the untouched D1 row: `{ status: 'requested', name: 'Sam Lee', ... }`.
- **What goes wrong:** The diner sees a `failed` call whose booking still says *"Booking in progress — Return to the live call to finish or check your table booking"* (`BookingResult.tsx:184`), and `first_name`, `last_name`, `phone_number`, and `note` remain in D1 until the daily cron runs at `03:17 UTC` instead of being deleted when the call ended without a booking.

### 6. Privacy: `cleanupBookings` hardcodes 30 days for `bookings.note` instead of using `retentionMs(env)`
- **Code:** `apps/worker/src/api/bookings.ts:165-166` vs `apps/worker/src/api/cleanup.ts:7-10, 17`.
- **Steps:** Set `env.CAPTION_RETENTION_DAYS` to a value below 30 (e.g. `7` or `2`, as tested in `apps/worker/test/api/d1.test.js:1596`) and run `cleanupExpired(env)` after that retention window passes.
- **What goes wrong:** `cleanup.ts` deletes `custom_question`, `summary_text`, `follow_ups.text`, custom findings, and `call_events` at `retentionMs(env)`, but `bookings.ts:166` uses `iso(now - 30 * day)`, leaving `bookings.note` stored in D1 after captions have already been deleted. This violates *"The note is deleted with the captions, 30 days after the call"* (`docs/superpowers/specs/2026-12-19-table-booking-design.md:90`).

### 7. Dates / DST: valid future bookings in the second occurrence of a fall-back hour in negative-UTC time zones are rejected as being in the past
- **Code:** `apps/worker/src/api/bookings.ts:19-26`, `apps/worker/src/voice/times.ts:27-31`.
- **Steps:**
  1. In `America/New_York` on fall-back day `2026-11-01` (clocks fall back `02:00 EDT -> 01:00 EST` at `06:00 UTC`), let `now` be `2026-11-01T06:10:00Z` (`01:10 EST`, after the transition).
  2. The diner requests `2026-11-01` at `01:30` (20 minutes in the future, `06:30 UTC`).
  3. `validBookingTime` (`bookings.ts:22`) calls `atLocalClock` -> `localMoment('America/New_York', '2026-11-01', '01:30')`.
  4. In `times.ts:28-31`: `local = 01:30Z`, `offset(01:30Z) = -4h`, `guess = 05:30Z`, `offset(05:30Z) = -4h`, returning `at = 05:30Z` (the first `01:30 EDT`, 40 minutes in the past).
  5. `at > now` (`05:30Z > 06:10Z`) evaluates to `false`.
- **What goes wrong:** A valid future booking 20 minutes ahead is rejected with `400 Invalid request`. (In non-negative zones such as `Europe/London`, `localMoment` resolves to the second occurrence instead.)

### 8. Dates / restaurant closed: `validBookingTime` allows `at === Date.parse(scheduledFor)` with zero lead time, wasting a call and quota on an impossible booking
- **Code:** `apps/worker/src/api/bookings.ts:24`, `apps/worker/src/api/admission.ts:39, 54`.
- **Steps:**
  1. A restaurant is closed now and `schedule()` returns `scheduledFor = '2026-06-02T11:30:00.000Z'` (`12:30` Lisbon).
  2. The diner requests a table for `2026-06-02` at `12:30` (`at === Date.parse(scheduledFor)`).
  3. `bookings.ts:24` accepts it (`at >= Date.parse(scheduledFor)` is `true`).
  4. At `12:30:00` the DO starts dialling; by the time staff answer and confirm the allergy/access summary (`12:31+`), `at <= Date.now()` so `cannotOffer()` skips the offer with `reason: 'time_passed'`.
- **What goes wrong:** The restaurant is rung and the diner's quota is spent on a booking that can never be offered once the call starts.

### 9. Time zone fallback: when Google omits `timeZone`, `admission.ts` permanently persists the country-capital default into `venues.timezone`
- **Code:** `apps/worker/src/api/admission.ts:35-38` vs `apps/worker/src/api/branch.ts:55-61`.
- **Steps:**
  1. A restaurant in a multi-zone supported country (e.g. Canary Islands in `ES` or Azores in `PT`) is missing `timeZone` in Google Places (`p.zone` is `undefined`, `row.timezone` is `NULL`).
  2. `branch.ts:55-61` deliberately writes `knownZone ?? null` to avoid saving a guess.
  3. On `POST /calls`, `admission.ts:35-38` computes `timeZone = zone(p.zone) ?? zone(row.timezone) ?? defaults.get(country)` (`Europe/Madrid` or `Europe/Lisbon`) and runs `UPDATE venues SET timezone=? WHERE id=?`.
- **What goes wrong:** The 1-hour-wrong capital timezone is saved permanently in `venues.timezone` (until Google ever starts returning `p.zone`), causing wrong booking cutoff validation, wrong `scheduledFor`, and PII deletion 1 hour early in `cleanupBookings`.

### 10. Diner harm: if Google Places `details()` fails or hits its daily 200-call cap during `deliver()`, the confirmation email omits the restaurant name and address
- **Code:** `apps/worker/src/api/bookings.ts:119-125`, `apps/worker/src/api/places.ts:250-265`.
- **Steps:**
  1. `places.ts:250-263` caches details in isolate memory for 60 seconds, while a call with booking takes 2 to 7 minutes, so `deliver()` (`bookings.ts:119`) makes a fresh `details()` call (subject to the 200/day site-wide `dailyLimit` and with no retry).
  2. If Google returns a transient error or the daily details cap is reached, `.catch(() => undefined)` yields `place = undefined`.
- **What goes wrong:** `bookingEmail` sends *"Your table at the restaurant is confirmed."* with neither the restaurant's name nor its address (only the phone number from `c.to_number`).

---

## Issue #2: Disagreements between `apps/web`, the mocks, and the real API

Checked every booking request and response: `GET /session`, `POST /calls`, `POST /demo/calls`, `GET /calls/:id`, `GET /calls/:id/events`, `POST /calls/:id/booking`.

### 1. `POST /calls` and `POST /demo/calls` `400 invalid_request`: real server sends generic `"Invalid request"`, breaking field routing on Ask and falsely blaming the phone number on Demo
- **Server:** `apps/worker/src/api/bookings.ts:31` (`throw new Failure('invalid_request')`), `apps/worker/src/api/admission.ts:43` (`input(...)`), `apps/worker/src/api/common.ts:22` -> returns `400 { error: { code: 'invalid_request', message: 'Invalid request' } }` for past time, >90 days, DST missing hour, booking before `scheduledFor`, or schema failures on `firstName`/`lastName`/`phoneNumber`. Only `unfit_note` (`admission.ts:97`) and `unfit_question` (`admission.ts:99`) carry descriptive messages.
- **Web:**
  - `apps/web/src/features/ask/AskRestaurantScreen.tsx:535-580` matches `error.message` against `/note/i`, `/first\s*name/i`, `/last\s*name/i`, `/phone|number/i`, `/date|time|past|90/i`. None match `"Invalid request"`, so the user stays on Step 2 (Review) seeing *"Something went wrong while starting the call. Check your connection and try again."* instead of returning to the date/time or name field. In particular, because `BranchDetail` does not expose `scheduledFor` or opening hours, a diner booking at a currently closed restaurant for a time before it opens has no way to know why the call failed.
  - `apps/web/src/features/demo/DemoScreen.tsx:293-315` fails the same regexes on `"Invalid request"` and falls through to line 314: `setCallError(t('demo.invalidPhoneError'))` — falsely telling the judge their phone number is invalid when the booking date/time was rejected.
- **Mocks:** `apps/web/src/mocks/handlers.ts:1132-1152, 1240-1260` returned descriptive messages containing `"date"`, `"time"`, and `"90"` and never checked `scheduledFor`, masking both bugs in web tests. (Mocks also used a second message `'Change your note for the restaurant and try again.'` at `handlers.ts:1158`, whereas the real server always returns `'Your note must not contain names or contact details.'` at `admission.ts:97`.)

### 2. `POST /calls` and `POST /demo/calls` 90-day boundary: web & mocks allow 90 calendar days (up to `23:59`), real server enforces `now + 90 * 86,400,000 ms`
- **Server:** `apps/worker/src/api/bookings.ts:24` checks `at <= now + 90 * day` (exact rolling `90 * 24h` window from `now`).
- **Web & Mocks:** `apps/web/src/features/booking/bookingForm.ts:104-112, 235` and `apps/web/src/mocks/handlers.ts:1126, 1236` allow any time up to `23:59` on `minDate + 90` calendar days, and `<input type="date" max={maxDate}>` offers that date.
- **What goes wrong:** At `12:00` local time on `2026-06-01`, picking the date picker's own `max` date (`2026-08-30`) at `19:00` passes client validation and mocks, then fails on the real server with `400 Invalid request` (which then triggers Disagreement #1 above). Across a fall-back DST transition within 90 days, even the exact same clock time 90 calendar days later is `90 * 86400000 + 3600000 ms` and is rejected by the server.

### 3. `GET /calls/:id` `emailStatus` race on freshly completed calls
- **Server:** `apps/worker/src/api/calls.ts:74-77` + `apps/worker/src/api/bookings.ts:67` can return `booking: { status: 'confirmed', emailStatus: undefined }` while `recordCall` is still running in `waitUntil`.
- **Web & Mocks:** `apps/web/src/features/summary/CallSummaryScreen.tsx:78-80` stops polling whenever `emailStatus !== 'sending' && status !== 'checking'`. `apps/web/src/mocks/callEngine.ts:775` sets `emailStatus = 'sending'` (or `'no_address'`) synchronously before emitting `confirmed`/`complete`, so tests never saw `confirmed` + `emailStatus: undefined`.

### 4. `GET /calls/:id` abandoned call state vs summary rendering
- **Server:** `calls.ts:44, 70` + `bookings.ts:57-68` returns `{ state: 'failed', booking: { status: 'requested' } }` for an abandoned call before daily cron runs.
- **Web:** `apps/web/src/features/booking/BookingResult.tsx:184` renders *"Booking in progress — Return to the live call..."* on a terminal failed summary.

### 5. `POST /calls/:id/booking` 401 handling
- **Server:** `apps/worker/src/api/handler.ts:20` returns `401 sign_in_required` if the session expired or was revoked.
- **Web:** `apps/web/src/features/live/LiveCallScreen.tsx:786-800` has no 401 branch and shows *"Could not send your answer. Check your connection and try again."* instead of offering sign-in.

### 6. Minor mock-vs-server differences on `GET /calls/:id`
- **Demo `restaurantPhone`:** Server (`bookings.ts:61`) returns `restaurantPhone: undefined` for `casa-lima-demo` (and `casa-lima-test`) because `google_place_id` is `NULL`; mocks (`apps/web/src/mocks/callEngine.ts:1168`) inject `+351218874321` on demo calls. (`BookingResult.tsx` handles `undefined` without error.)
- **Deleted booking captions notice:** The real server has no flag on `CallSnapshot` indicating whether booking captions were erased; `CallSummaryScreen.tsx:200-217` infers it from `booking.status`/`reason`, showing *"We deleted this part of the call to protect your details."* even on `reason: 'call_ended'` when `captions.length === 0` (call never connected), while omitting it when a diner declined or timed out on a `change: true` offer after booking utterances were erased by `forgetBooking`.

---

## Direct Answers to Questions

1. **Can one account see, answer or change the booking of another, or of a demo session?**
   No. Every private call route (`GET /calls`, `GET /calls/:id`, `GET /calls/:id/events`, `POST /calls/:id/booking`, `POST /calls/:id/follow-ups`, `POST /calls/:id/end`, `POST /calls/:id/preview`) passes through `privateRoute` (`handler.ts:18-59`), which requires a signed-in session, checks CSRF + `Origin` on writes, and runs `ownedCall` (`calls.ts:21-34`) filtering by `c.user_id = s.user_id AND c.is_demo = s.is_demo AND (c.is_demo = 0 OR c.session_id = s.id_hash)` before calling `answerOffer` or `bookingDetails`. Deleting a demo session sets `calls.session_id = NULL` (`0001_initial.sql:34`), so a later demo session cannot access an earlier judge's call. `POST /calls` and `POST /demo/calls` enforce `demo === !!s.is_demo` (`admission.ts:44`), `reports.ts` never reads `bookings`, and `deliver()` (`bookings.ts:116`) suppresses email when `c.is_demo = 1`.

2. **Can two emails go out, or none without saying so? Can the email hold something that the diner did not expect, or that is not true?**
   - **Two emails:** No. `sendConfirmation` (`bookings.ts:145-148`) claims sending with one atomic `UPDATE ... WHERE status='confirmed' AND email_status IS NULL ... RETURNING`, and all 3 Resend attempts share `Idempotency-Key: booking/<callId>` (`bookings.ts:137`).
   - **None without saying so:** **Yes** — see Issue #1 #2 (if the claim `UPDATE` in `sendConfirmation` fails transiently or the isolate dies between `DB.batch` and `sendConfirmation`, `call-store.ts:38` swallows the error, `email_status` stays `NULL` forever, cleanup ignores `NULL`, and the summary never reports a failure) and Issue #1 #3 (race right after `complete` returns `emailStatus: undefined`, stopping frontend polling so the diner never sees `failed` unless they reload). Also, if Resend accepts an email and the final `UPDATE bookings SET email_status='sent'` (`bookings.ts:151`) fails, cleanup flips `sending` to `failed` 24 hours later even though the email actually arrived.
   - **Unexpected/untrue content:** **Yes** — `bookingEmail` (`bookings.ts:101`) sends `b.condition` verbatim, which can expose allergy/access details in email (Issue #1 #1), and if Google Places fails or hits its daily cap in `deliver()`, the email says `"Your table at the restaurant is confirmed."` with no restaurant name or address (Issue #1 #10).

3. **Are the name, number and note deleted when the design says, in the restaurant's time zone, in every ending?**
   Mostly, with three gaps:
   - **Abandoned calls before daily cron** (Issue #1 #5): `calls.ts` exposes `state: 'failed'` without updating D1, so `close_booking` does not fire and `first_name`, `last_name`, `phone_number`, and `note` remain in D1 until `03:17 UTC` cleanup (even if the user clicks End call).
   - **Configurable caption retention** (Issue #1 #6): `bookings.ts:166` hardcodes `30 * day` instead of `retentionMs(env)`, so if `CAPTION_RETENTION_DAYS < 30`, `note` is not deleted with captions.
   - **Guessed venue timezone** (Issue #1 #9): if Google omits `timeZone` in a multi-zone country (`ES`/`PT`), `admission.ts:37` persists the capital zone, shifting midnight deletion by 1 hour. (When `v.timezone` is accurate, `cleanupBookings` at `bookings.ts:159-172` uses `localDate(now, zone(timezone) ?? 'UTC')` and `date < localDate`, which correctly deletes on the day after the booking date in the restaurant's own time zone — including not deleting early at `03:17 UTC` for Americas time zones.)

4. **Can a booking exist without its call, or a call start without its booking?**
   No. `admission.ts:81` inserts `calls` and `bookings` in one `DB.batch` transaction, and `insertBooking` (`bookings.ts:36-37`) uses `INSERT INTO bookings ... SELECT ... FROM calls WHERE id=?`, so a rejected conditional call insert inserts 0 booking rows. `bookings.call_id REFERENCES calls(id) ON DELETE CASCADE` (`0006_bookings.sql:2`) deletes the booking row when `admission.ts:95` runs `DELETE FROM calls WHERE id=?` on a `startCall` refusal. The same `booking` object is passed to `startCall` (`admission.ts:90`).

5. **Dates: change of clocks, 90 days, a booking before the planned call, restaurants in another time zone, no time zone known.**
   - **Change of clocks:** Spring-forward missing hours are rejected via round-trip check (`bookings.ts:24-25`). Fall-back repeated hours have a bug in negative-UTC zones (`America/*`, `Atlantic/Azores`): during the second occurrence, valid future times in that same hour are rejected as past (Issue #1 #7).
   - **90 days:** Server uses `at <= now + 90 * 86400000` (`bookings.ts:24`), disagreeing with web & mocks which allow 90 calendar days up to `23:59` (Issue #2 #2), and rejecting the same clock time 90 calendar days ahead across a fall-back DST transition.
   - **Booking before the planned call:** `at < Date.parse(scheduledFor)` is rejected with a generic `400 Invalid request` that the UI cannot explain (Issue #2 #1), and `at === Date.parse(scheduledFor)` is accepted with zero lead time even though the call cannot complete questions before the booking time passes (Issue #1 #8).
   - **Restaurants in another time zone:** Validation (`bookings.ts:21-25`) and cleanup (`bookings.ts:168-171`) use the restaurant's `timeZone`, independent of UTC or device time zone.
   - **No time zone known:** For countries not in `defaults` (`GB`/`PT`/`ES`/`FR`), `admission.ts:36` refuses with `403 not_allowed` (so no booking can start without a zone) and `branch.ts:57` throws `500 internal`. For `GB`/`PT`/`ES`/`FR`, `admission.ts:35-38` falls back to `defaults.get(country)` and persists that guess into `venues.timezone` (Issue #1 #9).

6. **Does the migration work on the live database, with calls that are going on?**
   Yes, provided migration `0006_bookings.sql` is applied **before** deploying the new Worker code (as noted in Task 8). `0006_bookings.sql` only creates a new `bookings` table and an `AFTER UPDATE OF state ON calls` trigger (`close_booking`); it does not alter `calls` or rewrite existing tables, and ongoing calls without a `bookings` row match 0 rows in the trigger. Deploying the new Worker *before* applying `0006_bookings.sql` would break every `GET /calls/:id` (`calls.ts:88`) and daily `cleanupExpired` (`cleanup.ts:32`) with `no such table: bookings`, even while `BOOKINGS_ENABLED="false"`.

---

## Parts not checked

- **`git diff dc9f650..HEAD`:** Could not be executed inside the sandbox because this worktree's `.git` pointer references `C:/cloudflare_projects/CallAhead/.git/worktrees/CallAhead-wt-web` outside the sandbox (`fatal: not a git repository`). Instead, I read the full current files on disk in `apps/worker/src/api/`, `apps/worker/migrations/`, `apps/worker/src/voice/`, `apps/worker/test/api/`, and `apps/web/`.
- **Live Cloudflare D1 / Wrangler migration execution & `apps/worker` test runs:** Not executed (read-only review).
- **Voice internals outside the API boundary:** Checked `times.ts`, `session.ts`, `booking-desk.ts`, and `call-session.ts` only where they interact with Track D (`startCall`, `answerOffer`, `recordCall`, `atLocalClock`/`localMoment`, and `condition`). Did not review `voice/review.ts`, `voice/placeholders.ts`, `voice/agent.ts`, or `voice/booking.ts` in full.
