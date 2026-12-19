import {
  isTerminalState,
  type CallEvent,
  type CallKind,
  type CallSnapshot,
  type CallState,
  type Caption,
  type Finding,
  type FollowUpStatus,
  type Language,
} from '@callahead/contract'

export interface LiveFollowUpItem {
  clientMessageId: string
  messageId?: string
  text: string | null
  status: 'sending' | FollowUpStatus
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
  captions: Caption[]
  findings: Finding[]
  followUps: LiveFollowUpItem[]
}

export type LiveCallAction =
  | { type: 'hydrate_snapshot'; snapshot: CallSnapshot }
  | { type: 'apply_event'; event: CallEvent }
  | { type: 'follow_up_sending'; clientMessageId: string; text: string }
  | {
      type: 'follow_up_accepted'
      clientMessageId: string
      messageId: string
      status: FollowUpStatus
    }
  | { type: 'follow_up_send_failed'; clientMessageId: string }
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

function mergeCaptions(existing: readonly Caption[], incoming: readonly Caption[]): Caption[] {
  let merged = [...existing]
  for (const caption of incoming) {
    merged = upsertCaption(merged, caption)
  }
  return merged
}

function mergeFindings(existing: readonly Finding[], incoming: readonly Finding[]): Finding[] {
  let merged = [...existing]
  for (const finding of incoming) {
    merged = upsertFinding(merged, finding)
  }
  return merged
}

function mergeFollowUps(
  existing: readonly LiveFollowUpItem[],
  incoming: CallSnapshot['followUps'],
): LiveFollowUpItem[] {
  const result = [...existing]
  for (const item of incoming) {
    const idx = result.findIndex(
      (f) => f.clientMessageId === item.clientMessageId || f.messageId === item.messageId,
    )
    const nextItem: LiveFollowUpItem = {
      clientMessageId: item.clientMessageId,
      messageId: item.messageId,
      text: item.text,
      status: item.status,
    }
    if (idx >= 0) {
      result[idx] = nextItem
    } else {
      result.push(nextItem)
    }
  }
  return result
}

export function createLiveCallStateFromSnapshot(snapshot: CallSnapshot): LiveCallState {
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
    captions: [...snapshot.captions],
    findings: [...snapshot.findings],
    followUps: snapshot.followUps.map((f) => ({
      clientMessageId: f.clientMessageId,
      messageId: f.messageId,
      text: f.text,
      status: f.status,
    })),
  }
}

export function liveCallReducer(
  state: LiveCallState | null,
  action: LiveCallAction,
): LiveCallState | null {
  if (action.type === 'hydrate_snapshot') {
    const { snapshot } = action
    if (!state || state.callId !== snapshot.id) {
      return createLiveCallStateFromSnapshot(snapshot)
    }

    // Merge refreshed snapshot without losing local captions, findings, or unsent follow-ups.
    const nextLastSeq = Math.max(state.lastSeq, snapshot.lastSeq)
    const useSnapshotState =
      snapshot.lastSeq >= state.lastSeq || isTerminalState(snapshot.state)

    return {
      ...state,
      kind: snapshot.kind,
      branch: snapshot.branch,
      spokenLang: snapshot.spokenLang,
      readingLang: snapshot.readingLang,
      state: useSnapshotState ? snapshot.state : state.state,
      statusDetail: useSnapshotState ? snapshot.statusDetail : state.statusDetail,
      scheduledFor: useSnapshotState ? snapshot.scheduledFor : state.scheduledFor,
      startedAt: snapshot.startedAt ?? state.startedAt,
      endedAt: snapshot.endedAt ?? state.endedAt,
      lastSeq: nextLastSeq,
      revision: Math.max(state.revision, snapshot.revision),
      captions: mergeCaptions(state.captions, snapshot.captions),
      findings: mergeFindings(state.findings, snapshot.findings),
      followUps: mergeFollowUps(state.followUps, snapshot.followUps),
    }
  }

  if (!state) return state

  switch (action.type) {
    case 'apply_event': {
      const { event } = action
      if (event.callId !== state.callId) return state
      // Ignore duplicate or older sequence numbers; gaps in seq are normal (interim captions are not stored).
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

        case 'message': {
          const exists = state.followUps.some((f) => f.messageId === event.messageId)
          if (!exists) return nextBase
          return {
            ...nextBase,
            followUps: state.followUps.map((f) =>
              f.messageId === event.messageId ? { ...f, status: event.status } : f,
            ),
          }
        }
      }
      return nextBase
    }

    case 'follow_up_sending': {
      const idx = state.followUps.findIndex((f) => f.clientMessageId === action.clientMessageId)
      const existing = idx >= 0 ? state.followUps[idx] : undefined
      if (existing) {
        const copy = [...state.followUps]
        copy[idx] = { ...existing, text: action.text, status: 'sending' }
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

    case 'follow_up_accepted': {
      const idx = state.followUps.findIndex((f) => f.clientMessageId === action.clientMessageId)
      const existing = idx >= 0 ? state.followUps[idx] : undefined
      if (existing) {
        const copy = [...state.followUps]
        // Do not downgrade 'spoken' back to 'accepted' if the SSE event arrived before the HTTP reply.
        const resolvedStatus =
          existing.status === 'spoken' && action.status === 'accepted' ? 'spoken' : action.status
        copy[idx] = {
          ...existing,
          messageId: action.messageId,
          status: resolvedStatus,
        }
        return { ...state, followUps: copy }
      }
      return state
    }

    case 'follow_up_send_failed':
      return {
        ...state,
        followUps: state.followUps.map((f) =>
          f.clientMessageId === action.clientMessageId ? { ...f, status: 'failed' } : f,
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
