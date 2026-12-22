import type { CallReport } from '../call-port'
import type { Env } from '../env'
import { testId } from '../test-restaurant'
import { iso } from './common'
import { sendConfirmation, storeBooking } from './bookings'

// The sequence advances last. All child writes therefore see the same
// old sequence inside D1's transaction, even on retries and unknown calls.
export async function recordCall(env: Env, r: CallReport): Promise<void> {
  const { DB } = env
  const statements: D1PreparedStatement[] = []
  const guard = 'FROM calls WHERE id=? AND last_seq<?'
  const args = [r.callId, r.lastSeq]
  if (r.doNotCall) {
    // A late refusal counts even after the final report.
    statements.push(DB.prepare(`INSERT OR IGNORE INTO do_not_call_numbers(number_hash,created_at)
      SELECT number_hash,? FROM calls WHERE id=? AND number_hash IS NOT NULL`).bind(iso(), r.callId))
    statements.push(DB.prepare(`UPDATE venues SET do_not_call=1 WHERE google_place_id IS NOT NULL
      AND id=(SELECT venue_id FROM calls WHERE id=? AND is_demo=0)`).bind(r.callId))
  }
  if (r.result) {
    if (r.result.booking) statements.push(storeBooking(env, r.callId, r.lastSeq, r.result.booking))
    for (const table of ['findings', 'follow_ups']) {
      statements.push(DB.prepare(`DELETE FROM ${table} WHERE call_id IN (SELECT id ${guard})`).bind(...args))
    }
    for (const f of r.result.findings) {
      statements.push(DB.prepare(`INSERT INTO findings(id,call_id,venue_id,question_id,topic,status,value,text,
        caveats_json,source,observed_at,eligible_for_sharing) SELECT ?,id,venue_id,?,?,?,?,?,?,?,?,? ${guard}`)
        .bind(f.id, f.questionId, f.topic, f.status, f.value, f.text, JSON.stringify(f.caveats), f.source,
          f.observedAt, Number(f.eligibleForSharing), ...args))
    }
    for (const m of r.result.followUps) {
      statements.push(DB.prepare(`INSERT INTO follow_ups(id,call_id,client_message_id,text,status,reason)
        SELECT ?,id,?,?,?,? ${guard}`).bind(m.messageId, m.clientMessageId, m.text, m.status, m.reason ?? null, ...args))
    }
  }
  statements.push(DB.prepare(`UPDATE calls SET last_seq=?,revision=?,state=?,attempt=?,scheduled_for=coalesce(?,scheduled_for),
    twilio_call_sid=coalesce(?,twilio_call_sid),started_at=coalesce(?,started_at),ended_at=coalesce(?,ended_at),
    summary_text=CASE WHEN ? THEN ? ELSE summary_text END,updated_at=? WHERE id=? AND last_seq<?`)
    .bind(r.lastSeq, r.revision, r.state, r.attempt, r.scheduledFor ?? null, r.twilioCallSid ?? null,
      r.startedAt ?? null, r.endedAt ?? null, Number(!!r.result), r.result?.summaryText ?? null, iso(), ...args))
  await DB.batch(statements)
  if (r.result?.booking?.status === 'confirmed') {
    // A failed delivery is stored, and throws nothing. If D1 fails here, the call reports again and we try again.
    await sendConfirmation(env, r.callId, r.lastSeq)
  }
}

/** Asked again right before every dial, because the branch may have opted out while the call was waiting. */
export async function mayRing(env: Env, callId: string): Promise<boolean> {
  const row = await env.DB.prepare(`SELECT v.do_not_call FROM calls c JOIN venues v ON v.id=c.venue_id
    WHERE c.id=? AND (c.venue_id=? OR c.number_hash IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM do_not_call_numbers WHERE number_hash=c.number_hash)`)
    .bind(callId, testId).first<{ do_not_call: number }>()
  return row?.do_not_call === 0
}
