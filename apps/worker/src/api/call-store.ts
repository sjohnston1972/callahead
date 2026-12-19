// Saves what happened on a call. See CallReport in src/call-port.ts for the rules.
import type { CallReport } from '../call-port'
import type { Env } from '../env'

/** Track D fills this in (D3). */
export async function recordCall(_env: Env, _report: CallReport): Promise<void> {}
