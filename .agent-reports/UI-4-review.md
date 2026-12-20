# UI-4 Review

There are **2 must-fix findings**, **3 should-fix findings**, and **3 small findings**.

## Findings

### 1. `guide_found` still hides unreadable pages when a website or PDF was only partly read
- **Severity:** must fix
- **File and line:** `apps/worker/src/api/checks.ts:41-42` (with `apps/worker/src/api/crawl.ts:288`, `294`, `333`; `apps/web/src/features/restaurant/WebsiteCheckScreen.tsx:507-511`, `531-533`, `597-599`)
- **What goes wrong:**
  1. A restaurant publishes a multi-page allergen PDF where page 1 is readable text (for example starters mentioning milk, so `claims.ts:76` sets `guide = true`) and page 2 is a scanned image listing mains and desserts (`crawl.ts:294` sets `incomplete = 'not_text'`), or a PDF is cut short by the 120 KB / 100-page budget (`crawl.ts:288`), or a second allergen PDF is blocked by `robots.txt` or skipped past the 5-link limit (`crawl.ts:333`).
  2. `checks.ts:42` returns `guide ? 'guide_found' : incomplete ? unread : 'no_guide_found'`. Because `guide` takes precedence over `incomplete`, the check is stored as `guide_found`.
  3. On Explore (`Allergen guide found`) and on the restaurant page (`Allergen guide found` / `What the guide says`), `guide.partlyHint` is not shown at all, hiding that part of the PDF or website could not be read. (Inside `PdfTextDialog`, the blank scanned page renders as an empty page with no warning.)
- **Suggested fix:** When `incomplete` is set (especially when a crawled PDF had blank/truncated pages or an allergen-priority link failed), return `partly_checked` instead of `guide_found` (or expose an explicit partial-read warning), so no status claims more than was actually read.

### 2. `PdfTextDialog` labels any PDF `"Allergen PDF text"`, including ordinary menus on `partly_checked` sites
- **Severity:** must fix
- **File and line:** `apps/web/src/features/restaurant/PdfTextDialog.tsx:15`, `apps/web/src/i18n/en-GB.ts:208` (opened from `apps/web/src/features/restaurant/WebsiteCheckScreen.tsx:583-590`)
- **What goes wrong:**
  1. A restaurant's website has a regular food/drinks PDF menu (no allergen guide) alongside an unreadable image menu (`incomplete = 'not_text'`). `apps/worker/src/api/checks.ts:41-42` stores `status: 'partly_checked'`, `claims: []`, `pdfTexts: [menuPdf]`. (The same happens for `no_guide_found` when a non-allergen PDF menu is crawled.)
  2. On the restaurant page, `WebsiteCheckScreen.tsx:583-590` displays `View PDF` and `Read as text`.
  3. The diner taps `Read as text`. `PdfTextDialog` opens with the heading `"Allergen PDF text"` (`en-GB.ts:208`), presenting an ordinary menu PDF on a `partly_checked` (or `no_guide_found`) site as an allergen guide.
- **Suggested fix:** Change `restaurant.pdfDialogTitle` to a neutral title such as `"PDF text"` (or pass `status` into `PdfTextDialog` and use `"Allergen PDF text"` only when `status === 'guide_found'`).

### 3. `places: 'all'` lets supermarkets, food shops, and hotels with restaurants or bars pass the food filter
- **Severity:** should fix
- **File and line:** `apps/worker/src/api/places.ts:10-15`, `20-21`, `163-164`
- **What goes wrong:**
  1. A diner uses `"Find a restaurant"` -> `"I know the name"` (for example searching `"Continente"`, `"Tesco"`, `"Hilton"`, or `"Ritz"`) or picks `"Informal eats"`. Both send `places: 'all'`.
  2. `places.ts:11-15` requests `places.types` (not `places.primaryType`), and `places.ts:164` keeps any place where `p.types.some(t => FOOD_TYPES.has(t))`, with `FOOD_TYPES` containing `'food'`, `'restaurant'`, `'bakery'`, `'bar'`, etc.
  3. In Google Places API (New), supermarkets, grocery stores, convenience stores, food stores, and liquor stores carry the umbrella `'food'` type in `places.types` (and supermarkets with a bakery counter carry `'bakery'`), while hotels with an on-site bar or restaurant carry `'restaurant'`, `'bar'`, or `'food'` in `places.types` alongside `'hotel'` and `'lodging'` (with `primaryType: 'hotel'`).
  4. Those shops and hotels pass the `FOOD_TYPES` check and appear in search results as places to check and phone.
