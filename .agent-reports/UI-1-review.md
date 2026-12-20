# UI-1 Review (`d725f3b..HEAD` on `apps/web`)

Scope: read-only review of commit `ce00b13` ("Screens rebuilt to match the design, phones first") against `d725f3b`, `docs/frontend-spec/Frontend.md`, `journey.png`, `conversation.png`, `docs/SPEC.md` sections 10 to 13, and `docs/superpowers/specs/2026-12-19-table-booking-design.md`. Only findings confirmed in the code are listed.

---

## #1 Lost behaviour

### 1. Custom-question disclosure snaps shut while backspacing (`must-fix`)
- **Where:** `apps/web/src/features/ask/QuestionSelector.tsx:118`
- **How it goes wrong in practice:** `<details open={customQuestionError || customQuestion ? true : undefined}>` binds `open` to whether `customQuestion` is non-empty. When a diner opens "Add your own question", types text (`open` becomes `true`), and backspaces to clear or rewrite it (`open` changes from `true` back to `undefined`), React removes the `open` attribute from the DOM. The `<details>` collapses mid-edit, hides the textarea, and drops keyboard focus.

### 2. "End call" stops sticking when the open follow-up composer exceeds 40% of viewport height (`must-fix`)
- **Where:** `apps/web/src/features/live/LiveActions.tsx:31-137`, `apps/web/src/ui/Patterns.tsx:145-156`
- **How it goes wrong in practice:** Before `ce00b13`, `LiveCallScreen` separated the composer (`composerSectionRef`) from a compact sticky bar (`compactBarRef`) so that when the composer exceeded 40% of viewport height (phone keyboard open, or 320px at 200% text), the composer dropped into normal flow while `End call` stayed sticky at the bottom. Now a single `<StickyActions live>` wraps both the composer and `End call`. When the composer is open and tall (for example with an error banner, three lines of text, a mobile keyboard, or 200% text), `StickyActions` switches the entire wrapper to `position: static`, allowing `End call` to scroll out of view while the user reads captions or answers.

### 3. Toggling a saved-need topic on Ask teleports the focused checkbox out of its list (`should-fix`)
- **Where:** `apps/web/src/features/ask/AskForm.tsx:161-168`
- **How it goes wrong in practice:** `QuestionSelector` receives `featured={[...unansweredSuggestions, ...featured, ...savedNeeds.filter((topic) => draft.selectedTopics.includes(topic))]}`. If a saved need is added asynchronously after mount or via "Use my saved needs" (so it is not in initial `featured` or `unansweredSuggestions`), unticking it immediately removes it from `featured` and moves it into the collapsed "More questions" `<details>`, unmounting the checkbox that has focus. Conversely, ticking a saved need inside "More questions" immediately teleports it out of the `<details>` into the top list.

### 4. Judge `/demo` no longer shows exact question wording before starting a call (`should-fix`)
- **Where:** `apps/web/src/features/demo/DemoScreen.tsx:705`, `apps/web/src/features/ask/QuestionSelector.tsx:58-67`
- **How it goes wrong in practice:** `QuestionSelector` omits `description={TOPICS[topic].question}` for `featured` topics. On Ask, Step 2 (`AskReview`) still shows every exact question before calling, so `Frontend.md` screen 03 is met there. On `/demo`, there is no Review step and `DemoScreen` passes all five default Lisbon topics in `featured`, so a judge never sees the exact questions before pressing "Start demo call".

### 5. Phone account visibility, sign-in return path from branch pages, and desktop Ask back link (`should-fix`)
- **Where:** `apps/web/src/app/AppShell.tsx:80-89, 124-138`, `apps/web/src/features/account/PreferencesScreen.tsx:201-204`, `apps/web/src/features/ask/AskRestaurantScreen.tsx:314-325`
- **How it goes wrong in practice:**
  - On mobile (`< 768px`), `<AccountLine />` is hidden in the header (`hidden md:block`) and lives only on `/preferences`, while the header Preferences icon is hidden on all non-top-level routes (`isTopLevel`). A guest on Website check (`/restaurants/:id`) who wants to sign in from the app chrome must back out to Explore, open Preferences, and tap Sign in, which sets `returnTo=/preferences` instead of `/restaurants/:id`. A signed-in or demo user on task routes cannot see which account is active or sign out without leaving the flow.
  - On desktop (`>= 768px`), the header back arrow is `md:hidden` and `AskRestaurantScreen` removed its in-page "Back to restaurant" link, leaving no direct in-app link from Ask back to Website check on desktop (unless the 14-day recent-check banner is shown).

