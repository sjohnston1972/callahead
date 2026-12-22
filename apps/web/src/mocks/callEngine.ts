import {
  BookingSchema,
  CallEventSchema,
  CallListItemSchema,
  CallSnapshotSchema,
  isTerminalState,
  type Booking,
  type BookingAnswerResponse,
  type BookingDetails,
  type BookingOffer,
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
  type FollowUpReason,
  type FollowUpResponse,
  type FollowUpStatus,
  type StartCallRequest,
  type StartCallResponse,
  type StartDemoCallRequest,
} from '@callahead/contract'
import { DEMO_BOOKING_FIXED_NAME } from '../features/booking/bookingForm'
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

export type MockBookingScenario =
  | 'auto'
  | 'all_met_booked'
  | 'not_all_met_booked'
  | 'declined'
  | 'time_ran_out'
  | 'change_offered'
  | 'offer_withdrawn'
  | 'full'
  | 'unconfirmed'
  | 'late_warning'

interface MockBookingRuntime {
  scenario: MockBookingScenario
  note?: string
  isDemo: boolean
  offerExpiresAtMs: number
  offerTimer: ReturnType<typeof setTimeout> | null
  emailTimer: ReturnType<typeof setTimeout> | null
  offerAnswers: Map<string, 'book' | 'decline'>
  changeCount: number
  bookingCaptionStartIndex: number | null
  pausedForBooking: boolean
}

export interface MockFollowUpBehavior {
  /** Override HTTP acceptance delay in ms (default: 2400ms normal, 120ms fast). */
  acceptDelayMs?: number
  /** If set, HTTP POST returns this status directly (e.g. 'failed'). */
  httpStatus?: FollowUpStatus
  /** Optional structured refusal reason returned alongside httpStatus: 'failed'. */
  httpReason?: FollowUpReason
  /** If set, emits an SSE message event BEFORE the HTTP response returns. */
  emitEventBeforeReply?: FollowUpStatus
  /** Optional structured refusal reason emitted with a failed SSE message event. */
  eventReason?: FollowUpReason
  /** Whether a spoken follow-up briefly returns to 'accepted' on interruption before speaking again. */
  simulateSpokenToAccepted?: boolean
}

const MOCK_MAX_FOLLOW_UPS = 10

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
  booking?: BookingDetails
  bookingRuntime?: MockBookingRuntime
}

const calls = new Map<string, MockCallRecord>()
const startCallIdempotency = new Map<string, StartCallResponse>()
let forcedSpeed: MockCallSpeed | null = null
let forcedScenarioOverride: MockCallScenario | null = null
let forcedBookingScenarioOverride: MockBookingScenario | null = null
let forcedBookingOfferTtlMs: number | null = null
let followUpBehaviorOverride: MockFollowUpBehavior = {}
let defaultCallsPageSize = 20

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

export function setMockBookingScenario(scenario: MockBookingScenario | null): void {
  forcedBookingScenarioOverride = scenario
}

export function setMockBookingOfferTtlMs(ms: number | null): void {
  forcedBookingOfferTtlMs = ms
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
  forcedBookingScenarioOverride = null
  forcedBookingOfferTtlMs = null
  followUpBehaviorOverride = {}
  defaultCallsPageSize = 20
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
  if (call.bookingRuntime?.offerTimer) {
    clearTimeout(call.bookingRuntime.offerTimer)
    call.bookingRuntime.offerTimer = null
  }
  if (call.bookingRuntime?.emailTimer) {
    clearTimeout(call.bookingRuntime.emailTimer)
    call.bookingRuntime.emailTimer = null
  }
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
    ...(call.booking !== undefined ? { booking: call.booking } : {}),
  }
  return CallSnapshotSchema.parse(snapshot)
}

