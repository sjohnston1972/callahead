# UI-2 Review

Review of `.agent-reports/UI-2-changes.diff` and the touched source and test files.

**Verdict:** 4 **must fix** findings, 4 **should fix** findings, and 2 **can wait** findings.

---

## Must fix

### 1. Saved needs race with `FindWizard` and can override "I know the name"
- **Severity:** must fix
- **Files and lines:**
  - `apps/web/src/features/explore/ExploreScreen.tsx` lines 60-67, 276-283
  - `apps/web/src/features/explore/FindWizard.tsx` lines 135, 143-145, 236-240
- **How to reproduce:**
  1. **Saved needs applied on top of "I know the name":** Sign in as a user with saved needs (for example `peanuts`). Load `/` on a slow `/preferences` response, immediately tap **Find a restaurant** -> **I know the name**, enter a restaurant name (for example `Casa Lima`), and submit before `GET /preferences` resolves (while `state.topics` is still `[]`). In `ExploreScreen.tsx:281`, `choices.topics.join() !== state.topics.join()` evaluates `"" !== ""` (`false`), so `setTopics([])` is skipped and `state.topicsCustomised` stays `false`. As soon as `GET /preferences` resolves, the effect at `ExploreScreen.tsx:60-67` runs `seedTopicsFromPreferences(savedNeeds)` and applies the user's saved filters onto the name search, which can hide the restaurant asked for.
  2. **4-step wizard wipes saved needs:** Under the same slow `/preferences` load, open **Find a restaurant** before `GET /preferences` resolves. `FindWizard` copies `initial.topics` (`[]`) into `useState` once on mount (`FindWizard.tsx:135`). When `GET /preferences` resolves while the wizard is open, `ExploreScreen` seeds `state.topics = savedNeeds`, while Steps 3 and 4 of `FindWizard` stay unticked. Clicking **Show restaurants** without touching Steps 3 or 4 sees `"" !== "peanuts,..."` at `ExploreScreen.tsx:281`, calls `setTopics([])`, and wipes the user's saved needs while marking `topicsCustomised = true`.
  3. **Order-sensitive comparison falsely marks unchanged saved needs as customised:** With two saved needs (for example `peanuts` and `milk`), open **Find a restaurant**, go to Step 3, untick **Peanuts**, then immediately re-tick **Peanuts** (so `topics` becomes `['milk', 'peanuts']`). Clicking **Show restaurants** compares `'milk,peanuts' !== 'peanuts,milk'`, marks `topicsCustomised = true` (showing the temporary-change notice and "Reset to saved needs"), and fires a redundant search POST.
- **Suggested fix:**
  - In `FindWizard.tsx`, track whether the user has touched any topic (`topicsTouchedRef`). While untouched, sync `topics` (and open `moreOpen` if needed) when `initial.topics` updates asynchronously (matching `useAskDraft.tsx:86-98`).
  - In `ExploreScreen.tsx:276-283`, always call `setTopics([])` when `choices.name` is non-empty so `topicsCustomised` becomes `true` and late-loading `savedNeeds` cannot re-apply over a name search. For the 4-step wizard, compare `choices.topics` and `state.topics` as order-insensitive sets (or sort/canonicalise by `ALL_TOPICS`) before calling `setTopics`.

### 2. Private wizard state stays open and visible after sign-out or account switch
- **Severity:** must fix
- **Files and lines:**
  - `apps/web/src/features/explore/ExploreScreen.tsx` lines 684-690
  - `apps/web/src/features/explore/FindWizard.tsx` lines 133-145
- **How to reproduce:**
  1. Sign in as User A on `/`.
  2. Open **Find a restaurant**, tick private allergy/access needs (or open **I know the name** and enter a restaurant name / custom city).
  3. Sign out or switch to User B in another tab and return focus to this tab. `AccountTransitionMonitor` (`apps/web/src/app/App.tsx:31-41`) calls `clearPrivateClientState` -> `resetPrivateExploreState()`, resetting `ExploreState` to `INITIAL_STATE`.
  4. Unlike `TopicFilterDialog` (`TopicFilterDialog.tsx:25-29`) and `LocationDialog` (`LocationDialog.tsx:34-40`), which sync their drafts from updated props, `FindWizard` stays mounted with its local `useState` intact. User A's ticked allergies, location, and restaurant name remain visible, and clicking **Show restaurants** or **Find it** applies User A's private filters to the new session.
