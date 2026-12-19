import {
  CallEventSchema,
  CallSnapshotSchema,
  isTerminalState,
  type BranchDetail,
  type CallEvent,
  type CallKind,
  type CallSnapshot,
  type CallState,
  type Caption,
  type Finding,
  type FollowUp,
  type FollowUpResponse,
  type StartCallRequest,
  type StartCallResponse,
} from '@callahead/contract'
import {
  buildCallScript,
  scenarioForBranch,
  type CallEventPayload,
  type CallScriptPlan,
  type MockCallScenario,
} from './callScripts'

export type MockCallSpeed = 'normal' | 'fast'

interface SseSubscriber {
  send: (event: CallEvent) => void
  error: () => void
  close: () => void
}

interface MockCallRecord {
  id: string
  kind: CallKind
  branch: CallSnapshot['branch']
  spokenLang: CallSnapshot['spokenLang']
  readingLang: CallSnapshot['readingLang']
  questionIds: CallSnapshot['questionIds']
  customQuestion?: string
  state: CallState
  statusDetail?: string
  scheduledFor?: string
  createdAt: string
  startedAt?: string
  endedAt?: string
  captionsExpireAt?: string
  summaryText?: string
  lastSeq: number
  revision: number
  /** Persisted events only (interim captions are excluded, producing realistic seq gaps). */
  persistedEvents: CallEvent[]
  /** Current persisted captions (final only, replaced by utteranceId). */
  captions: Caption[]
  /** Current findings (replaced by id). */
  findings: Finding[]
  followUps: FollowUp[]
  script: CallScriptPlan
  stepIndex: number
  timer: ReturnType<typeof setTimeout> | null
  dropTriggered: boolean
  subscribers: Set<SseSubscriber>
  pendingFollowUpTimers: Set<ReturnType<typeof setTimeout>>
  followUpInFlightCount: number
  /** Cached idempotency responses scoped to this call. */
  followUpIdempotency: Map<string, FollowUpResponse>
  endIdempotency: Map<string, { state: CallState }>
}

const calls = new Map<string, MockCallRecord>()
const startCallIdempotency = new Map<string, StartCallResponse>()
let callCounter = 0
let followUpCounter = 0
let forcedSpeed: MockCallSpeed | null = null
let forcedScenarioOverride: MockCallScenario | null = null

function nowIsoUtc(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')
}

function daysFromNowIsoUtc(days: number): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000)
    .toISOString()
    .replace(/\.\d{3}Z$/, 'Z')
}

export function getEffectiveMockCallSpeed(): MockCallSpeed {
  if (forcedSpeed) return forcedSpeed
  const g = globalThis as { __CALLAHEAD_FAST_MOCKS__?: boolean }
  if (g.__CALLAHEAD_FAST_MOCKS__ === true) return 'fast'
  if (import.meta.env.MODE === 'test') return 'fast'
  return 'normal'
}

export function setMockCallSpeed(speed: MockCallSpeed | null): void {
  forcedSpeed = speed
}

export function setMockScenarioOverride(scenario: MockCallScenario | null): void {
  forcedScenarioOverride = scenario
}

export function resetMockCalls(): void {
  for (const call of calls.values()) {
    clearCallTimers(call)
    for (const sub of call.subscribers) {
      sub.close()
    }
    call.subscribers.clear()
  }
  calls.clear()
  startCallIdempotency.clear()
  callCounter = 0
  followUpCounter = 0
  forcedSpeed = null
  forcedScenarioOverride = null
}

function clearCallTimers(call: MockCallRecord): void {
  if (call.timer !== null) {
    clearTimeout(call.timer)
    call.timer = null
  }
  for (const t of call.pendingFollowUpTimers) {
    clearTimeout(t)
  }
  call.pendingFollowUpTimers.clear()
}

export function getActiveMockCallId(): string | null {
  let latestActive: MockCallRecord | null = null
  for (const call of calls.values()) {
    if (!isTerminalState(call.state)) {
      latestActive = call
    }
  }
  return latestActive?.id ?? null
}