### 6. Opening "Type a follow-up" before the call connects shows disabled controls with no visible explanation (`should-fix`)
- **Where:** `apps/web/src/features/live/LiveActions.tsx:100-104, 113-122`, `apps/web/src/features/live/useLiveConnection.tsx:70-76`
- **How it goes wrong in practice:** `"Type a follow-up"` stays enabled while `call.state` is `queued` or `ringing`. Tapping it opens a disabled textarea and disabled Send button, `field?.focus()` fails silently on the disabled textarea, and `#follow-up-hint` (`"Available once the call connects."`) is always `sr-only` (previously visible on `sm:` and compact mode), leaving sighted users with no explanation of why they cannot type.

### 7. Explore location button renders in `<main>` on first paint and portals to `<header>` later (`should-fix`)
- **Where:** `apps/web/src/features/explore/ExploreScreen.tsx:319-341`
- **How it goes wrong in practice:** `document.getElementById('location-slot')` is queried during render. On a cold load of `/`, `<AppShell>` has not committed `#location-slot` to the DOM yet, so `locationButton` renders inside `<main>` on the first render and teleports into `<header>` only when a later state/query update triggers a re-render. This causes a layout shift and drops focus if the user interacts with it before the second render.

**Verified preserved:** double-tap guard, idempotency keys, timeout reconciliation and retry with the same key (`AskRestaurantScreen.tsx:269-302`, `useAskDraft.tsx:274-456`), SSE reconnect, 5 s fallback snapshot polling, and terminal snapshot gating (`useLiveConnection.tsx:110-285`), HTTP `End call` including loading/error recovery (`LiveCallScreen.tsx:285-330, 444-530`), follow-up state machine and kept draft text across close/error (`LiveCallScreen.tsx:123-224`, `LiveActions.tsx:65-95`), booking popup, 30 s countdown, change offers, and late booking warnings (`BookingOffer.tsx`, `BookingResult.tsx` untouched), 14-day recheck warning with locked checkbox on Review (`AskRestaurantScreen.tsx:441-522`), daily/monthly quota and cap blocking (`AskRestaurantScreen.tsx:53-86`, `AskReview.tsx:134-150`), `SignInScreen` `returnTo` without auto-start (`SignInScreen.tsx`), cancel scheduled call and withdraw published report (`CallsListScreen.tsx:51-139, 410-496`), stale preview refresh and re-confirmation (`ShareReportScreen.tsx:167-220, 491-496`), and auth epoch checks across mutations.

---

## #2 Safety

### 1. `outcome.ts` shows `"With conditions"` on `gluten_coeliac` and allergen/cross-contact partial answers (`must-fix`)
- **Where:** `apps/web/src/features/summary/outcome.ts:37-39`, `apps/web/src/i18n/en-GB.ts:4`
- **How it goes wrong in practice:**
  - `outcome()` returns `'partial'` (`"With conditions"`) on line 38 *before* checking `words[questionId]`, bypassing `gluten_coeliac: [null, null]` on line 19. If a restaurant offers gluten-free dishes without safe cross-contact (`questionId: 'gluten_coeliac', status: 'answered', value: 'partial'`), Call summary labels it **"Gluten / coeliac: With conditions"**, implying conditional coeliac suitability despite SPEC 10 ("Never infer coeliac suitability from a 'gluten-free' label") and the comment in `outcome.ts:4`.
  - On allergen topics (`peanuts`, `tree_nuts`, etc.) and `cross_contact` (`Shared equipment`), `"With conditions"` is ambiguous for a diner scanning the summary (for example, on Casa Lima it displays `"Peanuts — With conditions"` when peanuts are in desserts, and on `cross_contact` it would display `"Shared equipment — With conditions"` when pans are separate but the fryer is shared).