- **Suggested fix:** Request `places.primaryType` in `CARD_FIELDS` and `placeSchema`, and exclude lodging and retail/grocery places (e.g. `lodging`, `hotel`, `resort_hotel`, `hostel`, `motel`, `bed_and_breakfast`, `guest_house`, `supermarket`, `grocery_store`, `convenience_store`, `food_store`, `liquor_store`, `department_store`, `shopping_mall`, `gas_station`) when `primaryType` is one of those (or when `primaryType` is absent and `types` contains them).

### 4. `IntroDialog` body cannot be scrolled with the keyboard when it overflows inside `.ca-dialog-body`
- **Severity:** should fix
- **File and line:** `apps/web/src/ui/Dialog.tsx:108-137`, `apps/web/src/features/intro/IntroDialog.tsx:47-66`, `apps/web/src/index.css:823-834`
- **What goes wrong:**
  1. Open `/` on a first visit where the viewport height is at least `32rem` and the introduction overflows `.ca-dialog-body` (for example `390x844` with CallAhead's `"Extra large"` text `137.5%`, where `32rem = 704px < 844px`; `1280x1080` at `200%` text, where `32rem = 1024px < 1080px`; or `390x667` at `100%` text, where `32rem = 512px < 667px`).
  2. Because `height >= 32rem`, `@container dialog-backdrop (height < 32rem)` in `index.css:826` does not activate, so `.ca-dialog-body` (`flex-1 overflow-y-auto`) is the scrolling container while `Close` (header) and `Get started` (footer) sit outside it.
  3. `IntroDialog` renders no focusable elements inside `.ca-dialog-body`, and `.ca-dialog-body` has no `tabIndex`.
  4. A keyboard-only user can only Tab between `Close` and `Get started`. `ArrowDown` and `PageDown` do not scroll `.ca-dialog-body`, and `Space` triggers the focused button and closes the dialog, blocking keyboard users from reading the lower steps and the allergy safety warning. (`e2e/intro.spec.ts` missed this because its 200% viewport was `320x640`, where `640 < 1024` triggered the `@container` fallback, and it scrolled via `scrollIntoViewIfNeeded()`.)
- **Suggested fix:** Add `tabIndex={0}` (with an accessible region label or only when scrollable) to `.ca-dialog-body` in `Dialog.tsx:132`, which also places it inside `Dialog`'s Tab loop so keyboard users can focus and scroll the text with Arrow/Page keys.

### 5. When `localStorage` is blocked, `IntroDialog` re-opens on every return to Explore in the same session
- **Severity:** should fix
- **File and line:** `apps/web/src/features/intro/IntroDialog.tsx:7-21`, `apps/web/src/features/explore/ExploreScreen.tsx:59`
- **What goes wrong:**
  1. In a browser where `localStorage` throws `SecurityError` (blocked site storage), open `/`. `isIntroSeen()` catches the error and returns `false`, so `IntroDialog` opens.
  2. Tap `Get started`. `markIntroSeen()` catches the storage error and `setIntroOpen(false)` closes the dialog.
  3. Open any restaurant (`/restaurants/:id`), `/saved`, or `/calls` (unmounting `ExploreScreen`), then go back to Explore (or sign out from another route, which navigates back to `/`).
  4. `ExploreScreen` remounts and runs `useState(() => !isIntroSeen())` (`ExploreScreen.tsx:59`). Because there is no in-memory flag for the current session, `isIntroSeen()` returns `false` again and `IntroDialog` pops up over Explore on every back-navigation.
- **Suggested fix:** Keep an in-memory `introSeen` boolean in `ExploreStateContext` (or above `<Routes>` in `App`), initialised from `isIntroSeen()` and set to `true` when `IntroDialog` closes, so the introduction stays dismissed for the rest of the session even when `localStorage` is blocked.

### 6. Remaining copy still refers to `"choose questions"` instead of `"Call Ahead"`
- **Severity:** small
- **File and line:** `apps/web/src/i18n/en-GB.ts:199`, `apps/web/src/i18n/en-GB.ts:652`, `docs/frontend-spec/CallAhead.html:176`
- **What goes wrong:**
  1. On a restaurant page, if a website check times out after 45 seconds, `WebsiteCheckScreen.tsx:542` displays `restaurant.checkTimedOut` (`en-GB.ts:199`): `"The website check is taking longer than expected. You can check again now or choose questions to ask staff."` Right below it, the button now reads `"Call Ahead"` rather than `"Choose questions"`.
  2. On `/calls` with no calls yet, `calls.emptyDescription` (`en-GB.ts:652`) still says `"Find a restaurant on Explore to check its website and choose questions to ask staff."`
  3. `docs/frontend-spec/CallAhead.html:176` still says `Keep “Choose questions” available in all states.` (`Frontend.md:30` was updated).
- **Suggested fix:** Update `en-GB.ts:199` (for example `"You can check again now or select Call Ahead to ask staff."`), update `en-GB.ts:652` to match, and update `docs/frontend-spec/CallAhead.html:176`.

### 7. `ExploreStateProvider` still does not clear its 4-second location timer on unmount
- **Severity:** small
- **File and line:** `apps/web/src/app/ExploreStateContext.tsx:90-126` (remaining part of UI-3 Finding 10)
- **What goes wrong:**
  1. Mount `<App />` while geolocation is pending (for example `apps/web/test/intro.test.tsx:19-27`, which clicks `Get started`, triggering `findStartLocation()` and `waitRef.current = window.setTimeout(..., 4000)`, then calls `first.unmount()`).
  2. `waitRef.current` is cleared on `settle()` and `resetPrivateExploreState()`, but `ExploreStateProvider` has no unmount cleanup effect, so the 4-second timeout remains active after unmount and fires `settle()` later.
- **Suggested fix:** Add `useEffect(() => () => window.clearTimeout(waitRef.current), [])` in `ExploreStateProvider`.

### 8. Worker `partly_checked` test does not verify the 30-day freshness rule it names
- **Severity:** small
- **File and line:** `apps/worker/test/api/d1.test.js:719-732`
- **What goes wrong:**
  1. The test is named `"says partly checked when something was read but not everything, and does not check again for a month"`.
  2. Line 728 backdates the `partly_checked` row by 1 day, then line 729 immediately inserts a `could_not_check` row with `checked_at = now` before calling `request(path)`.
  3. `start()` skips re-checking because the brand-new `could_not_check` row satisfies the 10-minute cooldown (`checked_at > now - 600000`), not because `partly_checked` is in `HAS_RESULT`, and the test never asserts that no second check started.
- **Suggested fix:** Call `request(path)` right after backdating `partly_checked` (before inserting `'failed'`) and assert `pending` still has length 1, then insert `'failed'` to verify the stale-evidence merge.

## Checked and verified
- **UI-3 Findings 1 to 7, 9, and 10:** Findings 1, 2, 3, 4, 5, 6, 7, and 9 are fixed without regressions; Finding 10 is fixed except for the unmount timer cleanup noted in Finding 7 above.
- **`places: 'all'` paging and cursor (`apps/worker/src/api/places.ts:135-202`):** An all-filtered empty page with a `nextPageToken` skips D1 queries safely, does not throw a false `internal` error, returns `results: []` with a sealed `nextCursor`, and `ExploreScreen`'s auto-empty-page fetch advances to the next page. The cursor AAD hashes `JSON.stringify(body)` (which differs when `includedType`/`strictTypeFiltering` are omitted), so cursors cannot be replayed across `places: 'all'` and default restaurant searches.
- **Introduction timing, focus, and wording (`IntroDialog.tsx`, `ExploreScreen.tsx`, `RouteFocusManager.tsx`):** Geolocation (`findStartLocation()`) is held until `IntroDialog` closes, direct links to a restaurant do not show the intro, `RouteFocusManager` does not steal focus while `[role="dialog"]` is open, closing via `"How it works"` restores focus to the trigger button, sign-out while the intro is open waits until close before re-asking location, and the wording in `en-GB.ts:5-20` is plain, accurate (including table booking), and includes the allergy safety warning.