export function getMockCallSnapshot(callId: string): CallSnapshot | null {
  const call = calls.get(callId)
  if (!call) return null
  const snapshot: CallSnapshot = {
    id: call.id,
    kind: call.kind,
    branch: call.branch,
    state: call.state,
    ...(call.statusDetail !== undefined ? { statusDetail: call.statusDetail } : {}),
    ...(call.scheduledFor !== undefined ? { scheduledFor: call.scheduledFor } : {}),
    createdAt: call.createdAt,
    ...(call.startedAt !== undefined ? { startedAt: call.startedAt } : {}),
    ...(call.endedAt !== undefined ? { endedAt: call.endedAt } : {}),
    sharing: { status: 'private' },
    spokenLang: call.spokenLang,
    readingLang: call.readingLang,
    questionIds: [...call.questionIds],
    ...(call.customQuestion !== undefined ? { customQuestion: call.customQuestion } : {}),
    lastSeq: call.lastSeq,
    revision: call.revision,
    captions: [...call.captions],
    ...(call.captionsExpireAt !== undefined ? { captionsExpireAt: call.captionsExpireAt } : {}),
    findings: [...call.findings],
    followUps: [...call.followUps],
    ...(call.summaryText !== undefined ? { summaryText: call.summaryText } : {}),
  }
  return CallSnapshotSchema.parse(snapshot)
}

/**
 * Seeds a pre-built snapshot directly into the mock call store (useful for testing
 * specific call kinds, expired captions, or terminal states).
 */
export function seedMockCall(snapshot: CallSnapshot): void {
  const validated = CallSnapshotSchema.parse(snapshot)
  const record: MockCallRecord = {
    id: validated.id,
    kind: validated.kind,
    branch: validated.branch,
    spokenLang: validated.spokenLang,
    readingLang: validated.readingLang,
    questionIds: [...validated.questionIds],
    customQuestion: validated.customQuestion,
    state: validated.state,
    statusDetail: validated.statusDetail,
    scheduledFor: validated.scheduledFor,
    createdAt: validated.createdAt,
    startedAt: validated.startedAt,
    endedAt: validated.endedAt,
    captionsExpireAt: validated.captionsExpireAt,
    summaryText: validated.summaryText,
    lastSeq: validated.lastSeq,
    revision: validated.revision,
    persistedEvents: [],
    captions: [...validated.captions],
    findings: [...validated.findings],
    followUps: [...validated.followUps],
    script: { scenario: 'casa_lima', steps: [] },
    stepIndex: 0,
    timer: null,
    dropTriggered: false,
    subscribers: new Set(),
    pendingFollowUpTimers: new Set(),
    followUpInFlightCount: 0,
    followUpIdempotency: new Map(),
    endIdempotency: new Map(),
  }
  calls.set(validated.id, record)
}

function upsertCaption(list: Caption[], caption: Caption): void {
  const index = list.findIndex((item) => item.utteranceId === caption.utteranceId)
  if (index >= 0) {
    list[index] = caption
  } else {
    list.push(caption)
  }
}

function upsertFinding(list: Finding[], finding: Finding): void {
  const index = list.findIndex((item) => item.id === finding.id)
  if (index >= 0) {
    list[index] = finding
  } else {
    list.push(finding)
  }
}

