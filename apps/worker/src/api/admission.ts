import { StartCallRequestSchema, StartDemoCallRequestSchema, StartCallResponseSchema } from '@callahead/contract'
import type { Env } from '../env'
import { startCall } from '../voice/session'
import { counted, mayRingRestaurants, switchedOn, TEST_CALLS_PER_DAY, testId, testPhone } from '../test-restaurant'
import type { Session } from './auth'
import { defaults, demoId, venue, zone } from './branch'
import { demoLimits, Failure, input, iso, limit, numberKey } from './common'
import { schedule } from './hours'
import { insertBooking, prepareBooking } from './bookings'
import { demoKey, testKey, globalKey, mailboxKey, removed, sameMailbox } from './usage'
import { callerKey } from './phone-in'
import { branchNumber, demoNumber } from './numbers'
import { details, spokenLanguage } from './places'

// A scheduled retry gets its full grace period even if it was queued days ago.
const updated = 'coalesce(updated_at,created_at)'
export const lastActivity = `CASE WHEN state='queued' THEN max(${updated},coalesce(scheduled_for,'')) ELSE ${updated} END`
const running = "state IN ('ringing','connected','ending','summarising')"
export const abandoned = `((state='queued' AND ${lastActivity}<=?) OR (${running} AND ${updated}<=?))`
export const active = `(state='queued' OR ${running}) AND NOT ${abandoned}`
export const cutoffs = (now: number) => [iso(now - 10 * 60000), iso(now - 30 * 60000)]

async function destination(env: Env, s: Session, id: string, ip: string, preflight: () => Promise<void>, demoPhone?: string) {
  const test = id === testId && testPhone(env, s.user_id)
  if (id === testId && !test) throw new Failure('not_found')
  const row = await venue(env, id)
  if (demoPhone) {
    if (id !== demoId || !demoNumber(demoPhone)) throw new Failure('invalid_request')
    return { to: demoPhone, timeZone: zone(row.timezone) ?? 'Europe/Lisbon', scheduledFor: undefined }
  }
  if (test) return { to: test, timeZone: zone(row.timezone) ?? 'Europe/London', scheduledFor: undefined }
  if (row.do_not_call) throw new Failure('do_not_call')
  if (!row.google_place_id) throw new Failure('not_allowed')
  if (!s.user_id) throw new Failure('sign_in_required')
  if (s.is_demo || !mayRingRestaurants(env, s.user_id)) throw new Failure('calls_disabled')
  await preflight()
  const p = await details(env, row.google_place_id, { account: s.user_id, ip })
  const country = p.country ?? row.country_code ?? ''
  const to = branchNumber(country, p.phone)
  const timeZone = zone(p.zone) ?? zone(row.timezone) ?? defaults.get(country)
  if (!to || !timeZone || !spokenLanguage(env, country)) throw new Failure('not_allowed')
  if (timeZone !== row.timezone) {
    await env.DB.prepare('UPDATE venues SET timezone=? WHERE id=?').bind(timeZone, id).run()
  }
  return { to, timeZone, scheduledFor: schedule(Date.now(), timeZone, p.periods) }
}

