// Front door. Sends each request to the right track's code, like a router:
//   /api/*              -> src/api   (Track D)
//   /twilio/*, /dev/*   -> src/voice (Track V)
//   anything else       -> the static app
import { cleanupExpired } from './api/cleanup'
import { handleApi } from './api/handler'
import type { Env } from './env'
import { handleVoice } from './voice/handler'

export { CallSession } from './voice/call-session'

// The inline script restores display preferences before the first paint.
const base = "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
const appPolicy = base + "; script-src 'self' 'sha256-sjeCT9AEfiukYufhFCusZLROGCtbcNNb3xwOISaVEHE='" +
  "; style-src 'self'; img-src 'self' data:; connect-src 'self'; manifest-src 'self'; worker-src 'none'"

function protect(response: Response, policy = base) {
  const result = new Response(response.body, response)
  const headers = result.headers
  if (!headers.has('Content-Security-Policy')) headers.set('Content-Security-Policy', policy)
  if (!headers.has('Referrer-Policy')) headers.set('Referrer-Policy', 'no-referrer')
  headers.set('X-Frame-Options', 'DENY')
  headers.set('X-Content-Type-Options', 'nosniff')
  return result
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url)
    const { pathname } = url
    // Plain http can be read on the way, so send people to https. cf-ray is only there on the real site, not in local tests.
    if (url.protocol === 'http:' && url.hostname === env.APP_HOST && request.headers.has('cf-ray')) {
      url.protocol = 'https:'
      return protect(Response.redirect(url.href, 308))
    }
    if (pathname.startsWith('/api/')) return protect(await handleApi(request, env, ctx))
    if (pathname.startsWith('/twilio/') || pathname.startsWith('/dev/')) return handleVoice(request, env, ctx)
    return protect(await env.ASSETS.fetch(request), appPolicy)
  },

  // Runs once a day (see [triggers] in wrangler.toml).
  async scheduled(_event, env) {
    await cleanupExpired(env)
  },
} satisfies ExportedHandler<Env>