function emitEvent(call: MockCallRecord, payload: CallEventPayload): CallEvent {
  call.lastSeq += 1
  const event = CallEventSchema.parse({
    ...payload,
    callId: call.id,
    seq: call.lastSeq,
    at: nowIsoUtc(),
  })

  const isInterimCaption = event.type === 'caption' && !event.final

  // Update persisted snapshot state (interim captions are streamed live, NOT persisted).
  if (!isInterimCaption) {
    call.persistedEvents.push(event)

    if (event.type === 'state') {
      call.state = event.state
      call.statusDetail = event.statusDetail
      call.scheduledFor = event.scheduledFor
      if (event.state === 'connected' && !call.startedAt) {
        call.startedAt = event.at
      }
      if (isTerminalState(event.state)) {
        call.endedAt = event.at
        if (call.captions.length > 0 && !call.captionsExpireAt) {
          call.captionsExpireAt = daysFromNowIsoUtc(30)
        }
        if (call.script.summaryText && !call.summaryText) {
          call.summaryText = call.script.summaryText
        }
      }
    } else if (event.type === 'caption') {
      const caption: Caption = {
        utteranceId: event.utteranceId,
        final: event.final,
        speaker: event.speaker,
        original: event.original,
        originalLang: event.originalLang,
        translationStatus: event.translationStatus,
        ...(event.translated !== undefined ? { translated: event.translated } : {}),
      }
      upsertCaption(call.captions, caption)
    } else if (event.type === 'finding') {
      upsertFinding(call.findings, event.finding)
      call.revision += 1
    } else if (event.type === 'message') {
      const existing = call.followUps.find((f) => f.messageId === event.messageId)
      if (existing) {
        existing.status = event.status
      }
    }
  }

  for (const subscriber of [...call.subscribers]) {
    subscriber.send(event)
  }

  if (event.type === 'state' && isTerminalState(event.state)) {
    clearCallTimers(call)
    // Allow subscribers to receive the final event before closing cleanly.
    const subs = [...call.subscribers]
    call.subscribers.clear()
    setTimeout(() => {
      for (const sub of subs) {
        sub.close()
      }
    }, 30)
  }

  return event
}

function scheduleNextStep(call: MockCallRecord): void {
  if (isTerminalState(call.state) || call.state === 'ending') return
  const step = call.script.steps[call.stepIndex]
  if (!step) return

  // Hold summarising/complete until any accepted follow-up finishes being spoken.
  if (
    call.followUpInFlightCount > 0 &&
    step.event.type === 'state' &&
    (step.event.state === 'summarising' || step.event.state === 'complete')
  ) {
    call.timer = setTimeout(() => {
      call.timer = null
      scheduleNextStep(call)
    }, 100)
    return
  }

  const speed = getEffectiveMockCallSpeed()
  const delayMs = speed === 'fast' ? step.fastDelayMs : step.delayMs

  call.timer = setTimeout(() => {
    call.timer = null
    if (isTerminalState(call.state) || call.state === 'ending') return

    call.stepIndex += 1
    emitEvent(call, step.event)

    if (step.dropStreamAfter && !call.dropTriggered) {
      call.dropTriggered = true
      const currentSubscribers = [...call.subscribers]
      call.subscribers.clear()
      setTimeout(() => {
        for (const sub of currentSubscribers) {
          sub.error()
        }
      }, 20)
    }

    scheduleNextStep(call)
  }, delayMs)
}

export function getExistingStartCallResponse(idempotencyKey: string): StartCallResponse | null {
  return startCallIdempotency.get(idempotencyKey) ?? null
}

export function createMockCall(
  branch: BranchDetail,
  request: StartCallRequest,
  idempotencyKey: string,
): { response: StartCallResponse; created: boolean } {
  const existing = startCallIdempotency.get(idempotencyKey)
  if (existing) {
    return { response: existing, created: false }
  }

  callCounter += 1
  const callId = `call-sim-${callCounter}`
  const createdAt = nowIsoUtc()
  const scenario = forcedScenarioOverride ?? scenarioForBranch(branch.id)
  const script = buildCallScript({
    scenario,
    questionIds: request.questionIds,
    customQuestion: request.customQuestion,
    spokenLang: request.spokenLang,
    readingLang: request.readingLang,
    nowIso: createdAt,
  })

  const record: MockCallRecord = {
    id: callId,
    kind: 'simulated',
    branch: {
      id: branch.id,
      name: branch.name,
      address: branch.address,
      timeZone: branch.timeZone,
    },
    spokenLang: request.spokenLang,
    readingLang: request.readingLang,
    questionIds: [...request.questionIds],
    customQuestion: request.customQuestion,
    state: 'queued',
    statusDetail: script.initialStatusDetail,
    scheduledFor: script.scheduledFor,
    createdAt,
    lastSeq: 0,
    revision: 0,
    persistedEvents: [],
    captions: [],
    findings: [],
    followUps: [],
    script,
    stepIndex: 0,
    timer: null,
    dropTriggered: false,
    subscribers: new Set(),
    pendingFollowUpTimers: new Set(),
    followUpInFlightCount: 0,
    followUpIdempotency: new Map(),
    endIdempotency: new Map(),
  }

  calls.set(callId, record)

  const response: StartCallResponse = {
    callId,
    state: record.state,
    ...(record.scheduledFor ? { scheduledFor: record.scheduledFor } : {}),
  }
  startCallIdempotency.set(idempotencyKey, response)

  scheduleNextStep(record)
  return { response, created: true }
}