- **Suggested fix:**
  - In `ExploreScreen.tsx`, derive `sessionScope = getSessionScope(sessionQuery.data)` (as `WebsiteCheckScreen.tsx:118` does) and close `findOpen` (along with `topicsDialogOpen` and `locationDialogOpen`) whenever an authenticated session scope changes. Keying `FindWizard` by `sessionScope` adds a second layer of safety.

### 3. Typing a city in "Another city" and tapping the primary "Next" button silently discards it
- **Severity:** must fix
- **Files and lines:**
  - `apps/web/src/features/explore/FindWizard.tsx` lines 271-279, 364-398
- **How to reproduce:**
  1. Open **Find a restaurant**.
  2. On Step 1 ("Where are you eating?"), tap **Another city**.
  3. Type `Faro` into the **City** field.
  4. Tap the large primary **Next** button in the dialog footer (instead of the smaller secondary **Use this city** button).
  5. Complete the remaining steps and tap **Show restaurants**.
  - **Actual:** `Next` calls `goTo(step + 1)` without reading `cityInput`, so `location` stays `Lisbon` and the search runs for Lisbon instead of Faro. Tapping **Back** to Step 1 shows `Faro` still in the open text input while **Lisbon** has the selected checkmark.
- **Suggested fix:**
  - On Step 1 (`step === 0`), when `otherCityOpen` is true and `cityInput.trim()` is non-empty, make the footer **Next** button call `chooseLocation({ mode: 'city', city: cityInput.trim() })` instead of `goTo(1)`. If `otherCityOpen` is true and `cityInput.trim()` is empty when advancing via **Next**, close `otherCityOpen` and clear `cityError` so an empty error form does not linger when going back.

### 4. `Dialog.tsx` changes crush the body of other dialogs at 320px / 200% text and create nested scrollbars in `FindWizard`
- **Severity:** must fix
- **Files and lines:**
  - `apps/web/src/ui/Dialog.tsx` lines 114-138
  - Affected callers (`tall` defaults to `false`): `apps/web/src/features/explore/TopicFilterDialog.tsx:43`, `apps/web/src/features/account/PreferencesScreen.tsx:510`, `apps/web/src/features/calls/CallsListScreen.tsx:418,459`, `apps/web/src/features/live/LiveCallScreen.tsx:403`, `apps/web/src/features/booking/BookingLeaveGuard.tsx:70`, `apps/web/src/features/restaurant/PdfTextDialog.tsx:15`
- **How to reproduce:**
  1. Set viewport to `320x640` and root `fontSize` to `200%` (the WCAG reflow check used in `Frontend.md` and `apps/web/e2e/phone.spec.ts`).
  2. Open **Clear preferences?** on `/preferences`, **Withdraw published report?** or **Cancel scheduled call?** on `/calls`, or **Topics** (`Choose topics of interest`) on `/`.
  - **Actual:**
    - `Dialog.tsx:116-119` added `shrink-0 flex-wrap-reverse` and `flex-[1_1_min-content] [overflow-wrap:break-word]` on `<h2>`. At `320px` and `200%` text (`1rem = 32px`), inner width is `240px` (`168px` beside the `48px` Close button and `24px` gap). Single words in existing dialog titles (`preferences?`, `published`, `scheduled`) are wider than `168px`, forcing the Close button onto a separate row above the title and growing the header to ~232-284px.
    - Combined with `shrink-0` on the stacked two-button footer (~300px), header plus footer take ~532-584px of `max-h-[90dvh]` (`576px`).
    - Because `min-h-[14rem]` (`Dialog.tsx:134`) is only applied when `tall` is `true` (only `FindWizard` passes it), every other dialog's body (`flex-1 overflow-y-auto`, whose CSS flex automatic minimum height is `0`) collapses to **0-44px** (less than its own `64px` `py-4` padding). Destructive confirmation text becomes unreadable and `TopicFilterDialog` collapses to an unusable slit, even though `.ca-dialog` now has `overflow-y-auto`.
    - Meanwhile, on `FindWizard` (`tall={true}`), keeping `overflow-y-auto` on both `.ca-dialog` (line 114) and the body wrapper (line 134, with `min-h-[14rem]` = `448px` at 200% text) creates nested vertical scroll containers on Steps 1, 2, and 3 at `320x640` / `200%` text.
- **Suggested fix:**
  - Do not restrict readable body space to `FindWizard` via `tall`. Give every dialog body a sensible minimum height (or switch cleanly to single-container scrolling on `.ca-dialog` without nested `overflow-y-auto` when vertical space is constrained, so the header, body, and footer scroll together as one panel at 200% text / small heights without crushing the body or nesting scrollboxes).

