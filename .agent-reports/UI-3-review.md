# UI-3 Review

## Findings

### 1. Explore cards claim "Website not fully checked" when nothing was checked at all
- **Severity:** must fix
- **File and line:** `apps/web/src/i18n/en-GB.ts:51` (rendered at `apps/web/src/features/explore/RestaurantCard.tsx:77`)
- **What goes wrong:**
  1. A website check fails completely (timeout, blocked by `robots.txt`, HTTP 500, or extraction failure), so `apps/worker/src/api/checks.ts:54` stores `status: 'could_not_check'` with empty `claims` and `pdfTexts`.
  2. On Explore, `RestaurantCard` renders `evidence.could_not_check`, which now reads `"Website not fully checked"`.
  3. That wording implies part of the website was checked when zero pages were read. When the diner opens the branch page, it says `"Couldn't check"` and `"CallAhead could not read this website automatically."` (And `SavedScreen.tsx:171` still shows `"Couldn't check"` for the same branch.)
- **Suggested fix:** Keep `evidence.could_not_check` honest for a total failure (for example `"Couldn't check website"`), or add a distinct status/flag in `packages/contract` if cards need to distinguish partial reads from total failures.

### 2. A failed re-check of a previously checked site is mislabelled "Partly checked"
- **Severity:** must fix
- **File and line:** `apps/web/src/features/restaurant/WebsiteCheckScreen.tsx:89-94`, `515-521`, `541-543` (interacting with `apps/worker/src/api/checks.ts:19-20`)
- **What goes wrong:**
  1. Day 1: a restaurant's website check succeeds (`guide_found` or `no_guide_found` with a PDF), saving `claims`/`pdfTexts` and `checked_at = Day 1`.
  2. Later (auto re-check after 30 days, or the diner taps "Check again"): the new check fails completely (site down, timeout, or redesigned as an unreadable JS app), saving `status: 'could_not_check', claims: [], pdfTexts: []`.
  3. `apps/worker/src/api/checks.ts:19-20` returns the latest `status: 'could_not_check'` merged with the Day 1 row's `checkedAt`, `claims`, and `pdfTexts`.
  4. `isPartlyChecked` sees `status === 'could_not_check'` with non-empty `claims` or `pdfTexts` and returns `true`.
  5. The branch page shows `"Partly checked"` and `"We could not read all of this website. For example, a menu saved as a picture cannot be read."`, hiding that the latest check failed completely and that the shown details come from an older check.
- **Suggested fix:** Do not infer "partly checked" solely from non-empty `claims`/`pdfTexts` while `checks.ts` merges stale evidence onto a failed check. Either stop merging stale evidence onto a failed check without an explicit flag/status from the server (via a contract update), or distinguish a failed refresh from a partial check on the server response.

### 3. Results without a distance are sorted first (treated as 0 metres)
- **Severity:** must fix
- **File and line:** `apps/web/src/features/explore/ExploreScreen.tsx:212` (with `apps/worker/src/api/places.ts:18`, `161-163`, `191`)
- **What goes wrong:**
  1. Diner searches near their location (`state.location.mode === 'coordinates'`, no name), so `nearestFirst` is `true`.
  2. A result arrives without `distanceMetres` (either Google omits `places.location`, which `places.ts:18,191` allows, or the tester restaurant is returned at `places.ts:161-163` without `distanceMetres`).
  3. `ExploreScreen.tsx:212` sorts by `(a.distanceMetres ?? 0) - (b.distanceMetres ?? 0)`, treating `undefined` as `0` metres and placing unknown-distance results ahead of restaurants that are actually nearby.
- **Suggested fix:** Sort missing distances last with `(a.distanceMetres ?? Infinity) - (b.distanceMetres ?? Infinity)`.

### 4. Docked bar drops behind the on-screen keyboard when scrolled or slightly pinch-zoomed
- **Severity:** must fix
- **File and line:** `apps/web/src/ui/Patterns.tsx:161-163`
- **What goes wrong:**
  1. **Keyboard open + visual viewport scrolled:** On Android Chrome (`interactive-widget=resizes-visual`), suppose `innerHeight = 800`, keyboard height is `320`, so `visualViewport.height = 480` (`scale = 1`). When focusing an input near the bottom (for example the custom question field on Ask or the follow-up box on Live call) or scrolling so `visualViewport.offsetTop = 210`:
     `gap = innerHeight - visible - offsetTop = 800 - 480 - 210 = 110`.
     Because line 162 tests `gap > 120` instead of `(innerHeight - visible) > 120`, `110 > 120` is `false` and `bottom` abruptly snaps from `121px` to `0px`, plunging the docked bar 110px behind the keyboard.
  2. **Keyboard open + slight pinch zoom:** If the user is pinched in even slightly (`scale = 1.05`, common with large text / low vision) and opens the keyboard (e.g. "Type a follow-up" on Live call), `scale < 1.01` is `false`, so `bottom` is forced to `0` and the docked buttons / composer sit behind the keyboard.
