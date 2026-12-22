import {
  isTerminalState,
  type Booking,
  type BookingDetails,
  type BookingOffer,
  type CallEvent,
  type CallKind,
  type CallSnapshot,
  type CallState,
  type Caption,
  type Finding,
  type FollowUpReason,
  type FollowUpStatus,
  type Language,
} from '@callahead/contract'

const MAX_OFFER_DURATION_MS = 30_000

export interface OfferClockAnchor {
  offerId: string
  /** Local clock deadline derived from server-measured remaining duration (never > 30 s). */
  deadlineMs: number
}

export type LiveFollowUpStatus = 'sending' | 'uncertain' | 'not_sent' | FollowUpStatus

export interface LiveFollowUpItem {
  clientMessageId: string
  messageId?: string
  text: string | null
  status: LiveFollowUpStatus
  /** Sequence number of the last SSE message event applied to this item, if any. */
  lastEventSeq?: number
  /** Server refusal reason when a follow-up was definitely rejected before acceptance (not_sent). */
  reason?: string
  /** Structured server reason when a follow-up reached status 'failed'. */
  failureReason?: FollowUpReason
}

export interface PendingMessageEvent {
  status: FollowUpStatus
  reason?: FollowUpReason
  seq: number
}

export interface LiveCallState {
  callId: string
  kind: CallKind
  branch: CallSnapshot['branch']
  spokenLang: Language
  readingLang: Language
  state: CallState
  statusDetail?: string
  scheduledFor?: string
  createdAt: string
  startedAt?: string
  endedAt?: string
  lastSeq: number
  revision: number
  /** True ONLY once an authoritative snapshot with a terminal state has been loaded. */
  terminalSnapshotLoaded: boolean
  captions: Caption[]
  findings: Finding[]
  followUps: LiveFollowUpItem[]
  /** Buffers SSE message events whose messageId arrived before the HTTP follow-up reply. */
  pendingMessageEvents: Record<string, PendingMessageEvent>
  /** Live table booking state, if requested for this call. */
  booking?: BookingDetails
  /** Server-measured countdown anchor for the currently open booking offer. */
  offerClock?: OfferClockAnchor
}

export type LiveCallAction =
  | {
      type: 'hydrate_snapshot'
      snapshot: CallSnapshot
      serverTimeMs?: number | null
      receivedAtMs?: number
    }
  | { type: 'apply_event'; event: CallEvent; receivedAtMs?: number }
  | { type: 'booking_answer_applied'; offerId: string; booking: Booking }
  | { type: 'follow_up_sending'; clientMessageId: string; text: string }
  | {
      type: 'follow_up_response'
      clientMessageId: string
      messageId: string
      status: FollowUpStatus
      reason?: FollowUpReason
    }
  | { type: 'follow_up_send_uncertain'; clientMessageId: string }
  | { type: 'follow_up_not_sent'; clientMessageId: string; reason?: string }
  | { type: 'ending_requested' }

function upsertCaption(captions: readonly Caption[], next: Caption): Caption[] {
  const index = captions.findIndex((item) => item.utteranceId === next.utteranceId)
  if (index >= 0) {
    const copy = [...captions]
    copy[index] = next
    return copy
  }
  return [...captions, next]
}

function upsertFinding(findings: readonly Finding[], next: Finding): Finding[] {
  const index = findings.findIndex((item) => item.id === next.id)
  if (index >= 0) {
    const copy = [...findings]
    copy[index] = next
    return copy
  }
  return [...findings, next]
}

/**
 * Replaces persisted captions from a newer/equal snapshot while preserving any
 * active local interim caption (final === false) that hasn't been finalised yet.
 */
function reconcileCaptionsFromSnapshot(
  existing: readonly Caption[],
  incoming: readonly Caption[],
): Caption[] {
  const result = [...incoming]
  const incomingIds = new Set(incoming.map((c) => c.utteranceId))
  for (const caption of existing) {
    if (!caption.final && !incomingIds.has(caption.utteranceId)) {
      result.push(caption)
    }
  }
  return result
}

function omitPendingKey(
  record: Record<string, PendingMessageEvent>,
  keyToRemove: string,
): Record<string, PendingMessageEvent> {
  const next: Record<string, PendingMessageEvent> = {}
  for (const [k, v] of Object.entries(record)) {
    if (k !== keyToRemove) {
      next[k] = v
    }
  }
  return next
}

