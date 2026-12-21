# Track D / fix3-data

1. call limits
2. own question limit
3. Fixes #12. Added owner-only DELETE routes for ended calls and accounts with CSRF checks. D1 batches remove reports, previews, bookings, events, findings, follow-ups and cached replies. Account deletion also removes corrections, preferences, sessions, address tokens and the user, then clears the cookie. A pending or running call blocks both operations. Demo accounts stay. Do-not-call hashes and rate limits stay.
4. #11. Cleanup retains summaries, own questions and answers. It still clears captions and follow-up text. Voice retains its existing log alarm.
5. #13. Failed website checks can retry after 60 seconds. Early POST requests return 202 with the remaining seconds. Successful checks keep their existing cache period.
6. #25. Hidden corrections send a plain-text Resend notification when REPORTS_EMAIL is configured. The message uses the existing name lookup and fallback when unavailable. Delivery failures leave the saved correction intact.
7. Sign-in recipient limits count accepted emails. Warning checks reject reassuring risk descriptions in English, Portuguese and Spanish. Guests have 200 photos per address per UTC day within the existing shared 400. Updated section 15.

## Verification

- Added and updated API tests in apps/worker/test/api/d1.test.js. Ran pnpm.cmd exec vitest run test/api/d1.test.js --reporter=dot from apps/worker. Resolved initial test failures and a lint finding.
- Ran pnpm.cmd --filter @callahead/worker build with temporary Wrangler paths after the default profile directory denied writes. A parallel web test run timed out. Reran the full root command with one worker.
- Final root command in PowerShell
  ```powershell
  $env:XDG_CONFIG_HOME=$env:TEMP
  $env:WRANGLER_LOG_PATH=$env:TEMP
  $env:VITEST_MAX_WORKERS='1'
  pnpm.cmd check
  ```
  Passed with exit 0. Typecheck, lint, 16 contract tests, 270 web tests, 657 Worker tests and both builds passed. Wrangler was dry-run only. git diff --check passed.
- No live providers, phone calls or deployment. This batch has no separate section 18.3 phone milestone.

## Lead follow-up

Immediate voice log removal remains open for #12. The log rows live in CallSession Durable Object storage. The voice service exposes no erase operation. Track V needs to expose an idempotent deletion operation for ended calls, including log rows and the stored snapshot. Track D then needs to invoke it for both deletion routes. Until then D1 deletion returns 204 but voice data remains until the existing retention alarm runs. No shared contract change requested.

Apply the new migration before the API rollout. Changes left uncommitted.

## #28

Fixes #28. The 2 MB download cap excluded Society Bar & Kitchen's dinner and pre-theatre PDFs. The reader now accepts up to 10,000,000 bytes for PDFs and 2,000,000 for HTML, checking both declared and streamed sizes. Generic downloads can identify themselves with a PDF signature. The existing robots, HTML, page, stream count and time limits remain.

Before text extraction, the reader replaces each identified image dictionary and payload in memory with a one-byte unfiltered stream and padding. This preserves PDF offsets and keeps the original bytes out of pdf.js even if page content or a font references the image. Ambiguous image boundaries are rejected. Other streams still share the 4 MB unpack budget.

Ran pnpm.cmd --filter @callahead/worker exec vitest run test/api/d1.test.js with a targeted name filter and verbose timings. All 12 selected cases passed in under one second each, including the 5 MB synthetic menu (936 ms). The first root run exposed an outdated cancellation expectation for unlabelled files. Added explicit HTML and over-10-MB cancellation cases.

Root pnpm.cmd check with the temporary paths and worker setting above passed (exit 0). Typecheck, lint, 16 contract tests, 270 web tests, 664 Worker tests and both builds passed. Wrangler ran in dry-run mode. git diff --check passed.

No contract changes or open implementation questions. Section 8 of docs/SPEC.md still gives the old download cap and is outside this task's edit scope. Verification used generated PDFs, without a live website check or a phone call.

## Review fixes

- Kept negated warnings in English, Portuguese and Spanish. Rejected reassurances and counted rejected warnings in the check result.
- call limits
- own question limit
- Moved the correction name lookup and email into waitUntil. Tested a delayed lookup and failed delivery.
- Matched sign-in tokens without regard to case. Verified that account deletion leaves another account's calls, corrections, tokens and preferences unchanged.

Ran pnpm.cmd --filter @callahead/worker exec vitest run test/api/d1.test.js and a focused warning test. Corrected the initial failures. Root pnpm.cmd check passed with the temporary paths and single worker setting above. Typecheck, lint, 16 contract tests, 270 web tests, 672 Worker tests and both builds passed. Wrangler ran in dry-run mode. git diff --check passed.

No contract changes or open questions. Tests used mocked providers. No live calls or deployments.

## Warning clauses

Updated the warning filter in claims.ts to keep coordinated and parenthetical cautions under a negated guarantee. It checks risk wording across each clause and separates assurances after a completed guarantee followed by a colon or dash. Added all six requested cautions and English, Portuguese and Spanish rejection cases in d1.test.js.

Ran pnpm.cmd check from the repository root with the temporary paths and single worker setting above. Typecheck, lint, 16 contract tests, 270 web tests, 697 Worker tests and both builds passed. Wrangler ran in dry-run mode. git diff --check passed.

No open questions or contract changes. Changes remain uncommitted.

Follow-up to 003995f. Updated claims.ts to separate completed guarantees at commas and split contrast clauses in English, Portuguese and Spanish. Added low likelihood, rarity and no prior incident wording. Refused guarantees about low risk remain eligible as cautions.

Added missing probe and review examples to both warning test lists in d1.test.js. Ran a Node comparison using the current unsafe function and the sentences from probe5.mjs. All 32 keeps and 25 drops matched and all were present in the corresponding test lists.

Ran pnpm.cmd check from the root with the same temporary paths and single worker setting above. Exit 0. Typecheck, lint, 16 contract tests, 270 web tests, 730 Worker tests and both builds passed. git diff --check passed. No open questions or contract changes. Left uncommitted.
