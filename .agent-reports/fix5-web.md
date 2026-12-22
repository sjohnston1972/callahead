# Fix5 Web Report

## Fixes #40

Prevented deleting the wrong account when the signed-in account changes in another tab or before confirmation:

- **`apps/web/src/features/account/PreferencesScreen.tsx`**:
  - Captured the target account (`{ userId, email }`) when opening the `"Delete your account?"` dialog and displayed `"Account: <email>"` inside the dialog.
  - Automatically closed the dialog whenever the signed-in account changes (including changes synced from another tab).
  - Just before sending `DELETE /api/v1/account`, re-fetched `GET /api/v1/session`; if the signed-in user ID no longer matches the target account (or the user is signed out), aborted without sending `DELETE`, updated the session cache, closed the dialog, and showed `"Another account is now signed in. Your account was not deleted."`.
- **`apps/web/src/app/App.tsx`**:
  - Added a `BroadcastChannel('callahead-auth')` listener/broadcaster (no PII) in `AccountTransitionMonitor` so switching accounts in another tab immediately triggers a session refetch in open tabs.
- **`apps/web/src/i18n/en-GB.ts`**:
  - Added `preferences.deleteAccountTarget` and `preferences.deleteAccountChanged`.

## Fixes #41

Made SSE live captions recover automatically when `EventSource` closes permanently (`readyState === 2`):

- **`apps/web/src/api/stream.ts`** & **`apps/web/src/api/index.ts`**:
  - Updated `EventSourceCallStreamAdapter` to detect `source.readyState === 2` (`CLOSED`) on error, tear down the dead `EventSource`, and reopen a new stream with backoff `1s, 2s, 4s, then every 8s` (`STREAM_RECONNECT_DELAYS_MS`) from `Math.max(lastSeq, handlers.getAfterSeq?.() ?? 0)`.
  - Added immediate reconnect attempts on `window` `'online'` and `document` `'visibilitychange'` (`visibilityState === 'visible'`) when disconnected or waiting on backoff.
  - Enforced a strict single-stream invariant (`closeCurrentSource()` before creating a new `EventSource`) and full cleanup of listeners and timers on `close()`.
- **`apps/web/src/features/live/useLiveConnection.tsx`**:
  - Passed `getAfterSeq: () => lastSeqRef.current` so reopened streams incorporate sequence numbers learned from fallback snapshot polling.
  - Kept fallback snapshot polling running beside stream reconnect attempts.
  - Announced connection loss once when entering reconnecting state and connection restoration once upon recovery, not on every retry.
  - Closed the SSE subscription synchronously upon receiving a terminal `state` event so server-side stream close after call end does not fire a spurious `"Connection lost"` announcement or retry.

## Fixes #42

Stopped offline pages from hanging indefinitely on `"Loading..."`:

- **`apps/web/src/app/App.tsx`**:
  - Set `networkMode: 'always'` on `queries` in `createAppQueryClient()` so TanStack Query runs and fails immediately when `navigator.onLine === false` instead of pausing queries forever in `isPending`.
- **`apps/web/src/api/client.ts`**:
  - In `apiRequest` and `apiRequestVoid`, failed immediately with `TypeError('Failed to fetch')` when `navigator.onLine === false`.
- **`apps/web/src/app/router.tsx`**, **`apps/web/src/app/ErrorBoundary.tsx`**, & **`apps/web/src/app/AppShell.tsx`**:
  - Converted routes to `appRoutes: RouteObject[]` with `lazyRoute(...)` and `resetFailedLazyRoutes()` so offline dynamic-import failures propagate immediately to `ErrorBoundary` (displaying the offline message with `"Try again"`) and reload cleanly on `"Try again"` or route navigation (`<ErrorBoundary key={pathname}>`).
- **`apps/web/src/features/explore/ExploreScreen.tsx`**, **`apps/web/src/features/calls/CallsListScreen.tsx`**, **`apps/web/src/features/account/SavedScreen.tsx`**, & **`apps/web/src/features/account/PreferencesScreen.tsx`**:
  - Used `getLoadErrorMessage(...)` consistently so offline load failures render the offline message with `"Try again"`.
