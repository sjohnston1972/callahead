import {
  API_BASE,
  CallEventSchema,
  CallSnapshotSchema,
  CSRF_HEADER,
  IDEMPOTENCY_HEADER,
} from '@callahead/contract'
import { describe, expect, it } from 'vitest'
import { endCall, EventSourceCallStreamAdapter, getCallSnapshot, getSession, sendFollowUp, startCall } from '../src/api'
import { buildCallScript, type MockCallScenario } from '../src/mocks/callScripts'
import { setMockCallSpeed } from '../src/mocks/callEngine'
import { configureMockSession } from '../src/mocks/handlers'

function collectStrings(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) return value.flatMap(collectStrings)
  if (value && typeof value === 'object') {
    return Object.values(value).flatMap(collectStrings)
  }
  return []
}

describe('Call scripts, contract schemas, and strict call mocks', () => {
  const ALL_SCENARIOS: readonly MockCallScenario[] = [
    'casa_lima',
    'busy',
    'no_answer',
    'declined',
    'failed_partial',
    'drop_and_resume',
    'scheduled',
  ]

  it('validates every scripted event across all scenarios against CallEventSchema with no em-dashes', () => {
    const nowIso = '2026-12-19T14:00:00Z'

    for (const scenario of ALL_SCENARIOS) {
      const plan = buildCallScript({
        scenario,
        questionIds: [
          'peanuts',
          'cross_contact',
          'allergen_menu',
          'step_free_route',
          'accessible_toilet',
        ],
        customQuestion: scenario === 'casa_lima' ? 'Are chips cooked separately?' : undefined,
        spokenLang: 'pt-PT',
        readingLang: 'en-GB',
        nowIso,
      })

      expect(plan.steps.length).toBeGreaterThan(0)

      let seq = 0
      for (const step of plan.steps) {
        seq += 1
        const fullEvent = {
          ...step.event,
          callId: `call-test-${scenario}`,
          seq,
          at: nowIso,
        }
        expect(() => CallEventSchema.parse(fullEvent)).not.toThrow()
      }

      // No em-dashes anywhere in scripted call captions, findings, or summaries.
      for (const text of collectStrings(plan)) {
        expect(text).not.toContain('\u2014')
      }
    }
  })

  it('gives Casa Lima a ~60s normal duration, a fast test duration, and all required edge-case events', () => {
    const plan = buildCallScript({
      scenario: 'casa_lima',
      questionIds: [
        'peanuts',
        'cross_contact',
        'allergen_menu',
        'step_free_route',
        'accessible_toilet',
      ],
      spokenLang: 'pt-PT',
      readingLang: 'en-GB',
      nowIso: '2026-12-19T14:00:00Z',
    })

    const normalMs = plan.steps.reduce((sum, s) => sum + s.delayMs, 0)
    const fastMs = plan.steps.reduce((sum, s) => sum + s.fastDelayMs, 0)
    expect(normalMs).toBeGreaterThanOrEqual(50_000)
    expect(normalMs).toBeLessThanOrEqual(75_000)
    expect(fastMs).toBeLessThan(5_000)

    const events = plan.steps.map((s) => s.event)
    // Interim caption
    expect(events.some((e) => e.type === 'caption' && e.final === false)).toBe(true)
    // Pending then finished translation for the same utteranceId
    const pendingCaption = events.find(
      (e) => e.type === 'caption' && e.translationStatus === 'pending',
    )
    expect(pendingCaption).toBeDefined()
    if (pendingCaption && pendingCaption.type === 'caption') {
      expect(
        events.some(
          (e) =>
            e.type === 'caption' &&
            e.utteranceId === pendingCaption.utteranceId &&
            e.translationStatus === 'ok' &&
            Boolean(e.translated),
        ),
      ).toBe(true)
    }
    // Uncertain translation
    expect(events.some((e) => e.type === 'caption' && e.translationStatus === 'uncertain')).toBe(
      true,
    )
    // Already-final caption corrected after interruption (same utteranceId, final twice with different text)
    const finalCaptionsById = new Map<string, string[]>()
    for (const e of events) {
      if (e.type === 'caption' && e.final && e.translationStatus === 'ok') {
        const list = finalCaptionsById.get(e.utteranceId) ?? []
        list.push(e.original)
        finalCaptionsById.set(e.utteranceId, list)
      }
    }
    expect(
      Array.from(finalCaptionsById.values()).some(
        (originals) => originals.length >= 2 && new Set(originals).size >= 2,
      ),
    ).toBe(true)
  })

  it('enforces CSRF, sign-in, idempotency, 14-day recent-check confirmation, and daily quota in mocks', async () => {
    // 1. Missing CSRF -> 403 not_allowed
    await expect(
      startCall(
        {
          branchId: 'branch-casa-lima',
          spokenLang: 'pt-PT',
          readingLang: 'en-GB',
          questionIds: ['peanuts'],
        },
        'key-1',
      ),
    ).rejects.toMatchObject({ status: 403, code: 'not_allowed' })

    // 2. Establish session (signed in by default in mocks)
    const session = await getSession()
    expect(session.user).not.toBeNull()
    expect(session.calling.allowed).toBe(true)

    // 3. Missing Idempotency-Key -> 400 invalid_request
    const missingKeyRes = await fetch(`${API_BASE}/calls`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        [CSRF_HEADER]: session.csrfToken,
      },
      body: JSON.stringify({
        branchId: 'branch-casa-lima',
        spokenLang: 'pt-PT',
        readingLang: 'en-GB',
        questionIds: ['peanuts'],
      }),
    })
    expect(missingKeyRes.status).toBe(400)

    // 4. Signed-out user -> 401 sign_in_required
    configureMockSession({ signedIn: false })
    await expect(
      startCall(
        {
          branchId: 'branch-casa-lima',
          spokenLang: 'pt-PT',
          readingLang: 'en-GB',
          questionIds: ['peanuts'],
        },
        'key-signed-out',
      ),
    ).rejects.toMatchObject({ status: 401, code: 'sign_in_required' })
    configureMockSession({ signedIn: true })

    // 5. Recent phone check within 14 days (Taberna Oliveira) -> 409 without confirmRecentCheck
    await expect(
      startCall(
        {
          branchId: 'branch-oliveira',
          spokenLang: 'pt-PT',
          readingLang: 'en-GB',
          questionIds: ['cross_contact'],
        },
        'key-oliveira-1',
      ),
    ).rejects.toMatchObject({ status: 409, code: 'recent_check_exists' })

    // 6. Idempotency: calling twice with the same key returns the same callId & uses quota once
    const first = await startCall(
      {
        branchId: 'branch-casa-lima',
        spokenLang: 'pt-PT',
        readingLang: 'en-GB',
        questionIds: ['peanuts'],
      },
      'key-idem-1',
    )
    const repeat = await startCall(
      {
        branchId: 'branch-casa-lima',
        spokenLang: 'pt-PT',
        readingLang: 'en-GB',
        questionIds: ['peanuts'],
      },
      'key-idem-1',
    )
    expect(repeat.callId).toBe(first.callId)

    const afterOne = await getSession()
    expect(afterOne.calling.quota?.usedToday).toBe(1)

    // Validate snapshot against schema
    const snap = await getCallSnapshot(first.callId)
    expect(() => CallSnapshotSchema.parse(snap)).not.toThrow()

    // While a call is active, starting a different call is rejected with 409 conflict (Finding 15)
    await expect(
      startCall(
        {
          branchId: 'branch-oliveira',
          spokenLang: 'pt-PT',
          readingLang: 'en-GB',
          questionIds: ['cross_contact'],
          confirmRecentCheck: true,
        },
        'key-concurrent-blocked',
      ),
    ).rejects.toMatchObject({ status: 409, code: 'conflict' })

    // End first call and wait for it to reach a terminal state before testing daily quota
    const end1 = await endCall(first.callId, 'end-key-1')
    const end2 = await endCall(first.callId, 'end-key-1')
    expect(end1.state).toBe(end2.state)
    await new Promise<void>((resolve) => setTimeout(resolve, 400))

    // 7. Quota limit: 2 more distinct calls reach daily limit of 3, 4th returns 429 quota_reached
    const second = await startCall(
      {
        branchId: 'branch-oliveira',
        spokenLang: 'pt-PT',
        readingLang: 'en-GB',
        questionIds: ['cross_contact'],
        confirmRecentCheck: true,
      },
      'key-quota-2',
    )
    await endCall(second.callId, 'end-key-2')
    await new Promise<void>((resolve) => setTimeout(resolve, 400))

    const third = await startCall(
      {
        branchId: 'branch-tejo',
        spokenLang: 'pt-PT',
        readingLang: 'en-GB',
        questionIds: ['peanuts'],
      },
      'key-quota-3',
    )
    await endCall(third.callId, 'end-key-3')
    await new Promise<void>((resolve) => setTimeout(resolve, 400))

    await expect(
      startCall(
        {
          branchId: 'branch-chiado',
          spokenLang: 'pt-PT',
          readingLang: 'en-GB',
          questionIds: ['peanuts'],
        },
        'key-quota-4',
      ),
    ).rejects.toMatchObject({ status: 429, code: 'quota_reached' })

    // Retrying an earlier idempotency key still returns its original 201 response
    const stillSame = await startCall(
      {
        branchId: 'branch-casa-lima',
        spokenLang: 'pt-PT',
        readingLang: 'en-GB',
        questionIds: ['peanuts'],
      },
      'key-idem-1',
    )
    expect(stillSame.callId).toBe(first.callId)

    // 8. Follow-up missing idempotency key rejected
    const badFu = await fetch(`${API_BASE}/calls/${first.callId}/follow-ups`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        [CSRF_HEADER]: session.csrfToken,
      },
      body: JSON.stringify({ clientMessageId: 'cm-1', text: 'Test' }),
    })
    expect(badFu.status).toBe(400)
    expect(badFu.headers.get(IDEMPOTENCY_HEADER)).toBeNull()
  })

  it('streams events via EventSourceCallStreamAdapter and resumes after a drop on Tasca Mouraria', async () => {
    await getSession()
    const started = await startCall(
      {
        branchId: 'branch-mouraria',
        spokenLang: 'pt-PT',
        readingLang: 'en-GB',
        questionIds: ['step_free_route', 'accessible_toilet'],
      },
      'key-mouraria-stream',
    )

    const adapter = new EventSourceCallStreamAdapter()
    const receivedSeqs: number[] = []
    let sawError = false
    let completed = false

    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        sub.close()
        reject(new Error(`Timed out waiting for stream completion; seqs=${receivedSeqs.join(',')}`))
      }, 6000)

      const sub = adapter.subscribe(started.callId, 0, {
        onEvent: (event) => {
          receivedSeqs.push(event.seq)
          if (event.type === 'state' && event.state === 'complete') {
            completed = true
            clearTimeout(timeout)
            sub.close()
            resolve()
          }
        },
        onError: () => {
          sawError = true
        },
      })
    })

    expect(sawError).toBe(true)
    expect(completed).toBe(true)
    expect(receivedSeqs.length).toBeGreaterThan(4)
    // Strictly increasing sequence numbers with no duplicates re-delivered after Last-Event-ID resume.
    for (let i = 1; i < receivedSeqs.length; i++) {
      const current = receivedSeqs[i] ?? 0
      const previous = receivedSeqs[i - 1] ?? 0
      expect(current).toBeGreaterThan(previous)
    }

    // Confirm follow-up idempotency when sent twice on a connected call (covered in live tests too)
    await expect(
      sendFollowUp(started.callId, { clientMessageId: 'cm-late', text: 'Late?' }, 'cm-late'),
    ).rejects.toMatchObject({ status: 409 })
  })

  it('Finding 14: mock generates captions, findings, and summary strictly from confirmed questions', () => {
    const nowIso = '2026-12-19T14:00:00Z'

    // 1. Custom-only Casa Lima call produces NO standard findings
    const customOnly = buildCallScript({
      scenario: 'casa_lima',
      questionIds: [],
      customQuestion: 'Do you serve oat milk?',
      spokenLang: 'pt-PT',
      readingLang: 'en-GB',
      nowIso,
    })
    const customOnlyFindings = customOnly.steps
      .filter((s) => s.event.type === 'finding')
      .map((s) => (s.event.type === 'finding' ? s.event.finding : null))
      .filter(Boolean)
    expect(customOnlyFindings.length).toBeGreaterThan(0)
    expect(customOnlyFindings.every((f) => f?.questionId === 'custom')).toBe(true)
    expect(customOnlyFindings[0]?.text).toContain('You asked: "Do you serve oat milk?"')
    expect(customOnly.summaryText?.toLowerCase()).not.toContain('peanut')

    // 2. Tree-nut-only Casa Lima call produces NO peanut captions, findings, or overview text
    const treeNutOnly = buildCallScript({
      scenario: 'casa_lima',
      questionIds: ['tree_nuts'],
      spokenLang: 'pt-PT',
      readingLang: 'en-GB',
      nowIso,
    })
    const allTreeNutStrings = collectStrings(treeNutOnly).join(' ').toLowerCase()
    expect(allTreeNutStrings).not.toContain('peanut')
    expect(allTreeNutStrings).not.toContain('amendoim')
    expect(allTreeNutStrings).not.toContain('wheelchair')

    // 3. failed_partial with access topic first produces access wording, not ingredient allergen wording
    const failedAccess = buildCallScript({
      scenario: 'failed_partial',
      questionIds: ['step_free_route', 'accessible_toilet'],
      spokenLang: 'pt-PT',
      readingLang: 'en-GB',
      nowIso,
    })
    const failedAccessFindings = failedAccess.steps
      .filter((s) => s.event.type === 'finding')
      .map((s) => (s.event.type === 'finding' ? s.event.finding : null))
      .filter(Boolean)
    expect(failedAccessFindings[0]?.topic).toBe('step_free_route')
    expect(failedAccessFindings[0]?.text.toLowerCase()).not.toContain('allergen')
    expect(failedAccessFindings[0]?.text.toLowerCase()).not.toContain('dessert')
  })

  it('Mock real server behaviours: downgrades provisional finding during summarising, embeds follow-up question text, handles spoken -> accepted -> spoken, HTTP failed, early SSE events, and non-colliding IDs', async () => {
    // 1. Casa Lima downgrades cross_contact from answered (provisional) to unsure during summarising
    const plan = buildCallScript({
      scenario: 'casa_lima',
      questionIds: ['cross_contact'],
      spokenLang: 'pt-PT',
      readingLang: 'en-GB',
      nowIso: '2026-12-19T14:00:00Z',
    })
    const summarisingIdx = plan.steps.findIndex(
      (s) => s.event.type === 'state' && s.event.state === 'summarising',
    )
    expect(summarisingIdx).toBeGreaterThan(-1)
    const beforeSummarising = plan.steps
      .slice(0, summarisingIdx)
      .filter((s) => s.event.type === 'finding' && s.event.finding.topic === 'cross_contact')
    const duringSummarising = plan.steps
      .slice(summarisingIdx)
      .filter((s) => s.event.type === 'finding' && s.event.finding.topic === 'cross_contact')
    expect(beforeSummarising[0]?.event.type === 'finding' && beforeSummarising[0].event.finding.status).toBe('answered')
    expect(duringSummarising[0]?.event.type === 'finding' && duringSummarising[0].event.finding.status).toBe('unsure')

    // 2. Start c1, exercise follow-ups on c1, then after c1 finishes start c2 and confirm non-colliding IDs
    setMockCallSpeed('fast')
    await getSession()
    const c1 = await startCall(
      {
        branchId: 'branch-casa-lima',
        spokenLang: 'pt-PT',
        readingLang: 'en-GB',
        questionIds: ['peanuts'],
      },
      'key-non-collide-1',
    )

    // 3. Follow-up real server behaviours over SSE on a connected call
    const adapter = new EventSourceCallStreamAdapter()
    const statuses: string[] = []
    let customFindingText = ''

    await new Promise<void>((resolve, reject) => {
      let followUpSent = false
      const timeout = setTimeout(() => {
        sub.close()
        reject(new Error(`Timed out; statuses=${statuses.join(',')}`))
      }, 6000)

      const sub = adapter.subscribe(c1.callId, 0, {
        onEvent: (event) => {
          if (event.type === 'state' && event.state === 'connected' && !followUpSent) {
            followUpSent = true
            // Send HTTP failed follow-up
            void sendFollowUp(
              c1.callId,
              { clientMessageId: 'cm-http-fail', text: 'force-http-fail question?' },
              'cm-http-fail',
            ).then((res) => {
              expect(res.status).toBe('failed')
            })
            // Send normal follow-up that does spoken -> accepted -> spoken and embeds You asked: "..."
            void sendFollowUp(
              c1.callId,
              { clientMessageId: 'cm-normal', text: 'Do you use a separate fryer?' },
              'cm-normal',
            )
          }
          if (event.type === 'message') {
            statuses.push(event.status)
          }
          if (event.type === 'finding' && event.finding.questionId === 'custom') {
            customFindingText = event.finding.text
            clearTimeout(timeout)
            sub.close()
            resolve()
          }
        },
        onError: () => undefined,
      })
    })

    // Observed spoken -> accepted -> spoken transition!
    expect(statuses).toEqual(['spoken', 'accepted', 'spoken'])
    expect(customFindingText).toContain('You asked: "Do you use a separate fryer?"')

    // End c1 and start c2 to verify non-colliding IDs
    await endCall(c1.callId, 'end-c1-non-collide')
    await new Promise<void>((resolve) => setTimeout(resolve, 400))
    const c2 = await startCall(
      {
        branchId: 'branch-casa-lima',
        spokenLang: 'pt-PT',
        readingLang: 'en-GB',
        questionIds: ['peanuts'],
      },
      'key-non-collide-2',
    )
    expect(c1.callId).not.toBe(c2.callId)
  })

  it('Issue #4 (review new finding 1): ending Casa Lima early after provisional cross-contact goes through summarising and downgrades the finding before complete', async () => {
    await getSession()
    const started = await startCall(
      {
        branchId: 'branch-casa-lima',
        spokenLang: 'pt-PT',
        readingLang: 'en-GB',
        questionIds: ['cross_contact'],
      },
      'key-early-end-downgrade',
    )

    const adapter = new EventSourceCallStreamAdapter()
    const observedStates: string[] = []
    const crossContactStatuses: string[] = []
    let endRequested = false

    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        sub.close()
        reject(
          new Error(
            `Timed out; states=${observedStates.join(',')}, cross=${crossContactStatuses.join(',')}`,
          ),
        )
      }, 6000)

      const sub = adapter.subscribe(started.callId, 0, {
        onEvent: (event) => {
          if (event.type === 'state') {
            observedStates.push(event.state)
            if (event.state === 'complete') {
              clearTimeout(timeout)
              sub.close()
              resolve()
            }
          }
          if (event.type === 'finding' && event.finding.topic === 'cross_contact') {
            crossContactStatuses.push(event.finding.status)
            // As soon as the provisional 'answered' finding arrives (before summarising), end the call!
            if (event.finding.status === 'answered' && !endRequested) {
              endRequested = true
              void endCall(started.callId, 'end-early-cross-1')
            }
          }
        },
        onError: () => undefined,
      })
    })

    expect(endRequested).toBe(true)
    // After End call, mock MUST go through ending -> summarising -> complete!
    const endingIdx = observedStates.indexOf('ending')
    const summarisingIdx = observedStates.indexOf('summarising')
    const completeIdx = observedStates.indexOf('complete')
    expect(endingIdx).toBeGreaterThan(-1)
    expect(summarisingIdx).toBeGreaterThan(endingIdx)
    expect(completeIdx).toBeGreaterThan(summarisingIdx)

    // Provisional 'answered' MUST be downgraded to 'unsure' before complete!
    expect(crossContactStatuses).toEqual(['answered', 'unsure'])
    const finalSnapshot = await getCallSnapshot(started.callId)
    const crossFinding = finalSnapshot.findings.find((f) => f.topic === 'cross_contact')
    expect(crossFinding?.status).toBe('unsure')
    expect(crossFinding?.text.toLowerCase()).not.toContain('separate utensils')
  })
})
