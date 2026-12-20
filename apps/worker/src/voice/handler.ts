// Twilio webhooks, the ConversationRelay WebSocket, and developer-only test routes.
import type { Env } from '../env'
import { testId } from '../test-restaurant'
import { CallPlanSchema } from './agent'
import { answerPhoneIn } from './phone-in'
import { robotTwiml } from './robot'
import { askSession, readCall } from './session'
import { testPage } from './test-page'
import { isFromTwilio } from './twilio'

const notFound = () => new Response('Not found', { status: 404 })

export async function handleVoice(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url)
  if (url.pathname.startsWith('/dev/')) return handleDev(request, env, url)

  // Somebody rings us, so this call has no ID yet.
  const phoneIn = url.pathname === '/twilio/inbound'
  const [, action, callId = ''] = /^\/twilio\/(voice|status|amd|connect-ended|relay|robot)\/([\w-]{1,64})$/.exec(url.pathname) ?? []
  if (!phoneIn && !callId) return notFound()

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

  if (phoneIn) {
    if (!fields.CallSid) return new Response('Bad request', { status: 400 })
    return new Response(await answerPhoneIn(env, fields.From ?? '', fields.CallSid), { headers: { 'Content-Type': 'text/xml' } })
  }
  if (action === 'robot') {
    if (env.DEV_TOOLS_ENABLED !== 'true') return notFound()
    const [scene = '', line] = callId.split('-')
    return new Response(robotTwiml(env.APP_HOST, scene, Number(line)), { headers: { 'Content-Type': 'text/xml' } })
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
  if (action === 'amd') {
    return askSession(env, callId, 'amd', {
      method: 'POST',
      body: JSON.stringify({ answeredBy: fields.AnsweredBy ?? 'unknown', callSid: fields.CallSid }),
    })
  }
  // connect-ended: the conversation is over, so hang up.
  return new Response('<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>', {
    headers: { 'Content-Type': 'text/xml' },
  })
}

/**
 * Developer routes. All of them need the key in DEV_TOOLS_KEY.
 * Reading the call log needs only the key, so that we can follow judges' calls.
 * Test calls also need DEV_TOOLS_ENABLED to be "true". They can only ring DEV_CALL_NUMBER or the robot,
 * so a leaked key cannot call strangers. REAL_CALLS_ENABLED is separate: it controls calls to restaurants and judges.
 */
async function handleDev(request: Request, env: Env, url: URL): Promise<Response> {
  if (!env.DEV_TOOLS_KEY) return notFound()
  const testing = env.DEV_TOOLS_ENABLED === 'true'
  // The page itself holds nothing private. Everything it asks for needs the key.
  if (request.method === 'GET' && url.pathname === '/dev/call-log') return testPage(true)
  if (request.method === 'GET' && url.pathname === '/dev/call-test' && testing) return testPage(false)
  if (!(await sameText(request.headers.get('Authorization') ?? '', `Bearer ${env.DEV_TOOLS_KEY}`))) return notFound()
  const readsLog = request.method === 'GET' && /^\/dev\/calls(\/[\w-]{1,64})?$/.test(url.pathname)
  if (!testing && !readsLog) return notFound()
  // Only calls that the log lists. Calls by other users are private.
  const [, oneCall] = /^\/dev\/calls\/([\w-]{1,64})/.exec(url.pathname) ?? []
  if (oneCall && !(await inLog(env, oneCall))) return notFound()

  if (request.method === 'POST' && url.pathname === '/dev/calls') {
    const plan = CallPlanSchema.safeParse(await request.json().catch(() => null))
    if (!plan.success) return new Response('Choose at least one question', { status: 400 })
    const callId = crypto.randomUUID()
    const robot = url.searchParams.get('robot')
    const to = robot === null ? env.DEV_CALL_NUMBER : `app:${env.DEV_ROBOT_APP ?? ''}`
    const who = robot === null ? 'phone' : `robot ${/^[a-z]{1,20}$/.test(robot) ? robot : ''}`.trim()
    await env.DB.batch([
      env.DB.prepare('DELETE FROM test_calls WHERE created_at <= ?').bind(logStart(env)),
      env.DB.prepare('INSERT INTO test_calls(id, who, created_at) VALUES(?, ?, ?)').bind(callId, who, new Date().toISOString()),
    ])
    return askSession(env, callId, 'start', {
      method: 'POST',
      body: JSON.stringify({ callId, kind: 'test', to, timeZone: 'Europe/Lisbon', plan: plan.data }),
    })
  }
  if (request.method === 'GET' && url.pathname === '/dev/calls') return callLog(env)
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

/** Older calls have lost their log, because it is deleted after 30 days. */
const logStart = (env: Env) => new Date(Date.now() - Number(env.CAPTION_RETENTION_DAYS) * 86_400_000).toISOString()

/** The newest test calls and judge calls. Calls by other users are private, so they are not here. */
async function callLog(env: Env): Promise<Response> {
  const { results } = await env.DB.prepare(
    `SELECT id, who, created_at AS at FROM test_calls WHERE created_at > ?1
     UNION ALL SELECT id, CASE WHEN is_demo = 1 THEN 'demo' ELSE 'app test' END, created_at FROM calls
       WHERE created_at > ?1 AND (is_demo = 1 OR venue_id = '${testId}')
     ORDER BY at DESC LIMIT 40`,
  )
    .bind(logStart(env))
    .all<{ id: string; who: string; at: string }>()
  const calls = await Promise.all(
    results.map(async (row) => {
      const live = await readCall(env, row.id).catch(() => null)
      return { ...row, state: live?.state ?? 'no log', startedAt: live?.startedAt, endedAt: live?.endedAt }
    }),
  )
  return Response.json({ calls }, { headers: { 'Cache-Control': 'no-store' } })
}

/** Is this call one that the call log may show? */
async function inLog(env: Env, callId: string): Promise<boolean> {
  const found = await env.DB.prepare(
    `SELECT 1 FROM test_calls WHERE id = ?1 UNION ALL SELECT 1 FROM calls WHERE id = ?1 AND (is_demo = 1 OR venue_id = '${testId}') LIMIT 1`,
  )
    .bind(callId)
    .first()
  return !!found
}

/** Compares hashes, so the time taken does not reveal how much of a guess was right. */
async function sameText(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all(
    [a, b].map(async (text) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))),
  )
  if (!x || !y) return false
  return x.reduce((difference, byte, i) => difference | (byte ^ (y[i] ?? 0)), 0) === 0
}
