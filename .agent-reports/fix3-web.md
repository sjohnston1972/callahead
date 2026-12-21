# Track W Report: fix3-web

Branch: `track/web` (worktree `C:\cloudflare_projects\CallAhead-wt-web`). Changes are uncommitted and limited to `apps/web` (plus this report). No files in `packages/contract` or `apps/worker` were changed.

## What changed by issue

### #12: Delete a call and Delete my account
- `apps/web/src/ui/Dialog.tsx`: Added optional `initialFocusRef` prop so destructive confirmation dialogs can place initial keyboard focus on the Cancel button while keeping default Close-button focus for other dialogs.
- `apps/web/src/api/calls.ts`, `apps/web/src/api/account.ts`, `apps/web/src/api/index.ts`: Added `deleteCall(callId)` (`DELETE /api/v1/calls/:id`) and `deleteAccount()` (`DELETE /api/v1/account`), both using `apiRequestVoid` so `X-CSRF-Token` and existing 401/403/error handling apply consistently.
- `apps/web/src/features/summary/CallSummaryScreen.tsx` & `apps/web/src/features/calls/CallsListScreen.tsx`:
  - Added `"Delete this call"` on `/calls/:id`, rendered only when the call is in a terminal state (`isTerminalState(snapshot.state)`).
  - Opens a confirmation dialog stating everything that will be deleted (call, answers, summary, captions, follow-up questions, call log, and any report published from it) and that it cannot be undone, with `"Cancel"` focused first and `"Delete this call"` styled with `variant="destructive"`.
  - On `204`, clears/invalidates call, restaurant, and session caches and navigates to `/calls` showing `"Call deleted."` in the polite `role="status"` banner.
  - Displays offline, 401, 403 (including refreshed-session retry), 409 conflict, and generic errors via `ErrorNotice`.
- `apps/web/src/features/account/PreferencesScreen.tsx`, `apps/web/src/app/privateStateCleanup.ts`, & `apps/web/src/features/explore/ExploreScreen.tsx`:
  - Added a `"Delete account"` section with `"Delete my account"` on `/preferences`, rendered only for signed-in non-demo accounts (`Boolean(user && !user.isDemo)`).
  - Opens a confirmation dialog stating everything that will be deleted (account, saved preferences, all calls, answers, summaries, captions, follow-up questions, call logs, and any published reports) and that it cannot be undone, with `"Cancel"` focused first and `"Delete my account"` styled with `variant="destructive"`.
  - On `204`, clears CSRF token and private client state (`clearPrivateClientState`), refreshes `/session` as a guest, and navigates to `/` showing `"Your account has been deleted."` in a polite `role="status"` banner without covering it with the first-visit intro dialog.
  - Displays errors via `ErrorNotice` using the existing error messages.
- `apps/web/src/mocks/callEngine.ts` & `apps/web/src/mocks/handlers.ts`: Added `deleteMockCall`, `deleteMockCallsForUser`, and MSW handlers for `DELETE /api/v1/calls/:id` (204, 409 for active calls, 404, 401, 403) and `DELETE /api/v1/account` (204, 403 for demo account, 401, 403 for missing CSRF), including removing published reports from branch records and signing out.

### #25: "Report an error" form on a restaurant page
- `apps/web/src/api/restaurants.ts` & `apps/web/src/api/index.ts`: Added `submitCorrection(id, request)` calling `POST /api/v1/restaurants/:id/corrections` validated against `CorrectionRequestSchema` and `CorrectionSchema`.
- `apps/web/src/features/restaurant/ReportErrorForm.tsx` & `apps/web/src/features/restaurant/WebsiteCheckScreen.tsx`:
  - Replaced the `"coming soon"` message with an inline report form opened by `"Report an error"` in the same window.
  - Includes `"What is this about?"` (`The restaurant in general`, `The Google listing`, or any individual website finding from `branch.website.claims`), an optional `"Topic (optional)"` selector grouped by topic group, the required guidance sentence (`"We read every report. Reports are not shown on this page. Do not include names, phone numbers, email addresses or links."`), and a 500-character textarea with a live character counter.
  - On `201`, closes the form, returns focus to `"Report an error"`, and announces `"Thank you. We will read your report."` in a persistent polite `role="status"` region without showing the report on the page.
  - On `400`, explains in plain English that the report looked like it included contact details or a link while preserving the user's text. On `429`, shows when to try again using `formatWait(retryAfterSeconds)`.
- `apps/web/src/mocks/handlers.ts`: Added MSW handler for `POST /api/v1/restaurants/:id/corrections` enforcing CSRF, 5/hour rate limiting (`429` + `Retry-After`), target validation, contact/link screening (`400`), and returning `201` without exposing the report on the branch page.

