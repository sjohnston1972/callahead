import type { ErrorResponse } from '@callahead/contract'
import { z } from 'zod'
import type { Env } from '../env'

export const iso = (ms = Date.now()) => new Date(ms).toISOString()
export const encoder = new TextEncoder()
export function randomToken() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, '0')).join('')
}
export async function hash(text: string) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(text))
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
}

const errors = {
  sign_in_required: [401, 'Sign in to continue'],
  quota_reached: [429, 'Call limit reached'],
  calls_disabled: [503, 'Calls are switched off'],
  recent_check_exists: [409, 'Confirm another call to this branch'],
  stale_preview: [409, 'Please make a new preview'],
  invalid_request: [400, 'Invalid request'],
  do_not_call: [403, 'This number asked us never to ring it again.'],
  not_allowed: [403, 'Action not allowed'],
  not_found: [404, 'Not found'],
  conflict: [409, 'Request in progress'],
  rate_limited: [429, 'Too many requests'],
  internal: [500, 'Something went wrong'],
} as const

export class Failure extends Error {
  constructor(readonly code: keyof typeof errors, readonly retryAfterSeconds?: number, readonly detail?: string) {
    super(code)
  }
  response() {
    const [status, fallback] = errors[this.code]
    const message = this.detail ?? fallback
    const body: ErrorResponse = { error: { code: this.code, message, retryAfterSeconds: this.retryAfterSeconds } }
    const headers = new Headers({ 'Cache-Control': 'no-store' })
    if (this.retryAfterSeconds) headers.set('Retry-After', String(this.retryAfterSeconds))
    return Response.json(body, { status, headers })
  }
}

export function input<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value)
  if (!result.success) throw new Failure('invalid_request')
  return result.data
}

export async function numberKey(env: Env, number: string) {
  if (!env.SESSION_SECRET) throw new Failure('internal')
  const digits = number.replace(/\D/g, '').replace(/^00/, '')
  return hash(JSON.stringify([env.SESSION_SECRET, 'do-not-call', '+' + digits]))
}

export async function refused(env: Env, number: string) {
  return !!await env.DB.prepare('SELECT 1 FROM do_not_call_numbers WHERE number_hash=?')
    .bind(await numberKey(env, number)).first()
}

export async function limit(env: Env, scope: string, identity: string, max: number, seconds: number) {
  if (!env.SESSION_SECRET) throw new Failure('internal')
  const key = await hash(JSON.stringify([env.SESSION_SECRET, scope, identity]))
  const now = Math.floor(Date.now() / 1000)
  const start = now - now % seconds
  const count = await env.DB.prepare(`INSERT INTO rate_limits(key,window_start,expires_at,count) VALUES(?,?,?,1)
    ON CONFLICT(key,window_start) DO UPDATE SET count=count+1 RETURNING count`)
    .bind(key, iso(start * 1000), iso((start + seconds) * 1000)).first<number>('count')
  if (count === null) throw new Failure('internal')
  if (count > max) throw new Failure('rate_limited', start + seconds - now)
}

/** Demo calls on the website and by phone share these. There are more while the judges are at work. */
export function demoLimits(env: Env, now = Date.now()): { perNumber: number; perDay: number } {
  const judging = now >= Date.parse(env.JUDGING_STARTS) && now < Date.parse(env.JUDGING_ENDS)
  return judging
    ? { perNumber: Number(env.JUDGING_CALLS_PER_NUMBER_PER_DAY), perDay: Number(env.JUDGING_CALLS_PER_DAY) }
    : { perNumber: Number(env.DEMO_CALLS_PER_NUMBER_PER_DAY), perDay: Number(env.DEMO_CALLS_PER_DAY) }
}

/**
 * Work that costs money has a limit per visitor and one for the whole site, each per UTC day.
 * The visitor limit comes first, so one visitor cannot use up the day for everybody else.
 */