---

## Should fix

### 5. Late geolocation answer interrupts typing in "Another city"
- **Severity:** should fix
- **File and lines:** `apps/web/src/features/explore/FindWizard.tsx` lines 176-180, 340-348, 400-402
- **How to reproduce:**
  1. Open **Find a restaurant** with a slow geolocation provider.
  2. Tap **Near me** (status becomes `locating`).
  3. While geolocation is still pending, tap **Another city** and begin typing a city name.
  4. Resolve the pending geolocation callback.
  - **Actual:** Unlike `goTo()` and `openName()`, clicking **Another city** (`onClick={() => setOtherCityOpen(true)}` at line 400) does not call `myLocation.cancel()`. The late callback calls `chooseLocation(coords)`, closes the city form, discards the user's input, and jumps to Step 2 with coordinates.
- **Suggested fix:**
  - Call `myLocation.cancel()` when opening **Another city**: `onClick={() => { myLocation.cancel(); setOtherCityOpen(true) }}`.

### 6. Activating "Near me" with the keyboard drops focus to `document.body` and breaks the modal focus trap
- **Severity:** should fix
- **Files and lines:**
  - `apps/web/src/features/explore/FindWizard.tsx` lines 340-348
  - `apps/web/src/features/explore/LocationDialog.tsx` line 99
  - `apps/web/src/ui/Dialog.tsx` lines 70-87
- **How to reproduce:**
  1. Open **Find a restaurant** (or **Location**), Tab to **Near me** (or **Use my location**), and press Enter or Space while geolocation is pending or returns denied/unavailable.
  - **Actual:** Setting `status = 'locating'` applies HTML `disabled={true}` to the currently focused button. Browsers immediately blur a disabled element to `document.body`. While pending (and even after denial re-enables the button, since focus is never restored), `document.activeElement` is `document.body`. Because `Dialog.tsx:80-86` only wraps `Tab` when `document.activeElement` is strictly `first` or `last`, pressing `Tab` moves focus into the background page behind the modal.
- **Suggested fix:**
  - Keep the button focusable using `aria-disabled={myLocation.status === 'locating' || undefined}` and returning early inside `locate()` when `status === 'locating'` instead of toggling HTML `disabled`.
  - Also harden `Dialog.tsx:70-87` so that if `!panelRef.current.contains(document.activeElement)` on `Tab`, focus is pulled back to `first` (or `last` on `Shift+Tab`).

### 7. "Find a restaurant" button loses its visible border in forced-colours mode
- **Severity:** should fix
- **File and lines:** `apps/web/src/features/explore/ExploreScreen.tsx` lines 351-361
- **How to reproduce:**
  1. Enable Windows High Contrast or DevTools `forced-colors: active` emulation on `/`.
  - **Actual:** Unlike `<Button variant="primary">` (`apps/web/src/ui/Button.tsx:8`), which sets `border border-transparent`, `#find-restaurant` is a raw `<button>` with no border class (Tailwind preflight sets `border-width: 0`). In `forced-colors: active`, `bg-action` is overridden and with `0px` border width the primary CTA has no visible button outline, looking like plain text. (Note also it uses `min-h-12` = 48px rather than `Button` primary's `min-h-14` / `Frontend.md`'s 52px minimum primary button height.)
- **Suggested fix:**
  - Add `border border-transparent` (and ideally `min-h-14` or reuse `<Button variant="primary">`) on `#find-restaurant`.

### 8. Test gaps allow real regressions to pass undetected
- **Severity:** should fix
- **Files and lines:**
  - `apps/web/test/find-wizard.test.tsx` lines 8-18, 59, 79-97, 96, 156, 169-172
  - `apps/web/e2e/phone.spec.ts` lines 121-164