function mergeFollowUpsFromSnapshot(
  existing: readonly LiveFollowUpItem[],
  incoming: CallSnapshot['followUps'],
  snapshotLastSeq: number,
  pendingMessageEvents: Record<string, PendingMessageEvent>,
): { followUps: LiveFollowUpItem[]; pendingMessageEvents: Record<string, PendingMessageEvent> } {
  let nextPending = { ...pendingMessageEvents }
  const result: LiveFollowUpItem[] = []
  const matchedClientIds = new Set<string>()
  const matchedMessageIds = new Set<string>()

  for (const serverItem of incoming) {
    matchedClientIds.add(serverItem.clientMessageId)
    matchedMessageIds.add(serverItem.messageId)

    const local = existing.find(
      (f) => f.clientMessageId === serverItem.clientMessageId || f.messageId === serverItem.messageId,
    )

    let resolvedStatus: FollowUpStatus = serverItem.status
    let resolvedFailureReason: FollowUpReason | undefined =
      serverItem.status === 'failed' ? serverItem.reason : undefined
    let lastEventSeq = local?.lastEventSeq

    // If a newer SSE message event was already buffered for this messageId, apply it.
    const buffered = nextPending[serverItem.messageId]
    if (buffered) {
      if (buffered.seq > snapshotLastSeq) {
        resolvedStatus = buffered.status
        resolvedFailureReason =
          buffered.status === 'failed' ? (buffered.reason ?? serverItem.reason) : undefined
        lastEventSeq = buffered.seq
      }
      nextPending = omitPendingKey(nextPending, serverItem.messageId)
    } else if (
      local?.lastEventSeq !== undefined &&
      local.lastEventSeq > snapshotLastSeq &&
      (local.status === 'accepted' || local.status === 'spoken' || local.status === 'failed')
    ) {
      resolvedStatus = local.status
      resolvedFailureReason =
        local.status === 'failed' ? (local.failureReason ?? serverItem.reason) : undefined
    }

    result.push({
      clientMessageId: serverItem.clientMessageId,
      messageId: serverItem.messageId,
      text: serverItem.text,
      status: resolvedStatus,
      ...(resolvedFailureReason !== undefined ? { failureReason: resolvedFailureReason } : {}),
      ...(lastEventSeq !== undefined ? { lastEventSeq } : {}),
    })
  }

  // Keep any local-only in-flight / uncertain / not_sent items not yet present on the server.
  for (const local of existing) {
    if (matchedClientIds.has(local.clientMessageId)) continue
    if (local.messageId && matchedMessageIds.has(local.messageId)) continue
    if (
      local.status === 'sending' ||
      local.status === 'uncertain' ||
      local.status === 'not_sent'
    ) {
      result.push(local)
    }
  }

  return { followUps: result, pendingMessageEvents: nextPending }
}

export function resolveFollowUpResponseStatus(
  existing: LiveFollowUpItem | undefined,
  buffered: PendingMessageEvent | undefined,
  httpStatus: FollowUpStatus,
): FollowUpStatus {
  if (buffered) {
    return buffered.status
  }
  // A late HTTP 'accepted' must NEVER replace a server-confirmed 'failed' or 'spoken' status
  // (whether it arrived via SSE event or via snapshot reconciliation).
  if (
    httpStatus === 'accepted' &&
    existing &&
    (existing.status === 'failed' || existing.status === 'spoken')
  ) {
    return existing.status
  }
  if (
    existing &&
    existing.lastEventSeq !== undefined &&
    (existing.status === 'accepted' ||
      existing.status === 'spoken' ||
      existing.status === 'failed')
  ) {
    return existing.status
  }
  return httpStatus
}

function computeOfferClock(
  offer: BookingOffer,
  serverNowMs: number,
  receivedAtMs: number,
): OfferClockAnchor {
  const expiresMs = Date.parse(offer.expiresAt)
  const remainingMs = Number.isNaN(expiresMs)
    ? 0
    : Math.min(MAX_OFFER_DURATION_MS, Math.max(0, expiresMs - serverNowMs))
  return {
    offerId: offer.id,
    deadlineMs: receivedAtMs + remainingMs,
  }
}

