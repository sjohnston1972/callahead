// "Casa Lima (test)": a restaurant page like any other, but its phone is our own. It lets us try the whole app,
// from the search to the answers, without ringing a restaurant. Only the two test accounts can see it,
// and only while DEV_TOOLS_ENABLED is "true".
import type { Env } from './env'

export const testId = 'casa-lima-test'
export const testName = 'Casa Lima (test)'
export const testAddress = 'Rings our own test phone, not a restaurant'
/** Test calls are not calls to restaurants, so they have their own limit. Used in SQL. */
export const counted = `venue_id<>'${testId}'`
export const TEST_CALLS_PER_DAY = 20

/** What this account's test calls ring: our phone, or the robot. Undefined for everybody else, and when developer tools are off. */
export function testPhone(env: Env, userId: string | null | undefined): string | undefined {
  if (!userId || env.DEV_TOOLS_ENABLED !== 'true') return undefined
  if (userId === env.TEST_USER_ID) return env.DEV_CALL_NUMBER || undefined
  if (userId === env.TEST_ROBOT_USER_ID) return env.DEV_ROBOT_APP ? `app:${env.DEV_ROBOT_APP}` : undefined
  return undefined
}

/**
 * May this call ring? REAL_CALLS_ENABLED is the main switch for calls to restaurants and judges.
 * Without it, only our own phone and the robot can ring, and never because a judge typed our number.
 * Developer calls ("test") can never ring anything else.
 */
export function switchedOn(env: Env, kind: string, to: string | undefined): boolean {
  if (kind !== 'test' && env.REAL_CALLS_ENABLED === 'true') return true
  const ours = !!to && (to === env.DEV_CALL_NUMBER || (!!env.DEV_ROBOT_APP && to === `app:${env.DEV_ROBOT_APP}`))
  return ours && kind !== 'demo'
}
