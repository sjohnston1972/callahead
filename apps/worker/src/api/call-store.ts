// Saves what happened on a call. See CallReport in src/call-port.ts for the rules.
import type { CallReport } from '../call-port'
import type { Env } from '../env'

/** Track D fills this in (D3). */
export async function recordCall(_env: Env, _report: CallReport): Promise<void> {}

/** Asked again right before every real call, because the branch may have opted out while the call was waiting. */
export async function mayRing(env: Env, callId: string): Promise<boolean> {
  const row = await env.DB.prepare('SELECT v.do_not_call FROM calls c JOIN venues v ON v.id = c.venue_id WHERE c.id = ?')
    .bind(callId)
    .first<{ do_not_call: number }>()
  return row?.do_not_call === 0
}
