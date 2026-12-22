import { CallListResponseSchema, CallSnapshotSchema, EndCallResponseSchema, FollowUpRequestSchema,
  FollowUpResponseSchema, isTerminalState, type CallState } from '@callahead/contract'
import { z } from 'zod'
import type { Env } from '../env'
import { retentionMs } from './cleanup'
import { bookingDetails, closeBooking } from './bookings'
import { askSession, endCall, readCall, sendFollowUp, watchCall } from '../voice/session'
import { idempotencyOwner, type Session } from './auth'
import { ownNames } from './branch'
import { testAddress, testId } from '../test-restaurant'
import { abandoned, cutoffs } from './admission'
import { Failure, idempotent, input, iso } from './common'
import { placeNames, missingName } from './places'

export type Row = {
  user_id: string
  to_number: string | null
  id: string; venue_id: string; is_demo: number; timezone: string; google_place_id: string | null; abandoned: number
  created_at: string; started_at: string | null; ended_at: string | null; scheduled_for: string | null
  revision: number; last_seq: number; state: CallState; report_id: string | null; withdrawn_at: string | null
  spoken_lang: string; reading_lang: string; question_ids_json: string; custom_question: string | null; summary_text: string | null
}

function owned(env: Env, s: Session, clause: string, ...args: string[]) {
  return env.DB.prepare(`SELECT c.*,v.timezone,v.google_place_id,r.id AS report_id,r.withdrawn_at
    FROM (SELECT *,(${abandoned}) AS abandoned FROM calls) c JOIN venues v ON v.id=c.venue_id
    LEFT JOIN reports r ON r.id=(SELECT id FROM reports WHERE call_id=c.id AND published_at IS NOT NULL
      ORDER BY withdrawn_at IS NULL DESC,published_at DESC,rowid DESC LIMIT 1)
    WHERE c.user_id=? AND c.is_demo=? AND (c.is_demo=0 OR c.session_id=?) ${clause}`)
    .bind(...cutoffs(Date.now()), s.user_id, s.is_demo, s.id_hash, ...args)
}

export async function ownedCall(env: Env, s: Session, id: string) {
  const row = await owned(env, s, 'AND c.id=?', id).first<Row>()
  if (!row) throw new Failure('not_found')
  return row
}

function placeIds(rows: Row[]) {
  return rows.flatMap(c => c.google_place_id && !ownNames.has(c.venue_id) ? [c.google_place_id] : [])
}

function header(c: Row, names: Awaited<ReturnType<typeof placeNames>>) {
  const p = c.google_place_id ? names.get(c.google_place_id) : undefined
  return {
    id: c.id, kind: c.is_demo ? 'demo' : 'real', state: c.abandoned ? 'failed' : c.state,
    branch: { id: c.venue_id, name: ownNames.get(c.venue_id) ?? p?.name ?? missingName,
      address: c.venue_id === testId ? testAddress : p?.address ?? '', timeZone: c.timezone ?? p?.zone ?? 'UTC' },
    createdAt: c.created_at, startedAt: c.started_at ?? undefined, endedAt: c.ended_at ?? undefined,
    scheduledFor: c.abandoned || c.state !== 'queued' ? undefined : c.scheduled_for ?? undefined,
    sharing: c.report_id ? { reportId: c.report_id, status: c.withdrawn_at ? 'withdrawn' : 'published' } : { status: 'private' },
  }
}

export async function history(env: Env, s: Session, cursor: string | null, ip: string) {
  const boundary = cursor === null ? [] : input(z.tuple([z.iso.datetime(), z.string().max(128)]),
    decodeCursor(cursor))
  const { results } = await owned(env, s, `${cursor ? 'AND (c.created_at,c.id)<(?,?)' : ''}
    ORDER BY c.created_at DESC,c.id DESC LIMIT 21`, ...boundary).all<Row>()
  const last = results[19]
  const nextCursor = results.length > 20 && last ? btoa(JSON.stringify([last.created_at, last.id])) : null
  const page = results.slice(0, 20)
  const names = await placeNames(env, placeIds(page), ip)
  return Response.json(CallListResponseSchema.parse({ calls: page.map(c => header(c, names)), nextCursor }))
}

