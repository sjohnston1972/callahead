# Fix 5, Track D

## Changes

- `apps/worker/migrations/0010_caption_cleanup.sql` adds the pending caption list and the optional follow-up reason. Apply it before the updated Worker runs.
- In `apps/worker/src/api/`, `erase.ts` and `cleanup.ts` share call deletion, retry caption removal and clear expired web and phone-in demos. Owner deletion also removes typed message keys.
- `admission.ts`, `common.ts`, `auth.ts`, `branch.ts` and `handler.ts` cover start refusal codes, judging dates, demo code matching and limits.
- `calls.ts` and `call-store.ts` return the typed question limit and preserve reasons in saved answers.
- `crawl.ts` checks PDF stream boundaries and file reading.
- `apps/worker/test/api/d1.test.js` adds regression coverage.

## Commands and results

- PowerShell blocked the pnpm script, so commands used the Windows command shim.
- `pnpm.cmd --filter @callahead/worker test test/api/d1.test.js` found two assertion errors and then an expired test session. Corrected all three.
- Root `pnpm.cmd check` caught a batch typing error and a lint error. Both were corrected. The next run passed all tests and the web build, then Wrangler could not access its default local directory.
- Final root `pnpm.cmd check` with temporary `XDG_CONFIG_HOME` and `WRANGLER_LOG_PATH` passed typecheck, lint, 16 contract tests, 296 web tests, 775 Worker tests and both builds including the Wrangler dry run.
- `git diff --check` passed.

## Handoff

No open questions or requested contract changes. No separate phone acceptance test is specified for this patch. Changes are uncommitted.

## Second round

### Files

- `apps/worker/src/api/admission.ts`, `auth.ts`, `crawl.ts`, `erase.ts`, `handler.ts`
- `apps/worker/migrations/0010_caption_cleanup.sql`
- `apps/worker/test/api/d1.test.js`

### Commands and results

- `pnpm --filter @callahead/worker test test/api/d1.test.js` was blocked by PowerShell. The `pnpm.cmd` run passed 351 of 352 tests.
- Root `pnpm.cmd check` passed typecheck, lint, tests and the web build. Wrangler could not access its default local directory.
- Root `pnpm.cmd check` with temporary `XDG_CONFIG_HOME` and `WRANGLER_LOG_PATH` and `VITEST_MAX_WORKERS=2` passed typecheck, lint, 16 contract tests, 296 web tests, 809 Worker tests, the web build and the Wrangler dry run.
- `git diff --check` passed.
