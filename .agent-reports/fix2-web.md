# Track W Report: fix2-web

Branch: `track/web` (worktree `C:\cloudflare_projects\CallAhead-wt-web`). Changes are uncommitted and limited to `apps/web` (plus this report). No files in `packages/contract` or `apps/worker` were changed.

## What changed by issue

### #19 and #30: Unified "Still to check" rule and checkbox hint
- `apps/web/src/features/restaurant/evidenceHelpers.ts`: Added `evaluateTopicEvidence()` and `classifyBranchTopics()` implementing the single SPEC section 12.4 rule shared by Explore search filtering and the restaurant page (`getStillUnansweredTopics()`). A topic now needs checking when it has no recent staff answer, only a yes with a warning/caveat, a partial/unknown/conflicting answer, or an older report that says no. Clean recent yes answers and recent confirmed no answers do not appear under "Still to check".
- `apps/web/src/mocks/handlers.ts`: Updated mock `classify()` to delegate directly to `classifyBranchTopics()` so mock search and the restaurant page always agree.
- `apps/web/src/features/restaurant/WebsiteCheckScreen.tsx` & `apps/web/src/i18n/en-GB.ts`: Renamed the heading to `"Still to check"` and added the short hint `"Tick what you want us to ask."` inside the band for non-demo visitors so ticking is explained clearly while keeping the first checkbox above the sticky `Call Ahead` bar on 390px phones.
- Updated affected assertions in `apps/web/test/website-check.test.tsx`, `apps/web/test/demo-b-issues.test.tsx`, `apps/web/test/mocks.contract.test.ts`, and `apps/web/e2e/phone.spec.ts`.

### #18: Named regions and conditional keyboard focus on Live call
- `apps/web/src/features/live/LiveTranscript.tsx`:
  - Marked the scrollable captions container (`data-testid="captions-scroll-region"`) with `role="region"` and `aria-labelledby="live-captions-heading"` (removing the duplicate `aria-labelledby` from its outer `<section>` wrapper so there is one unique landmark named `"Live captions"`).
  - Gave the answers column (`data-testid="live-answers-column"`) `role="region"` and `aria-label` (`"Answers so far"` during the call, `"Checked answers"` once terminal), removed duplicate nested region naming, and applied `tabIndex={0}` only when the column actually scrolls (`overflow-y` is `auto`/`scroll` and `scrollHeight > clientHeight + 1`). On phones (< 1100px) where it does not scroll, it is skipped in the Tab order.