function decodeCursor(value: string): unknown {
  if (value.length > 512) throw new Failure('invalid_request')
  try { return JSON.parse(atob(value)) } catch { throw new Failure('invalid_request') }
}

export async function snapshot(env: Env, c: Row, ip: string) {
  const base = header(c, await placeNames(env, placeIds([c]), ip))
  const live = c.abandoned ? null : await readCall(env, c.id)
  let endedAt = c.ended_at
  let parts
  let liveBooking
  if (live && live.lastSeq >= c.last_seq && (!isTerminalState(c.state) || live.state === c.state)) {
    endedAt = live.endedAt ?? endedAt
    if (!isTerminalState(c.state)) liveBooking = live.booking
    parts = { ...live, scheduledFor: live.scheduledFor }
  } else {
    const findings = await env.DB.prepare(`SELECT id,question_id AS questionId,topic,status,value,coalesce(text,'') AS text,
      caveats_json,source,observed_at AS observedAt,eligible_for_sharing FROM findings WHERE call_id=? ORDER BY rowid`)
      .bind(c.id).all<{ caveats_json: string; eligible_for_sharing: number }>()
    const messages = await env.DB.prepare(`SELECT id AS messageId,client_message_id AS clientMessageId,text,status,reason
      FROM follow_ups WHERE call_id=? ORDER BY rowid`).bind(c.id).all()
    parts = {lastSeq: c.last_seq, revision: c.revision, captions: [], followUps: messages.results.map(m => ({ ...m, reason: m.reason ?? undefined })),
      findings: findings.results.map(f => ({ ...f, caveats: JSON.parse(f.caveats_json), eligibleForSharing: !!f.eligible_for_sharing }))}
  }
  return Response.json(CallSnapshotSchema.parse({...base, spokenLang: c.spoken_lang, readingLang: c.reading_lang,
    questionIds: JSON.parse(c.question_ids_json), customQuestion: c.custom_question ?? undefined,
    summaryText: c.summary_text ?? undefined, ...parts,
    booking: await bookingDetails(env, c, ip, liveBooking),
    captionsExpireAt: endedAt ? iso(Date.parse(endedAt) + retentionMs(env)) : undefined}))
}

export async function events(env: Env, c: Row, req: Request) {
  const result = await watchCall(env, c.id, req)
  if (!result.ok) throw new Failure(result.status === 404 ? 'not_found' : 'internal')
  return result
}

export async function followUp(env: Env, s: Session, c: Row, body: unknown) {
  const message = input(FollowUpRequestSchema, body)
  // Different HTTP intents may retry the same client message. Only cache the acknowledgement.
  return idempotent(env.DB, idempotencyOwner(s), 'message/' + c.id, message.clientMessageId, async () => {
    const result = await sendFollowUp(env, c.id, message)
    if (result === 'not_connected') throw new Failure('conflict')
    if (result === 'too_many') throw new Failure('question_limit')
    return Response.json(FollowUpResponseSchema.parse(result), { status: 202 })
  })
}

export async function end(env: Env, c: Row) {
  let state: CallState | null
  if (c.abandoned) {
    state = 'failed'
    await closeBooking(env, c.id)
  }
  else if (isTerminalState(c.state)) state = c.state
  else if (c.state !== 'queued') state = await endCall(env, c.id)
  else {
    // endCall collapses every error to null. Only a confirmed 404 permits local cancellation.
    const reply = await askSession(env, c.id, 'end', { method: 'POST', body: '{}' })
    if (reply.ok) state = EndCallResponseSchema.parse(await reply.json()).state
    else if (reply.status === 404) {
      const now = Date.now()
      state = await env.DB.prepare(`UPDATE calls SET state='cancelled',ended_at=?,updated_at=?,scheduled_for=NULL
        WHERE id=? AND state='queued' AND last_seq=? AND created_at<? RETURNING state`)
        .bind(iso(now), iso(now), c.id, c.last_seq, iso(now - 30000)).first<CallState>('state')
    } else throw new Failure('internal')
  }
  if (!state) throw new Failure('not_found')
  return Response.json(EndCallResponseSchema.parse({ state }), { status: 202 })
}