export async function admit(env: Env, s: Session, ip: string, demo: boolean, key: string, body: unknown) {
  if (!s.user_id) throw new Failure('sign_in_required')
  const data = demo ? input(StartDemoCallRequestSchema, body) : input(StartCallRequestSchema, body)
  if (demo !== !!s.is_demo) throw new Failure('not_allowed')
  if (data.booking && env.BOOKINGS_ENABLED !== 'true') throw new Failure('calls_disabled')
  const spokenLang = 'answerLang' in data ? data.answerLang : data.spokenLang
  const { readingLang, questionIds, customQuestion, introduceAs, branchId } = data
  if (questionIds.length > 24 || !env.SUPPORTED_LANGUAGES.split(',').some(l => l.trim() === spokenLang))
    throw new Failure('invalid_request')
  const callId = crypto.randomUUID()
  const real = !demo && branchId !== testId
  const account = real ? await mailboxKey(env, s.user_id) : null
  // Reuse this ordered decision to explain a rejected insert. Only the insert
  // authorises a dial. No read followed by an unconditional write.
  const decision = `CASE
    WHEN EXISTS(SELECT 1 FROM venues WHERE id=? AND do_not_call=1) THEN 'do_not_call'
    WHEN EXISTS(SELECT 1 FROM do_not_call_numbers WHERE number_hash=?) THEN 'do_not_call'
    WHEN EXISTS(SELECT 1 FROM calls WHERE user_id=? AND is_demo=? AND (?=0 OR session_id=?) AND ${active}) THEN 'conflict'
    ${branchId !== testId ? `WHEN EXISTS(SELECT 1 FROM calls WHERE ${counted}
      AND (number_hash=? OR to_number=?) AND ${active}) THEN 'conflict'` : ''}
    WHEN ?=0 AND EXISTS(SELECT 1 FROM calls WHERE venue_id=? AND is_demo=0 AND state='complete'
      AND ended_at>=?) THEN 'recent_check_exists'
    WHEN ${demo ? `EXISTS(SELECT 1 FROM calls WHERE is_demo=0 AND ${counted} AND (number_hash=? OR to_number=?)
        AND coalesce(scheduled_for,created_at)>? AND coalesce(scheduled_for,created_at)<=?)
      OR EXISTS(SELECT 1 FROM rate_limits WHERE key=? AND expires_at>?)
      OR (SELECT count(*) FROM calls WHERE is_demo=1 AND to_number IN (?,?) AND created_at>=?) + ${removed}>=?`
      : branchId === testId ? `(SELECT count(*) FROM calls WHERE venue_id=? AND created_at>=?) + ${removed}>=?`
      : `(SELECT count(*) FROM calls WHERE ${counted} AND (number_hash=? OR to_number=?)
        AND date(coalesce(scheduled_for,created_at))=?) + (SELECT coalesce(sum(count),0) FROM rate_limits WHERE key=? AND window_start=?)>=2 THEN 'restaurant_limit'
      WHEN (SELECT count(*) FROM calls WHERE is_demo=0 AND ${counted} AND ${sameMailbox} AND created_at>=?) + ${removed}>=?
      THEN 'quota_reached'
      WHEN (SELECT count(*) FROM calls WHERE is_demo=0 AND ${counted} AND ${sameMailbox} AND created_at>=?) + ${removed}>=?`} THEN '${real ? 'monthly' : 'quota_reached'}'
    WHEN ?=0 AND (SELECT count(*) FROM calls WHERE is_demo=? AND ${counted} AND created_at>=?) + ${removed}>=? THEN 'daily_cap_reached' END`
  /** `caller` is how the same number counts when it rings us. */
  function parameters(now: number, hash: string | null, to?: string, caller?: string, scheduled?: string) {
    const today = iso(now).slice(0, 10)
    const ringDay = scheduled?.slice(0, 10) ?? today
    const month = today.slice(0, 7)
    const limits = demoLimits(env, now)
    return [branchId, hash, s.user_id, +demo, +demo, s.id_hash, ...cutoffs(now),
      ...branchId !== testId ? [hash, to ?? null, ...cutoffs(now)] : [],
      Number(demo || !!data.confirmRecentCheck), branchId, iso(now - 14 * 86400000),
      ...demo ? [hash, to, iso(now - 86400000), iso(now), 'recent:' + hash, iso(now), to, caller, today, caller, today, limits.perNumber]
        : branchId === testId ? [testId, today, testKey, today, TEST_CALLS_PER_DAY]
        : [hash, to ?? null, ringDay, hash, ringDay,
          s.user_id, today, account, today, Number(env.USER_CALLS_PER_DAY),
          s.user_id, month, account, month, Number(env.USER_CALLS_PER_MONTH)],
      Number(branchId === testId), +demo, today, demo ? demoKey : globalKey, today, demo ? limits.perDay : Number(env.GLOBAL_CALLS_PER_DAY)]
  }
  async function checkDecision(args: ReturnType<typeof parameters>, now: number, scheduled?: string) {
    const reason = await env.DB.prepare('SELECT ' + decision + ' AS reason').bind(...args)
      .first<'monthly' | 'restaurant_limit' | 'daily_cap_reached' | 'do_not_call' | 'quota_reached' | 'conflict' | 'recent_check_exists'>('reason')
    if (!reason) return
    if (reason === 'monthly') {
      const date = new Date(now)
      const next = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1)
      throw new Failure('quota_reached', Math.ceil((next - now) / 1000))
    }
    if (reason === 'restaurant_limit' || reason === 'daily_cap_reached' || reason === 'quota_reached') {
      const day = reason === 'restaurant_limit' && scheduled ? Date.parse(scheduled) : now
      const retry = Math.ceil((day - day % 86400000 + 86400000 - now) / 1000)
      throw new Failure(reason, retry)
    }
    throw new Failure(reason)
  }

  async function preflight() {
    const now = Date.now()
    await checkDecision(parameters(now, null), now)
  }
  const { to, timeZone, scheduledFor } = await destination(env, s, branchId, ip, preflight, 'phoneNumber' in data ? data.phoneNumber : undefined)
  if (!switchedOn(env, demo ? 'demo' : 'real', to)) throw new Failure('calls_disabled')

  const now = Date.now()
  const booking = prepareBooking(data.booking, timeZone, now, scheduledFor)
  const hash = branchId === testId ? null : await numberKey(env, to)
  const args = parameters(now, hash, to, demo ? await callerKey(env, to, now) : undefined, scheduledFor)
  const insert = env.DB.prepare(`INSERT INTO calls(id,user_id,venue_id,idempotency_key,to_number,number_hash,is_demo,
    session_id,spoken_lang,reading_lang,question_ids_json,custom_question,state,scheduled_for,created_at)
    SELECT ?,?,?,?,?,?,?,?,?,?,?,?,'queued',?,? WHERE (${decision}) IS NULL RETURNING id`)
    .bind(callId, s.user_id, branchId, key, branchId === testId ? null : to, hash, +demo, s.id_hash, spokenLang, readingLang, JSON.stringify(questionIds),
      customQuestion ?? null, scheduledFor ?? null, iso(now), ...args)
  const releaseAddress = demo || real
    ? await limit(env, demo ? 'demo-start' : 'real-start', ip, demo ? demoLimits(env, now).perAddress : 6, 86400)
    : undefined
  const [inserted] = await env.DB.batch([insert, ...booking ? [insertBooking(env, callId, booking)] : []])
  if (!inserted?.results.length) {
    await releaseAddress?.()
    await checkDecision(args, now, scheduledFor)
    throw new Failure('conflict')
  }
  let releaseQuestion
  try {
    if (customQuestion || booking?.note) releaseQuestion = await reserveQuestion(env, s, ip, account)
  } catch (error) {
    await releaseAddress?.()
    await env.DB.prepare('DELETE FROM calls WHERE id=?').bind(callId).run()
    throw error
  }
  const result = await startCall(env, {callId, kind: demo ? 'demo' : 'real', to, timeZone,
    ...booking && { booking },
    plan: { spokenLang, readingLang, questionIds, ...customQuestion && { customQuestion }, ...introduceAs && { introduceAs } },
    ...scheduledFor && { scheduledFor }}).catch(() => {
      // Even a typed exception from the port is ambiguous. Never release the key.
      throw new Error('Call start outcome unknown')
    })
  if (!result.ok) {
    await releaseAddress?.()
    await env.DB.prepare('DELETE FROM calls WHERE id=?').bind(callId).run()
    if (result.reason === 'unfit_note')
      throw new Failure('invalid_request', undefined, 'Your note must not contain names or contact details.')
    if (result.reason === 'unfit_question')
      throw new Failure('invalid_request', undefined, 'Your question must not contain names or contact details.')
    throw new Failure(result.reason === 'refused' ? 'internal' : 'calls_disabled')
  }
  await releaseQuestion?.()
  await env.DB.prepare('UPDATE calls SET state=?,scheduled_for=? WHERE id=? AND last_seq=0')
    .bind(result.state, result.scheduledFor ?? scheduledFor ?? null, callId).run()
  return Response.json(StartCallResponseSchema.parse({ callId, state: result.state, scheduledFor: result.scheduledFor ?? scheduledFor }), { status: 201 })
}

async function reserveQuestion(env: Env, s: Session, ip: string, account: string | null) {
  if (!s.is_demo) return limit(env, 'questions', account ?? await mailboxKey(env, s.user_id), 20, 3600)
  const releases = [await limit(env, 'questions-session', s.id_hash, 20, 3600)]
  const release = () => Promise.all(releases.map(done => done()))
  try {
    releases.push(await limit(env, 'questions-address', ip, 20, 3600))
    releases.push(await limit(env, 'questions-demo', 'all', 100, 3600))
    return release
  } catch (error) {
    await release()
    throw error
  }
}