- **`apps/web/src/features/live/LiveCallScreen.tsx`** & **`apps/web/src/features/live/useLiveConnection.tsx`**:
  - Passed `sessionQuery` down from `LiveCallScreen` to `useLiveConnection` instead of creating a second `useSessionQuery()` observer inside the child, eliminating an offline mount/unmount loop when `/session` fails.

## Fixes #43

Made the browser Back button show the same table-booking leave warning as the in-app Back arrow:

- **`apps/web/src/app/App.tsx`** & **`apps/web/src/app/router.tsx`**:
  - Switched from `<BrowserRouter>` / `<MemoryRouter>` to `createBrowserRouter` / `createMemoryRouter` with `<RouterProvider>` so React Router's data-router `useBlocker` is available.
- **`apps/web/src/features/booking/BookingLeaveGuard.tsx`**:
  - Used React Router's `useBlocker` when inside a data router (`UNSAFE_DataRouterContext`) so browser Back, the top Back arrow, and navigation links all open the same `"Leave this call?"` dialog during an unsettled booking (`requested`, `offered`, or `booking`).
  - Choosing `"Leave anyway"` calls `blocker.proceed()` and leaves in one press; choosing `"Stay on live call"` calls `blocker.reset()`; settling or ending the call resets any pending blocker automatically.
  - Preserved a click-guard fallback for isolated `<MemoryRouter>` unit tests.

## Fixes #44

Added clear warnings that deleting a call or an account does not cancel any restaurant table booking:

- **`apps/web/src/i18n/en-GB.ts`**:
  - Added `summary.deleteBookingNotCancelled` (`"This does not cancel your table. To cancel it, ring the restaurant."`) and `preferences.deleteAccountBookingNotCancelled` (`"This does not cancel any table that is booked. Ring the restaurant to cancel."`).
- **`apps/web/src/features/summary/CallSummaryScreen.tsx`**:
  - Displayed `summary.deleteBookingNotCancelled` in the `"Delete this call?"` dialog whenever `snapshot.booking.status` is `'confirmed'` or `'unconfirmed'`, along with the restaurant's phone number as a `tel:` link when `restaurantPhone` is present.
- **`apps/web/src/features/account/PreferencesScreen.tsx`**:
  - Displayed `preferences.deleteAccountBookingNotCancelled` in the `"Delete your account?"` dialog.

## Fixes #45

Kept the typed follow-up text box enabled and focused while sending, and handled call ending while typing or sending:

- **`apps/web/src/features/live/LiveActions.tsx`**, **`apps/web/src/features/live/LiveCallScreen.tsx`**, & **`apps/web/src/features/live/useLiveConnection.tsx`**:
  - Kept the follow-up `<textarea>` enabled and focused while a question is in flight; blocked duplicate submissions via `isSendingFollowUpRef` and the disabled Send button rather than disabling the text box, and preserved newly typed text if the user started typing another question before the first request settled.
  - When the call ends while the user is typing or a question is sending, kept their words visible with `"Your question was not sent, because the call has ended."` (`data-testid="live-unsent-on-end"`) and moved keyboard focus to `"View call summary"`.
- **`apps/web/src/ui/Button.tsx`**:
  - Updated `LinkButtonProps` to `ComponentPropsWithRef<typeof Link>` so `viewSummaryLinkRef` can focus `"View call summary"`.
- **`apps/web/src/i18n/en-GB.ts`**:
  - Added `live.followUpCallEndedUnsent`.

## Refs #46

Updated call-retention wording for real calls and demo calls across the web app (server-side 30-day demo call deletion is tracked separately on the worker track):

- **`apps/web/src/i18n/en-GB.ts`**:
  - Updated `warnings.callRetention` to: `"We keep the word-for-word text of your call for 30 days, and the person who runs CallAhead can read it to fix faults. The answers and the summary stay until you delete the call."`
  - Added `warnings.demoCallRetention`: `"We delete everything about a demo call after 30 days. Until then, the person who runs CallAhead can read the text to fix faults."`
