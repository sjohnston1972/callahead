# UI-1 · CallAhead web

Worktree `track/web`. Changes are uncommitted. UI-1 covers the mock W1–W3 journey and browser checks. No changes to the Worker, contract, external services or real-call settings.

## Changes

- Shared UI and shell. One phone header row with a separate demo strip, centred task branding and parent links, desktop account navigation, a phone Account section in Preferences, and bottom tabs only on top-level routes. Focus stays on the arriving heading without a ring. Shared SVG topic icons, language flags, checkbox rows, section bands and measured bottom actions. Task actions flow on desktop except the live controls. The available visual viewport determines the 40% cutoff.
- Explore. The location picker lives in the header, search and filters precede the list, and the cards sit directly on cream with rounded photos, overlaid credits and independent save buttons. The two owner-supplied photos are referenced by the development mock handler only.
- Website check. Shallow optional banner, Save icon, check status and PDF links, claim rows, then unanswered topic checkboxes. The in-memory handoff respects explicit deselection, including an empty set. Address, precise check time, website, warning, dated reports, conflicts, corrections and Google details follow.
- Ask. Split the draft hook, route, form and frozen review. One language strip with editable selectors, suggested and preselected rows, native disclosures for other questions, custom wording and introduction, and a separate optional booking toggle. The review has the exact questions, quota, booking and disclosure text. A direct visit still requires choosing questions. Selecting all five fits above Review and call at 390×844.
- Live. Split connection state, transcript, composer and route. Title, branch, timer, status, decorative waveform and language strip precede speaker avatars and bilingual bubbles. The composer can close without losing a draft. End stays reachable. Answers have a count and a disclosure. Existing booking and recovery paths remain.
- Summary. Booking and its late warning precede grouped answers. Labels use contract need-met semantics, with uncertainty handled separately. Caveats stay visible. Question and source, and the dated conversation, are disclosures. A written overview follows the warning. The main action depends on eligibility.
- Share. Both stages use one outlined preview, with independent checkboxes only on the first stage, a privacy note, explicit confirmation and Keep private. The public findings in stage two still come from the server.
- Supporting screens. Compact call history with visibility, separate cancel and withdrawal controls, device-only Saved notice, collapsible counted preference groups, simpler sign-in and demo forms. Judge answer ideas are optional reading.
- Tests. Added a phone route and visibility test, a topic/value/status matrix, website selection handoff and composer draft coverage. Updated selectors and navigation for the new controls. Existing privacy, uncertainty, keyboard, booking and single-send assertions remain.

## Frontend.md sentence audit (#9)

Read against SPEC §§10–13, the booking design and the owner's UI-1 overrides. The notes below follow the order of the requirements, including differences from the pictures.

- **01** Wordmark, manual location and opt-in geolocation, denial recovery, labelled search, removable interests, Preferences and tabs are present. Search retains 300 ms debounce, cancellation and return scroll. Cards include branch, neighbourhood, cuisine and evidence. Distance comes from coordinate results. Save is independent. The editor labels interests and avoids dietary guarantees. Unknown results, loading, retry, clear and error states remain distinct.
- **02** Address, website, precise check time, source/page links, four check outcomes, PDF text and Choose questions are present. Claims, staff history, corrections and Google are separate. Differences retain both sides with dates. Omission does not imply absence. The branch query supplies its published reports. Unanswered topics can be selected and answered topics revisited through More questions.
- **03** Separate named languages and native fieldsets, a custom question with personal-detail warning, and review of exact contract wording. Ingredients, cross-contact, menu, route, doors/steps and toilet were compared with the question table. The contract splits the route and internal barriers. Named nuts, seafood, wheat and coeliac topics remain independent. No suitability inference. Existing callability, language, minimum-question and pending guards, same-key recovery, disclosure and quota remain. Quota replaces charges per §12.7.
- **04** Venue, status, timer, language pair, original and translated captions, uncertainty and failed translations, typed follow-up and End remain. No microphone request. State and end acknowledgement, partial answers, interim replacement, final announcements, pause, jump to latest and independent timer still use the existing call model. The multiline input retains the 300 limit, status and retry handling. The active-call return banner, sequence recovery, snapshot polling and HTTP hang-up remain.
- **05** Branch, staff source, absolute local timestamp, food/access/custom groups, question, finding, qualifications and source are present. All non-answer statuses are distinct. Interrupted results retain partial evidence. Private visibility, ordering reminders, conditional sharing, reasons, unresolved Ask again and new review remain. Coeliac yes/no and custom answers deliberately get no short judgement. Their full findings carry the meaning.
- **06** Starts private and unselected. Individual eligible findings include locked caveats. Server preview supplies date and answers for the branch. No personal or transcript fields are added. Keep private, confirmation, nonempty selection, acknowledgement, invalidation, withdrawal and stale-preview recovery retain their existing request paths.
- **Supporting routes** Saved and summaries remain separate. Removing a bookmark does not delete reports. Calls retain active, past, scheduled and visibility states with resume and summary navigation. Preferences retain optional needs, languages, display controls, sharing explanation and clear. Per-call overrides remain temporary. Magic-link sign-in preserves local return paths, anonymous discovery and action gating.
- **Design system** Reviewed canvas, surface, ink, action, selected, unknown and destructive tokens, system typography, gutters, radii, line icons, wordmark, 16:9 list images and narrow answer wrapping. Task banners use the requested shorter crop. The tick marks selection on untinted rows per UI-1. Checked the single-column layout, 768/1100 grid changes, 680/1200 limits, desktop links and phone footer spacing. Reviewed skip link, landmarks, heading focus, dialog return/trap, target sizing, high contrast, reduced motion, forced colours, text labels, caption log, status and announcement pause.