- **Suggested fix:** Measure keyboard occlusion before subtracting scroll offset: `const occlusion = innerHeight - visible`, treat `occlusion > 120` as a keyboard, and compute `bottom = Math.max(0, occlusion - (viewport?.offsetTop ?? 0))` (and avoid hard-disabling keyboard lift at `scale >= 1.01`, or account for `scale` when positioning above the keyboard).

### 5. "Find a restaurant" while locating can leave search stuck or let late geolocation replace Lisbon
- **Severity:** should fix
- **File and line:** `apps/web/src/features/explore/FindWizard.tsx:141-142`, `206`, `218`, `238`; `apps/web/src/features/explore/ExploreScreen.tsx:109`, `289-290`
- **What goes wrong:**
  1. **Tapping Next with Lisbon pre-selected:** Diner opens `/` while geolocation is still waiting (`location: LISBON`, `locationSettled: false`, `locationChosen: false`). They open "Find a restaurant". Step 1 displays "Lisbon" with a checkmark (`aria-pressed="true"`). Seeing Lisbon already selected, they tap `Next` -> `Seafood` -> `Next` -> `Show restaurants`.
  2. `FindWizard` returns `location: null` (`chosenLocation` was never set), so `ExploreScreen.tsx:290` (`if (choices.location) setLocation(choices.location)`) does not call `setLocation`.
  3. Because `locationSettled` stays `false`, tapping "Show restaurants" does not start the search; the screen stays on `"Finding your location..."`. Because `locationChosen` also stays `false`, if geolocation later resolves (even after the 4-second fallback to Lisbon, while `getCurrentPosition` is still waiting up to 10s or on the permission prompt), `ExploreStateContext.tsx:95` silently replaces Lisbon with `"Near me"`.
  4. **Name search while locating:** If a diner outside Lisbon opens "Find a restaurant" -> "I know the name" before location settles, `openName()` (`FindWizard.tsx:218`) silently pre-fills City with `"Lisbon"`, locking their name search and `locationChosen` to Lisbon.
- **Suggested fix:** Pass `locationSettled` into `FindWizard`. While `!locationSettled`, do not pre-select `"Lisbon"` or pre-fill `"Lisbon"` in "I know the name". Once `locationSettled` is true and the user advances past Step 1 with the shown city and submits "Show restaurants", confirm that location (or call `setLocation`) so a late geolocation reply cannot replace it.

### 6. Late start-location answer erases a city the diner is typing in `LocationDialog`
- **Severity:** should fix
- **File and line:** `apps/web/src/features/explore/LocationDialog.tsx:33-39`, `apps/web/src/app/ExploreStateContext.tsx:91-96`
- **What goes wrong:**
  1. Diner opens `/` while `findStartLocation()`'s `getCurrentPosition` is still in flight (either during the first 4 seconds, or after the 4-second fallback while waiting on the prompt/GPS).
  2. Diner opens the location dialog (`Location: Locating` or `Location: Lisbon`) and starts typing `"Porto"` into the City input.
  3. `findStartLocation()` receives coordinates and updates `state.location`.
  4. `LocationDialog`'s `useEffect` has `currentLocation` in its dependency array, so it re-runs while the dialog is open and executes `setCityInput('')`, erasing what the diner was typing.
- **Suggested fix:** Sync `cityInput` from `currentLocation` only when `open` transitions from `false` to `true`, not whenever `currentLocation` changes while the dialog is open.

### 7. Contradictory empty-claims message for PDF-only "Partly checked" sites, and wording in `partlyHint`
- **Severity:** should fix
- **File and line:** `apps/web/src/features/restaurant/WebsiteCheckScreen.tsx:89-94`, `449-450`, `515-543`, `640`; `apps/web/src/i18n/en-GB.ts:5`
- **What goes wrong:**
  1. When a PDF menu was read with no extracted allergen claims (`claims: []`, `pdfTexts: [pdf]`) and another menu was an image (`status: 'could_not_check'`), `isPartlyChecked` is `true`. The header panel says `"Partly checked"` with `"View PDF"` / `"Read as text"`, while the `Website` section right below falls into `renderWebsiteEmptyMessage()` (`case 'could_not_check'`) and prints `"CallAhead could not read this website automatically."`, directly contradicting the panel above.
  2. In `en-GB.ts:5`, `guide.partlyHint` ends with `"Ask staff about anything that is missing here."` That phrasing contrasts missing items against listed items and can suggest listed website claims do not also need confirmation with staff.
- **Suggested fix:** Add a dedicated empty-claims message in `renderWebsiteEmptyMessage()` when `isPartlyChecked(branch.website)` is true (e.g. `"No allergen details were found in the parts of this website CallAhead could read. Other parts could not be read automatically."`). Reword the last sentence of `guide.partlyHint` so it reinforces confirming all needs with staff, especially anything missing.

