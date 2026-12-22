# Fix4 Web Report

## Fixes #32

Made the live demo easy to discover from every entry point and removed dead ends when real calls are switched off:

- **`apps/web/src/app/AppShell.tsx`**:
  - Always show the `Demo` (`/demo`) link in both the desktop primary navigation and the mobile bottom navigation for all visitors, whether signed in, guest, or in a demo session.
  - Kept the 4-item mobile bottom navigation (`Explore`, `Saved`, `Calls`, `Demo`) with `>= 48px` touch targets and 2-row reflow at 320px / 200% text size.
- **`apps/web/src/features/explore/ExploreScreen.tsx`**:
  - Added a compact, calm demo callout card (`data-testid="explore-demo-callout"`) near the top of Explore for guests and demo sessions (hidden for signed-in regular users), reusing existing `ca-card` and secondary `LinkButton` styles.
  - Copy: `"Judging or just curious? Try a demo call: CallAhead rings your phone and you play the restaurant."` with a `"Try a demo call"` link to `/demo`.
  - Verified on a `375x667` viewport that the `"Find a restaurant"` search button stays completely above the fold and above the bottom navigation bar.
- **`apps/web/src/features/ask/AskRestaurantScreen.tsx`** & **`apps/web/src/features/ask/useAskDraft.tsx`**:
  - Added a `"Try a demo call"` link to `/demo` inside the cannot-call notice whenever calls are disabled (from either `session.calling` or `branch.calling`), and also on submit-time `calls_disabled` errors.
  - Ordered `calls_disabled` ahead of other reasons and suppressed the sign-in reason and `"Sign in"` button whenever calls are disabled for the restaurant or session, so guests read immediately that calls are switched off instead of being sent to sign in.
- **`apps/web/src/features/restaurant/WebsiteCheckScreen.tsx`**:
  - Added a calls-disabled notice (`data-testid="restaurant-calls-disabled-notice"`) with `"Phone calls are currently disabled."` and a `"Try a demo call"` link to `/demo` whenever calls are disabled for the restaurant or session (and the visitor is not already in a demo session/branch).
- **`apps/web/src/features/demo/DemoScreen.tsx`**:
  - Under the Step 1 access-code field, added `"No code? You can ring us instead and play the restaurant. No code needed."` with an accessible jump link (`"See our phone numbers"`, `href="#demo-phone-in-heading"`) that moves focus to the phone-in heading (`tabIndex={-1}`).
  - Confirmed the phone-in section (`Or ring us and play the restaurant.`) is visible before entering any code and displays both UK and US phone numbers as `tel:` links.
- **`apps/web/src/i18n/en-GB.ts`**:
  - Added `explore.demoCallout`, `demo.noCodeHint`, and `demo.noCodeJumpLink` in plain English with no em-dashes.

## Fixes #33

Removed all claims that nobody has reported a problem on restaurant pages:

- **`apps/web/src/i18n/en-GB.ts`**:
  - Removed `restaurant.evidenceCommunityEmpty`.
  - Added `restaurant.reportErrorTeamNote`: `"Reports go to the CallAhead team. They are not shown on this page."`
  - Confirmed `restaurant.reportErrorSuccess` (`"Thank you. We will read your report."`) does not suggest that submitted reports will appear on the page.
- **`apps/web/src/features/restaurant/WebsiteCheckScreen.tsx`**:
  - Removed the empty-state text when `branch.corrections` is empty.
  - When `branch.corrections` is empty, renamed the section heading to `"Report an error"`, omitted any list or count claim, and displayed `"Reports go to the CallAhead team. They are not shown on this page."` beside the `"Report an error"` button and inline form.
  - When `branch.corrections` is non-empty, kept the `"Community corrections"` heading and existing list, with `"Reports go to the CallAhead team. They are not shown on this page."` near the `"Report an error"` button.
- Audited all of `apps/web/src`, `apps/web/test`, and `apps/web/e2e` for any other wording suggesting no error reports exist; none remained (the only remaining empty message in `en-GB.ts` is `restaurant.evidenceStaffEmpty`, which refers to published staff call reports that are displayed on the page).

## Tests Added / Updated

- **`apps/web/test/fix4-web.test.tsx`** (new): unit tests covering all #32 and #33 behaviours, plus an assertion that `evidenceCommunityEmpty` is removed and `enGB` contains no em-dashes.
- **`apps/web/test/website-check.test.tsx`**: updated Casa Lima heading-order assertion for empty `corrections` (`"Report an error"` heading, no `"No community corrections"`, and team note visible).
- **`apps/web/e2e/fix4-web.spec.ts`** (new): Playwright + axe-core (WCAG 2.2 AA) tests covering 375x667 above-the-fold Explore layout, 320px 4-tab bottom navigation at 100% and 200% text size with `>= 48px` targets, desktop nav + `/demo` no-code jump link and `tel:` links, guest `calls_disabled` flow on restaurant and Ask pages (no Sign in button), and #33 empty vs non-empty corrections rendering.
- **`apps/web/e2e/phone.spec.ts`**: updated expected visible header + mobile bottom nav label count from 4 to 5 (wordmark + 4 bottom tabs including `Demo`).

## Commands Run and Results

1. `pnpm check`
   - `pnpm -r typecheck`: passed (`packages/contract`, `apps/web`, `apps/worker`).
   - `pnpm lint`: passed.
   - `packages/contract` tests: **16 passed (16)**.
   - `apps/web` unit tests: **24 test files passed, 291 tests passed (291)**.
   - `apps/worker` unit tests: **14 failed | 725 passed (739)** in `apps/worker/test/api/d1.test.js` (pre-existing 503 responses on demo calls in untouched worker code; `apps/worker` was not modified). Because `pnpm -r test` stopped on `apps/worker`, `@callahead/web` build was verified directly below.
2. `pnpm --filter @callahead/web build`
   - Passed (`dist/assets/index-*.js` 176.44 kB gzip).
3. `pnpm --filter @callahead/web exec playwright test --workers=2`
   - Passed: **85 passed (85)** across all suites including `e2e/fix4-web.spec.ts`, `e2e/phone.spec.ts`, `e2e/demo-journey.spec.ts`, `e2e/w1.spec.ts`, `e2e/w2.spec.ts`, `e2e/w3.spec.ts`, `e2e/fix2-web.spec.ts`, `e2e/fix3-web.spec.ts`, `e2e/intro.spec.ts`, and `e2e/booking.spec.ts`.

## Open Questions

- None for Track W. Note that `apps/worker/test/api/d1.test.js` currently has 14 pre-existing failures on this branch (all returning 503 on demo calls), which is outside `apps/web` ownership and was left untouched.
- No changes to `packages/contract` were needed.

## Second round

Search first, one row of tabs at every text size, a plain line instead of the box about switched-off calls, no sign-in button where it cannot help, two sentences about reports, the tab bar on /demo, and small wording changes. Web unit tests: 296 passed. Playwright: 86 passed (run by the lead, because this run was stopped when the computer was short of memory).