- **How to reproduce / why broken code would still pass:**
  1. **Untested claim in `find-wizard.test.tsx:169-172`:** The comment states `// The four steps replace the name again, and removing the tag shows everything.` but the test only clicks `Remove Oliveira filter` and never runs the 4 steps after a name search. Deleting `name: ''` in `FindWizard.tsx:275` would permanently leave `state.name` shadowing every subsequent cuisine filter (`ExploreScreen.tsx:75`), and all tests would still pass.
  2. **No tests for saved needs in `FindWizard`:** None of the tests in `find-wizard.test.tsx` configure saved preferences (`savedNeeds`). Breaking pre-ticking from saved needs, breaking `moreOpen` auto-expansion when a saved need is in `MORE_ALLERGIES`, or breaking the async-preferences handling in Finding 1 would still pass every test.
  3. **No test for late geolocation in `FindWizard`:** Removing every `myLocation.cancel()` call in `FindWizard.tsx` (`goTo`, `openName`, unmount) would not fail any test in `find-wizard.test.tsx`.
  4. **No test for going back / closing early with Step 3 and Step 4 ticks:** `find-wizard.test.tsx:79-97` only tests Steps 1 and 2 before pressing Escape. Breaking state preservation or discard of allergy/access checkboxes on Back or Escape would still pass.
  5. **Async request-recording race in `find-wizard.test.tsx:11-16`:** `requests.push(body)` happens inside `request.clone().json().then(...)`, so synchronous assertions like `expect(requests).toHaveLength(1)` right after an action (lines 59, 96, 156) can pass even if a spurious POST was fired on that tick.
  6. **Narrow reflow assertions in `phone.spec.ts:121-164`:** `tooWide` only inspects `button, label, h3` (omitting `h2`, `input`, `p`, and `dialog.scrollWidth`), does not expand **Another city** or **Show more allergies and topics**, does not check width/footer reachability on **I know the name**, and does not check any other `Dialog` (which missed Finding 4).
- **Suggested fix:**
  - Add unit tests in `find-wizard.test.tsx` covering: (a) running the 4 steps after a name search replaces `name` with `cuisine`, (b) saved needs pre-ticking Steps 3/4 including a `MORE_ALLERGIES` topic and staying non-customised when untouched, plus async preferences + "I know the name", (c) late geolocation ignored after stepping forward, opening "Another city", opening "I know the name", and closing the wizard, (d) Back and Escape preserving/discarding Step 3 and 4 ticks, (e) sign-out / session change while `FindWizard` is open, and (f) counting search requests synchronously on `request:start`.
  - Expand `phone.spec.ts` to check `h2`, `input`, `p`, expanded sub-views, and at least one other `Dialog` (such as **Topics** or **Clear preferences?**) at `320x640` / `200%` text.

---

## Can wait

### 9. Empty "Another city" submit does not move focus to the invalid City field
- **Severity:** can wait
- **File and lines:** `apps/web/src/features/explore/FindWizard.tsx` lines 212-220
- **How to reproduce:** Open **Find a restaurant** -> tap **Another city** -> leave the **City** field empty -> Tab to **Use this city** and press Enter.
- **Actual:** `handleCitySubmit` sets `cityError(true)` and returns without focusing `cityInputRef.current`, leaving focus on the button (unlike `handleNameSubmit` at line 200, which focuses the first invalid input).
- **Suggested fix:** Call `cityInputRef.current?.focus()` before `return` in `handleCitySubmit`.

### 10. Step progress bar disappears in forced-colours mode
- **Severity:** can wait
- **File and lines:** `apps/web/src/features/explore/FindWizard.tsx` lines 318-324
- **How to reproduce:** Enable `forced-colors: active` and open **Find a restaurant**.
- **Actual:** The four decorative progress segments use only background colour (`bg-action` / `bg-border-subtle`) with no border, so they disappear completely in forced-colours mode. Because the visible text "Step X of 4" sits directly below, no information is lost.
- **Suggested fix:** Add a border or forced-colours styling (for example `Highlight` for completed steps and `CanvasText` for remaining steps) if the bar should stay visible in high contrast.

---

## Checked with no faults found
- **Old search box removal and existing Explore features:** `#restaurant-search`, `searchLabel`, `searchPlaceholder`, `clearSearch`, `useDebouncedValue`, and `ExploreState.query` were cleanly removed with no dangling references. Existing pagination (`coimbra`, `many-empty-pages`), error retry (`fail-once`), `LocationDialog` late-geolocation cancellation, and chip focus restoration continue to work.
- **Safety wording and privacy in logs:** No user-facing string implies a restaurant is allergen-free; no em-dashes were introduced; Step 3 shows `explore.topicsHelper` and `warnings.emergencyMedication` when a severe allergy topic is ticked; all 24 `TOPICS` appear once across `COMMON_ALLERGIES`, `MORE_ALLERGIES`, and `ACCESS_TOPICS`; and no locations, names, cuisines, or allergy topics are written to `console`, web storage, or URLs.
