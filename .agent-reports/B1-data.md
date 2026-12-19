# B1 data

Track D on `track/data`. All changes are uncommitted.

## Changes

- Migration 0006 creates one booking per call with cascading deletion. A trigger clears outstanding requests when calls end, including local cancellations and abandoned calls.
- Both start routes validate venue time and the switch, insert in the admission batch, and pass the booking to voice. Demo identity is fixed. Voice rejection releases the call and booking.
- Checked results use the call sequence guard. A conditional SQL update claims confirmation delivery. Resend gets the same key and body for up to three tries. The email includes the condition, omits the private note and questions, and links to the private call.
- The answer route uses existing ownership and CSRF checks. Voice decides whether an offer is still open. Snapshots combine live terms with owner-only details. Session responses expose the switch.
- Daily cleanup uses the venue date for contacts, call end plus 30 days for notes, and a separate email_started_at timestamp for stalled delivery.

## Decisions and limits

- The 90-day limit is elapsed time. Repeated hours use the voice helper's choice. Missing hours fail a local clock round trip.
- Background delivery has no browser IP. Each attempt counts toward the shared site email limit and uses the account for the individual bucket. If Places fails, use the stored restaurant number and a generic restaurant label when no name is available. Test and demo destinations are private.
- A process interruption after claiming delivery leaves sending until cleanup marks it failed. There is no background resend queue.
- Integration cases reuse the existing d1.test.js harness. Pure clock and email cases are in bookings.test.js. Tests used SQLite with real migrations, mocked voice and fetch. No live D1, provider delivery, real call, deployment or Steven's end-to-end rehearsal was attempted. Voice owns event redaction, note screening and tap timing.

## Verification

- PowerShell blocked the pnpm.ps1 launcher by execution policy. Used pnpm.cmd.
- `pnpm.cmd --filter @callahead/worker test test/api/d1.test.js test/api/bookings.test.js` initially had 12 failing integration tests and 119 passes. The pure suite failed to import the missing module. After implementation 139 passed and one failed because the restaurant mock rejected Resend. Added a mock success response.
- `pnpm.cmd typecheck` in apps/worker and `git diff --check` passed.
- Root `pnpm.cmd check` passed typechecking, lint, 16 contract tests, 120 web tests, 338 worker tests and the web build. Wrangler dry-run failed accessing `C:\Users\steven\AppData\Roaming\xdg.config\.wrangler` in the sandbox. The elevated retry request failed before execution.

- Final root run passed with exit code 0, including all 474 tests and both builds. Used these process-local settings inside the sandbox.

```powershell
$env:XDG_CONFIG_HOME = Join-Path $env:TEMP 'callahead-b1-wrangler'
$env:WRANGLER_SEND_METRICS = 'false'
pnpm.cmd check
```

## Open questions and dependencies

No contract or other track changes requested. Live rehearsal remains with the lead.