### #9: Remove deleted booking captions from screen reader announcements
- `apps/web/src/features/live/useLiveConnection.tsx`: When a newer or terminal snapshot removes captions (such as booking captions deleted to protect the diner's name and phone number), removed the matching entries from both `announcedUtterancesRef` and `captionAnnouncements` while keeping surviving `<p key={item.id}>` nodes untouched so screen readers do not re-read the rest of the transcript.

### #15: Visible and spoken follow-up feedback with real refusal reasons
- `apps/web/src/features/live/LiveActions.tsx`: Added a compact inline status beside the follow-up box (`data-testid="follow-up-inline-status"`) showing `"Sending your question..."`, `"Sent. Waiting for a pause."`, `"Asked staff."`, or `"Could not be asked on the call."` right inside the sticky composer on mobile and desktop.
- `apps/web/src/features/live/useLiveConnection.tsx` & `LiveCallScreen.tsx`: Added a persistent polite `role="status"` live region (`data-testid="live-followup-announcements"`) that announces follow-up status transitions (`accepted`, `spoken`, `failed`) without replaying historical items on page reload.
- `apps/web/src/features/live/LiveCallScreen.tsx`, `liveCallReducer.ts`, `LiveTranscript.tsx`, & `apps/web/src/i18n/en-GB.ts`: Replaced generic `"This question was not sent"` rejection messages with real reasons right above the text box (`role="alert"`), including formatted wait time from `Retry-After` on `429 rate_limited`, not-connected message on `409 conflict`, server message on `400 invalid_request`, and `401`/`403` messages. Stored the refusal reason on `LiveFollowUpItem` so it remains visible in the history list if the composer is closed.

### #17: Primary green "Sign in" buttons on Ask, Calls, and Saved
- `apps/web/src/features/ask/AskRestaurantScreen.tsx`, `apps/web/src/features/calls/CallsListScreen.tsx`, and `apps/web/src/features/account/SavedScreen.tsx`: Switched guest and 401 `"Sign in"` `LinkButton` controls from `variant="ghost"` to `variant="primary"`.

### NEW: Phone-in demo section on `/demo`
- `apps/web/src/lib/demoPhone.ts`: Added the single constant `DEMO_PHONE_IN_NUMBERS` with a comment documenting both UK and US Twilio phone-in demo lines.
- `apps/web/src/features/demo/DemoScreen.tsx` & `apps/web/src/i18n/en-GB.ts`: Added the short phone-in section on `/demo` (visible before and after entering the demo access code) with the exact wording `"Or ring us and play the restaurant."`, `tel:` links for `"+44 141 673 6572 (UK)"` (`tel:+441416736572`) and `"+1 656 219 4594 (US)"` (`tel:+16562194594`), and `"The assistant asks its questions. Stay on the line after its goodbye to hear what the diner would see."`.

### #20: Resolve Ask screen privacy contradiction
- `apps/web/src/features/ask/AskForm.tsx` & `apps/web/src/i18n/en-GB.ts`: When `session.calling.bookings === true`, the introduction hint now says `"The assistant never shares your name or contact details while asking your questions. They are only shared if you choose to book a table."` When booking is off, it says `"The assistant never shares your name or contact details."`

### #21: Gate welcome dialog table-booking sentence on booking flag
- `apps/web/src/features/intro/IntroDialog.tsx`, `apps/web/src/features/explore/ExploreScreen.tsx`, & `apps/web/src/i18n/en-GB.ts`: Passed `bookingsEnabled={sessionQuery.data?.calling.bookings === true}` into `IntroDialog` and split `intro.callBody` / `intro.callBodyWithBooking` so `"It can ask for a table too."` is shown only when booking is switched on.

### #22: Route too-soon booking time rejections to the time box
- `apps/web/src/features/booking/bookingForm.ts`: Added `resolveBookingDateTimeErrorField()`, which uses explicit server date-only or time-only wording when available, and for combined messages checks whether the submitted `date` is valid and within `[today, +90 days]` in the restaurant's local time zone, targeting `'time'` when the date is in range and `'date'` only when the date itself is out of range or invalid.
- `apps/web/src/features/ask/useAskDraft.tsx`, `apps/web/src/features/demo/DemoScreen.tsx`, & `apps/web/src/mocks/handlers.ts`: Updated both Ask and Demo error handlers to use `resolveBookingDateTimeErrorField()`, and updated mock booking validation to return separate messages for a past date vs a too-soon/past time.

### #23: Clear connection error messages without repeating the title
- `apps/web/src/ui/ErrorNotice.tsx`, `apps/web/src/ui/index.ts`, & `apps/web/src/i18n/en-GB.ts`: Added `getLoadErrorMessage()` which reports `"You appear to be offline. Check your internet connection and try again."` when `navigator.onLine === false`, `"Could not connect to CallAhead. Check your internet connection and try again."` on fetch `TypeError`, specific 401/403/API messages otherwise, and a distinct generic fallback.
- Wired `getLoadErrorMessage()` into `WebsiteCheckScreen.tsx`, `AskRestaurantScreen.tsx`, `LiveCallScreen.tsx`, `CallSummaryScreen.tsx`, and `ShareReportScreen.tsx`.

### #24: Separate booking email-missing text for normal accounts vs demo calls
- `apps/web/src/features/booking/BookingResult.tsx`, `apps/web/src/features/summary/CallSummaryScreen.tsx`, & `apps/web/src/i18n/en-GB.ts`: Passed `isDemo={isDemoCall}` to `BookingResult`. When `emailStatus === 'no_address'`, demo calls still show `"No confirmation email is sent for demo calls."`, while normal accounts show `"No confirmation email was sent because there is no email address on this account. Keep a note of these booking details."`

### #26: Align "Back to restaurant" and "Ask again" under Call summary
- `apps/web/src/features/summary/CallSummaryScreen.tsx`: Placed `"Back to restaurant"` and `"Ask again"` together as matching full-width secondary buttons in a responsive grid (`grid-cols-1 gap-2.5 sm:grid-cols-2`) so they stack flush at phone width (390px) and sit side by side on the same baseline at laptop width (1280px).

## Tests added
- Unit tests: `apps/web/test/fix2-web.test.tsx` (12 tests covering every issue listed above).
- Browser & axe tests: `apps/web/e2e/fix2-web.spec.ts` (3 tests verifying 390px phone and 1280px laptop layouts, bounding-box button alignment, computed button styles, region roles, inline follow-up visibility, and zero axe-core WCAG 2.2 AA violations).

## Commands run and results
1. `$env:XDG_CONFIG_HOME = $env:TEMP; pnpm check` (from repository root; `XDG_CONFIG_HOME` set to `$env:TEMP` because the sandbox blocks `wrangler` from writing logs under `C:\Users\steven\AppData\Roaming\xdg.config\.wrangler`)
   - `pnpm typecheck`: passed across `packages/contract`, `apps/web`, and `apps/worker`
   - `pnpm lint`: passed (0 errors, 0 warnings)
   - `pnpm test`:
     - `packages/contract`: 1 file, 16 passed
     - `apps/web`: 22 files, 270 passed
     - `apps/worker`: 11 files, 585 passed
   - `pnpm build`:
     - `apps/web`: `vite build` succeeded (main entry chunk 175.14 kB gzip)
     - `apps/worker`: `wrangler deploy --dry-run --outdir dist` succeeded
2. `pnpm --filter @callahead/web exec playwright test --workers=2`
   - 77 passed (0 failed), including axe-core WCAG 2.2 AA checks across 320px, 390px, 768px, 1280px, and 1440px viewports.
   - Note: an initial Playwright run with default 4 workers hit a 30s timeout on `e2e/w2.spec.ts:292` because the fast simulated call finished while tabbing under 4-worker CPU load; re-running the full 77-test suite with `--workers=2` passed 77/77 cleanly.

## Open questions and worker/contract notes
- **#22 worker follow-up (`apps/worker/src/api/bookings.ts`, Track D):** Per Track W scope rules, I did not edit `apps/worker/src/api/bookings.ts`. `prepareBooking()` currently throws one combined message (`"We cannot book for this date and time. Choose a later time, at most 90 days from today."`) for all invalid/too-soon/out-of-range booking times. On the web side, `resolveBookingDateTimeErrorField()` already routes valid-date rejections (such as a time that is too soon for a scheduled call) to the **Time** box and out-of-range dates to the **Date** box, and will also respect separate date-only vs time-only messages once Track D splits the error messages in `prepareBooking()`.
- No changes to `packages/contract` were needed.