### 8. Paging near the diner inserts closer results above the scroll position and overstates "nearest first" for cuisine searches
- **Severity:** should fix
- **File and line:** `apps/web/src/features/explore/ExploreScreen.tsx:198-213`, `323-325`; `apps/worker/src/api/places.ts:138`
- **What goes wrong:**
  1. Diner chooses "Near me" + a cuisine (e.g. "Seafood"). `places.ts:138` omits `rankPreference` (`query` is non-empty), so Google returns pages ordered by relevance rather than distance.
  2. Page 1 is sorted by distance on the client and labelled `"20 restaurants found, nearest first"` even though closer matching restaurants may still be on page 2.
  3. When the diner scrolls to the bottom and taps "Show more restaurants", `ExploreScreen.tsx:212` re-sorts the merged pages together. Any closer restaurant on page 2 is inserted above the user's current scroll position (off-screen at the top), shifting cards down and hiding the newly loaded nearby results unless the user scrolls back up.
- **Suggested fix:** Either sort each appended page independently (or keep already-rendered pages in place and show a control/notice when nearer places were loaded), and for cuisine searches near the diner use a truthful label such as `"{{count}} best matches, sorted by distance"` instead of `"nearest first"`.

### 9. New tests do not prove what their names claim
- **Severity:** should fix
- **File and line:** `apps/web/test/find-wizard.test.tsx:412-420`, `431-443`; `apps/web/e2e/phone.spec.ts:213-260`
- **What goes wrong:**
  1. `find-wizard.test.tsx:412` (`"starts near the diner, with one search and no city first"`): `findAllByText('Finding your location...')` resolves synchronously on the first render before `GET /session` completes, so `expect(requests).toHaveLength(0)` passes solely because `/session` has not finished yet, and `answer()` runs before `/session` resolves. Removing `&& state.locationSettled` from `ExploreScreen.tsx:109` would still pass if `/session` takes a tick.
  2. `find-wizard.test.tsx:431` (`"shows Lisbon after four seconds, and moves when the answer still comes"`): jumps directly to `4100ms` without checking that `requests` is still `0` before 4 seconds (e.g. at `3500ms`), so a `0ms` timer would still pass.
  3. `phone.spec.ts:213-235` (`"the main button stays docked while scrolling on a ${name}"`): never asserts `end > 0`. On tablet (`820x1180`), if `/ask` or `/share` fits inside `1180px`, `end <= 0` and all five `scrollTo` calls stay at `0`, passing even with `position: static`. Also never tests large text or high contrast.
  4. `phone.spec.ts:237-260` (`"the main button sits in the right place when ${name}"`): injects a static mock `visualViewport` in `addInitScript` before page load and never mutates it or dispatches `resize`/`scroll` events afterwards, so it never exercises the dynamic `visualViewport` listeners. Its `"address bar slides away"` case sets `height = innerHeight - 56` (address bar sliding in, not away), and `"the keyboard opens"` hardcodes `offsetTop: 0`, missing Finding 4 above.
- **Suggested fix:**
  - In `find-wizard.test.tsx`, wait for `/session` to finish before asserting `requests` is empty (and assert `requests` is still empty at ~3500ms in the 4-second test).
  - In `phone.spec.ts`, assert `end > 0` (or verify the button's `getBoundingClientRect().bottom` stays near the viewport bottom while scrolled past its resting position), test large text + high contrast, and dynamically update `visualViewport.height`/`offsetTop` and dispatch `resize`/`scroll` events after load (including `offsetTop > 0` with keyboard open).

### 10. Uncancelled 4-second timer, unhandled synchronous geolocation throw, and "Clear filters" while locating
- **Severity:** small
- **File and line:** `apps/web/src/app/ExploreStateContext.tsx:89-106`; `apps/web/src/features/explore/ExploreScreen.tsx:544-552`
- **What goes wrong:**
  1. `window.setTimeout(() => settle(), START_LOCATION_WAIT_MS)` (`ExploreStateContext.tsx:100`) is never cleared when `getCurrentPosition` settles early, on sign-out (`resetPrivateExploreState`), or on unmount. When geolocation answers in <4s, the timer still fires at 4s and allocates a new state object in `setState`, triggering an unnecessary context re-render (and can fire after unmount in tests).
  2. `navigator.geolocation.getCurrentPosition(...)` is not wrapped in `try/catch`; if a browser/Permissions-Policy throws synchronously, the `useEffect` throws into `ErrorBoundary` instead of falling back to Lisbon.
  3. On an empty result while geolocation is still pending (`defaultLocation` is still `LISBON`), clicking "Clear filters" (`ExploreScreen.tsx:550`) calls `setLocation(state.defaultLocation)`, which sets `locationChosen: true` and prevents the pending geolocation from ever taking over.
- **Suggested fix:** Store the timeout ID in a ref and clear it in `settle()`, `resetPrivateExploreState()`, and an unmount effect; return `prev` unchanged in `settle` if already settled with no new location; wrap `getCurrentPosition` in `try/catch`; and reset location via a dedicated helper that leaves `locationChosen: false`.

## Privacy check
Checked `ExploreStateContext.tsx`, `ExploreScreen.tsx`, `FindWizard.tsx`, `LocationDialog.tsx`, `useMyLocation.ts`, `privateStateCleanup.ts`, and `apps/worker/src/api/places.ts`: coordinates and cities stay in React state and `POST /api/v1/restaurants/search` request bodies only, are cleared on sign-out/account switch, and do not reach `console`, telemetry, browser storage, or the address bar.
