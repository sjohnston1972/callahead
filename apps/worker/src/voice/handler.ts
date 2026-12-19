// Twilio webhooks, the ConversationRelay WebSocket, and developer-only test routes.
import type { Env } from '../env'
import { CallPlanSchema } from './agent'
import { testPage } from './test-page'
import { isFromTwilio } from './twilio'

const notFound = () => new Response('Not found', { status: 404 })

/** Sends a request to the one CallSession that owns this call. */
function askSession(env: Env, callId: string, action: string, init?: RequestInit): Promise<Response> {
  const session = env.CALL_SESSION.get(env.CALL_SESSION.idFromName(callId))
  return session.fetch(`https://call-session/${action}`, init)
}

export async function handleVoice(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url)
  if (url.pathname.startsWith('/dev/')) return handleDev(request, env, url)

  const [, action, callId] = /^\/twilio\/(voice|status|connect-ended|relay)\/([\w-]{1,64})$/.exec(url.pathname) ?? []
  if (!action || !callId) return notFound()

  const signature = request.headers.get('X-Twilio-Signature')
  // Twilio signs the public address, which is not always the one we see.
  const address = `${env.APP_HOST}${url.pathname}${url.search}`

  if (action === 'relay') {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return notFound()
    const trusted = await isFromTwilio(env.TWILIO_AUTH_TOKEN, signature, `wss://${address}`)
    if (!trusted) return new Response('Forbidden', { status: 403 })
    return askSession(env, callId, 'relay', { headers: request.headers })
  }

  if (request.method !== 'POST') return notFound()
  const fields = Object.fromEntries(new URLSearchParams(await request.text()))
  if (!(await isFromTwilio(env.TWILIO_AUTH_TOKEN, signature, `https://${address}`, fields))) {
    return new Response('Forbidden', { status: 403 })
  }

  if (action === 'voice') return askSession(env, callId, 'voice')
  if (action === 'status') {
    return askSession(env, callId, 'status', {
      method: 'POST',
      body: JSON.stringify({
        status: fields.CallStatus ?? 'unknown',
        sequence: Number(fields.SequenceNumber) || 0,
        callSid: fields.CallSid,
      }),
    })
  }
  // connect-ended: the conversation is over, so hang up.
  return new Response('<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>', {
    headers: { 'Content-Type': 'text/xml' },
  })
}

/**
 * Developer test routes. Off unless DEV_TOOLS_ENABLED is "true" AND a key is set.
 * They can only ring DEV_CALL_NUMBER, so a leaked key cannot call strangers.
 * REAL_CALLS_ENABLED is separate: it controls calls to restaurants and judges.
 */
async function handleDev(request: Request, env: Env, url: URL): Promise<Response> {
  if (env.DEV_TOOLS_ENABLED !== 'true' || !env.DEV_TOOLS_KEY) return notFound()
  // The page itself holds nothing private. Everything it asks for needs the key.
  if (request.method === 'GET' && url.pathname === '/dev/call-test') return testPage()
  if (!(await sameText(request.headers.get('Authorization') ?? '', `Bearer ${env.DEV_TOOLS_KEY}`))) return notFound()

  if (request.method === 'POST' && url.pathname === '/dev/calls') {
    const plan = CallPlanSchema.safeParse(await request.json().catch(() => null))
    if (!plan.success) return new Response('Choose at least one question', { status: 400 })
    const callId = crypto.randomUUID()
    return askSession(env, callId, 'start', {
      method: 'POST',
      body: JSON.stringify({ callId, to: env.DEV_CALL_NUMBER, plan: plan.data }),
    })
  }
  const [, callId, action = 'state'] = /^\/dev\/calls\/([\w-]{1,64})(?:\/(events|messages|end))?$/.exec(url.pathname) ?? []
  if (!callId) return notFound()
  const isWrite = action === 'messages' || action === 'end'
  if (request.method !== (isWrite ? 'POST' : 'GET')) return notFound()
  return askSession(env, callId, action + url.search, {
    method: request.method,
    headers: request.headers,
    ...(isWrite ? { body: await request.text() } : {}),
  })
}

/** Compares hashes, so the time taken does not reveal how much of a guess was right. */
async function sameText(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all(
    [a, b].map(async (text) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))),
  )
  if (!x || !y) return false
  return x.reduce((difference, byte, i) => difference | (byte ^ (y[i] ?? 0)), 0) === 0
}
