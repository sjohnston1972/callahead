import type { Env } from '../env'
import { iso } from './common'

// Rate limits have different lengths. Each window records its own end.
export async function cleanupExpired(env: Env) {
  const now = Date.now()
  const tables = ['sessions', 'sign_in_tokens', 'rate_limits', 'report_previews']
  await env.DB.batch([
    ...tables.map(table => env.DB.prepare(`DELETE FROM ${table} WHERE expires_at <= ?`).bind(iso(now))),
    env.DB.prepare('DELETE FROM idempotency_keys WHERE created_at <= ?').bind(iso(now - 86400000)),
  ])
}
