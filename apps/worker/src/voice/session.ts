// How the API talks to a call. The types and rules are in src/call-port.ts.
// The API must check that the user owns the call BEFORE it uses any of these.
import type { Booking, BookingAnswerRequest, CallState, FollowUpRequest, FollowUpResponse } from '@callahead/contract'
import type { LiveCall, NewCall, StartResult } from '../call-port'
import type { Env } from '../env'
import { switchedOn } from '../test-restaurant'

/** Sends a request to the one CallSession that owns this call. */
export function askSession(env: Env, callId: string, action: string, init?: RequestInit): Promise<Response> {
  const session = env.CALL_SESSION.get(env.CALL_SESSION.idFromName(callId))
  return session.fetch(`https://call-session/${action}`, init)
}

const post = (env: Env, callId: string, action: string, body: unknown) =>
  askSession(env, callId, action, { method: 'POST', body: JSON.stringify(body) })

/** Takes up to 5 seconds when there is a custom question, because that is checked first. */
export async function startCall(env: Env, call: NewCall): Promise<StartResult> {
  // Calls to restaurants and judges have one main switch.
  if (!switchedOn(env, call.kind, call.to)) return { ok: false, reason: 'calls_disabled' }
  const reply = await post(env, call.callId, 'start', call)
  if (reply.ok) return { ok: true, ...(await reply.json<{ state: CallState; scheduledFor?: string }>()) }
  if (reply.status === 422) return { ok: false, reason: 'unfit_note' }
  return { ok: false, reason: reply.status === 400 ? 'unfit_question' : 'refused' }
}

/** Null when the call is unknown, or its text has been deleted after 30 days. Then use what D1 has. */
export async function readCall(env: Env, callId: string): Promise<LiveCall | null> {
  const reply = await askSession(env, callId, 'snapshot')
  return reply.ok ? reply.json<LiveCall>() : null
}

/** The event stream. Passes on `?after=` and `Last-Event-ID`. 404 when the call is unknown. */
export function watchCall(env: Env, callId: string, request: Request): Promise<Response> {
  const last = request.headers.get('Last-Event-ID')
  return askSession(env, callId, `events${new URL(request.url).search}`, last ? { headers: { 'Last-Event-ID': last } } : {})
}

/** Safe to repeat with the same clientMessageId. The text is checked first, which takes 2 to 5 seconds. */
export async function sendFollowUp(
  env: Env,
  callId: string,
  message: FollowUpRequest,
): Promise<FollowUpResponse | 'not_connected' | 'too_many'> {
  const reply = await post(env, callId, 'messages', message)
  if (reply.ok) return reply.json<FollowUpResponse>()
  if (reply.status === 429) return 'too_many'
  if (reply.status === 404 || reply.status === 409) return 'not_connected'
  throw new Error(`Follow-up failed: ${reply.status}`)
}

/** The diner's tap. "closed": that offer is old, has run out, or got the other answer before. */
export async function answerOffer(env: Env, callId: string, answer: BookingAnswerRequest): Promise<Booking | 'closed'> {
  const reply = await post(env, callId, 'booking', answer)
  if (reply.ok) return reply.json<Booking>()
  if (reply.status === 404 || reply.status === 409) return 'closed'
  throw new Error(`Booking answer failed: ${reply.status}`)
}

/** Asks for the call to end, also while it is waiting or ringing. The final state arrives as an event. */
export async function endCall(env: Env, callId: string): Promise<CallState | null> {
  const reply = await post(env, callId, 'end', {})
  return reply.ok ? (await reply.json<{ state: CallState }>()).state : null
}

/**
 * Deletes what the call keeps itself: captions, the call log and its state. Safe to repeat.
 * "busy": the call has not ended yet, so nothing was deleted.
 */
export async function eraseCall(env: Env, callId: string): Promise<'erased' | 'busy'> {
  const reply = await post(env, callId, 'erase', {})
  if (reply.status === 409) return 'busy'
  // 404: unknown, or already deleted.
  if (reply.ok || reply.status === 404) return 'erased'
  throw new Error(`Erase failed: ${reply.status}`)
}
