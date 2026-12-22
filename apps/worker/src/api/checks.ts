import { WebsiteEvidenceSchema, type WebsiteEvidence, type WebsiteStatus } from '@callahead/contract'
import type { Env } from '../env'
import { extract } from './claims'
import { CheckError, crawl } from './crawl'
import { dailyLimit, Failure, iso, limit } from './common'
import { websiteFor } from './places'

type Row = {
  effective: WebsiteStatus; checked_at: string | null; claims_json: string | null; pdf_text_json: string | null
}
const latest = 'ORDER BY checked_at DESC, sequence DESC LIMIT 1'
// Reading the pages, finding the claims and judging them. The screen waits 45 seconds.
const CHECK_MS = 28000
// Results of a check that read something, or that needed to read nothing.
const HAS_RESULT = "('guide_found','no_guide_found','partly_checked','no_website') "
export async function evidence(env: Env, id: string): Promise<WebsiteEvidence> {
  const read = (condition: string) => env.DB.prepare(
    'SELECT effective,checked_at,claims_json,pdf_text_json FROM check_status WHERE venue_id=? ' + condition + latest
  ).bind(id).first<Row>()
  const current = await read('')
  const status = current?.effective ?? 'not_checked'
  // Keep the evidence timestamp honest even when a more recent attempt failed.
  const row = status === 'checking' || status === 'could_not_check'
    ? await read(`AND status IN ${HAS_RESULT}`) ?? (status === 'checking' ? null : current) : current
  return WebsiteEvidenceSchema.parse({
    status, checkedAt: row?.checked_at ?? null,
    claims: JSON.parse(row?.claims_json ?? '[]'), pdfTexts: JSON.parse(row?.pdf_text_json ?? '[]'),
  })
}

async function inspect(env: Env, place: string, signal: AbortSignal, known?: { site?: string }) {
  const site = known ? known.site : await websiteFor(env, place, signal)
  if (!site?.trim()) return { status: 'no_website', claims: [], pdfTexts: [] }
  const { documents, incomplete } = await crawl(site, signal, env.APP_HOST)
  if (signal.aborted) throw new Error()
  const result = await extract(env, documents, signal).catch(() => { throw new CheckError('claude') })
  const { guide, claims, rejected } = result
  const missing = incomplete ?? (rejected ? 'citation' : undefined)
  if (!guide && missing) console.warn(missing)
  const pdfTexts = documents.filter(d => d.pdf).map(({ sourceUrl, pages }) => ({ sourceUrl, pages }))
  // Something to show, but a part could not be read or may not be shown: never say that there is no guide.
  const unread = claims.length || pdfTexts.length ? 'partly_checked' : 'could_not_check'
  return { status: guide ? 'guide_found' : missing ? unread : 'no_guide_found', claims, pdfTexts }
}

async function finish(env: Env, key: string, place: string, known?: { site?: string }) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), CHECK_MS)
  let result
  try {
    result = WebsiteEvidenceSchema.parse({ checkedAt: null, ...await Promise.race([
      inspect(env, place, controller.signal, known),
      new Promise<never>((_, reject) => controller.signal.addEventListener('abort', () => reject(new Error()))),
    ]) })
  } catch (error) {
    console.warn(controller.signal.aborted ? 'timeout' : error instanceof CheckError ? error.reason : 'http')
    result = { status: 'could_not_check', claims: [], pdfTexts: [] }
  } finally {
    clearTimeout(timer)
  }
  await env.DB.prepare(`UPDATE website_checks SET status=?,checked_at=?,claims_json=?,pdf_text_json=?
    WHERE id=? AND status='checking' AND unixepoch(checked_at)>unixepoch()-60`)
    .bind(result.status, iso(), JSON.stringify(result.claims), JSON.stringify(result.pdfTexts), key).run()
}

export async function start(env: Env, ctx: ExecutionContext, ip: string, id: string,
  place: string | null, known?: { site?: string }) {
  async function existing() {
    const last = await env.DB.prepare('SELECT effective,checked_at FROM check_status WHERE venue_id=? ' + latest)
      .bind(id).first<Row>()
    const status = last?.effective ?? 'not_checked'
    const remaining = last?.checked_at ? Math.ceil((Date.parse(last.checked_at) + 60000 - Date.now()) / 1000) : 0
    return { status, ...status === 'could_not_check' && remaining > 0 && { retryAfter: remaining } }
  }
  if (!place) return existing()
  // Use the same freshness rule for the fast path and the atomic reservation.
  const empty = known && !known.site?.trim()
  const fresh = "venue_id=? AND (checked_at>? OR (status IN " + HAS_RESULT + " AND checked_at>?))"
  const now = Date.now()
  const args = [id, iso(now - 60000), iso(now - (known ? 30 * 86400000 : 600000))]
  if (await env.DB.prepare('SELECT 1 FROM website_checks WHERE ' + fresh).bind(...args).first())
    return existing()
  if (!empty) {
    await limit(env, 'checks', ip, 12, 3600)
    await limit(env, 'branch-checks', id, 6, 3600)
    await dailyLimit(env, 'checks', ip)
  }
  const key = crypto.randomUUID()
  const won = await env.DB.prepare(`INSERT INTO website_checks(id,venue_id,status,checked_at)
    SELECT ?,?,?,? WHERE NOT EXISTS (
      SELECT 1 FROM website_checks WHERE ${fresh}
    ) RETURNING id`).bind(key, id, empty ? 'no_website' : 'checking', iso(), ...args).first()
  if (won && empty) return { status: 'no_website' }
  if (!won) return existing()
  ctx.waitUntil(finish(env, key, place, known).catch(() => console.error('database')))
  return { status: 'checking' }
}

export async function automatic(env: Env, ctx: ExecutionContext, ip: string, id: string,
  place: string, site?: string) {
  try { await start(env, ctx, ip, id, place, { site }) }
  catch (error) {
    if (!(error instanceof Failure && error.code === 'rate_limited')) throw error
  }
}
