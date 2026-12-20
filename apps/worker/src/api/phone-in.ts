// Somebody rings our number and plays the restaurant (SPEC 12.1a). This decides if they may, and counts the call.
import type { Env } from '../env'
import type { CallPlan } from '../voice/agent'
import { demoUser } from './auth'
import { demoId } from './branch'
import { Failure, hash, iso } from './common'

/** Demo calls on the website and by phone share these. There are more while the judges are at work. */
export function demoLimits(env: Env, now = Date.now()): { perNumber: number; perDay: number } {
  const judging = now >= Date.parse(env.JUDGING_STARTS) && now < Date.parse(env.JUDGING_ENDS)
  return judging
    ? { perNumber: Number(env.JUDGING_CALLS_PER_NUMBER_PER_DAY), perDay: Number(env.JUDGING_CALLS_PER_DAY) }
    : { perNumber: Number(env.DEMO_CALLS_PER_NUMBER_PER_DAY), perDay: Number(env.DEMO_CALLS_PER_DAY) }
}

/**
 * Stands for a caller's number, only to count their calls today. It is different every day, it cannot be turned
 * back into the number, and it has nothing to do with the list of numbers that want no calls.
 */
export async function callerKey(env: Env, number: string, now = Date.now()): Promise<string> {
  if (!env.SESSION_SECRET) throw new Failure('internal')
  return 'caller:' + (await hash(JSON.stringify([env.SESSION_SECRET, 'phone-in', iso(now).slice(0, 10), number])))
}

/** The same phone call always gets the same ID, because Twilio may ask twice. */
async function idOf(callSid: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(callSid)))
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20, 32)].join('-')
}

/**
 * Writes the call down and returns its ID, or null if today's limit has been reached.
 * Callers who hide their number all look the same to Twilio, so together they count as one caller.
 */
export async function admitCaller(env: Env, from: string, callSid: string, plan: CallPlan): Promise<string | null> {
  const callId = await idOf(callSid)
  const now = Date.now()
  const today = iso(now).slice(0, 10)
  const { perNumber, perDay } = demoLimits(env, now)
  const key = await callerKey(env, from, now)
  const user = await demoUser(env)
  // Counting and writing are one step, so that two calls at the same moment cannot both take the last place.
  // A call without a browser session is shown to nobody in the app.
  const added = await env.DB.prepare(`INSERT INTO calls(id,user_id,venue_id,to_number,is_demo,spoken_lang,reading_lang,question_ids_json,state,created_at)
    SELECT ?,?,?,?,1,?,?,?,'ringing',?
    WHERE (SELECT count(*) FROM calls WHERE is_demo=1 AND created_at>=?)<?
    AND (SELECT count(*) FROM calls WHERE is_demo=1 AND to_number IN (?,?) AND created_at>=?)<?
    ON CONFLICT(id) DO NOTHING RETURNING id`)
    .bind(callId, user, demoId, key, plan.spokenLang, plan.readingLang, JSON.stringify(plan.questionIds), iso(now),
      today, perDay, key, from, today, perNumber)
    .first()
  if (added) return callId
  return (await env.DB.prepare('SELECT id FROM calls WHERE id=?').bind(callId).first()) ? callId : null
}

/** The call could not begin, so it does not count. */
export async function forgetCaller(env: Env, callId: string): Promise<void> {
  await env.DB.prepare('DELETE FROM calls WHERE id=? AND last_seq=0').bind(callId).run()
}