### Unmet or incompletely verified sentences

- 02, “Allow reporting an error.” The existing button opens a coming-soon notice. Submitting a correction would require a new write flow and mock behaviour. UI-1 explicitly limits this pass to layout and wording.
- Design system, “Test reflow at 320 CSS px, 200% text resizing and 400% desktop zoom.” Chromium tests cover 320 CSS px and 200% text. A native desktop zoom setting and physical device screen readers have not been verified. Automated checks do not establish full WCAG conformance.

## Verification

Final results on track/web
- Root `pnpm.cmd check` passed with `XDG_CONFIG_HOME=$PWD/apps/web/node_modules/ui-check-config` and `WRANGLER_SEND_METRICS=false` for the process. Typecheck, lint, all 649 tests, production build and Worker dry run passed.
- `pnpm.cmd --filter @callahead/web exec playwright test --workers=4` passed all 52 tests in 1.7 minutes, including W3 acceptance 1–4 on mocks and the UI-1 phone checks.

Run notes

- `pnpm.cmd check` from the root ran typechecking, ESLint, 16 contract tests, 184 web tests, 449 Worker tests and the production Vite build. The original dry run could not access Wrangler's default profile directory. The escalation request failed. Redirecting XDG_CONFIG_HOME to an ignored folder under apps/web/node_modules for that command and disabling metrics allowed the Worker dry run to complete. No deployment or persisted settings change.
- `pnpm.cmd --filter @callahead/worker build` with that process-local override passed (`wrangler deploy --dry-run`).
- `pnpm.cmd --filter @callahead/web exec playwright test` with a worker-count limit exercised the Chromium journeys and axe scans. Iterations fixed partial sticky overlap, the forced-colours checkmark selector, mobile account navigation, the composer with enlarged text, and ambiguous restaurant vs summary links. An earlier concurrent run exceeded a unit timeout. The original timeout remains in place.
- Used the supplied `apps/web/node_modules/atlas.mjs` via standard input at 390×844 against localhost:5173, changing only in-memory selectors and navigating to the shareable fixture because simulated calls cannot publish. Inspected screenshots against both PNG references, including the expanded review, share selection and preview. Temporary screenshots are under ignored `apps/web/node_modules/ui-after`. The five-topic review was about 1.4 phone heights. Verbatim findings, caveats, translations and check evidence make some screens longer than the illustrations.
- Chromium reflow probe at 320×180 CSS px with reduced motion passed on ten routes, approximating a 1280×720 desktop at 400% zoom. Checked horizontal overflow and measured sticky-bar limits.
- Checked production dist for photo files and references to the mock photos and handler. None found. The entry JS was about 170 kB gzipped. `git diff --check` passed.

## Open questions and dependencies

No contract changes requested. Should a later functional task connect the existing correction notice to the API? The visual refresh leaves that behaviour unchanged. Manual VoiceOver/Safari, TalkBack/Chrome, actual browser zoom and a physical keyboard remain separate checks. No live telephony or public publishing was performed. Include the two previously untracked owner photos when the lead commits the web changes.