export function listMockCalls(
  owner: MockCallOwner,
  cursor?: string | null,
): CallListResponse | null {
  const owned = Array.from(calls.values()).filter((call) => isOwnedBy(call, owner))
  // Match real worker GET /calls ordering: created_at DESC, id DESC.
  owned.sort((a, b) => {
    const byCreated = Date.parse(b.createdAt) - Date.parse(a.createdAt)
    if (byCreated !== 0) return byCreated
    return b.id.localeCompare(a.id)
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

export function deleteMockCall(
  callId: string,
  owner?: MockCallOwner,
): { deleted: boolean; conflict: boolean; branchId?: string; reportId?: string } {
  const call = calls.get(callId)
  if (!call || !isOwnedBy(call, owner)) {
    return { deleted: false, conflict: false }
  }
  if (!isTerminalState(call.state)) {
    return { deleted: false, conflict: true }
  }
  clearCallTimers(call)
  for (const sub of call.subscribers) {
    sub.close()
  }
  call.subscribers.clear()
  calls.delete(callId)
  for (const [key, value] of startCallIdempotency.entries()) {
    if (value.callId === callId) {
      startCallIdempotency.delete(key)
    }
  }
  return {
    deleted: true,
    conflict: false,
    branchId: call.branch.id,
    reportId: call.sharing.reportId,
  }
}

export function deleteMockCallsForUser(
  userId: string,
): Array<{ callId: string; branchId: string; reportId?: string }> {
  const deleted: Array<{ callId: string; branchId: string; reportId?: string }> = []
  const deletedIds = new Set<string>()
  for (const call of [...calls.values()]) {
    if (call.ownerUserId !== userId) continue
    clearCallTimers(call)
    for (const sub of call.subscribers) {
      sub.close()
    }
    call.subscribers.clear()
    calls.delete(call.id)
    deletedIds.add(call.id)
    deleted.push({
      callId: call.id,
      branchId: call.branch.id,
      reportId: call.sharing.reportId,
    })
  }
  for (const [key, value] of startCallIdempotency.entries()) {
    if (deletedIds.has(value.callId)) {
      startCallIdempotency.delete(key)
    }
  }
  return deleted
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
    ...(validated.booking !== undefined ? { booking: validated.booking } : {}),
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
        existing.reason = event.status === 'failed' ? event.reason : undefined
      }
    } else if (event.type === 'booking') {
      const prev = call.booking
      call.booking = {
        ...(prev?.name !== undefined ? { name: prev.name } : {}),
        ...(prev?.restaurantPhone !== undefined ? { restaurantPhone: prev.restaurantPhone } : {}),
        ...(prev?.emailStatus !== undefined ? { emailStatus: prev.emailStatus } : {}),
        ...event.booking,
      }
      if (event.booking.status === 'not_booked') {
        delete call.booking.name
        delete call.booking.emailStatus
      }
    }
  }

  for (const subscriber of [...call.subscribers]) {
    subscriber.send(event)
  }

  if (event.type === 'state' && isTerminalState(event.state)) {
    clearCallTimers(call)
    // Any accepted follow-ups that were never spoken fail with call_over (#48).
    for (const fu of call.followUps) {
      if (fu.status === 'accepted') {
        fu.status = 'failed'
        fu.reason = 'call_over'
      }
    }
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

function detectBookingScenario(note?: string): MockBookingScenario {
  if (forcedBookingScenarioOverride) return forcedBookingScenarioOverride
  const g = globalThis as { __CALLAHEAD_MOCK_BOOKING_SCENARIO__?: MockBookingScenario }
  if (g.__CALLAHEAD_MOCK_BOOKING_SCENARIO__) return g.__CALLAHEAD_MOCK_BOOKING_SCENARIO__
  const lower = (note ?? '').toLowerCase()
  if (lower.includes('[change]')) return 'change_offered'
  if (lower.includes('[full]')) return 'full'
  if (lower.includes('[unconfirmed]')) return 'unconfirmed'
  if (lower.includes('[late]')) return 'late_warning'
  if (lower.includes('[timeout]')) return 'time_ran_out'
  if (lower.includes('[all-met]')) return 'all_met_booked'
  if (lower.includes('[not-all-met]')) return 'not_all_met_booked'
  if (lower.includes('[withdrawn]')) return 'offer_withdrawn'
  return 'auto'
}

function addMinutesToHhMm(time: string, minutesToAdd: number): string {
  const match = /^(\d{2}):(\d{2})$/.exec(time)
  if (!match) return time
  const total = (Number(match[1]) * 60 + Number(match[2]) + minutesToAdd) % (24 * 60)
  const h = String(Math.floor(total / 60)).padStart(2, '0')
  const m = String(total % 60).padStart(2, '0')
  return `${h}:${m}`
}

function buildConcernsFromFindings(findings: readonly Finding[]): BookingOffer['concerns'] {
  const concerns: BookingOffer['concerns'] = []
  for (const finding of findings) {
    if (finding.status !== 'answered' || finding.value !== 'yes' || finding.caveats.length > 0) {
      const detail =
        finding.caveats.length > 0
          ? `${finding.text} (${finding.caveats.join(' ')})`
          : finding.text
      concerns.push({ questionId: finding.questionId, text: detail })
    }
  }
  return concerns
}

function toWireBooking(booking: BookingDetails): Booking {
  return BookingSchema.parse({
    status: booking.status,
    ...(booking.reason !== undefined ? { reason: booking.reason } : {}),
    date: booking.date,
    time: booking.time,
    partySize: booking.partySize,
    ...(booking.condition !== undefined ? { condition: booking.condition } : {}),
    ...(booking.offer !== undefined ? { offer: booking.offer } : {}),
    ...(booking.noteConfirmed !== undefined ? { noteConfirmed: booking.noteConfirmed } : {}),
    ...(booking.lateWarning !== undefined ? { lateWarning: booking.lateWarning } : {}),
  })
}

function emitBookingOffer(
  call: MockCallRecord,
  options: {
    kind: 'all_met' | 'not_all_met'
    change: boolean
    previous?: BookingOffer['previous']
    concerns: BookingOffer['concerns']
    date: string
    time: string
    partySize: number
    condition?: string
  },
): string | null {
  const runtime = call.bookingRuntime
  if (!runtime || !call.booking) return null

  const ttlMs =
    forcedBookingOfferTtlMs ??
    (runtime.scenario === 'time_ran_out'
      ? getEffectiveMockCallSpeed() === 'fast'
        ? 250
        : 4000
      : 30_000)
  const offerId = generateClientId('offer')
  const expiresAtMs = Date.now() + ttlMs
  const expiresAt = new Date(expiresAtMs).toISOString().replace(/\.\d{3}Z$/, 'Z')

  runtime.offerExpiresAtMs = expiresAtMs
  runtime.pausedForBooking = true

  const bookingPayload: Booking = BookingSchema.parse({
    status: 'offered',
    date: options.date,
    time: options.time,
    partySize: options.partySize,
    ...(options.condition !== undefined ? { condition: options.condition } : {}),
    offer: {
      id: offerId,
      kind: options.kind,
      expiresAt,
      change: options.change,
      ...(options.previous !== undefined ? { previous: options.previous } : {}),
      concerns: options.concerns,
    },
  })

  emitEvent(call, { type: 'booking', booking: bookingPayload })

  if (runtime.offerTimer) {
    clearTimeout(runtime.offerTimer)
  }
  runtime.offerTimer = setTimeout(() => {
    runtime.offerTimer = null
    if (isTerminalState(call.state) || !call.booking) return
    if (call.booking.status !== 'offered' || call.booking.offer?.id !== offerId) return

    runtime.pausedForBooking = false
    emitEvent(call, {
      type: 'booking',
      booking: BookingSchema.parse({
        status: 'not_booked',
        reason: 'no_answer',
        date: call.booking.date,
        time: call.booking.time,
        partySize: call.booking.partySize,
        ...(call.booking.condition !== undefined ? { condition: call.booking.condition } : {}),
      }),
    })
    scheduleNextStep(call)
  }, ttlMs)

  return offerId
}

function runBookingConversation(call: MockCallRecord): void {
  const runtime = call.bookingRuntime
  if (!runtime || !call.booking) return

  const isFast = getEffectiveMockCallSpeed() === 'fast'
  const stepDelay = isFast ? 60 : 900
  const sameLang = call.spokenLang === call.readingLang

  const tAsk = setTimeout(() => {
    call.pendingFollowUpTimers.delete(tAsk)
    if (isTerminalState(call.state) || !call.booking) return

    // Captions during booking NEVER include the real name or phone number; always [your name].
    emitEvent(call, {
      type: 'caption',
      utteranceId: `utt-book-ask-${runtime.changeCount}-${call.lastSeq}`,
      final: true,
      speaker: 'assistant',
      original: sameLang
        ? `Could we book a table for ${call.booking.partySize} on ${call.booking.date} at ${call.booking.time} under [your name]?`
        : `Podemos reservar uma mesa para ${call.booking.partySize} no dia ${call.booking.date} às ${call.booking.time} em nome de [your name]?`,
      originalLang: call.spokenLang,
      ...(sameLang
        ? {}
        : {
            translated: `Could we book a table for ${call.booking.partySize} on ${call.booking.date} at ${call.booking.time} under [your name]?`,
          }),
      translationStatus: sameLang ? 'not_needed' : 'ok',
    })

    const tReply = setTimeout(() => {
      call.pendingFollowUpTimers.delete(tReply)
      if (isTerminalState(call.state) || !call.booking) return

      if (runtime.scenario === 'change_offered' && runtime.changeCount === 0) {
        runtime.changeCount = 1
        const previous: BookingOffer['previous'] = {
          date: call.booking.date,
          time: call.booking.time,
          partySize: call.booking.partySize,
          ...(call.booking.condition !== undefined ? { condition: call.booking.condition } : {}),
        }
        const newTime = addMinutesToHhMm(call.booking.time, 30)
        const condition = 'Only high tables'
        emitEvent(call, {
          type: 'caption',
          utteranceId: `utt-book-change-${call.lastSeq}`,
          final: true,
          speaker: 'staff',
          original: sameLang
            ? `We only have high tables free at ${newTime}. Is that alright?`
            : `Só temos mesas altas disponíveis às ${newTime}. Pode ser?`,
          originalLang: call.spokenLang,
          ...(sameLang
            ? {}
            : { translated: `We only have high tables free at ${newTime}. Is that alright?` }),
          translationStatus: sameLang ? 'not_needed' : 'ok',
        })
        emitBookingOffer(call, {
          kind: 'all_met',
          change: true,
          previous,
          concerns: [],
          date: call.booking.date,
          time: newTime,
          partySize: call.booking.partySize,
          condition,
        })
        return
      }

      if (runtime.scenario === 'full') {
        emitEvent(call, {
          type: 'caption',
          utteranceId: `utt-book-full-${call.lastSeq}`,
          final: true,
          speaker: 'staff',
          original: sameLang
            ? 'Sorry, we are completely full at that time.'
            : 'Desculpe, estamos completamente cheios a essa hora.',
          originalLang: call.spokenLang,
          ...(sameLang ? {} : { translated: 'Sorry, we are completely full at that time.' }),
          translationStatus: sameLang ? 'not_needed' : 'ok',
        })
      } else {
        emitEvent(call, {
          type: 'caption',
          utteranceId: `utt-book-confirm-${call.lastSeq}`,
          final: true,
          speaker: 'staff',
          original: sameLang
            ? `Yes, that is noted for ${call.booking.partySize} at ${call.booking.time}.`
            : `Sim, fica anotado para ${call.booking.partySize} às ${call.booking.time}.`,
          originalLang: call.spokenLang,
          ...(sameLang
            ? {}
            : {
                translated: `Yes, that is noted for ${call.booking.partySize} at ${call.booking.time}.`,
              }),
          translationStatus: sameLang ? 'not_needed' : 'ok',
        })
      }

      emitEvent(call, { type: 'state', state: 'summarising' })
      emitEvent(call, {
        type: 'booking',
        booking: BookingSchema.parse({
          status: 'checking',
          date: call.booking.date,
          time: call.booking.time,
          partySize: call.booking.partySize,
          ...(call.booking.condition !== undefined ? { condition: call.booking.condition } : {}),
        }),
      })

      const tFinish = setTimeout(() => {
        call.pendingFollowUpTimers.delete(tFinish)
        if (isTerminalState(call.state) || !call.booking) return

        // Delete booking-part captions after the check (matching Task 5).
        if (runtime.bookingCaptionStartIndex !== null) {
          call.captions = call.captions.slice(0, runtime.bookingCaptionStartIndex)
        }

        if (runtime.scenario === 'full') {
          emitEvent(call, {
            type: 'booking',
            booking: BookingSchema.parse({
              status: 'not_booked',
              reason: 'full',
              date: call.booking.date,
              time: call.booking.time,
              partySize: call.booking.partySize,
              ...(call.booking.condition !== undefined ? { condition: call.booking.condition } : {}),
            }),
          })
        } else if (runtime.scenario === 'unconfirmed') {
          emitEvent(call, {
            type: 'booking',
            booking: BookingSchema.parse({
              status: 'unconfirmed',
              date: call.booking.date,
              time: call.booking.time,
              partySize: call.booking.partySize,
              ...(call.booking.condition !== undefined ? { condition: call.booking.condition } : {}),
            }),
          })
        } else if (runtime.scenario === 'late_warning') {
          const firstFinding = call.findings[0]
          if (firstFinding) {
            emitEvent(call, {
              type: 'finding',
              finding: {
                ...firstFinding,
                status: 'unsure',
                value: 'unknown',
                text: 'After checking the call, staff were not sure about this detail.',
                caveats: ['Confirm with staff before ordering.'],
                observedAt: nowIsoUtc(),
              },
            })
          }
          call.booking.emailStatus = runtime.isDemo ? 'no_address' : 'sent'
          emitEvent(call, {
            type: 'booking',
            booking: BookingSchema.parse({
              status: 'confirmed',
              date: call.booking.date,
              time: call.booking.time,
              partySize: call.booking.partySize,
              ...(call.booking.condition !== undefined ? { condition: call.booking.condition } : {}),
              ...(runtime.note ? { noteConfirmed: false } : {}),
              lateWarning: true,
            }),
          })
        } else {
          call.booking.emailStatus = runtime.isDemo ? 'no_address' : 'sending'
          emitEvent(call, {
            type: 'booking',
            booking: BookingSchema.parse({
              status: 'confirmed',
              date: call.booking.date,
              time: call.booking.time,
              partySize: call.booking.partySize,
              ...(call.booking.condition !== undefined ? { condition: call.booking.condition } : {}),
              ...(runtime.note ? { noteConfirmed: true } : {}),
            }),
          })
          if (!runtime.isDemo) {
            runtime.emailTimer = setTimeout(() => {
              runtime.emailTimer = null
              if (call.booking && call.booking.emailStatus === 'sending') {
                call.booking.emailStatus = 'sent'
              }
            }, isFast ? 120 : 2500)
          }
        }

        for (const verified of call.script.summarisingFindings ?? []) {
          if (
            runtime.scenario !== 'late_warning' &&
            call.findings.some((f) => f.id === verified.id)
          ) {
            emitEvent(call, {
              type: 'finding',
              finding: { ...verified, observedAt: nowIsoUtc() },
            })
          }
        }

        runtime.pausedForBooking = false
        emitEvent(call, { type: 'state', state: 'complete' })
      }, stepDelay)

      call.pendingFollowUpTimers.add(tFinish)
    }, stepDelay)

    call.pendingFollowUpTimers.add(tReply)
  }, stepDelay)

  call.pendingFollowUpTimers.add(tAsk)
}

export function answerMockBookingOffer(
  callId: string,
  offerId: string,
  decision: 'book' | 'decline',
  owner?: MockCallOwner,
): {
  status: number
  body: BookingAnswerResponse | { error: { code: string; message: string } }
} {
  const call = calls.get(callId)
  if (!call || !isOwnedBy(call, owner)) {
    return { status: 404, body: { error: { code: 'not_found', message: 'Call not found.' } } }
  }

  const runtime = call.bookingRuntime
  if (!call.booking || !runtime) {
    return {
      status: 409,
      body: { error: { code: 'conflict', message: 'This offer has ended.' } },
    }
  }

  // Review focus #1: same answer again is 200 idempotently, different answer is 409.
  const previousDecision = runtime.offerAnswers.get(offerId)
  if (previousDecision !== undefined) {
    if (previousDecision === decision) {
      return { status: 200, body: { booking: toWireBooking(call.booking) } }
    }
    return {
      status: 409,
      body: { error: { code: 'conflict', message: 'This offer has ended.' } },
    }
  }

  if (
    call.booking.status !== 'offered' ||
    call.booking.offer?.id !== offerId ||
    Date.now() >= runtime.offerExpiresAtMs
  ) {
    return {
      status: 409,
      body: { error: { code: 'conflict', message: 'This offer has ended.' } },
    }
  }

  runtime.offerAnswers.set(offerId, decision)
  if (runtime.offerTimer) {
    clearTimeout(runtime.offerTimer)
    runtime.offerTimer = null
  }

  if (decision === 'decline') {
    const declinedBooking = BookingSchema.parse({
      status: 'not_booked',
      reason: 'declined',
      date: call.booking.date,
      time: call.booking.time,
      partySize: call.booking.partySize,
      ...(call.booking.condition !== undefined ? { condition: call.booking.condition } : {}),
    })
    emitEvent(call, { type: 'booking', booking: declinedBooking })
    runtime.pausedForBooking = false
    scheduleNextStep(call)
    return { status: 200, body: { booking: declinedBooking } }
  }

  if (runtime.bookingCaptionStartIndex === null) {
    runtime.bookingCaptionStartIndex = call.captions.length
  }
  const bookingInProgress = BookingSchema.parse({
    status: 'booking',
    date: call.booking.date,
    time: call.booking.time,
    partySize: call.booking.partySize,
    ...(call.booking.condition !== undefined ? { condition: call.booking.condition } : {}),
  })
  emitEvent(call, { type: 'booking', booking: bookingInProgress })
  runBookingConversation(call)
  return { status: 200, body: { booking: bookingInProgress } }
}

function scheduleNextStep(call: MockCallRecord): void {
  if (isTerminalState(call.state) || call.state === 'ending') return
  if (call.bookingRuntime?.pausedForBooking) return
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

  // Right before summarising on a call with a pending table booking request, emit the 30s booking offer!
  if (
    call.booking &&
    call.bookingRuntime &&
    call.booking.status === 'requested' &&
    step.event.type === 'state' &&
    step.event.state === 'summarising'
  ) {
    const runtime = call.bookingRuntime
    const computedConcerns = buildConcernsFromFindings(call.findings)
    const forceAllMet =
      runtime.scenario === 'all_met_booked' ||
      runtime.scenario === 'change_offered' ||
      runtime.scenario === 'offer_withdrawn' ||
      runtime.scenario === 'full' ||
      runtime.scenario === 'unconfirmed' ||
      runtime.scenario === 'late_warning'
    const forceNotAllMet = runtime.scenario === 'not_all_met_booked'

    const concerns: BookingOffer['concerns'] = forceAllMet
      ? []
      : forceNotAllMet && computedConcerns.length === 0
        ? [
            {
              questionId: call.questionIds[0] ?? 'peanuts',
              text: 'Staff were unsure about shared preparation equipment.',
            },
          ]
        : computedConcerns

    const kind: 'all_met' | 'not_all_met' = concerns.length === 0 ? 'all_met' : 'not_all_met'
    const firstOfferId = emitBookingOffer(call, {
      kind,
      change: false,
      concerns,
      date: call.booking.date,
      time: call.booking.time,
      partySize: call.booking.partySize,
    })

    // Simulated withdrawn-offer scenario: take away offer 1 before its time, then emit a new offer 2.
    if (runtime.scenario === 'offer_withdrawn' && firstOfferId) {
      const isFast = getEffectiveMockCallSpeed() === 'fast'
      const sameLang = call.spokenLang === call.readingLang
      const withdrawTimer = setTimeout(() => {
        call.pendingFollowUpTimers.delete(withdrawTimer)
        if (isTerminalState(call.state) || !call.booking) return
        if (call.booking.status !== 'offered' || call.booking.offer?.id !== firstOfferId) return

        if (runtime.offerTimer) {
          clearTimeout(runtime.offerTimer)
          runtime.offerTimer = null
        }

        emitEvent(call, {
          type: 'caption',
          utteranceId: `utt-withdraw-${call.lastSeq}`,
          final: true,
          speaker: 'staff',
          original: sameLang
            ? 'Actually, wait a moment. Our fryer is shared with peanut items.'
            : 'Espere um momento, afinal a fritadeira é partilhada.',
          originalLang: call.spokenLang,
          ...(sameLang
            ? {}
            : { translated: 'Actually, wait a moment. Our fryer is shared with peanut items.' }),
          translationStatus: sameLang ? 'not_needed' : 'ok',
        })

        // Take away offer 1 (status returns to 'requested' without an offer).
        emitEvent(call, {
          type: 'booking',
          booking: BookingSchema.parse({
            status: 'requested',
            date: call.booking.date,
            time: call.booking.time,
            partySize: call.booking.partySize,
            ...(call.booking.condition !== undefined ? { condition: call.booking.condition } : {}),
          }),
        })

        const reofferTimer = setTimeout(() => {
          call.pendingFollowUpTimers.delete(reofferTimer)
          if (isTerminalState(call.state) || !call.booking) return
          if (call.booking.status !== 'requested') return

          emitBookingOffer(call, {
            kind: 'not_all_met',
            change: false,
            concerns: [
              {
                questionId: call.questionIds[0] ?? 'peanuts',
                text: 'Staff clarified the fryer is shared with peanut items.',
              },
            ],
            date: call.booking.date,
            time: call.booking.time,
            partySize: call.booking.partySize,
          })
        }, isFast ? 120 : 1800)

        call.pendingFollowUpTimers.add(reofferTimer)
      }, isFast ? 120 : 2500)

      call.pendingFollowUpTimers.add(withdrawTimer)
    }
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
    ...(request.booking
      ? {
          booking: {
            status: 'requested' as const,
            date: request.booking.date,
            time: request.booking.time,
            partySize: request.booking.partySize,
            name: `${request.booking.firstName} ${request.booking.lastName}`,
            restaurantPhone: '+351218874321',
          },
          bookingRuntime: {
            scenario: detectBookingScenario(request.booking.note),
            note: request.booking.note,
            isDemo: false,
            offerExpiresAtMs: 0,
            offerTimer: null,
            emailTimer: null,
            offerAnswers: new Map(),
            changeCount: 0,
            bookingCaptionStartIndex: null,
            pausedForBooking: false,
          },
        }
      : {}),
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
  const globalScenario = (
    globalThis as { __CALLAHEAD_MOCK_SCENARIO__?: MockCallScenario }
  ).__CALLAHEAD_MOCK_SCENARIO__
  const script = buildCallScript({
    scenario: forcedScenarioOverride ?? globalScenario ?? 'casa_lima',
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
    ...(request.booking
      ? {
          booking: {
            status: 'requested' as const,
            date: request.booking.date,
            time: request.booking.time,
            partySize: request.booking.partySize,
            name: DEMO_BOOKING_FIXED_NAME,
            restaurantPhone: '+351218874321',
          },
          bookingRuntime: {
            scenario: detectBookingScenario(request.booking.note),
            note: request.booking.note,
            isDemo: true,
            offerExpiresAtMs: 0,
            offerTimer: null,
            emailTimer: null,
            offerAnswers: new Map(),
            changeCount: 0,
            bookingCaptionStartIndex: null,
            pausedForBooking: false,
          },
        }
      : {}),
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
      return {
        status: 202,
        body: {
          messageId: live.messageId,
          status: live.status,
          ...(live.reason !== undefined ? { reason: live.reason } : {}),
        },
      }
    }
  }

  const existingByClientId = call.followUps.find((f) => f.clientMessageId === clientMessageId)
  if (existingByClientId) {
    call.followUpIdempotency.set(idempotencyKey, existingByClientId.messageId)
    return {
      status: 202,
      body: {
        messageId: existingByClientId.messageId,
        status: existingByClientId.status,
        ...(existingByClientId.reason !== undefined ? { reason: existingByClientId.reason } : {}),
      },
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

  if (call.followUps.length >= MOCK_MAX_FOLLOW_UPS) {
    return {
      status: 429,
      body: {
        error: {
          code: 'question_limit',
          message: 'You cannot ask more questions in this call.',
        },
      },
    }
  }

  const isFast = getEffectiveMockCallSpeed() === 'fast'
  const lowerText = text.toLowerCase()
  const messageId = generateClientId('msg-sim')

  let httpStatus: FollowUpStatus = followUpBehaviorOverride.httpStatus ?? 'accepted'
  let httpReason: FollowUpReason | undefined = followUpBehaviorOverride.httpReason
  if (!followUpBehaviorOverride.httpStatus) {
    if (
      lowerText.includes('force-personal') ||
      /@|https?:|www\.|:\/\/|(?:\d[\s().+\-/]*){7}/i.test(text)
    ) {
      httpStatus = 'failed'
      httpReason = 'personal'
    } else if (lowerText.includes('force-unsuitable')) {
      httpStatus = 'failed'
      httpReason = 'unsuitable'
    } else if (lowerText.includes('force-not-checked') || lowerText.includes('force-http-fail')) {
      httpStatus = 'failed'
      httpReason = 'not_checked'
    } else if (lowerText.includes('force-call-over')) {
      httpStatus = 'failed'
      httpReason = 'call_over'
    }
  }

  const emitBeforeReply: FollowUpStatus | undefined =
    followUpBehaviorOverride.emitEventBeforeReply ??
    (lowerText.includes('early-spoken')
      ? 'spoken'
      : lowerText.includes('early-failed')
        ? 'failed'
        : undefined)
  const eventReason: FollowUpReason | undefined =
    followUpBehaviorOverride.eventReason ?? (emitBeforeReply === 'failed' ? 'not_checked' : undefined)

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
    ...(httpStatus === 'failed' && httpReason !== undefined ? { reason: httpReason } : {}),
  }
  call.followUps.push(followUp)
  call.followUpIdempotency.set(idempotencyKey, messageId)
  call.followUpInFlightCount += 1

  // Optionally emit an SSE event about this follow-up BEFORE the HTTP reply returns.
  if (emitBeforeReply) {
    const earlyTimer = setTimeout(() => {
      call.pendingFollowUpTimers.delete(earlyTimer)
      if (!isTerminalState(call.state)) {
        emitEvent(call, {
          type: 'message',
          messageId,
          status: emitBeforeReply,
          ...(emitBeforeReply === 'failed' && eventReason !== undefined
            ? { reason: eventReason }
            : {}),
        })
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
    return {
      status: 202,
      body: {
        messageId,
        status: httpStatus,
        ...(httpStatus === 'failed' && httpReason !== undefined ? { reason: httpReason } : {}),
      },
    }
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
      emitEvent(call, {
        type: 'message',
        messageId,
        status: 'failed',
        reason: followUpBehaviorOverride.eventReason ?? 'not_checked',
      })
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

  return { status: 202, body: { messageId, status: httpStatus } }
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

      if (
        call.booking &&
        call.booking.status !== 'confirmed' &&
        call.booking.status !== 'unconfirmed' &&
        call.booking.status !== 'not_booked'
      ) {
        emitEvent(call, {
          type: 'booking',
          booking: BookingSchema.parse({
            status: 'not_booked',
            reason: call.booking.status === 'booking' ? 'call_ended' : 'not_offered',
            date: call.booking.date,
            time: call.booking.time,
            partySize: call.booking.partySize,
            ...(call.booking.condition !== undefined ? { condition: call.booking.condition } : {}),
          }),
        })
      }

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
