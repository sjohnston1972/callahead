import type { Session } from './auth'
import {
  BranchDetailSchema, CheckStartedSchema, CorrectionSchema, PublicReportSchema,
  type CorrectionRequest,
} from '@callahead/contract'
import type { Env } from '../env'
import { automatic, evidence, start } from './checks'
import { address } from './crawl'
import { screenContact, Failure, iso, limit, refused } from './common'
import { details, missingName, placeNames, spokenLanguage } from './places'

import { globalKey, removed } from './usage'
import { branchNumber } from './numbers'
import { counted, mayRingRestaurants, testAddress, testId, testName } from '../test-restaurant'

export const demoId = 'casa-lima-demo'
export const demoName = 'Casa Lima (demo)'
/** Restaurants that are not in Google. */
export const ownNames = new Map([[demoId, demoName], [testId, testName]])
type Venue = {
  google_place_id: string | null; country_code: string | null; timezone: string | null
  default_spoken_lang: string | null; do_not_call: number
}
export async function venue(env: Env, id: string) {
  const row = await env.DB.prepare('SELECT * FROM venues WHERE id=?').bind(id).first<Venue>()
  if (!row) throw new Failure('not_found')
  return row
}

async function reports(env: Env, id: string) {
  const rows = await env.DB.prepare(`SELECT id,observed_at AS observedAt,published_at AS publishedAt,published_json
    FROM reports WHERE venue_id=? AND published_at IS NOT NULL AND withdrawn_at IS NULL ORDER BY published_at DESC`)
    .bind(id).all<{ id: string; observedAt: string; publishedAt: string; published_json: string }>()
  return rows.results.flatMap(({ published_json, ...row }) => {
    try {
      const stored = JSON.parse(published_json)
      const fields = Array.isArray(stored) ? { findings: stored } : stored
      const parsed = PublicReportSchema.safeParse({ ...fields, ...row, source: 'staff', branchId: id })
      return parsed.success ? [parsed.data] : []
    } catch { return [] }
  })
}

export const defaults = new Map([['GB','Europe/London'], ['PT','Europe/Lisbon'], ['ES','Europe/Madrid'], ['FR','Europe/Paris']])
export function zone(value?: string | null) {
  if (!value) return
  try {
    new Intl.DateTimeFormat('en', { timeZone: value })
    return value
  } catch { return }
}