function mergeBookingUpdate(
  previous: BookingDetails | undefined,
  incoming: Booking | BookingDetails,
): BookingDetails {
  // Preserve owner-only API fields (name, restaurantPhone, emailStatus) when an SSE Booking arrives.
  return {
    ...(previous?.name !== undefined ? { name: previous.name } : {}),
    ...(previous?.restaurantPhone !== undefined
      ? { restaurantPhone: previous.restaurantPhone }
      : {}),
    ...(previous?.emailStatus !== undefined ? { emailStatus: previous.emailStatus } : {}),
    ...incoming,
  }
}

export function createLiveCallStateFromSnapshot(
  snapshot: CallSnapshot,
  serverTimeMs?: number | null,
  receivedAtMs: number = Date.now(),
): LiveCallState {
  const offer = snapshot.booking?.status === 'offered' ? snapshot.booking.offer : undefined
  const offerClock = offer
    ? computeOfferClock(
        offer,
        serverTimeMs !== null && serverTimeMs !== undefined ? serverTimeMs : receivedAtMs,
        receivedAtMs,
      )
    : undefined

  return {
    callId: snapshot.id,
    kind: snapshot.kind,
    branch: snapshot.branch,
    spokenLang: snapshot.spokenLang,
    readingLang: snapshot.readingLang,
    state: snapshot.state,
    statusDetail: snapshot.statusDetail,
    scheduledFor: snapshot.scheduledFor,
    createdAt: snapshot.createdAt,
    startedAt: snapshot.startedAt,
    endedAt: snapshot.endedAt,
    lastSeq: snapshot.lastSeq,
    revision: snapshot.revision,
    terminalSnapshotLoaded: isTerminalState(snapshot.state),
    captions: [...snapshot.captions],
    findings: [...snapshot.findings],
    followUps: snapshot.followUps.map((f) => ({
      clientMessageId: f.clientMessageId,
      messageId: f.messageId,
      text: f.text,
      status: f.status,
      ...(f.status === 'failed' && f.reason !== undefined ? { failureReason: f.reason } : {}),
    })),
    pendingMessageEvents: {},
    ...(snapshot.booking !== undefined ? { booking: snapshot.booking } : {}),
    ...(offerClock !== undefined ? { offerClock } : {}),
  }
}

