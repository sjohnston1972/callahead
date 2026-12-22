import { TERMINAL_CALL_STATES } from '@callahead/contract'
import type { Env } from '../env'
import { counted, testId } from '../test-restaurant'
import { idempotencyOwner, type Session } from './auth'
import { Failure, iso } from './common'
import { abandoned, cutoffs } from './admission'
import { eraseCall } from '../voice/session'
import type { Row } from './calls'
import { callerKey } from './phone-in'
import { demoKey, testKey, globalKey, mailboxKey } from './usage'

export async function erase(env: Env, s: Session, user: string, call?: Row) {
  const id = call?.id
  const db = env.DB
  const now = Date.now()
  const terminal = TERMINAL_CALL_STATES.map(state => `'${state}'`).join(',')
  // A call that stopped sending news counts as ended, as the app shows it ("failed"). The times are ours, not the user's.
  const [queuedBefore, runningBefore] = cutoffs(now)
  const gone = abandoned.replace('?', `'${queuedBefore}'`).replace('?', `'${runningBefore}'`)
  const ended = `(state IN (${terminal}) OR ${gone})`
  const ready = `NOT EXISTS(SELECT 1 FROM calls WHERE user_id=? AND NOT ${ended})`
  const where = id
    ? `user_id=? AND id=? AND (is_demo=0 OR session_id=?) AND ${ended}`
    : `user_id=? AND ${ready}`
  const args = id ? [user, id, s.id_hash] : [user, user]
  const ids = `SELECT id FROM calls WHERE ${where}`
  const owner = idempotencyOwner(s)
  const today = iso(now).slice(0, 10)
  const month = today.slice(0, 7)

  // Count the removed calls in the same transaction, without retaining call IDs.
  function tally(key: string | null, since: string, filter = `is_demo=0 AND ${counted}`) {
    const time = key ? 'created_at' : 'coalesce(scheduled_for,created_at)'
    const expiry = since === month ? "'start of month','+1 month'" : "'+1 day'"
    return db.prepare(`INSERT INTO rate_limits(key,window_start,expires_at,count)
      SELECT ${key ? '?' : 'number_hash'},date(${time}),strftime('%Y-%m-%dT00:00:00.000Z',${time},${expiry}),count(*)
      FROM calls WHERE ${where} AND ${filter} AND ${time}>=?
        ${key ? '' : 'AND number_hash IS NOT NULL'}
      GROUP BY 1,2 ON CONFLICT(key,window_start) DO UPDATE SET count=count+excluded.count`)
      .bind(...key ? [key] : [], ...args, since)
  }

  const counters = [tally(null, today, counted)]
  if (call?.is_demo) {
    counters.push(tally(demoKey, today, 'is_demo=1'))
    if (call.to_number) counters.push(tally(await callerKey(env, call.to_number, now), today, 'is_demo=1'))
  } else {
    const ring = 'coalesce(scheduled_for,created_at)'
    counters.push(db.prepare(`INSERT INTO rate_limits(key,window_start,expires_at,count)
      SELECT 'recent:' || number_hash,'latest',strftime('%Y-%m-%dT%H:%M:%fZ',max(${ring}),'+1 day'),1
      FROM calls WHERE ${where} AND is_demo=0 AND ${counted} AND number_hash IS NOT NULL AND ${ring}>?
      GROUP BY number_hash ON CONFLICT(key,window_start) DO UPDATE SET expires_at=max(expires_at,excluded.expires_at)`)
      .bind(...args, iso(now - 86400000)))
    counters.push(tally(await mailboxKey(env, user), month), tally(globalKey, today),
      tally(testKey, today, `venue_id='${testId}'`))
  }
  const statements = [
    ...counters,
    db.prepare(`DELETE FROM idempotency_keys WHERE owner=? AND ${id ? `EXISTS(SELECT 1 FROM calls WHERE ${where}
      AND (route IN ('message/' || id,'/calls/' || id || '/follow-ups','/calls/' || id || '/end')
        OR json_extract(response_json,'$.body') IN (SELECT json_object('reportId',reports.id) FROM reports WHERE call_id=calls.id)
        OR json_extract(json_extract(response_json,'$.body'),'$.callId')=id))` : ready}`)
      .bind(owner, ...id ? args : [user]),
    ...deleteCalls(env, ids, args),
  ]
  const deletionIndex = statements.length - 1
  if (!id) statements.push(
    db.prepare(`DELETE FROM community_corrections WHERE user_id=? AND ${ready}`).bind(user, user),
    db.prepare(`DELETE FROM sign_in_tokens WHERE email COLLATE NOCASE=(SELECT email FROM users WHERE id=?) AND ${ready}`).bind(user, user),
    db.prepare(`DELETE FROM users WHERE id=? AND is_demo=0 AND ${ready} RETURNING id`).bind(user, user),
  )
  const result = await db.batch<{ id: string }>(statements)
  if (!result.at(-1)?.results.length) throw new Failure('conflict')
  const deleted = result[deletionIndex]?.results ?? []
  await clearCaptions(env, deleted.map(row => row.id))
}

// The caller batches these with its eligibility checks. Child rows cascade.
export function deleteCalls(env: Env, ids: string, args: string[]) {
  return [
    env.DB.prepare(`INSERT OR IGNORE INTO pending_caption_cleanup(call_id) ${ids}`).bind(...args),
    env.DB.prepare(`DELETE FROM reports WHERE call_id IN (${ids})`).bind(...args),
    env.DB.prepare(`DELETE FROM calls WHERE id IN (${ids}) RETURNING id`).bind(...args),
  ]
}

async function clearCaptions(env: Env, ids: string[]) {
  for (let i = 0; i < ids.length; i += 10) {
    await Promise.allSettled(ids.slice(i, i + 10).map(async id => {
      if (await eraseCall(env, id) === 'erased') {
        await env.DB.prepare('DELETE FROM pending_caption_cleanup WHERE call_id=?').bind(id).run()
      }
    }))
  }
}

export async function retryCaptions(env: Env) {
  const today = iso().slice(0, 10)
  const db = env.DB
  await db.prepare("DELETE FROM pending_caption_cleanup WHERE attempts>=40 OR queued_at < date(?, '-40 days')").bind(today).run()
  // Claim one batch per UTC night, including when the scheduler retries.
  const claimed = await db.prepare(`INSERT OR IGNORE INTO rate_limits(key,window_start,expires_at,count)
    SELECT 'caption-cleanup',?,date(?, '+1 day'),1 WHERE EXISTS(SELECT 1 FROM pending_caption_cleanup)
    RETURNING count`).bind(today, today).first()
  if (!claimed) return
  const page = await db.prepare(`UPDATE pending_caption_cleanup SET attempts=attempts+1
    WHERE rowid IN (SELECT rowid FROM pending_caption_cleanup
      ORDER BY queued_at,rowid LIMIT ?)
    RETURNING call_id,queued_at,rowid`).bind(300).all<{ call_id: string; queued_at: string; rowid: number }>()
  page.results.sort((a,b) => a.queued_at.localeCompare(b.queued_at) || a.rowid - b.rowid)
  await clearCaptions(env, page.results.map(row => row.call_id))
  await db.prepare('DELETE FROM pending_caption_cleanup WHERE attempts>=?').bind(40).run()
}