export async function branch(env: Env, ctx: ExecutionContext, id: string, ip: string, viewer: Session | null) {
  const row = await venue(env, id)
  const place = row.google_place_id
  await limit(env, 'details', ip, 60, 60)
  const p = place ? await details(env, place, { ip }).catch(error => {
    if (error instanceof Failure && error.code === 'not_found') throw error
    return null
  }) : null
  const missing = !!place && !p
  const fallback = missing ? (await placeNames(env, [place], ip, true)).get(place) : undefined
  const country = p?.country || row.country_code || ''
  const knownZone = zone(p?.zone) ?? zone(row.timezone)
  const timeZone = knownZone ?? defaults.get(country)
  const defaultSpokenLang = p && country ? spokenLanguage(env, country) : row.default_spoken_lang
  if (place && p) {
    await env.DB.prepare(`UPDATE venues SET country_code=coalesce(?,country_code),
      timezone=coalesce(?,timezone),default_spoken_lang=coalesce(?,default_spoken_lang) WHERE id=?`)
      .bind(country || null, knownZone ?? null, defaultSpokenLang, id).run()
    await automatic(env, ctx, ip, id, place, p.site)
  }
  const lastPhoneCheckAt = await env.DB.prepare(`SELECT max(ended_at) AS last FROM calls
    WHERE venue_id=? AND is_demo=0 AND state='complete'`).bind(id).first<string>('last')
  const count = await env.DB.prepare(`SELECT count(*) + ${removed} AS n FROM calls WHERE is_demo=0 AND ${counted} AND created_at>=?`)
    .bind(globalKey, iso().slice(0,10), iso().slice(0,10)).first<number>('n')
  const test = id === testId
  const blocked = row.do_not_call || (p?.phone && await refused(env, p.phone))
  const reason = blocked ? 'do_not_call' : test ? undefined : missing || !timeZone ? 'details_unavailable' : !p?.phone ? 'no_phone_number'
    : !branchNumber(country,p.phone) || !defaultSpokenLang ? 'unsupported_country'
    : viewer?.is_demo || !mayRingRestaurants(env, viewer?.user_id) ? 'calls_disabled'
    : (count ?? 0) >= Number(env.GLOBAL_CALLS_PER_DAY) ? 'daily_cap_reached' : undefined
  const corrections = await env.DB.prepare(`SELECT id,target_type AS targetType,target_id AS targetId,
    topic,text,created_at AS createdAt FROM community_corrections WHERE venue_id=? AND hidden=0 ORDER BY created_at DESC`)
    .bind(id).all()
  return Response.json(BranchDetailSchema.parse({
    detailsMissing: missing || undefined,
    id, name: ownNames.get(id) ?? p?.name ?? fallback?.name ?? missingName,
    address: test ? testAddress : p?.address ?? fallback?.address ?? '', neighbourhood: p?.neighbourhood ?? null,
    cuisine: p?.cuisine ?? null, photo: p?.photo ?? null, googleListing: p?.googleListing ?? null,
    websiteUrl: p?.site ? address(p.site, undefined, env.APP_HOST)?.href ?? null : null, timeZone: timeZone ?? 'UTC', defaultSpokenLang, isDemo: !place && !test,
    calling: { available: !reason, reason, lastPhoneCheckAt },
    website: test ? { status: 'no_website', checkedAt: null, claims: [], pdfTexts: [] } : await evidence(env, id),
    reports: await reports(env, id),
    corrections: corrections.results.map(c => ({ ...c, targetId: c.targetId ?? undefined, topic: c.topic ?? undefined })),
  }), { headers: { 'Cache-Control': 'no-store' } })
}

export async function check(env: Env, ctx: ExecutionContext, id: string, ip: string) {
  const result = await start(env, ctx, ip, id, (await venue(env,id)).google_place_id)
  return Response.json(CheckStartedSchema.parse(result), { status: 202 })
}

export async function correct(env: Env, ctx: ExecutionContext, id: string, ip: string, user: string | null, data: CorrectionRequest) {
  await limit(env, 'corrections', ip, 5, 3600)
  const row = await venue(env, id)
  const { targetType, targetId, topic, text } = data
  screenContact(text, 'correction')
  const valid = targetType === 'report' ? (await reports(env,id)).some(r => r.id === targetId)
    : targetType === 'website_claim' ? (await evidence(env,id)).claims.some(c => c.id === targetId)
    : targetId === undefined || targetId === id
  if (!valid) throw new Failure('invalid_request')
  const correction = CorrectionSchema.parse({ ...data, id: crypto.randomUUID(), createdAt: iso() })
  // Anybody can send one, without an account. It stays hidden until we have read it: a false "peanut free" could hurt someone.
  await env.DB.prepare(`INSERT INTO community_corrections(id,venue_id,user_id,target_type,target_id,topic,text,created_at,hidden)
    VALUES(?,?,?,?,?,?,?,?,1)`).bind(correction.id,id,user,targetType,targetId ?? null,topic ?? null,text,correction.createdAt).run()
  if (env.REPORTS_EMAIL) ctx.waitUntil((async () => {
    try {
      await limit(env, 'report-mails', 'all', 20, 86400)
      const place = row.google_place_id
      const name = ownNames.get(id) ?? (place && (await placeNames(env, [place], ip)).get(place)?.name) ?? missingName
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(5000),
        headers: { Authorization: 'Bearer ' + env.RESEND_API_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from: env.MAIL_FROM, to: [env.REPORTS_EMAIL], subject: 'CallAhead restaurant correction',
          text: [name, id, targetType, topic, '', text].join('\n'),
        }),
      })
      await response.body?.cancel()
    } catch {
      // The correction is already saved.
    }
  })())
  return Response.json(correction, { status: 201 })
}