- **`apps/web/src/features/ask/AskReview.tsx`**:
  - Uses `warnings.callRetention` for real/simulated restaurant calls.
- **`apps/web/src/features/demo/DemoScreen.tsx`**:
  - Uses `warnings.demoCallRetention` in both the Step 2 call disclosure and the phone-in demo block.

## Refs #48

Displayed the specific refusal reason on typed follow-up questions and handled `question_limit` cleanly (worker-side reason emission is tracked separately):

- **`apps/web/src/i18n/en-GB.ts`**:
  - Added `live.followUpReason.personal`, `live.followUpReason.unsuitable`, `live.followUpReason.not_checked`, `live.followUpReason.call_over`, and `live.followUpQuestionLimit` (`"You cannot ask more questions in this call."`).
- **`apps/web/src/features/live/liveCallReducer.ts`**, **`apps/web/src/features/live/useLiveConnection.tsx`**, **`apps/web/src/features/live/LiveActions.tsx`**, **`apps/web/src/features/live/LiveTranscript.tsx`**, **`apps/web/src/features/live/LiveCallScreen.tsx`**, & **`apps/web/src/features/summary/CallSummaryScreen.tsx`**:
  - Propagated `FollowUpReason` (`personal`, `unsuitable`, `not_checked`, `call_over`) from `POST /calls/:id/messages` responses, SSE `message` events, and snapshots.
  - Offered `"Send again"` with the same words only when `reason === 'not_checked'`.
  - For other refusal reasons (`personal`, `unsuitable`), kept the user's words in the input box so they can edit and resend.
  - On HTTP 429 `question_limit`, displayed `"You cannot ask more questions in this call."` with no wait time and switched the text box off for the rest of the call.
- **`apps/web/src/mocks/callEngine.ts`** & **`apps/web/src/mocks/handlers.ts`**:
  - Updated mock follow-ups to return `reason` (`personal`, `unsuitable`, `not_checked`, `call_over`), mark unasked accepted follow-ups `failed` with `call_over` on terminal call state, and enforce 10 questions per call (`429 question_limit`).

## Refs #51

Gave distinct user-facing messages for call-start refusals and refreshed session state on `conflict` (worker-side admission error codes are tracked separately):

- **`apps/web/src/i18n/en-GB.ts`**:
  - Added `ask.startRestaurantBusy` (`"This restaurant is already on the phone with us. Try again in a few minutes."`) and `ask.startRestaurantLimit` (`"This restaurant has already had its calls for today. Try again tomorrow."`).
- **`apps/web/src/features/ask/useAskDraft.tsx`** & **`apps/web/src/features/demo/DemoScreen.tsx`**:
  - On `conflict`, re-fetched `GET /api/v1/session`; if `activeCallId` is present, updated session state so the active-call notice and `"Open live call"` link appear; otherwise displayed `ask.startRestaurantBusy`.
  - Handled `restaurant_limit` (`ask.startRestaurantLimit`), `daily_cap_reached` (`ask.reasonDailyCap`), and kept `quota_reached` for the diner's own quota.
- **`apps/web/src/mocks/handlers.ts`**:
  - Returned `daily_cap_reached` on `POST /calls` and `POST /demo/calls` when the site daily cap is reached.

## Fixes #52

Made live translation easy to discover on `/demo` and clarified the phone-in demo:

- **`apps/web/src/i18n/en-GB.ts`**:
  - Added `demo.translationHint`: `"To see live translation, choose Portuguese and answer in Portuguese, or choose captions in another language."`
  - Added `demo.phoneInNoScreen`: `"You hear the result on the phone. Nothing appears on this page."`
- **`apps/web/src/features/demo/DemoScreen.tsx`**:
  - Preset captions (`readingLang`) to English (`en-GB`) and displayed `demo.translationHint` above the language selectors in Step 2.
  - Added `demo.phoneInNoScreen` and `warnings.demoCallRetention` to the phone-in block.
  - Adjusted Step 2 vertical spacing so `#demo-answer-lang` stays cleanly clear of the fixed mobile bottom navigation bar at 390px.

