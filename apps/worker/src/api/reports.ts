import { PreviewRequestSchema, PreviewResponseSchema, PublicFindingSchema, PublishRequestSchema,
  PublishResponseSchema, isTerminalState } from '@callahead/contract'
import type { Env } from '../env'
import type { Row } from './calls'
import { Failure, input, iso } from './common'

function screen(text: string) {
  const normalized = text.normalize('NFKC').replace(/\p{Cf}/gu, '')
  if (/@|https?:|www\.|:\/\/|[\p{L}\d-]+[.。]\p{L}{2,}|(?:\p{Nd}[\s().+\p{Pd}/]*){7}/iu.test(normalized))
    throw new Failure('invalid_request')
}

export async function preview(env: Env, c: Row, user: string, body: unknown) {
  const { findingIds, revision } = input(PreviewRequestSchema, body)
  if (c.is_demo) throw new Failure('not_allowed')
  if (!isTerminalState(c.state)) throw new Failure('conflict')
  if (revision !== c.revision) throw new Failure('stale_preview')
  if (new Set(findingIds).size !== findingIds.length) throw new Failure('invalid_request')
  const { results } = await env.DB.prepare(`SELECT id,topic,status,value,text,caveats_json,observed_at FROM findings
    WHERE call_id=? AND eligible_for_sharing=1 AND question_id!='custom' AND source='staff'`)
    .bind(c.id).all<{ id: string; topic: string; status: string; value: string; text: string; caveats_json: string; observed_at: string }>()
  const findings = findingIds.map(id => {
    const f = results.find(row => row.id === id)
    if (!f) throw new Failure('invalid_request')
    const finding = input(PublicFindingSchema, { topic: f.topic, status: f.status, value: f.value, text: f.text, caveats: JSON.parse(f.caveats_json) })
    screen([finding.text, ...finding.caveats].join(' '))
    return finding
  })
  const data = PreviewResponseSchema.parse({previewId: crypto.randomUUID(), revision, expiresAt: iso(Date.now() + 600000),
    report: { branchId: c.venue_id, observedAt: c.ended_at ?? results.find(f => f.id === findingIds[0])?.observed_at, source: 'staff', findings }})
  const saved = await env.DB.prepare(`INSERT INTO report_previews(id,call_id,user_id,finding_ids_json,call_revision,sanitised_json,expires_at)
    SELECT ?,id,user_id,?,revision,?,? FROM calls WHERE id=? AND user_id=? AND revision=? RETURNING id`)
    .bind(data.previewId, JSON.stringify(findingIds), JSON.stringify(data.report), data.expiresAt, c.id, user, revision).first()
  if (!saved) throw new Failure('stale_preview')
  return Response.json(data)
}

export async function publish(env: Env, user: string, body: unknown) {
  const { previewId } = input(PublishRequestSchema.strict(), body)
  const now = iso()
  // Check freshness at the write, and copy only the frozen preview. The two
  // unique indexes arbitrate simultaneous publishes of one or more previews.
  const row = await env.DB.prepare(`INSERT INTO reports(id,venue_id,call_id,user_id,published_json,observed_at,published_at,preview_id)
    SELECT ?,c.venue_id,c.id,c.user_id,p.sanitised_json,json_extract(p.sanitised_json,'$.observedAt'),?,p.id
    FROM report_previews p JOIN calls c ON c.id=p.call_id WHERE p.id=? AND p.user_id=? AND c.user_id=p.user_id
    AND c.is_demo=0 AND c.revision=p.call_revision AND p.expires_at>?
    ON CONFLICT DO NOTHING RETURNING id`).bind(crypto.randomUUID(), now, previewId, user, now).first<{ id: string }>()
  let reportId = row?.id
  if (!reportId) {
    const existing = await env.DB.prepare(`SELECT p.expires_at,p.call_revision,c.revision,r.id FROM report_previews p
      JOIN calls c ON c.id=p.call_id LEFT JOIN reports r ON r.preview_id=p.id
      WHERE p.id=? AND p.user_id=? AND c.user_id=p.user_id AND c.is_demo=0`)
      .bind(previewId, user).first<{ expires_at: string; call_revision: number; revision: number; id: string | null }>()
    if (!existing) throw new Failure('not_found')
    if (existing.expires_at <= now || existing.call_revision !== existing.revision) throw new Failure('stale_preview')
    if (!existing.id) throw new Failure('conflict')
    reportId = existing.id
  }
  return Response.json(PublishResponseSchema.parse({ reportId }), { status: 201 })
}

export async function withdraw(env: Env, user: string, id: string) {
  const row = await env.DB.prepare(`UPDATE reports SET withdrawn_at=coalesce(withdrawn_at,?)
    WHERE id=? AND user_id=? RETURNING id`).bind(iso(), id, user).first()
  if (!row) throw new Failure('not_found')
  return new Response(null, { status: 204 })
}