### #13: "Check again" `retryAfter` cooldown
- `apps/web/src/features/restaurant/WebsiteCheckScreen.tsx`:
  - When `POST /api/v1/restaurants/:id/checks` responds with `retryAfter`, shows `"You can check again in about N seconds."` beside the `"Check again"` button, announces it politely once in the persistent `website-check-live-status` live region, disables the button while the countdown runs, and automatically re-enables the button and hides the notice once the cooldown finishes.
- `apps/web/src/mocks/handlers.ts`: Added an optional `__CALLAHEAD_MOCK_CHECK_RETRY_AFTER__` test hook for deterministic Playwright verification of `retryAfter` alongside unit tests using MSW overrides.

### #11: Call summary 30-day retention copy
- Checked `apps/web/src/features/summary/CallSummaryScreen.tsx` and `apps/web/src/i18n/en-GB.ts`.
- Nothing on the call summary screen says that the summary or the answer to your own question is deleted after 30 days. Existing copy already refers only to captions (`"Captions will be deleted on {{date}} (30 days after the call)."`, `"The captions for this call have been deleted."`) and typed follow-up text (`"Follow-up text deleted after 30 days."`).
- Made no change for #11.

### Translations (`apps/web/src/i18n/en-GB.ts`)
- Added all new user-facing copy in plain, short English with no em-dashes (verified by `mocks.contract.test.ts`).

## Tests added and updated
- Updated `apps/web/test/website-check.test.tsx` to assert the new Report an error form opens instead of the old "coming soon" message.
- Added `apps/web/test/fix3-web.test.tsx` (7 tests) covering:
  - `#12` Delete this call (ended vs active visibility, Cancel focused first, destructive button, CSRF DELETE, `/calls` `"Call deleted."` notice, 409 error handling, MSW contract checks).
  - `#12` Delete my account (hidden for guests and demo sessions, Cancel focused first, destructive button, session refresh, `/` guest state + `"Your account has been deleted."`, MSW contract checks).
  - `#25` Report an error form (target options, optional topic, required guidance, 500-char counter, empty validation, 400 contact/link message, 201 thank-you message, 429 retry wait, MSW handler rules).
  - `#13` Check again `retryAfter` (visible countdown beside button, polite live announcement, disabled button during cooldown, automatic re-enable when timer elapses).
- Added `apps/web/e2e/fix3-web.spec.ts` (4 Playwright + axe-core WCAG 2.2 AA tests at 390px mobile viewport) covering the Delete this call dialog, Delete my account dialog, Report an error form, and Check again `retryAfter` cooldown, verifying zero axe violations and zero horizontal scroll.

## Commands run and results
1. `pnpm check` (from repository root):
   - `pnpm typecheck`: passed across `packages/contract`, `apps/web`, and `apps/worker`.
   - `pnpm lint`: passed (0 errors, 0 warnings).
   - `pnpm test`:
     - `packages/contract`: 1 file, 16 passed.
     - `apps/web`: 23 files, 277 passed.
     - `apps/worker`: 11 files, 635 passed.
   - `pnpm build`: `apps/web` `vite build` passed (main chunk 176.13 kB gzip). `apps/worker` `wrangler deploy --dry-run --outdir dist` hit sandbox `EPERM` writing to `C:\Users\steven\AppData\Roaming\xdg.config\.wrangler\logs`, so `pnpm build` was verified immediately after with `XDG_CONFIG_HOME` pointed to a writable temp/scratch directory:
2. `$env:XDG_CONFIG_HOME = '<scratch>\xdg'; pnpm build`:
   - `apps/web` `vite build`: passed.
   - `apps/worker` `wrangler deploy --dry-run --outdir dist`: passed (exit code 0).
3. `pnpm --filter @callahead/web exec playwright test --workers=2`:
   - 81 passed (0 failed, 4.9m), including all 4 new `e2e/fix3-web.spec.ts` mobile 390px + axe tests.

## Open questions and contract notes
- None. No changes to `packages/contract` or `apps/worker` were needed.

## Review fixes

### Changes made
1. **Account deletion while a call is waiting or running (409 conflict)**:
   - `apps/web/src/i18n/en-GB.ts`: Added `preferences.deleteAccountConflictError` (`"You have a call that is waiting or running. Delete your account after it ends."`).
   - `apps/web/src/features/account/PreferencesScreen.tsx`: Added the `409` / `conflict` branch in `deleteAccountMutation.onError`.
   - `apps/web/src/mocks/handlers.ts`: Updated `DELETE /api/v1/account` to return `409 conflict` when the user has an active (non-terminal) call (`getActiveMockCallId(owner)`) instead of deleting the account or call.
2. **Call deletion 404 handling and no raw server error text**:
   - `apps/web/src/features/summary/CallSummaryScreen.tsx`: Treated `404` / `not_found` from `DELETE /api/v1/calls/:id` as deleted (cleans caches, goes to `/calls`, shows `"Call deleted."`).
   - `apps/web/src/features/summary/CallSummaryScreen.tsx` & `apps/web/src/features/account/PreferencesScreen.tsx`: Removed `getLoadErrorMessage` fallback in both delete flows so raw server error text is never displayed for any status; every error branch uses our own translated copy.
   - Replaced native `disabled={isPending}` on the `"Delete this call"` and `"Delete my account"` trigger buttons with `aria-disabled` + click guard so `Dialog` always restores keyboard focus to the trigger button after a failed delete.