### 2. Unlayered `.ca-card.bg-surface` CSS override strips warning borders, surfaces, and padding from life-safety notices (`must-fix`)
- **Where:** `apps/web/src/index.css:367-379`, affecting `apps/web/src/features/booking/BookingResult.tsx:77`, `apps/web/src/features/booking/BookingOffer.tsx:522`, `apps/web/src/ui/ErrorNotice.tsx:20`, `apps/web/src/features/restaurant/WebsiteCheckScreen.tsx:717`, `apps/web/src/features/ask/AskRestaurantScreen.tsx:329, 381, 444`
- **How it goes wrong in practice:** Because Tailwind v4 utility classes live inside `@layer utilities`, the unlayered rules `main .ca-card.bg-surface { background: transparent; border: none; border-radius: 0; padding: 0; box-shadow: none; }` and `main .ca-card.bg-unknown { border: none; }` override `border-2 border-destructive`, `border-2 border-unknown-text/...`, `bg-surface`, and `p-4`/`p-5`. A late booking warning (`BookingResult.tsx:77`, shown when an allergy answer worsened after booking), `BookingOffer` `not_all_met` panels, "Reports differ" conflict cards, 14-day recheck notices, and `ErrorNotice` boxes lose their visual warning border, background, and padding.

### 3. Short labels ignore `caveats` and use cryptic `"Neither"` for `doors_and_steps` (`should-fix`)
- **Where:** `apps/web/src/features/summary/outcome.ts:27-39`, `apps/web/src/i18n/en-GB.ts:4`
- **How it goes wrong in practice:** `outcome()` does not check `finding.caveats`, so a `cross_contact` answer with `value: 'yes'` and an active caveat still displays the unqualified short label `"Kept separate"` (and allergen topics display `"Some dishes without"`). Caveats remain visible below the finding text, but suppressing the short label whenever caveats are present avoids a misleading quick scan. Separately, `doors_and_steps` (`Narrow doors or steps inside`) maps `value: 'yes'` to `"Neither"` (`result.clear`), which is hard to parse without re-reading the topic wording.

**Verified safe:** caveats remain visible beside their answers on Website check, Ask recent reports, Live answers, Call summary, and Share steps 1 and 2; `unsure`, `not_asked`, `no_answer`, and `value: 'unknown'` always return `null` from `outcome()` and never display yes/no; all SPEC 13 warnings match verbatim (`en-GB.ts:40-46`) and render outside any `<details>` disclosure; provisional live answers keep `live.findingsProvisionalNote` (`LiveTranscript.tsx:246-250`) and are hidden at call end until the checked terminal snapshot loads (`LiveTranscript.tsx:192-235`).

---

## #3 Privacy

### 1. Website check topic selections are not scoped to `sessionScope` and can leak across accounts (`must-fix`)
- **Where:** `apps/web/src/features/restaurant/WebsiteCheckScreen.tsx:101, 405-408, 638-643, 931`
- **How it goes wrong in practice:** `WebsiteCheckScreen` stores the user's ticked allergy/access checkboxes in `const [selection, setSelection] = useState<{ id: string; topics: Topic[] } | null>(null)`, keyed only by branch `id`, and is not keyed by `sessionScope`. If User A ticks allergy topics on `/restaurants/branch-casa-lima` and the session switches in-place to User B or guest (for example, signing out or switching accounts in another tab, then returning focus so `AccountTransitionMonitor` runs `clearPrivateClientState`), `WebsiteCheckScreen` stays mounted and retains User A's `selection`. User B sees User A's checked allergy topics on the page, and tapping "Choose questions" copies them into `askPreselect` and onto User B's Ask form.
- Note: `selection` does not leak to a different restaurant (`selection?.id === id`), and `CallSessionMemoryContext.askPreselect` is keyed by `branchId` and wiped by `clearPrivateClientState`.

**Verified clean:** zero private data written to `localStorage` (display settings and saved branch IDs only), `sessionStorage`, URLs, `history.state`, or `console`.

