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
 * May this call ring? There are two switches: REAL_CALLS_ENABLED for restaurants, DEMO_CALLS_ENABLED for the demo
 * on the website, which rings the visitor's own phone. One never opens the other.
 * Without them, only our own phone and the robot can ring, and never because a judge typed our number.
 * Developer calls ("test") can never ring anything else.
 */
export function switchedOn(env: Env, kind: string, to: string | undefined): boolean {
  if (kind === 'real' && env.REAL_CALLS_ENABLED === 'true') return true
  if (kind === 'demo') return env.DEMO_CALLS_ENABLED === 'true'
  const ours = !!to && (to === env.DEV_CALL_NUMBER || (!!env.DEV_ROBOT_APP && to === `app:${env.DEV_ROBOT_APP}`))
  return ours
}

/** May this account ring real restaurants? Only the accounts in REAL_CALLS_USER_IDS, and only while the switch is on. An empty list means nobody. */
export function mayRingRestaurants(env: Env, userId: string | null | undefined): boolean {
  if (!userId || env.REAL_CALLS_ENABLED !== 'true') return false
  return (env.REAL_CALLS_USER_IDS ?? '').split(',').some((id) => id.trim() === userId)
}
