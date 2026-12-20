import { isTerminalState, type Caption } from '@callahead/contract'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { TFunction } from 'i18next'
import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  getCallSnapshotWithMeta,
  getSessionScope,
  queryKeys,
  useSessionQuery,
  type CallStreamAdapter,
} from '../../api'
import { formatLocalDateTime } from '../../lib/format'
import { liveCallReducer, type LiveFollowUpStatus } from './liveCallReducer'

interface CaptionAnnouncement {
  id: string
  text: string
}

interface FollowUpAnnouncement {
  id: number
  text: string
}

function formatCaptionAnnouncement(caption: Caption, t: TFunction): string {
  const speaker =
    caption.speaker === 'assistant' ? t('live.speakerAssistant') : t('live.speakerStaff')

  if (caption.translationStatus === 'failed') {
    return `${speaker}: ${t('live.translationFailed')} ${caption.original}`
  }

  const primaryText =
    caption.translationStatus === 'not_needed'
      ? caption.original || t('live.captionNotHeard')
      : (caption.translated ?? caption.original)

  if (caption.translationStatus === 'uncertain') {
    return `${speaker} (${t('live.translationUncertain')}): ${primaryText}`
  }

  return `${speaker}: ${primaryText}`
}

export function useLiveConnection({ callId, streamAdapter }: LiveCallScreenContentProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()

  // Keep session query warm so CSRF token and activeCallId are available for recovery End call.
  const sessionQuery = useSessionQuery()
  const session = sessionQuery.data
  const sessionScope = getSessionScope(session)

  const [call, dispatch] = useReducer(liveCallReducer, null)
  const [streamStatus, setStreamStatus] = useState<'idle' | 'connected' | 'reconnecting'>('idle')
  const [terminalRefreshStatus, setTerminalRefreshStatus] = useState<
    'idle' | 'loading' | 'loaded' | 'error'
  >('idle')
  const [announcementsPaused, setAnnouncementsPaused] = useState(false)
  const [captionAnnouncements, setCaptionAnnouncements] = useState<CaptionAnnouncement[]>([])
  const [stateAnnouncement, setStateAnnouncement] = useState('')
  const [followUpAnnouncement, setFollowUpAnnouncement] = useState<FollowUpAnnouncement | null>(
    null,
  )
  const [elapsedSeconds, setElapsedSeconds] = useState(0)

  // Auto-scroll state
  const [userScrolledUp, setUserScrolledUp] = useState(false)
  const [hasUnreadCaptions, setHasUnreadCaptions] = useState(false)

  // Follow-up composer state
  const [followUpText, setFollowUpText] = useState('')
  const [followUpError, setFollowUpError] = useState<string | null>(null)
  const draftClientMessageIdRef = useRef<string | null>(null)
  const isSendingFollowUpRef = useRef(false)
  const followUpTextareaRef = useRef<HTMLTextAreaElement>(null)
  const [composerOpen, setComposerOpen] = useState(false)
  const openButton = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (!composerOpen) return
    const field = followUpTextareaRef.current
    field?.focus()
    if (typeof requestAnimationFrame === 'undefined') return
    const frame = requestAnimationFrame(() => field?.scrollIntoView?.({ block: 'center' }))
    return () => cancelAnimationFrame(frame)
  }, [composerOpen])

  // End-call dialog state (shared with initial-load recovery screen)
  const [endDialogOpen, setEndDialogOpen] = useState(false)
  const [endCallError, setEndCallError] = useState<string | null>(null)
  const [recoveryEndingRequested, setRecoveryEndingRequested] = useState(false)
  const [bookingAnswerError, setBookingAnswerError] = useState<string | null>(null)
  const endIdempotencyKeyRef = useRef<string | null>(null)

  // Refs for scroll, stream seq, and accessible caption tracking
  const captionsScrollRef = useRef<HTMLDivElement>(null)
  const userScrolledUpRef = useRef(false)
  const lastSeqRef = useRef(0)
  const streamStatusRef = useRef<'idle' | 'connected' | 'reconnecting'>('idle')
  const announcedUtterancesRef = useRef<Map<string, string>>(new Map())
  const announcedFollowUpsRef = useRef<Map<string, LiveFollowUpStatus>>(new Map())
  const followUpsSeededRef = useRef(false)
  const followUpAnnouncementSeqRef = useRef(0)
  const previousStateKeyRef = useRef<string | null>(null)
  const previousCaptionSignatureRef = useRef<string>('')
  const reconnectingNotifiedRef = useRef(false)
  const terminalAbortRef = useRef<AbortController | null>(null)
  const callRef = useRef(call)
  callRef.current = call
  streamStatusRef.current = streamStatus

  const snapshotMetaRef = useRef<{
    callId: string
    serverTimeMs: number | null
    receivedAtMs: number
  } | null>(null)

  const snapshotQuery = useQuery({
    queryKey: queryKeys.callSnapshot(sessionScope, callId),
    queryFn: async ({ signal }) => {
      const meta = await getCallSnapshotWithMeta(callId, signal)
      snapshotMetaRef.current = {
        callId: meta.snapshot.id,
        serverTimeMs: meta.serverTimeMs,
        receivedAtMs: meta.receivedAtMs,
      }
      return meta.snapshot
    },
    enabled: Boolean(callId),
    refetchOnMount: 'always',
  })

  // Hydrate reducer state whenever snapshot query data arrives for this callId.
  useEffect(() => {
    const snapshot = snapshotQuery.data
    if (!snapshot || snapshot.id !== callId) return
    const meta = snapshotMetaRef.current?.callId === snapshot.id ? snapshotMetaRef.current : null
    dispatch({
      type: 'hydrate_snapshot',
      snapshot,
      serverTimeMs: meta?.serverTimeMs,
      receivedAtMs: meta?.receivedAtMs,
    })
    if (isTerminalState(snapshot.state)) {
      setTerminalRefreshStatus('loaded')
    }
  }, [callId, snapshotQuery.data])

  // Keep latest seq in a ref so reconnect always knows our current position.
  useEffect(() => {
    if (call) {
      lastSeqRef.current = call.lastSeq
    }
  }, [call])

  const callLoaded = call !== null && call.callId === callId
  const callState = call?.state
  const isTerminal = callState ? isTerminalState(callState) : false
  const terminalSnapshotLoaded = call?.terminalSnapshotLoaded ?? false

  // Fetch an authoritative terminal snapshot once a call reaches a terminal state (Finding 2).
  const fetchTerminalSnapshot = useCallback(async () => {
    if (!callId) return
    terminalAbortRef.current?.abort()
    const controller = new AbortController()
    terminalAbortRef.current = controller
    setTerminalRefreshStatus('loading')

    try {
      const {
        snapshot: fresh,
        serverTimeMs,
        receivedAtMs,
      } = await getCallSnapshotWithMeta(callId, controller.signal)
      if (controller.signal.aborted) return
      if (fresh.id !== callId || !isTerminalState(fresh.state)) {
        // Server has not yet returned a terminal snapshot; never display provisional answers.
        setTerminalRefreshStatus('error')
        return
      }
      dispatch({ type: 'hydrate_snapshot', snapshot: fresh, serverTimeMs, receivedAtMs })
      queryClient.setQueryData(queryKeys.callSnapshot(sessionScope, callId), fresh)
      setTerminalRefreshStatus('loaded')
      void queryClient.invalidateQueries({ queryKey: queryKeys.session() })
    } catch {
      if (controller.signal.aborted) return
      setTerminalRefreshStatus('error')
    }
  }, [callId, queryClient, sessionScope])

  useEffect(() => {
    return () => {
      terminalAbortRef.current?.abort()
    }
  }, [])

  // Subscribe to EventSource stream once snapshot is hydrated and call is active.
  // Leaving the page ONLY closes the stream subscription; it NEVER ends the call.
  useEffect(() => {
    if (!callLoaded || !callId || isTerminal) {
      setStreamStatus('idle')
      return
    }

    let active = true
    const subscription = streamAdapter.subscribe(callId, lastSeqRef.current, {
      onOpen: () => {
        if (!active) return
        setStreamStatus('connected')
        if (reconnectingNotifiedRef.current) {
          reconnectingNotifiedRef.current = false
          setStateAnnouncement(t('live.reconnectedAnnouncement'))
        }
      },
      onEvent: (event) => {
        if (!active) return
        setStreamStatus('connected')
        if (reconnectingNotifiedRef.current) {
          reconnectingNotifiedRef.current = false
        }
        dispatch({ type: 'apply_event', event, receivedAtMs: Date.now() })
      },
      onError: () => {
        if (!active) return
        setStreamStatus('reconnecting')
        if (!reconnectingNotifiedRef.current) {
          reconnectingNotifiedRef.current = true
          setStateAnnouncement(`${t('live.reconnectingTitle')} ${t('live.reconnectingBody')}`)
        }
      },
    })

    return () => {
      active = false
      subscription.close()
    }
  }, [callLoaded, callId, isTerminal, streamAdapter, t])

  // Non-overlapping fallback snapshot poll while disconnected (Finding 8):
  // cancels any in-flight request immediately on recovery, completion, or unmount.
  useEffect(() => {
    if (!callLoaded || !callId || isTerminal || streamStatus !== 'reconnecting') {
      return
    }

    let cancelled = false
    let timerId: number | null = null
    let inFlightController: AbortController | null = null

    const scheduleNext = () => {
      if (cancelled) return
      timerId = window.setTimeout(async () => {
        if (cancelled || streamStatusRef.current !== 'reconnecting') return
        inFlightController = new AbortController()
        try {
          const {
            snapshot: fresh,
            serverTimeMs,
            receivedAtMs,
          } = await getCallSnapshotWithMeta(callId, inFlightController.signal)
          if (cancelled || inFlightController.signal.aborted) return
          if (streamStatusRef.current !== 'reconnecting' && !isTerminalState(fresh.state)) {
            return
          }
          if (fresh.id === callId) {
            dispatch({ type: 'hydrate_snapshot', snapshot: fresh, serverTimeMs, receivedAtMs })
            if (isTerminalState(fresh.state)) {
              queryClient.setQueryData(queryKeys.callSnapshot(sessionScope, callId), fresh)
              setTerminalRefreshStatus('loaded')
            }
          }
        } catch {
          // Stay in reconnecting state and keep existing captions intact.
        } finally {
          inFlightController = null
          scheduleNext()
        }
      }, SNAPSHOT_FALLBACK_POLL_MS)
    }

    scheduleNext()

    return () => {
      cancelled = true
      if (timerId !== null) {
        window.clearTimeout(timerId)
      }
      inFlightController?.abort()
    }
  }, [callLoaded, callId, isTerminal, queryClient, sessionScope, streamStatus])

  // When the call transitions to a terminal state over SSE, load the authoritative terminal snapshot.
  useEffect(() => {
    if (!callLoaded || !callId || !isTerminal) return
    void queryClient.invalidateQueries({ queryKey: queryKeys.session() })
    if (terminalSnapshotLoaded) {
      setTerminalRefreshStatus('loaded')
      return
    }
    void fetchTerminalSnapshot()
  }, [callLoaded, callId, isTerminal, terminalSnapshotLoaded, fetchTerminalSnapshot, queryClient])

  // Elapsed duration clock (kept strictly OUT of all aria-live regions).
  useEffect(() => {
    if (!call) return
    const startIso = call.startedAt
    if (!startIso) {
      setElapsedSeconds(0)
      return
    }

    const startMs = Date.parse(startIso)
    if (Number.isNaN(startMs)) return

    const computeElapsed = () => {
      const endMs = call.endedAt ? Date.parse(call.endedAt) : Date.now()
      return Math.max(0, Math.floor((endMs - startMs) / 1000))
    }

    setElapsedSeconds(computeElapsed())
    if (call.endedAt || isTerminalState(call.state)) return

    const interval = window.setInterval(() => {
      setElapsedSeconds(computeElapsed())
    }, 1000)

    return () => {
      window.clearInterval(interval)
    }
  }, [call])

  // Announce final captions once translation is ready.
  // If an already-final caption is substantively corrected later (same utteranceId),
  // update its entry IN PLACE so superseded/unsaid words never remain in the log (Finding 13).
  // If captions were removed from the authoritative snapshot (for example booking captions
  // deleted to protect private details), remove the same entries without re-reading the rest (#9).
  useLayoutEffect(() => {
    if (!call) return

    const currentCaptionIds = new Set(call.captions.map((c) => c.utteranceId))
    let hasRemovals = false
    for (const announcedId of Array.from(announcedUtterancesRef.current.keys())) {
      if (!currentCaptionIds.has(announcedId)) {
        announcedUtterancesRef.current.delete(announcedId)
        hasRemovals = true
      }
    }

    const additions: CaptionAnnouncement[] = []
    const replacements = new Map<string, string>()

    for (const caption of call.captions) {
      if (!caption.final) continue
      if (caption.translationStatus === 'pending') continue

      const formatted = formatCaptionAnnouncement(caption, t)
      const previous = announcedUtterancesRef.current.get(caption.utteranceId)

      if (previous === undefined) {
        announcedUtterancesRef.current.set(caption.utteranceId, formatted)
        additions.push({ id: caption.utteranceId, text: formatted })
      } else if (previous !== formatted) {
        announcedUtterancesRef.current.set(caption.utteranceId, formatted)
        replacements.set(
          caption.utteranceId,
          t('live.captionCorrectedAnnouncement', { text: formatted }),
        )
      }
    }

    if (additions.length > 0 || replacements.size > 0 || hasRemovals) {
      setCaptionAnnouncements((prev) => {
        const kept = hasRemovals
          ? prev.filter((entry) => currentCaptionIds.has(entry.id))
          : prev
        const updated =
          replacements.size > 0
            ? kept.map((entry) => {
                const nextText = replacements.get(entry.id)
                return nextText !== undefined ? { ...entry, text: nextText } : entry
              })
            : kept
        return additions.length > 0 ? [...updated, ...additions] : updated
      })
    }
  }, [call, t])

  // Announce follow-up status transitions (accepted, spoken, failed) politely for screen readers (#15).
  // Initial snapshot items are seeded silently so page reloads do not replay old statuses.
  useEffect(() => {
    if (!call) return
    if (!followUpsSeededRef.current) {
      followUpsSeededRef.current = true
      for (const item of call.followUps) {
        announcedFollowUpsRef.current.set(item.clientMessageId, item.status)
      }
      return
    }

    let nextAnnouncement: string | null = null
    for (const item of call.followUps) {
      const previous = announcedFollowUpsRef.current.get(item.clientMessageId)
      if (previous === item.status) continue
      announcedFollowUpsRef.current.set(item.clientMessageId, item.status)
      if (item.status === 'accepted') {
        nextAnnouncement = t('live.followUpAnnouncementAccepted')
      } else if (item.status === 'spoken') {
        nextAnnouncement = t('live.followUpAnnouncementSpoken')
      } else if (item.status === 'failed') {
        nextAnnouncement = t('live.followUpAnnouncementFailed')
      }
    }

    if (nextAnnouncement) {
      followUpAnnouncementSeqRef.current += 1
      setFollowUpAnnouncement({
        id: followUpAnnouncementSeqRef.current,
        text: nextAnnouncement,
      })
    }
  }, [call, t])

  // Announce call state transitions politely in a dedicated status region (never includes timer).
  useEffect(() => {
    if (!call) return
    const detailPart = call.statusDetail ? ` ${call.statusDetail}` : ''
    const stateKey = `${call.state}:${call.statusDetail ?? ''}:${call.scheduledFor ?? ''}`
    if (previousStateKeyRef.current === stateKey) return
    previousStateKeyRef.current = stateKey

    if (call.state === 'complete') {
      setStateAnnouncement(t('live.completeAnnouncement'))
      return
    }

    const baseText = t(`callState.${call.state}`)
    const baseWithStop = baseText.endsWith('.') ? baseText : `${baseText}.`
    const scheduledPart =
      call.state === 'queued' && call.scheduledFor
        ? ` ${t('callState.scheduledFor', {
            time: formatLocalDateTime(call.scheduledFor, call.branch.timeZone),
          })}`
        : ''

    setStateAnnouncement(`${baseWithStop}${scheduledPart}${detailPart}`.trim())
  }, [call, t])

  // Follow conversation as captions grow unless the user scrolled up.
  useLayoutEffect(() => {
    if (!call) return
    const signature = call.captions
      .map(
        (c) =>
          `${c.utteranceId}:${c.final}:${c.original}:${c.translated ?? ''}:${c.translationStatus}`,
      )
      .join('|')

    if (signature === previousCaptionSignatureRef.current) return
    const hadPrevious = previousCaptionSignatureRef.current.length > 0
    previousCaptionSignatureRef.current = signature

    const container = captionsScrollRef.current
    if (!container) return

    if (userScrolledUpRef.current || userScrolledUp) {
      if (hadPrevious) {
        setHasUnreadCaptions(true)
      }
      return
    }

    container.scrollTop = container.scrollHeight
    setHasUnreadCaptions(false)
  }, [call, userScrolledUp])

  const handleCaptionsScroll = useCallback(() => {
    const container = captionsScrollRef.current
    if (!container) return
    const distanceFromBottom = container.scrollHeight - container.scrollTop - container.clientHeight
    const scrolledUp = distanceFromBottom > 48
    userScrolledUpRef.current = scrolledUp
    setUserScrolledUp(scrolledUp)
    if (!scrolledUp) {
      setHasUnreadCaptions(false)
    }
  }, [])

  const handleJumpToLatest = useCallback(() => {
    const container = captionsScrollRef.current
    if (container) {
      container.scrollTop = container.scrollHeight
    }
    userScrolledUpRef.current = false
    setUserScrolledUp(false)
    setHasUnreadCaptions(false)
  }, [])

  // Auto-grow follow-up textarea from 1 line up to 3 lines (Issue #1).
  useLayoutEffect(() => {
    const el = followUpTextareaRef.current
    if (!el) return
    el.style.height = 'auto'
    const style = window.getComputedStyle(el)
    const lineHeight = Number.parseFloat(style.lineHeight) || 24
    const paddingTop = Number.parseFloat(style.paddingTop) || 0
    const paddingBottom = Number.parseFloat(style.paddingBottom) || 0
    const borderTop = Number.parseFloat(style.borderTopWidth) || 0
    const borderBottom = Number.parseFloat(style.borderBottomWidth) || 0
    const maxThreeLines = Math.ceil(
      lineHeight * 3 + paddingTop + paddingBottom + borderTop + borderBottom,
    )
    // With a keyboard open and large text, three lines could fill the rest of the screen.
    const oneLine = lineHeight + paddingTop + paddingBottom + borderTop + borderBottom
    const visibleHeight = window.visualViewport?.height ?? window.innerHeight
    const maxHeight = Math.min(maxThreeLines, Math.max(oneLine, visibleHeight * 0.3))
    const nextHeight = Math.min(el.scrollHeight, maxHeight)
    if (nextHeight > 0) {
      el.style.height = `${nextHeight}px`
    }
    el.style.overflowY = el.scrollHeight > maxHeight ? 'auto' : 'hidden'
  }, [followUpText, composerOpen, callLoaded])

  return {
    t,
    session,
    call,
    dispatch,
    streamStatus,
    terminalRefreshStatus,
    announcementsPaused,
    setAnnouncementsPaused,
    captionAnnouncements,
    stateAnnouncement,
    followUpAnnouncement,
    elapsedSeconds,
    userScrolledUp,
    hasUnreadCaptions,
    followUpText,
    setFollowUpText,
    followUpError,
    setFollowUpError,
    draftClientMessageIdRef,
    isSendingFollowUpRef,
    followUpTextareaRef,
    composerOpen,
    setComposerOpen,
    openButton,
    endDialogOpen,
    setEndDialogOpen,
    endCallError,
    setEndCallError,
    recoveryEndingRequested,
    setRecoveryEndingRequested,
    bookingAnswerError,
    setBookingAnswerError,
    endIdempotencyKeyRef,
    captionsScrollRef,
    streamStatusRef,
    callRef,
    snapshotQuery,
    callState,
    isTerminal,
    terminalSnapshotLoaded,
    fetchTerminalSnapshot,
    handleCaptionsScroll,
    handleJumpToLatest,
  }
}

const SNAPSHOT_FALLBACK_POLL_MS = 5000
interface LiveCallScreenContentProps {
  callId: string
  streamAdapter: CallStreamAdapter
}