## Fixes #53

Made the live sound wave animate only while someone is speaking:

- **`apps/web/src/features/live/useLiveConnection.tsx`** & **`apps/web/src/features/live/LiveCallScreen.tsx`**:
  - Tracked active speech for 2 seconds (`WAVE_SPEAKING_WINDOW_MS = 2000`) after each live `caption` event from `staff` or `assistant`.
  - Forced the wave still when the call is not `connected`, on hold (`/\bon hold\b/i.test(statusDetail)`), in silence, when `"Pause announcements"` is enabled, or when `prefers-reduced-motion: reduce` matches.
  - Rendered the wave (`data-testid="live-sound-wave"`, `data-speaking`) with the `.speaking` class only when all conditions are met.
- **`apps/web/src/index.css`**:
  - Scoped the wave bar keyframe animation to `.ca-sound-wave.speaking i` and explicitly disabled it under `@media (prefers-reduced-motion: reduce)`.

## Refs #54

Aligned the frontend mocks with the real worker API (worker-side case-insensitive demo code check is tracked separately):

- **`apps/web/src/mocks/handlers.ts`**:
  - Verified demo access codes are accepted in any case.
  - Updated mock SSE frames on `GET /api/v1/calls/:id/events` to include `event: ${event.type}\n` matching `apps/worker/src/voice/live-events.ts`.
  - Updated `POST /api/v1/reports` so republishing a withdrawn report (either via idempotency-key replay or reusing the same `previewId`) returns `409 stale_preview`, matching `apps/worker/src/api/handler.ts` and `apps/worker/src/api/reports.ts`.

## Tests Added / Updated

- **`apps/web/test/fix5-web.test.tsx`** (new): 14 unit tests covering all 12 issues (`#40`, `#41`, `#42`, `#43`, `#44`, `#45`, `#46`, `#48`, `#51`, `#52`, `#53`, `#54`) plus verification that `en-GB.ts` has no em-dashes.
- **`apps/web/e2e/fix5-web.spec.ts`** (new): 5 Playwright + axe-core (WCAG 2.2 AA) E2E tests covering `#40`, `#41`, `#42`, `#43`, and `#45`.
- **`apps/web/test/ask.test.tsx`**, **`apps/web/test/codex-review-fixes.test.tsx`**, **`apps/web/test/demo-prefs-saved.test.tsx`**, **`apps/web/test/live.test.tsx`**, **`apps/web/e2e/w2.spec.ts`**, & **`apps/web/e2e/fix4-web.spec.ts`**: updated assertions for the new `#46` retention wording, `#48` `not_checked`-only resend rule, and waiting for lazy `/demo` Step 1 mount before bounding-box measurement.

## Commands Run and Results

1. `pnpm --filter @callahead/web exec playwright test --workers=1`
   - **91 passed (91)** (0 failed, 6.5m), including all 5 new tests in `e2e/fix5-web.spec.ts` and all existing specs.
2. `$env:XDG_CONFIG_HOME = $env:TEMP; pnpm check` (redirected Wrangler's XDG log directory to `$env:TEMP` so the dry-run build succeeds inside the sandbox)
   - `pnpm -r typecheck`: passed (`packages/contract`, `apps/web`, `apps/worker`).
   - `pnpm lint`: passed (0 errors, 0 warnings).
   - `packages/contract` tests: **16 passed (16)**.
   - `apps/web` unit tests: **25 test files passed, 310 passed (310)**.
   - `apps/worker` unit tests: **11 test files passed, 760 passed (760)**.
   - `pnpm -r build`: passed (`vite build` + `wrangler deploy --dry-run`).

## Open Questions

- None. No changes to `packages/contract` were needed.
- Note for the worker track (`#54`): `apps/worker/src/voice/live-events.ts` (rather than `events.ts`) defines the SSE frame format `id: ...\nevent: ${event.type}\ndata: ...\n\n`, which `apps/web/src/mocks/handlers.ts` now mirrors.