export function subscribeToMockCall(
  callId: string,
  afterSeq: number,
  subscriber: SseSubscriber,
): (() => void) | null {
  const call = calls.get(callId)
  if (!call) return null

  // Replay missed persisted events in order (interim captions were not persisted, leaving seq gaps).
  for (const event of call.persistedEvents) {
    if (event.seq > afterSeq) {
      subscriber.send(event)
    }
  }

  if (isTerminalState(call.state)) {
    setTimeout(() => subscriber.close(), 20)
    return () => undefined
  }

  call.subscribers.add(subscriber)
  return () => {
    call.subscribers.delete(subscriber)
  }
}

export function addMockFollowUp(
  callId: string,
  clientMessageId: string,
  text: string,
  idempotencyKey: string,
): { status: number; body: FollowUpResponse | { error: { code: string; message: string } } } {
  const call = calls.get(callId)
  if (!call) {
    return { status: 404, body: { error: { code: 'not_found', message: 'Call not found.' } } }
  }

  const cached = call.followUpIdempotency.get(idempotencyKey)
  if (cached) {
    return { status: 201, body: cached }
  }

  const existingByClientId = call.followUps.find((f) => f.clientMessageId === clientMessageId)
  if (existingByClientId) {
    const response: FollowUpResponse = {
      messageId: existingByClientId.messageId,
      status: existingByClientId.status,
    }
    call.followUpIdempotency.set(idempotencyKey, response)
    return { status: 201, body: response }
  }

  if (call.state !== 'connected') {
    return {
      status: 409,
      body: {
        error: {
          code: 'conflict',
          message: 'Follow-up questions can only be sent while the call is connected.',
        },
      },
    }
  }

  followUpCounter += 1
  const messageId = `msg-sim-${followUpCounter}`
  const followUp: FollowUp = {
    messageId,
    clientMessageId,
    text,
    status: 'accepted',
  }
  call.followUps.push(followUp)

  const response: FollowUpResponse = { messageId, status: 'accepted' }
  call.followUpIdempotency.set(idempotencyKey, response)

  const isFast = getEffectiveMockCallSpeed() === 'fast'
  const lowerText = text.toLowerCase()
  const shouldFail = lowerText.includes('force-fail')

  call.followUpInFlightCount += 1

  const t1 = setTimeout(() => {
    call.pendingFollowUpTimers.delete(t1)
    if (isTerminalState(call.state)) {
      call.followUpInFlightCount = Math.max(0, call.followUpInFlightCount - 1)
      return
    }

    if (shouldFail) {
      emitEvent(call, { type: 'message', messageId, status: 'failed' })
      call.followUpInFlightCount = Math.max(0, call.followUpInFlightCount - 1)
      return
    }

    emitEvent(call, { type: 'message', messageId, status: 'spoken' })

    const sameLang = call.spokenLang === call.readingLang
    emitEvent(call, {
      type: 'caption',
      utteranceId: `utt-fu-q-${messageId}`,
      final: true,
      speaker: 'assistant',
      original: sameLang ? text : `O cliente perguntou também: ${text}`,
      originalLang: call.spokenLang,
      ...(sameLang ? {} : { translated: text }),
      translationStatus: sameLang ? 'not_needed' : 'ok',
    })

    const t2 = setTimeout(() => {
      call.pendingFollowUpTimers.delete(t2)
      if (isTerminalState(call.state)) {
        call.followUpInFlightCount = Math.max(0, call.followUpInFlightCount - 1)
        return
      }

      emitEvent(call, {
        type: 'caption',
        utteranceId: `utt-fu-a-${messageId}`,
        final: true,
        speaker: 'staff',
        original:
          'Usamos a mesma fritadeira para batatas e entradas, mas os grelhados vão na grelha separada.',
        originalLang: call.spokenLang,
        ...(sameLang
          ? {}
          : {
              translated:
                'We use the same fryer for chips and starters, while grilled dishes are cooked on a separate grill.',
            }),
        translationStatus: sameLang ? 'not_needed' : 'ok',
      })

      emitEvent(call, {
        type: 'finding',
        finding: {
          id: `finding-custom-${messageId}`,
          questionId: 'custom',
          topic: 'custom',
          status: 'answered',
          value: 'partial',
          text: 'Staff said the fryer is shared for chips and starters, while grilled dishes are cooked on a separate grill.',
          caveats: ['Confirm fryer use with the kitchen before ordering fried items.'],
          source: 'staff',
          observedAt: nowIsoUtc(),
          eligibleForSharing: false,
        },
      })

      call.followUpInFlightCount = Math.max(0, call.followUpInFlightCount - 1)
    }, isFast ? 140 : 2400)

    call.pendingFollowUpTimers.add(t2)
  }, isFast ? 120 : 1800)

  call.pendingFollowUpTimers.add(t1)

  return { status: 201, body: response }
}

