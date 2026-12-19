// Front door. Sends each request to the right track's code, like a router:
//   /api/*              -> src/api   (Track D)
//   /twilio/*, /dev/*   -> src/voice (Track V)
//   anything else       -> the static app
import { handleApi } from './api/handler'
import type { Env } from './env'
import { handleVoice } from './voice/handler'

export { CallSession } from './voice/call-session'

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url)
    if (pathname.startsWith('/api/')) return handleApi(request, env, ctx)
    if (pathname.startsWith('/twilio/') || pathname.startsWith('/dev/')) return handleVoice(request, env, ctx)
    return env.ASSETS.fetch(request)
  },
} satisfies ExportedHandler<Env>
