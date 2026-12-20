import type { Env } from '../env'
import { iso } from './common'
import { cleanupBookings } from './bookings'
import { abandoned, cutoffs, lastActivity } from './admission'

export function retentionMs(env: Env) {
  const days = Number(env.CAPTION_RETENTION_DAYS)
  const ms = days * 86400000
  return Number.isFinite(ms) && ms > 0 && Number.isFinite(new Date(Date.now() + ms).getTime()) ? ms : 30 * 86400000
}

// Rate limits have different lengths. Each window records its own end.
export async function cleanupExpired(env: Env) {
  const now = Date.now()
  const tables = ['sessions', 'sign_in_tokens', 'rate_limits', 'report_previews']
  const cutoff = iso(now - retentionMs(env))
  const expired = 'SELECT id FROM calls WHERE ended_at<=?'
  await env.DB.batch([
    env.DB.prepare(`UPDATE calls SET state='failed',ended_at=${lastActivity},scheduled_for=NULL
      WHERE ${abandoned}`).bind(...cutoffs(now)),
    env.DB.prepare(`UPDATE calls SET idempotency_key=NULL,to_number=CASE WHEN is_demo=1 THEN NULL ELSE to_number END
      WHERE created_at<=? AND (idempotency_key IS NOT NULL OR (is_demo=1 AND to_number IS NOT NULL))`).bind(iso(now - 86400000)),
    // Callers of the phone-in demo are only counted per day.
    env.DB.prepare(`UPDATE calls SET to_number=NULL WHERE to_number LIKE 'caller:%' AND created_at<?`).bind(iso(now).slice(0, 10)),
    env.DB.prepare(`UPDATE calls SET custom_question=NULL,summary_text=NULL,to_number=NULL,number_hash=NULL,session_id=NULL
      WHERE ended_at<=?`).bind(cutoff),
    env.DB.prepare(`UPDATE follow_ups SET text=NULL WHERE call_id IN (${expired})`).bind(cutoff),
    env.DB.prepare(`UPDATE findings SET text=NULL,original_text=NULL,caveats_json='[]'
      WHERE question_id='custom' AND call_id IN (${expired})`).bind(cutoff),
    env.DB.prepare(`DELETE FROM call_events WHERE call_id IN (${expired})`).bind(cutoff),
    ...tables.map(table => env.DB.prepare(`DELETE FROM ${table} WHERE expires_at <= ?`).bind(iso(now))),
    env.DB.prepare('DELETE FROM idempotency_keys WHERE created_at <= ?').bind(iso(now - 86400000)),
  ])
  await cleanupBookings(env, now)
}