export function requestEndMockCall(
  callId: string,
  idempotencyKey: string,
): { status: number; body: { state: CallState } | { error: { code: string; message: string } } } {
  const call = calls.get(callId)
  if (!call) {
    return { status: 404, body: { error: { code: 'not_found', message: 'Call not found.' } } }
  }

  const cached = call.endIdempotency.get(idempotencyKey)
  if (cached) {
    return { status: 202, body: cached }
  }

  if (isTerminalState(call.state)) {
    const res = { state: call.state }
    call.endIdempotency.set(idempotencyKey, res)
    return { status: 202, body: res }
  }

  const wasNeverAnswered = call.state === 'queued' || call.state === 'ringing'
  clearCallTimers(call)

  emitEvent(call, { type: 'state', state: 'ending', statusDetail: 'Ending call' })

  const isFast = getEffectiveMockCallSpeed() === 'fast'
  const finalTimer = setTimeout(() => {
    call.pendingFollowUpTimers.delete(finalTimer)
    if (isTerminalState(call.state)) return

    if (wasNeverAnswered) {
      emitEvent(call, {
        type: 'state',
        state: 'cancelled',
        statusDetail: 'Ended before restaurant answered',
      })
      return
    }

    // Mark any selected standard topics without a finding as not_asked.
    const coveredTopics = new Set(call.findings.map((f) => f.topic))
    for (const topic of call.questionIds) {
      if (!coveredTopics.has(topic)) {
        emitEvent(call, {
          type: 'finding',
          finding: {
            id: `finding-unasked-${topic}`,
            questionId: topic,
            topic,
            status: 'not_asked',
            value: 'unknown',
            text: 'This question was not reached before the call was ended.',
            caveats: [],
            source: 'staff',
            observedAt: nowIsoUtc(),
            eligibleForSharing: false,
          },
        })
      }
    }

    call.summaryText =
      call.findings.some((f) => f.status === 'answered' || f.status === 'unsure')
        ? 'You ended the call early. Partial answers gathered before ending have been saved below.'
        : 'You ended the call before any questions were answered.'

    emitEvent(call, {
      type: 'state',
      state: 'complete',
      statusDetail: 'Ended by user',
    })
  }, isFast ? 100 : 1200)

  call.pendingFollowUpTimers.add(finalTimer)

  const res = { state: 'ending' as CallState }
  call.endIdempotency.set(idempotencyKey, res)
  return { status: 202, body: res }
}