3. **Persistent empty live regions for `"Call deleted."` and `"Your account has been deleted."`**:
   - `apps/web/src/features/calls/CallsListScreen.tsx` (`data-testid="calls-live-status"`) & `apps/web/src/features/explore/ExploreScreen.tsx` (`data-testid="account-deleted-status"`): Kept each `role="status" aria-live="polite" aria-atomic="true"` region mounted while empty, inserted the deletion notice text after mount (on the next tick after initial render / heading focus), and moved focus to the status notice (`statusFocusCount` / `accountDeletedFocusCount`).
   - `apps/web/src/app/App.tsx`: Widened `AppProps.initialEntries` from `string[]` to `InitialEntry[]` (matching `MemoryRouter`) so tests can render routes with initial location state cleanly.
4. **`WebsiteCheckScreen` `"Check again"` cooldown focus**:
   - `apps/web/src/features/restaurant/WebsiteCheckScreen.tsx`: Kept `"Check again"` focusable during `retryAfter` cooldown using `aria-disabled={isCheckingActive || isCooldownActive || undefined}` instead of native `disabled`, relying on `handleCheckButtonClick` to ignore clicks while cooling down.
5. **Remove deleted call from cached calls list pages before navigating**:
   - `apps/web/src/features/summary/CallSummaryScreen.tsx`: Added `removeCallFromListCaches` before navigating to `/calls`, stripping the deleted call from every cached `['calls', 'list']` page (both infinite-query pages on `/calls` and preview cache on `/saved`) so it never reappears even if reloading `/calls` fails.
6. **Report form stale website finding handling**:
   - `apps/web/src/features/restaurant/ReportErrorForm.tsx` & `apps/web/src/i18n/en-GB.ts`: Automatically resets the target dropdown to `"The restaurant in general"` (`branch`) whenever the chosen website finding disappears from `claims`. On a `400` for `website_claim`, checks current and freshly fetched branch claims so contact details/links are only blamed when the target finding is still valid; otherwise resets to `"The restaurant in general"` and explains the finding is no longer on the page (`restaurant.reportErrorTargetRemoved`).
7. **MSW corrections screening parity**:
   - `apps/web/src/mocks/handlers.ts`: Updated `containsContactInfo(text, kind)` to match `apps/worker/src/api/common.ts` `screenContact(text, kind)` verbatim and called `containsContactInfo(parsed.data.text, 'correction')` in `POST /api/v1/restaurants/:id/corrections`.
8. **Tests added and updated**:
   - `apps/web/test/fix3-web.test.tsx` (12 tests): Added exact request-body assertions for `branch`, `google_listing` (verifying no `targetId`), and `website_claim` (verifying exact claim id); tests for 409 account delete with active call (UI + MSW), 404 call delete treated as deleted, cached calls list removal when reload fails, never showing raw server error text in either delete flow, focus restoration after failed call and account deletes, live region mounted empty before `"Call deleted."` and `"Your account has been deleted."` arrive, `aria-disabled` focus retention on `"Check again"`, stale claim reset + non-contact 400 handling, and `'correction'` screening parity.
   - `apps/web/e2e/fix3-web.spec.ts`: Updated `#13` test to verify `"Check again"` keeps keyboard focus, is not natively disabled, has `aria-disabled="true"` during cooldown, and clears `aria-disabled` automatically.

### Verification commands and results
1. `$env:XDG_CONFIG_HOME = '<scratch>\xdg'; pnpm check` (from repository root):
   - `pnpm typecheck`: passed across `packages/contract`, `apps/web`, and `apps/worker`.
   - `pnpm lint`: passed (0 errors, 0 warnings).
   - `pnpm test`:
     - `packages/contract`: 1 file, 16 passed.
     - `apps/web`: 23 files, 282 passed.
     - `apps/worker`: 11 files, 635 passed.
   - `pnpm build`: `apps/web` `vite build` passed (main chunk 176.25 kB gzip) and `apps/worker` `wrangler deploy --dry-run --outdir dist` passed (exit code 0). (Note: bare `pnpm check` without `XDG_CONFIG_HOME` passes typecheck, lint, all 933 unit tests, and `apps/web` build, hitting only the sandbox `EPERM` on `AppData\Roaming\xdg.config\.wrangler\logs` in `apps/worker`.)
2. `pnpm --filter @callahead/web exec playwright test --workers=2`:
   - 81 passed (0 failed, 4.7m), including all 4 `e2e/fix3-web.spec.ts` mobile 390px + axe tests.