const DAILY = {
  // Google gives 5,000 of these searches free each month: 150 a day stays below that.
  searches: { visitor: 80, site: 150 },
  names: { visitor: 60, site: 150 },
  details: { visitor: 60, site: 160 },
  callDetails: { visitor: 8, site: 40 },
  photos: { visitor: 400, site: 800 },
  checks: { visitor: 20, site: 50 },
  bookingEmails: { visitor: 10, site: 30 },
  emails: { visitor: 10, site: 60 },
}
export async function dailyLimit(env: Env, work: keyof typeof DAILY, ip: string) {
  const { visitor, site } = DAILY[work]
  await limit(env, 'daily-' + work, ip, visitor, 86400)
  await limit(env, 'daily-' + work, 'whole site', site, 86400)
}

const saved = z.object({ status: z.int(), headers: z.record(z.string(), z.string()), body: z.string().nullable() })

// Reserve before doing any work, including across isolates. Only for JSON or empty responses.
// On ambiguous failure keep the reservation: a call may already have started.
export async function idempotent(db: D1Database, owner: string, route: string, key: string,
  action: () => Promise<Response>): Promise<Response> {
  key = input(z.string().trim().min(1).max(256), key)
  const now = Date.now()
  const scope = [owner, route, key]
  const claimed = await db.prepare(`INSERT INTO idempotency_keys(owner,route,key,created_at)
    VALUES(?,?,?,?) ON CONFLICT(owner,route,key) DO UPDATE SET created_at=excluded.created_at,
    response_json=NULL WHERE created_at <= ? RETURNING key`)
    .bind(...scope, iso(now), iso(now - 86400000)).first()
  const where = 'WHERE owner=? AND route=? AND key=?'
  const release = () => db.prepare('DELETE FROM idempotency_keys ' + where + ' AND created_at=?')
    .bind(...scope, iso(now)).run()
  if (claimed) {
    let response: Response
    try {
      response = await action()
    } catch (error) {
      // A known refusal means nothing started. Other failures may follow a real call.
      if (error instanceof Failure) await release()
      throw error
    }
    if (response.status === 429 || response.status === 503) {
      await release()
      return response
    }
    const body = response.body ? await response.text() : null
    const data = { status: response.status, headers: Object.fromEntries(response.headers), body }
    await db.prepare('UPDATE idempotency_keys SET response_json=? ' + where + ' AND created_at=?')
      .bind(JSON.stringify(data), ...scope, iso(now)).run()
    return new Response(body, data)
  }
  for (const delay of [0, 20, 40, 80, 160, 320, 640, 1280]) {
    if (delay) await new Promise(resolve => setTimeout(resolve, delay))
    const row = await db.prepare('SELECT response_json FROM idempotency_keys ' + where)
      .bind(...scope).first<{ response_json: string | null }>()
    if (!row) break
    if (row.response_json) {
      const data = saved.parse(JSON.parse(row.response_json))
      return new Response(data.body, data)
    }
  }
  throw new Failure('conflict')
}

export function logUnexpected(route: string, error: unknown) {
  console.error(route, error instanceof Error ? error.constructor.name : 'Unknown')
}

export function screenContact(text: string, kind: 'correction' | 'report') {
  const normalized = text.normalize('NFKC').replace(/\p{Cf}/gu, '')
  const withoutDates = normalized.replace(/\b(?:\d{4}-\d\d-\d\d|\d{1,2}[/.-]\d{1,2}[/.-](?:\d{4}|\d\d))\b/g, ' ')
  const domain = kind === 'report'
    ? /[\p{L}\d-]+[.\u3002]\p{L}{2,}/u
    : /[\p{L}\d-]+[.\u3002](?!\p{Lu}\p{Ll}+\b)\p{L}{2,}/u
  if (/@|https?:|www\.|:\/\//iu.test(normalized) ||
    domain.test(normalized) ||
    /(?:\p{Nd}[\s().+\p{Pd}/]*){7}/u.test(withoutDates))
    throw new Failure('invalid_request')
}
