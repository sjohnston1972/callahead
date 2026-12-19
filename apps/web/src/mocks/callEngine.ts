import {
  CallEventSchema,
  CallListItemSchema,
  CallSnapshotSchema,
  isTerminalState,
  type BranchDetail,
  type CallEvent,
  type CallKind,
  type CallListItem,
  type CallListResponse,
  type CallSnapshot,
  type CallState,
  type Caption,
  type Finding,
  type FollowUp,
  type FollowUpResponse,
  type FollowUpStatus,
  type StartCallRequest,
  type StartCallResponse,
  type StartDemoCallRequest,
} from '@callahead/contract'
import { generateClientId } from '../lib/format'
import {
  buildCallScript,
  scenarioForBranch,
  type CallEventPayload,
  type CallScriptPlan,
  type MockCallScenario,
} from './callScripts'
import {
  createInitialSeedCalls,
  DEFAULT_MOCK_USER_ID,
} from './fixtures/lisbon'

export interface MockCallOwner {
  userId: string
  isDemo: boolean
  sessionId: string
}

export type MockCallSpeed = 'normal' | 'fast'

export interface MockFollowUpBehavior {
  /** Override HTTP acceptance delay in ms (default: 2400ms normal, 120ms fast). */
  acceptDelayMs?: number
  /** If set, HTTP POST returns this status directly (e.g. 'failed'). */
  httpStatus?: FollowUpStatus
  /** If set, emits an SSE message event BEFORE the HTTP response returns. */
  emitEventBeforeReply?: FollowUpStatus
  /** Whether a spoken follow-up briefly returns to 'accepted' on interruption before speaking again. */
  simulateSpokenToAccepted?: boolean
}

interface SseSubscriber {
  send: (event: CallEvent) => void
  error: () => void
  close: () => void
}

interface MockCallRecord {
  id: string
  ownerUserId: string
  ownerSessionId?: string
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
  sharing: CallSnapshot['sharing']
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
  /** Maps idempotency key -> messageId so replays always return the live follow-up status. */
  followUpIdempotency: Map<string, string>
  endIdempotency: Map<string, { state: CallState }>
}

const calls = new Map<string, MockCallRecord>()
const startCallIdempotency = new Map<string, StartCallResponse>()
let forcedSpeed: MockCallSpeed | null = null
let forcedScenarioOverride: MockCallScenario | null = null
let followUpBehaviorOverride: MockFollowUpBehavior = {}
let defaultCallsPageSize = 10

function isOwnedBy(call: MockCallRecord, owner?: MockCallOwner): boolean {
  if (!owner) return true
  if (call.ownerUserId !== owner.userId) return false
  if (owner.isDemo && call.ownerSessionId && call.ownerSessionId !== owner.sessionId) {
    return false
  }
  return true
}

function seedDefaultCalls(): void {
  for (const entry of createInitialSeedCalls()) {
    seedMockCall(entry.snapshot, entry.ownerUserId)
  }
}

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

export function configureMockFollowUpBehavior(behavior: MockFollowUpBehavior): void {
  followUpBehaviorOverride = { ...followUpBehaviorOverride, ...behavior }
}

