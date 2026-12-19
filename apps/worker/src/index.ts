// Front door. Sends each request to the right track's code, like a router:
//   /api/*              -> src/api   (Track D)
//   /twilio/*, /dev/*   -> src/voice (Track V)
//   anything else       -> the static app
import { cleanupExpired } from './api/cleanup'
import { handleApi } from './api/handler'
import type { Env } from './env'
import { handleVoice } from './voice/handler'

export { CallSession } from './voice/call-session'

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url)
    const { pathname } = url
    // Plain http can be read on the way, so send people to https. cf-ray is only there on the real site, not in local tests.
    if (url.protocol === 'http:' && url.hostname === env.APP_HOST && request.headers.has('cf-ray')) {
      url.protocol = 'https:'
      return Response.redirect(url.href, 308)
    }
    if (pathname.startsWith('/api/')) return handleApi(request, env, ctx)
    if (pathname.startsWith('/twilio/') || pathname.startsWith('/dev/')) return handleVoice(request, env, ctx)
    return env.ASSETS.fetch(request)
  },

  // Runs once a day (see [triggers] in wrangler.toml).
  async scheduled(_event, env) {
    await cleanupExpired(env)
  },
} satisfies ExportedHandler<Env>
