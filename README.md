# CallAhead

CallAhead phones a restaurant in the local language and asks about food allergies and wheelchair access, for people who cannot easily make that call themselves. The user follows the call as live, translated captions and can type follow-up questions.

Built for the Twilio Voice AI Hackathon with Twilio ConversationRelay, Cloudflare Workers and Claude.

**Status:** early development. Real calls are switched off.

## Development

Needs Node 24 and pnpm 12.

```
pnpm install
pnpm check       # typecheck, lint, test and build everything
pnpm dev:web     # frontend on http://localhost:5173
pnpm dev:worker  # Worker on http://localhost:8787 (run pnpm build first)
```

Copy `apps/worker/.dev.vars.example` to `apps/worker/.dev.vars` and fill it in. Never commit that file.

| Folder | What it is |
|---|---|
| `packages/contract` | Types and validation shared by the frontend and backend |
| `apps/web` | The app people use |
| `apps/worker` | API, phone call handling and database |
| `docs/SPEC.md` | Full system specification |

## Licence

MIT. See [LICENSE](LICENSE).