export function setMockCallsPageSize(size: number): void {
  defaultCallsPageSize = Math.max(1, size)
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
  forcedSpeed = null
  forcedScenarioOverride = null
  followUpBehaviorOverride = {}
  defaultCallsPageSize = 10
  seedDefaultCalls()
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

export function getActiveMockCallId(owner?: MockCallOwner): string | null {
  let latestActive: MockCallRecord | null = null
  for (const call of calls.values()) {
    if (!isOwnedBy(call, owner)) continue
    if (!isTerminalState(call.state)) {
      latestActive = call
    }
  }
  return latestActive?.id ?? null
}

export function getMockCallSnapshot(
  callId: string,
  owner?: MockCallOwner,
): CallSnapshot | null {
  const call = calls.get(callId)
  if (!call || !isOwnedBy(call, owner)) return null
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
    sharing: call.sharing,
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

export function listMockCalls(
  owner: MockCallOwner,
  cursor?: string | null,
): CallListResponse | null {
  const owned = Array.from(calls.values()).filter((call) => isOwnedBy(call, owner))
  // Active calls first, then past calls newest first.
  owned.sort((a, b) => {
    const aActive = !isTerminalState(a.state)
    const bActive = !isTerminalState(b.state)
    if (aActive !== bActive) return aActive ? -1 : 1
    return Date.parse(b.createdAt) - Date.parse(a.createdAt)
  })

  let offset = 0
  if (cursor) {
    const match = /^calls-offset-(\d+)$/.exec(cursor)
    if (!match) return null
    offset = Number.parseInt(match[1] ?? '0', 10)
    if (!Number.isFinite(offset) || offset < 0) return null
  }

  const page = owned.slice(offset, offset + defaultCallsPageSize)
  const items: CallListItem[] = page.map((call) =>
    CallListItemSchema.parse({
      id: call.id,
      kind: call.kind,
      branch: call.branch,
      state: call.state,
      ...(call.statusDetail !== undefined ? { statusDetail: call.statusDetail } : {}),
      ...(call.scheduledFor !== undefined ? { scheduledFor: call.scheduledFor } : {}),
      createdAt: call.createdAt,
      ...(call.startedAt !== undefined ? { startedAt: call.startedAt } : {}),
      ...(call.endedAt !== undefined ? { endedAt: call.endedAt } : {}),
      sharing: call.sharing,
    }),
  )

  const nextOffset = offset + page.length
  const nextCursor = nextOffset < owned.length ? `calls-offset-${nextOffset}` : null
  return { calls: items, nextCursor }
}

export function updateMockCallSharing(
  callId: string,
  sharing: CallSnapshot['sharing'],
): void {
  const call = calls.get(callId)
  if (!call) return
  call.sharing = sharing
}

/** Increments a call's revision to simulate updated findings invalidating an existing preview. */
export function bumpMockCallRevision(callId: string): number | null {
  const call = calls.get(callId)
  if (!call) return null
  call.revision += 1
  return call.revision
}

/**
 * Seeds a pre-built snapshot directly into the mock call store (useful for testing
 * specific call kinds, expired captions, or terminal states).
 */
export function seedMockCall(
  snapshot: CallSnapshot,
  ownerUserId: string = DEFAULT_MOCK_USER_ID,
  ownerSessionId?: string,
): void {
  const validated = CallSnapshotSchema.parse(snapshot)
  const record: MockCallRecord = {
    id: validated.id,
    ownerUserId,
    ownerSessionId,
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
    sharing: validated.sharing,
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
    // Server closes the stream after the final state.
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

  // If this step simulates a mid-stream drop, wait until at least one SSE subscriber is attached.
  if (step.dropStreamAfter && !call.dropTriggered && call.subscribers.size === 0) {
    call.timer = setTimeout(() => {
      call.timer = null
      scheduleNextStep(call)
    }, 80)
    return
  }

  const speed = getEffectiveMockCallSpeed()
  const delayMs = speed === 'fast' ? step.fastDelayMs : step.delayMs

  call.timer = setTimeout(() => {
    call.timer = null
    if (isTerminalState(call.state) || call.state === 'ending') return

    call.stepIndex += 1
    emitEvent(call, step.event)

    if (step.dropStreamAfter && !call.dropTriggered && call.subscribers.size > 0) {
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

export function getExistingStartCallResponse(
  idempotencyKey: string,
  ownerUserId: string = DEFAULT_MOCK_USER_ID,
): StartCallResponse | null {
  return startCallIdempotency.get(`${ownerUserId}:${idempotencyKey}`) ?? null
}

export function createMockCall(
  branch: BranchDetail,
  request: StartCallRequest,
  idempotencyKey: string,
  owner?: MockCallOwner,
): { response: StartCallResponse; created: boolean } {
  const ownerUserId = owner?.userId ?? DEFAULT_MOCK_USER_ID
  const scopedKey = `${ownerUserId}:${idempotencyKey}`
  const existing = startCallIdempotency.get(scopedKey)
  if (existing) {
    return { response: existing, created: false }
  }

  // Use a unique non-colliding ID so a browser reload never reuses an old call URL.
  const callId = generateClientId('call-sim')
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
    ownerUserId,
    ownerSessionId: owner?.sessionId,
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
    sharing: { status: 'private' },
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
  startCallIdempotency.set(scopedKey, response)

  scheduleNextStep(record)
  return { response, created: true }
}

export function createMockDemoCall(
  branch: BranchDetail,
  request: StartDemoCallRequest,
  idempotencyKey: string,
  owner: MockCallOwner,
): { response: StartCallResponse; created: boolean } {
  const scopedKey = `${owner.userId}:${owner.sessionId}:${idempotencyKey}`
  const existing = startCallIdempotency.get(scopedKey)
  if (existing) {
    return { response: existing, created: false }
  }

  const callId = generateClientId('call-demo')
  const createdAt = nowIsoUtc()
  const script = buildCallScript({
    scenario: forcedScenarioOverride ?? 'casa_lima',
    questionIds: request.questionIds,
    customQuestion: request.customQuestion,
    spokenLang: request.answerLang,
    readingLang: request.readingLang,
    nowIso: createdAt,
  })

  const record: MockCallRecord = {
    id: callId,
    ownerUserId: owner.userId,
    ownerSessionId: owner.sessionId,
    kind: 'demo',
    branch: {
      id: branch.id,
      name: branch.name,
      address: branch.address,
      timeZone: branch.timeZone,
    },
    spokenLang: request.answerLang,
    readingLang: request.readingLang,
    questionIds: [...request.questionIds],
    customQuestion: request.customQuestion,
    state: 'queued',
    statusDetail: 'Dialling',
    createdAt,
    sharing: { status: 'private' },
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
  }
  startCallIdempotency.set(scopedKey, response)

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

export async function addMockFollowUp(
  callId: string,
  clientMessageId: string,
  text: string,
  idempotencyKey: string,
  owner?: MockCallOwner,
): Promise<{
  status: number
  body: FollowUpResponse | { error: { code: string; message: string } }
}> {
  const call = calls.get(callId)
  if (!call || !isOwnedBy(call, owner)) {
    return { status: 404, body: { error: { code: 'not_found', message: 'Call not found.' } } }
  }

  // Always return the LIVE follow-up status on idempotency replay (never a stale cached 'accepted').
  const existingMessageId = call.followUpIdempotency.get(idempotencyKey)
  if (existingMessageId) {
    const live = call.followUps.find((f) => f.messageId === existingMessageId)
    if (live) {
      return { status: 201, body: { messageId: live.messageId, status: live.status } }
    }
  }

  const existingByClientId = call.followUps.find((f) => f.clientMessageId === clientMessageId)
  if (existingByClientId) {
    call.followUpIdempotency.set(idempotencyKey, existingByClientId.messageId)
    return {
      status: 201,
      body: { messageId: existingByClientId.messageId, status: existingByClientId.status },
    }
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

  const isFast = getEffectiveMockCallSpeed() === 'fast'
  const lowerText = text.toLowerCase()
  const messageId = generateClientId('msg-sim')

  const httpStatus: FollowUpStatus =
    followUpBehaviorOverride.httpStatus ??
    (lowerText.includes('force-http-fail') ? 'failed' : 'accepted')

  const emitBeforeReply: FollowUpStatus | undefined =
    followUpBehaviorOverride.emitEventBeforeReply ??
    (lowerText.includes('early-spoken')
      ? 'spoken'
      : lowerText.includes('early-failed')
        ? 'failed'
        : undefined)

  const shouldFailLater = lowerText.includes('force-fail')
  const simulateSpokenToAccepted =
    followUpBehaviorOverride.simulateSpokenToAccepted ??
    (call.script.scenario === 'casa_lima' || lowerText.includes('interrupt'))

  // Realistic server screening/translation delay: 2 to 5 seconds in normal mode, short in fast mode.
  const acceptDelayMs =
    followUpBehaviorOverride.acceptDelayMs ?? (isFast ? 100 : 2500)

  const followUp: FollowUp = {
    messageId,
    clientMessageId,
    text,
    status: httpStatus,
  }
  call.followUps.push(followUp)
  call.followUpIdempotency.set(idempotencyKey, messageId)
  call.followUpInFlightCount += 1

  // Optionally emit an SSE event about this follow-up BEFORE the HTTP reply returns.
  if (emitBeforeReply) {
    const earlyTimer = setTimeout(() => {
      call.pendingFollowUpTimers.delete(earlyTimer)
      if (!isTerminalState(call.state)) {
        emitEvent(call, { type: 'message', messageId, status: emitBeforeReply })
      }
    }, Math.max(15, Math.floor(acceptDelayMs / 2)))
    call.pendingFollowUpTimers.add(earlyTimer)
  }

  if (acceptDelayMs > 0) {
    await new Promise<void>((resolve) => {
      const delayTimer = setTimeout(() => {
        call.pendingFollowUpTimers.delete(delayTimer)
        resolve()
      }, acceptDelayMs)
      call.pendingFollowUpTimers.add(delayTimer)
    })
  }

  if (httpStatus === 'failed' || emitBeforeReply === 'failed') {
    call.followUpInFlightCount = Math.max(0, call.followUpInFlightCount - 1)
    return { status: 201, body: { messageId, status: httpStatus } }
  }

  const finishSpeakingAndAnswer = () => {
    if (isTerminalState(call.state)) {
      call.followUpInFlightCount = Math.max(0, call.followUpInFlightCount - 1)
      return
    }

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

    const tAnswer = setTimeout(() => {
      call.pendingFollowUpTimers.delete(tAnswer)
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

      // Real server embeds the typed question inside the custom finding text.
      emitEvent(call, {
        type: 'finding',
        finding: {
          id: `finding-custom-${messageId}`,
          questionId: 'custom',
          topic: 'custom',
          status: 'answered',
          value: 'partial',
          text: `You asked: "${text}" Staff said the fryer is shared for chips and starters, while grilled dishes are cooked on a separate grill.`,
          caveats: ['Confirm fryer use with the kitchen before ordering fried items.'],
          source: 'staff',
          observedAt: nowIsoUtc(),
          eligibleForSharing: false,
        },
      })

      call.followUpInFlightCount = Math.max(0, call.followUpInFlightCount - 1)
    }, isFast ? 120 : 2200)

    call.pendingFollowUpTimers.add(tAnswer)
  }

  const t1 = setTimeout(() => {
    call.pendingFollowUpTimers.delete(t1)
    if (isTerminalState(call.state)) {
      call.followUpInFlightCount = Math.max(0, call.followUpInFlightCount - 1)
      return
    }

    if (shouldFailLater) {
      emitEvent(call, { type: 'message', messageId, status: 'failed' })
      call.followUpInFlightCount = Math.max(0, call.followUpInFlightCount - 1)
      return
    }

    if (emitBeforeReply !== 'spoken') {
      emitEvent(call, { type: 'message', messageId, status: 'spoken' })
    }

    if (simulateSpokenToAccepted) {
      // Simulate staff interrupting the follow-up so status moves from spoken back to accepted, then spoken again.
      const tRequeue = setTimeout(() => {
        call.pendingFollowUpTimers.delete(tRequeue)
        if (isTerminalState(call.state)) {
          call.followUpInFlightCount = Math.max(0, call.followUpInFlightCount - 1)
          return
        }
        emitEvent(call, { type: 'message', messageId, status: 'accepted' })

        const tSpeakAgain = setTimeout(() => {
          call.pendingFollowUpTimers.delete(tSpeakAgain)
          if (isTerminalState(call.state)) {
            call.followUpInFlightCount = Math.max(0, call.followUpInFlightCount - 1)
            return
          }
          emitEvent(call, { type: 'message', messageId, status: 'spoken' })
          finishSpeakingAndAnswer()
        }, isFast ? 60 : 1200)

        call.pendingFollowUpTimers.add(tSpeakAgain)
      }, isFast ? 60 : 1000)

      call.pendingFollowUpTimers.add(tRequeue)
      return
    }

    finishSpeakingAndAnswer()
  }, isFast ? 100 : 1600)

  call.pendingFollowUpTimers.add(t1)

  return { status: 201, body: { messageId, status: httpStatus } }
}

export function requestEndMockCall(
  callId: string,
  idempotencyKey: string,
  owner?: MockCallOwner,
): { status: number; body: { state: CallState } | { error: { code: string; message: string } } } {
  const call = calls.get(callId)
  if (!call || !isOwnedBy(call, owner)) {
    return { status: 404, body: { error: { code: 'not_found', message: 'Call not found.' } } }
  }

  const cached = call.endIdempotency.get(idempotencyKey)
  if (cached) {
    return { status: 202, body: cached }
  }

  if (isTerminalState(call.state) || call.state === 'ending') {
    const res = { state: call.state }
    call.endIdempotency.set(idempotencyKey, res)
    return { status: 202, body: res }
  }

  const wasNeverAnswered = call.state === 'queued' || call.state === 'ringing'
  clearCallTimers(call)

  emitEvent(call, { type: 'state', state: 'ending', statusDetail: 'Ending call' })

  const isFast = getEffectiveMockCallSpeed() === 'fast'
  const endingTimer = setTimeout(() => {
    call.pendingFollowUpTimers.delete(endingTimer)
    if (isTerminalState(call.state)) return

    if (wasNeverAnswered) {
      emitEvent(call, {
        type: 'state',
        state: 'cancelled',
        statusDetail: 'Ended before restaurant answered',
      })
      return
    }

    // Real server always checks provisional answers during summarising after hang-up.
    emitEvent(call, { type: 'state', state: 'summarising' })

    const summariseTimer = setTimeout(() => {
      call.pendingFollowUpTimers.delete(summariseTimer)
      if (isTerminalState(call.state)) return

      // Replace any emitted provisional findings with their verified summarising versions.
      for (const verified of call.script.summarisingFindings ?? []) {
        if (call.findings.some((f) => f.id === verified.id)) {
          emitEvent(call, {
            type: 'finding',
            finding: {
              ...verified,
              observedAt: nowIsoUtc(),
            },
          })
        }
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
          ? 'You ended the call early. Checked answers gathered before ending have been saved below.'
          : 'You ended the call before any questions were answered.'

      emitEvent(call, {
        type: 'state',
        state: 'complete',
        statusDetail: 'Ended by user',
      })
    }, isFast ? 80 : 1000)

    call.pendingFollowUpTimers.add(summariseTimer)
  }, isFast ? 80 : 1000)

  call.pendingFollowUpTimers.add(endingTimer)

  const res = { state: 'ending' as CallState }
  call.endIdempotency.set(idempotencyKey, res)
  return { status: 202, body: res }
}

// Seed initial realistic calls (all terminal, so session.activeCallId stays null by default).
seedDefaultCalls()
