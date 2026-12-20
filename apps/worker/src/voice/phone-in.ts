// The phone-in demo: somebody rings our number and plays the restaurant (SPEC 12.1a).
import { admitCaller, forgetCaller } from '../api/phone-in'
import type { Env } from '../env'
import type { CallPlan } from './agent'
import { PHONE_IN } from './phrases'
import { askSession } from './session'
import { sayTwiml } from './twilio'

/** The same five questions as the headline demo. The customer reads English, whatever language is spoken. */
const PLAN: CallPlan = {
  spokenLang: 'en-GB',
  readingLang: 'en-GB',
  questionIds: ['peanuts', 'cross_contact', 'allergen_menu', 'step_free_route', 'accessible_toilet'],
  introduceAs: 'cannot_phone',
}

/** Tells Twilio what to do with somebody who rings us. Their number is used here to count, and goes nowhere else. */
export async function answerPhoneIn(env: Env, from: string, callSid: string): Promise<string> {
  if (env.PHONE_IN_ENABLED !== 'true') return sayTwiml(PHONE_IN.closed)
  let callId: string | null = null
  try {
    callId = await admitCaller(env, from, callSid, PLAN)
    if (!callId) return sayTwiml(PHONE_IN.full)
    const reply = await askSession(env, callId, 'phone-in', {
      method: 'POST',
      body: JSON.stringify({ callId, callSid, timeZone: 'Europe/Lisbon', plan: PLAN }),
    })
    if (reply.ok) return await reply.text()
    throw new Error(`status ${reply.status}`)
  } catch (error) {
    console.error('Could not answer a phone-in call:', error instanceof Error ? error.constructor.name : 'unknown')
    if (callId) await forgetCaller(env, callId).catch(() => undefined)
    return sayTwiml(PHONE_IN.problem)
  }
}