---

## #4 Accessibility

### 1. Mobile bottom-tab labels and header wordmark are capped in `px`, failing 200% text resize (WCAG 1.4.4) (`must-fix`)
- **Where:** `apps/web/src/index.css:318, 357, 557`
- **How it goes wrong in practice:** `.actions nav a` uses `font-size: min(0.8rem, 16px)` (line 357), and mobile header links use `font-size: clamp(16px, 6vw, 24px)` (lines 318 and 557). At 200% browser text size (`32px` root), bottom navigation tab labels ("Explore", "Saved", "Calls") are clamped to `16px` (only 125% of their `12.8px` default) instead of scaling to 200%, and the header wordmark ignores user text-size preferences completely.

### 2. High-contrast card borders are broken and forced-colours cards have zero padding (`must-fix`)
- **Where:** `apps/web/src/index.css:65-70, 281-288, 367-373`
- **How it goes wrong in practice:** `main .ca-card.bg-surface { border: none; padding: 0; }` defeats `html[data-contrast='high'] .ca-card { border-color: #000000; }` because `border: none` clears border style and width. Under `@media (forced-colors: active)`, `.ca-card` gets `border: 1px solid CanvasText !important`, but `padding: 0` stays active, making text sit flush against the forced-colours border.

### 3. `StickyActions` omits keyboard offset from `scroll-padding-bottom` (`must-fix`)
- **Where:** `apps/web/src/ui/Patterns.tsx:145-156`
- **How it goes wrong in practice:** When a mobile keyboard shrinks `visualViewport.height`, `StickyActions` lifts the sticky bar with `el.style.bottom = <keyboardOffset>px`, but sets `root.style.scrollPaddingBottom = height + 16 + 'px'` without including `bottom`. Moving focus to controls behind the raised bar does not scroll them clear of it. (See also #1.2 for `End call` losing stickiness when the open composer exceeds 40% of viewport height.)

### 4. Bare, borderless Pause/Resume icon button next to "Live captions" (`should-fix`)
- **Where:** `apps/web/src/features/live/LiveTranscript.tsx:63-73`
- **How it goes wrong in practice:** The visible `"Pause announcements"` text was hidden with `sr-only` and the button given `!border-0 !bg-transparent`. Sighted users (especially deaf/hard-of-hearing diners) see a bare `||` pause icon next to "Live captions", which reads as "pause live captions" or "pause the call" rather than pausing screen-reader speech. In `forced-colors: active`, `!border-0` removes the button's border completely. The button also keeps the contradictory `aria-pressed` + label swap (`"Resume announcements, pressed"`).

### 5. `<h2>` nested inside `<summary>` and render-time `matchMedia` on Live "Answers so far" disclosure (`should-fix`)
- **Where:** `apps/web/src/features/live/LiveTranscript.tsx:236-244`
- **How it goes wrong in practice:** Because `<summary>` has implicit ARIA role `button`, nesting `<h2>` inside `<summary>` strips or obscures the heading role in screen readers (breaking heading-list/rotor navigation to "Answers so far"). In addition, `open={isTerminal || window.matchMedia?.('(min-width: 1100px)').matches || undefined}` checks `matchMedia` only during render with no listener, so resizing across 1100px can abruptly close an opened disclosure or leave it out of sync.

### 6. Disabled styling removed from `CheckboxRow` and low-contrast forced-colours focus ring (`should-fix`)
- **Where:** `apps/web/src/ui/CheckboxRow.tsx:25-54`, `apps/web/src/index.css:296-308, 433`
- **How it goes wrong in practice:** `CheckboxRow` dropped the `disabled ? 'cursor-not-allowed opacity-60'` styling from the row label, while `index.css:433` sets `main label.topic-row { cursor: pointer; }`. Disabled checkboxes (blocked Ask screen, or locked 14-day confirmation checkbox on Ask Review) look fully interactive. Separately, in `forced-colors: active`, `.ca-checkbox-box-checked` sets `forced-color-adjust: none`, so `peer-focus-visible:outline-action` stays `#005e53` rather than system `Highlight` (poor contrast on dark high-contrast themes).

### 7. `#follow-up-input { max-height: 48px }` clips 200% text on short viewports (`should-fix`)
- **Where:** `apps/web/src/index.css:571-574`
- **How it goes wrong in practice:** Under `@media (max-height: 450px)` (phone landscape or portrait with an on-screen keyboard open), capping `#follow-up-input` at `48px` while 200% text needs `~68px` for a single line (`48px` line-height + `20px` vertical padding) clips the text the user is typing.

### 8. Website claim source links squeeze into 30% width at 320px / 200% text (`can-wait`)
- **Where:** `apps/web/src/index.css:734-736`, `apps/web/src/ui/EvidenceRow.tsx:37-58`
- **How it goes wrong in practice:** `.claim` does not wrap, and `.claim > div:last-child { max-width: 30%; }` gives `<SourceLink>` only ~84px on a 320px phone. At 200% text, `"View source"` or `"Page 2"` breaks mid-word across 4-5 vertical lines due to `overflow-wrap: anywhere`.

**Verified clean:** single `<h1>` on every route, `RouteFocusManager` heading focus on navigation, modal dialogs (`Dialog`, `LocationDialog`, `PdfTextDialog`, `BookingOffer`), live regions announced once with elapsed timer kept outside live regions, and `@media (prefers-reduced-motion: reduce)` stops the new `.speaking i` waveform animation.

---

## #5 Tests that became weaker

1. **`apps/web/e2e/w3.spec.ts:152` (`signInWithMockMagicLink`) — `must-fix` (loses protection):**
   - Changed `expect(page.getByTestId('header-account').getByText(...)).toBeVisible()` to `.toBeAttached()`.
   - Because `toBeAttached()` succeeds on `display: none` elements, desktop tests using this helper no longer verify that the signed-in account banner is actually visible in the header, and mobile tests mask the absence of an in-page signed-in indicator.

2. **`apps/web/e2e/w3.spec.ts:645` (Acceptance Test 2: keyboard-only follow-up) — `must-fix` (loses protection):**
   - Added `await page.getByRole('button',{name:'Type a follow-up'}).click()` directly before `await tabUntilFocused(input)` (despite the comment `// Keyboard-only follow-up entry and submit via real Tab traversal (no .focus() / .click(), Finding 19)`).
   - Clicking `"Type a follow-up"` programmatically focuses the textarea, so `tabUntilFocused(input)` passes immediately without pressing Tab once. Acceptance Test 2 no longer verifies keyboard Tab reachability to the follow-up composer.

3. **`apps/web/e2e/w2.spec.ts:1197-1241` (`320px wide and 200% text` live call bar) — `must-fix` (loses protection):**
   - Because the composer is now collapsed behind `"Type a follow-up"`, the `<= 40%` height check (`line 1232`) and uncovered `End call` check (`line 1225`) now measure only the collapsed two-button bar. After clicking `"Type a follow-up"` (`line 1238`), the test checks only that `input` is focused and uncovered, never checking `End call` or bar height with the composer open.
   - This directly missed regression #1.2 (`End call` dropping out of sticky positioning when the open composer exceeds 40% height).

4. **`apps/web/test/website-check.test.tsx:133` (no-photo fallback illustration) — `should-fix` (loses protection):**
   - Replaced `expect(screen.getByRole('img', { name: 'Illustration for Marisqueira Tejo' })).toBeInTheDocument()` with `expect(screen.queryByRole('img')).not.toBeInTheDocument()` because Website check now hides the hero banner when `branch.photo === null`.
   - No other unit or e2e test checks `Illustration for ...` / `no-photo.webp` on Explore cards, leaving SPEC 12.5's fallback card illustration untested.

5. **`apps/web/e2e/w3.spec.ts:1054-1064` (live call heading focus ring clearance) — `can-wait` (no protection lost while heading has no ring):**
   - Replaced the 7px focus-ring margin (`hr.left - 7` .. `hr.bottom + 7`) with `ring = hr` plus `expect(heading).toHaveCSS('outline-style', 'none')`. Still checks heading-to-badge overlap.

6. **Other test diffs (no protection lost):**
   - `apps/web/e2e/w1.spec.ts:170-174` scoped `peanutsLabel.locator('svg')` to `.ca-checkbox-box svg` because `CheckboxRow` now also renders a decorative `TopicIcon` (still checks checkmark toggling).
   - Remaining diffs in `booking.spec.ts`, `w1.spec.ts`, `w2.spec.ts`, `w3.spec.ts`, `ask.test.tsx`, `booking.test.tsx`, `calls.test.tsx`, `codex-review-fixes.test.tsx`, `explore.test.tsx`, `live.test.tsx`, `share.test.tsx`, `signin.test.tsx`, `summary.test.tsx`, and `website-check.test.tsx` only update renamed button/heading labels or open new disclosures before asserting existing behaviour. (Note: `apps/web/test/ask.test.tsx:322` still types into the custom-question textarea without opening `<details>` only because jsdom does not hide closed `<details>` children.)

---

## #6 Phone screen differences from the design the owner would notice

### 1. Share Step 1 labels the unchecked selection form "Public preview" (`should-fix`)
- **Where:** `apps/web/src/features/sharing/ShareReportScreen.tsx:566-590, 621`
- **How it goes wrong in practice:** On Step 1 (before anything is ticked or sent to `/preview`), the bordered card is already headed `(eye) Public preview` with all eligible findings listed inside. That looks as though everything is already in the public preview, unlike `conversation.png` where "Public preview" shows only the selected findings ready to publish. When a call is >90 days old, Step 1 also repeats `"May be out of date"` in the card header (line 579), beside the hint (line 589), and inside every finding row (line 621).

### 2. Call summary repeats "Confirm with staff before ordering." twice in the same box (`should-fix`)
- **Where:** `apps/web/src/features/summary/CallSummaryScreen.tsx:382-383`
- **How it goes wrong in practice:** The warning box renders `warnings.branchAndReport` (which ends with `"Confirm your allergy with staff before ordering."`) and immediately renders a second paragraph `<p>{t('confirmWithStaff')}</p>` (`"Confirm with staff before ordering."`) right beneath it.

### 3. Live call adds an extra `"Live captions"` + bare Pause `||` row above the chat bubbles (`should-fix`)
- **Where:** `apps/web/src/features/live/LiveTranscript.tsx:58-74`
- **How it goes wrong in practice:** In `conversation.png`, the bilingual speech bubbles sit directly below the `Portuguese -> English` strip. The phone screen inserts a `"Live captions"` heading and a borderless `||` pause icon above the bubbles, taking vertical space and looking like a caption/call pause button.

### 4. Call summary displays `"With conditions"` beside Peanuts and tall finding rows (`should-fix`)
- **Where:** `apps/web/src/features/summary/CallSummaryScreen.tsx:240-295`, `apps/web/src/features/summary/outcome.ts:38`, `apps/web/src/i18n/en-GB.ts:4`
- **How it goes wrong in practice:** On Casa Lima's summary, the right-hand label next to `Peanuts` reads `"With conditions"` (compared to `journey.png`'s factual `"Used in desserts"`), and every finding stacks the short label, full sentence, caveats, and a 48px `"Question and source"` disclosure row.

### 5. Website check uses the same warm card and document icon for failure / no-website states (`can-wait`)
- **Where:** `apps/web/src/features/restaurant/WebsiteCheckScreen.tsx:487-500`
- **How it goes wrong in practice:** `"No guide found"`, `"Couldn't check"`, and `"No website listed"` render inside the exact same peach `bg-section-band` panel with `<DocumentIcon>` as `"Allergen guide found"`, reducing visual contrast between a found guide and a failed or missing website.

### 6. Alert and booking cards blend into the cream canvas without borders or padding (`can-wait`)
- **Where:** `apps/web/src/index.css:367-379`
- **How it goes wrong in practice:** Beyond the safety/high-contrast impact in #2.2 and #4.2, normal phone views of `ErrorNotice`, `BookingResult`, `BookingOffer` (`not_all_met`), `Reports differ`, and the 14-day recheck notice render flat on cream with no card surface, border, or internal padding.
