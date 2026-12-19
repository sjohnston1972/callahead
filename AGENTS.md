# Agent rules for CallAhead

These rules apply to every coding agent working in this repository (Claude Code, Codex, Antigravity).

## Read first
1. `docs/SPEC.md`: system spec, precedence rules (section 0), your track and milestone (section 18).
2. `docs/frontend-spec/Frontend.md`: UI and browser API, as extended by `docs/SPEC.md` section 12.
3. `packages/contract`: the shared types. This is the interface between tracks.

## Scope
- Work only in your own git worktree and branch.
- Touch only the files your task prompt names. Never edit another track's folder.
- Do not change `packages/contract`. If you need a change, describe it in your report and stop that part of the task.
- Do not merge to `main`, deploy, or change DNS, Twilio, Google or Cloudflare settings.

## Folder ownership
| Folder | Owner |
|---|---|
| `packages/contract`, root config files, `apps/worker/src/index.ts`, `apps/worker/src/env.ts`, `apps/worker/wrangler.toml` | Claude Code (lead) |
| `apps/worker/src/voice` | Track V, Claude Code |
| `apps/web` | Track W, Antigravity |
| `apps/worker/src/api`, `apps/worker/migrations` | Track D, Codex |

Tests live in `test/` beside each `src/`. Run `pnpm check` from the repository root before you report.
Claude Code makes the commits. Leave your changes uncommitted in your worktree.

## Secrets and safety
- Never open `.env` or `.dev.vars` files, in this folder or any other.
- Never commit secrets. Use `.dev.vars` locally; it is in `.gitignore`.
- Never put provider keys in Vite variables or browser code.
- Never write locations, needs, captions, question text or phone numbers to system logs (`console`) or telemetry. What was said on a call goes only in that call's own log, which is deleted after 30 days.
- Real outbound calls stay disabled (`REAL_CALLS_ENABLED=false`) unless the task prompt says otherwise.

## Code style
- Strict TypeScript. Validate all external input with Zod.
- Simple, commented code. Prefer clear names and fewer files.
- No em-dashes in user-facing text.

## Done means
- Typecheck, lint and tests pass for your track.
- The milestone's "Done when" test in `docs/SPEC.md` section 18.3 passes, or your report says exactly why not.
- You have written `.agent-reports/<milestone>.md` with: what changed, commands run, test results, open questions, and any contract changes you need.