export function liveCallReducer(
  state: LiveCallState | null,
  action: LiveCallAction,
): LiveCallState | null {
  if (action.type === 'hydrate_snapshot') {
    const { snapshot, serverTimeMs } = action
    const receivedAtMs = action.receivedAtMs ?? Date.now()
    if (!state || state.callId !== snapshot.id) {
      return createLiveCallStateFromSnapshot(snapshot, serverTimeMs, receivedAtMs)
    }

    // Never let an older snapshot overwrite a newer live event (compare lastSeq).
    if (snapshot.lastSeq < state.lastSeq) {
      return state
    }

    const incomingIsTerminal = isTerminalState(snapshot.state)

    // Reject stale non-terminal snapshots once terminal, or older terminal revisions.
    if (!incomingIsTerminal) {
      if (state.terminalSnapshotLoaded || isTerminalState(state.state)) {
        return state
      }
    } else if (state.terminalSnapshotLoaded && snapshot.revision < state.revision) {
      return state
    }

    const reconciledFollowUps = mergeFollowUpsFromSnapshot(
      state.followUps,
      snapshot.followUps,
      snapshot.lastSeq,
      state.pendingMessageEvents,
    )

    const nextBooking =
      snapshot.booking !== undefined
        ? mergeBookingUpdate(state.booking, snapshot.booking)
        : state.booking

    const nextOffer = nextBooking?.status === 'offered' ? nextBooking.offer : undefined
    const nextOfferClock = nextOffer
      ? state.offerClock?.offerId === nextOffer.id
        ? state.offerClock
        : computeOfferClock(
            nextOffer,
            serverTimeMs !== null && serverTimeMs !== undefined ? serverTimeMs : receivedAtMs,
            receivedAtMs,
          )
      : undefined

    if (incomingIsTerminal) {
      // Authoritative terminal snapshot: REPLACE findings and captions completely (Finding 2).
      return {
        ...state,
        kind: snapshot.kind,
        branch: snapshot.branch,
        spokenLang: snapshot.spokenLang,
        readingLang: snapshot.readingLang,
        state: snapshot.state,
        statusDetail: snapshot.statusDetail,
        scheduledFor: snapshot.scheduledFor,
        startedAt: snapshot.startedAt ?? state.startedAt,
        endedAt: snapshot.endedAt ?? state.endedAt,
        lastSeq: Math.max(state.lastSeq, snapshot.lastSeq),
        revision: Math.max(state.revision, snapshot.revision),
        terminalSnapshotLoaded: true,
        captions: [...snapshot.captions],
        findings: [...snapshot.findings],
        followUps: reconciledFollowUps.followUps,
        pendingMessageEvents: reconciledFollowUps.pendingMessageEvents,
        ...(nextBooking !== undefined ? { booking: nextBooking } : {}),
        offerClock: nextOfferClock,
      }
    }

    // Active snapshot at least as new as our current seq: replace findings & reconcile captions.
    return {
      ...state,
      kind: snapshot.kind,
      branch: snapshot.branch,
      spokenLang: snapshot.spokenLang,
      readingLang: snapshot.readingLang,
      state: snapshot.state,
      statusDetail: snapshot.statusDetail,
      scheduledFor: snapshot.scheduledFor,
      startedAt: snapshot.startedAt ?? state.startedAt,
      endedAt: snapshot.endedAt ?? state.endedAt,
      lastSeq: Math.max(state.lastSeq, snapshot.lastSeq),
      revision: Math.max(state.revision, snapshot.revision),
      captions: reconcileCaptionsFromSnapshot(state.captions, snapshot.captions),
      findings: [...snapshot.findings],
      followUps: reconciledFollowUps.followUps,
      pendingMessageEvents: reconciledFollowUps.pendingMessageEvents,
      ...(nextBooking !== undefined ? { booking: nextBooking } : {}),
      offerClock: nextOfferClock,
    }
  }

  if (!state) return state

  switch (action.type) {
    case 'apply_event': {
      const { event } = action
      if (event.callId !== state.callId) return state
      // Ignore duplicate or older sequence numbers; gaps in seq are normal.
      if (event.seq <= state.lastSeq) return state

      const nextBase: LiveCallState = {
        ...state,
        lastSeq: event.seq,
      }

      switch (event.type) {
        case 'state':
          return {
            ...nextBase,
            state: event.state,
            statusDetail: event.statusDetail,
            scheduledFor: event.scheduledFor,
            startedAt:
              event.state === 'connected' && !state.startedAt ? event.at : state.startedAt,
            endedAt: isTerminalState(event.state) ? event.at : state.endedAt,
            // Terminal state from SSE does NOT mark terminalSnapshotLoaded as true;
            // we must load an authoritative terminal snapshot before displaying final answers.
          }

        case 'caption': {
          const caption: Caption = {
            utteranceId: event.utteranceId,
            final: event.final,
            speaker: event.speaker,
            original: event.original,
            originalLang: event.originalLang,
            translationStatus: event.translationStatus,
            ...(event.translated !== undefined ? { translated: event.translated } : {}),
          }
          return {
            ...nextBase,
            captions: upsertCaption(state.captions, caption),
          }
        }

        case 'finding':
          return {
            ...nextBase,
            findings: upsertFinding(state.findings, event.finding),
          }

        case 'booking': {
          const receivedAtMs = action.receivedAtMs ?? Date.now()
          const nextBooking = mergeBookingUpdate(state.booking, event.booking)
          const nextOffer = nextBooking.status === 'offered' ? nextBooking.offer : undefined
          let nextOfferClock: OfferClockAnchor | undefined
          if (nextOffer) {
            if (state.offerClock?.offerId === nextOffer.id) {
              nextOfferClock = state.offerClock
            } else {
              const eventAtMs = Date.parse(event.at)
              const serverNowMs = Number.isFinite(eventAtMs) ? eventAtMs : receivedAtMs
              nextOfferClock = computeOfferClock(nextOffer, serverNowMs, receivedAtMs)
            }
          }
          return {
            ...nextBase,
            booking: nextBooking,
            offerClock: nextOfferClock,
          }
        }

        case 'message': {
          const exists = state.followUps.some((f) => f.messageId === event.messageId)
          if (!exists) {
            // Buffer unmatched message events by messageId until the HTTP reply arrives (Finding 6).
            const prevBuffered = state.pendingMessageEvents[event.messageId]
            if (prevBuffered && prevBuffered.seq >= event.seq) {
              return nextBase
            }
            return {
              ...nextBase,
              pendingMessageEvents: {
                ...state.pendingMessageEvents,
                [event.messageId]: {
                  status: event.status,
                  ...(event.reason !== undefined ? { reason: event.reason } : {}),
                  seq: event.seq,
                },
              },
            }
          }
          // Apply latest event status cleanly, including spoken -> accepted -> spoken/failed.
          return {
            ...nextBase,
            followUps: state.followUps.map((f) =>
              f.messageId === event.messageId
                ? {
                    ...f,
                    status: event.status,
                    lastEventSeq: event.seq,
                    failureReason:
                      event.status === 'failed' ? (event.reason ?? f.failureReason) : undefined,
                  }
                : f,
            ),
          }
        }
      }
      return nextBase
    }

    case 'booking_answer_applied': {
      // Apply only if the booking on screen still shows the exact offer that was answered (Issue #1).
      if (state.booking?.status !== 'offered' || state.booking.offer?.id !== action.offerId) {
        return state
      }
      const nextBooking = mergeBookingUpdate(state.booking, action.booking)
      return {
        ...state,
        booking: nextBooking,
        offerClock:
          nextBooking.status === 'offered' && nextBooking.offer?.id === state.offerClock?.offerId
            ? state.offerClock
            : undefined,
      }
    }

    case 'follow_up_sending': {
      const idx = state.followUps.findIndex((f) => f.clientMessageId === action.clientMessageId)
      const existing = idx >= 0 ? state.followUps[idx] : undefined
      if (existing) {
        const copy = [...state.followUps]
        copy[idx] = {
          ...existing,
          text: action.text,
          status: 'sending',
          reason: undefined,
          failureReason: undefined,
        }
        return { ...state, followUps: copy }
      }
      return {
        ...state,
        followUps: [
          ...state.followUps,
          { clientMessageId: action.clientMessageId, text: action.text, status: 'sending' },
        ],
      }
    }

    case 'follow_up_response': {
      const idx = state.followUps.findIndex(
        (f) => f.clientMessageId === action.clientMessageId || f.messageId === action.messageId,
      )
      const existing = idx >= 0 ? state.followUps[idx] : undefined
      const buffered = state.pendingMessageEvents[action.messageId]
      const nextPending = buffered
        ? omitPendingKey(state.pendingMessageEvents, action.messageId)
        : state.pendingMessageEvents

      if (!existing) {
        return { ...state, pendingMessageEvents: nextPending }
      }

      const resolvedStatus = resolveFollowUpResponseStatus(existing, buffered, action.status)
      const lastEventSeq = buffered ? buffered.seq : existing.lastEventSeq
      const failureReason =
        resolvedStatus === 'failed'
          ? (buffered?.reason ?? action.reason ?? existing.failureReason)
          : undefined

      const copy = [...state.followUps]
      copy[idx] = {
        ...existing,
        messageId: action.messageId,
        status: resolvedStatus,
        failureReason,
        ...(lastEventSeq !== undefined ? { lastEventSeq } : {}),
      }
      return {
        ...state,
        followUps: copy,
        pendingMessageEvents: nextPending,
      }
    }

    case 'follow_up_send_uncertain':
      return {
        ...state,
        followUps: state.followUps.map((f) =>
          f.clientMessageId === action.clientMessageId && f.status === 'sending'
            ? { ...f, status: 'uncertain' }
            : f,
        ),
      }

    case 'follow_up_not_sent':
      return {
        ...state,
        followUps: state.followUps.map((f) =>
          f.clientMessageId === action.clientMessageId && f.status === 'sending'
            ? {
                ...f,
                status: 'not_sent',
                ...(action.reason ? { reason: action.reason } : {}),
              }
            : f,
        ),
      }

    case 'ending_requested':
      if (isTerminalState(state.state)) return state
      return {
        ...state,
        state: 'ending',
        statusDetail: undefined,
      }
  }
}
