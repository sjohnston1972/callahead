import {
  FOLLOW_UP_MAX_LENGTH,
  isTerminalState,
  TOPICS,
  type CallState,
  type Caption,
} from '@callahead/contract'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { TFunction } from 'i18next'
import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useParams } from 'react-router'
import {
  answerOffer,
  ApiError,
  buildSignInPath,
  defaultCallStreamAdapter,
  endCall,
  getAuthEpoch,
  getCallSnapshotWithMeta,
  getSessionScope,
  queryKeys,
  sendFollowUp,
  useSessionQuery,
  type CallStreamAdapter,
} from '../../api'
import { BookingLeaveGuard } from '../booking/BookingLeaveGuard'
import { BookingOffer } from '../booking/BookingOffer'
import {
  formatElapsedSeconds,
  formatLanguageName,
  formatLocalDateTime,
  generateClientId,
} from '../../lib/format'
import {
  AlertIcon,
  Button,
  Dialog,
  EmptyState,
  ErrorNotice,
  InfoIcon,
  LinkButton,
  PhoneIcon,
  StatusBadge,
} from '../../ui'
import {
  liveCallReducer,
  resolveFollowUpResponseStatus,
  type LiveFollowUpItem,
} from './liveCallReducer'

const SNAPSHOT_FALLBACK_POLL_MS = 5000

class OfflineMutationError extends Error {
  constructor() {
    super('Browser is offline')
    this.name = 'OfflineMutationError'
  }
}

export interface LiveCallScreenProps {
  streamAdapter?: CallStreamAdapter
}

interface CaptionAnnouncement {
  id: string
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

function getCallStateTone(
  state: CallState,
): 'positive' | 'unknown' | 'warning' | 'neutral' | 'checking' | 'selected' {
  switch (state) {
    case 'connected':
      return 'positive'
    case 'queued':
    case 'ringing':
    case 'summarising':
      return 'checking'
    case 'ending':
    case 'busy':
    case 'no_answer':
    case 'declined':
    case 'failed':
      return 'warning'
    case 'complete':
    case 'cancelled':
      return 'neutral'
  }
}

function isDefiniteFollowUpRejection(error: unknown): boolean {
  if (error instanceof OfflineMutationError) return true
  if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
    return true
  }
  return false
}

/**
 * Keyed wrapper (Finding 3): changing the route call ID completely remounts the
 * live call view so reducer state, drafts, dialogs, streams, and requests reset together.
 */
export function LiveCallScreen({
  streamAdapter = defaultCallStreamAdapter,
}: LiveCallScreenProps) {
  const { id: callId = '' } = useParams()
  const { t } = useTranslation()
  const sessionQuery = useSessionQuery()
  if (sessionQuery.isPending) {
    return (
      <div className="mx-auto max-w-[680px] px-5 pt-5">
        <h1 tabIndex={-1} data-route-loading="true" className="m-0">
          {t('live.heading')}
        </h1>
        <p className="mt-4 text-base text-ink-secondary">{t('live.loading')}</p>
      </div>
    )
  }
  const sessionScope = getSessionScope(sessionQuery.data)
  return (
    <LiveCallScreenContent
      key={`${sessionScope}:${callId}`}
      callId={callId}
      streamAdapter={streamAdapter}
    />
  )
}

interface LiveCallScreenContentProps {
  callId: string
  streamAdapter: CallStreamAdapter
}

function LiveCallScreenContent({ callId, streamAdapter }: LiveCallScreenContentProps) {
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
  const composerSectionRef = useRef<HTMLElement>(null)
  const compactBarRef = useRef<HTMLDivElement>(null)

  // Sticky bottom bar responsiveness: virtual keyboard offset & 320px/200%-text compact fallback
  const [keyboardOffset, setKeyboardOffset] = useState(0)
  const [compactActionBarMode, setCompactActionBarMode] = useState(false)
  const compactActionBarModeRef = useRef(false)
  compactActionBarModeRef.current = compactActionBarMode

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
      const { snapshot: fresh, serverTimeMs, receivedAtMs } = await getCallSnapshotWithMeta(
        callId,
        controller.signal,
      )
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
          const { snapshot: fresh, serverTimeMs, receivedAtMs } = await getCallSnapshotWithMeta(
            callId,
            inFlightController.signal,
          )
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
  useEffect(() => {
    if (!call) return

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

    if (additions.length > 0 || replacements.size > 0) {
      setCaptionAnnouncements((prev) => {
        const updated =
          replacements.size > 0
            ? prev.map((entry) => {
                const nextText = replacements.get(entry.id)
                return nextText !== undefined ? { ...entry, text: nextText } : entry
              })
            : prev
        return additions.length > 0 ? [...updated, ...additions] : updated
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
      .map((c) => `${c.utteranceId}:${c.final}:${c.original}:${c.translated ?? ''}:${c.translationStatus}`)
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
    const distanceFromBottom =
      container.scrollHeight - container.scrollTop - container.clientHeight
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
  }, [followUpText, compactActionBarMode, callLoaded, keyboardOffset])

  // Keep the sticky bottom bar above a phone's on-screen keyboard via visualViewport.
  useEffect(() => {
    if (!callLoaded || isTerminal || typeof window === 'undefined') {
      setKeyboardOffset(0)
      return
    }
    const vv = window.visualViewport
    if (!vv) return

    const updateKeyboardOffset = () => {
      const occluded = Math.max(0, Math.round(window.innerHeight - (vv.height + vv.offsetTop)))
      setKeyboardOffset(occluded > 40 ? occluded : 0)
    }

    updateKeyboardOffset()
    vv.addEventListener('resize', updateKeyboardOffset)
    vv.addEventListener('scroll', updateKeyboardOffset)
    return () => {
      vv.removeEventListener('resize', updateKeyboardOffset)
      vv.removeEventListener('scroll', updateKeyboardOffset)
    }
  }, [callLoaded, isTerminal])

  // Measure sticky bar height so:
  // 1) focused elements never land behind the bar (scroll-padding-bottom), and
  // 2) on small viewports with large text (e.g. 320px at 200% text), if the full composer
  //    would take > 40% of viewport height, it stops sticking and a compact bar keeps
  //    "Type a question" and "End call" in view (Issue #1).
  useEffect(() => {
    if (!callLoaded || isTerminal || typeof window === 'undefined') {
      setCompactActionBarMode(false)
      if (typeof document !== 'undefined') {
        document.documentElement.style.scrollPaddingBottom = ''
      }
      return
    }

    const measureBar = () => {
      const vh = window.visualViewport?.height ?? window.innerHeight
      if (!vh) return

      // Never move the box while somebody is typing in it: an open keyboard leaves little height.
      const isTyping = document.activeElement === followUpTextareaRef.current
      const composerEl = composerSectionRef.current
      if (composerEl && !isTyping) {
        const composerHeight = composerEl.getBoundingClientRect().height
        if (composerHeight > 0) {
          const rootFontPx =
            Number.parseFloat(window.getComputedStyle(document.documentElement).fontSize) || 16
          const isLargeTextNarrow = window.innerWidth <= 360 && rootFontPx >= 24
          const tooTallForViewport =
            composerHeight > vh * 0.4 || (isLargeTextNarrow && composerHeight > vh * 0.34)
          const comfortablyFits =
            composerHeight <= vh * 0.3 && (!isLargeTextNarrow || composerHeight <= vh * 0.28)
          if (!compactActionBarModeRef.current && tooTallForViewport) {
            setCompactActionBarMode(true)
          } else if (compactActionBarModeRef.current && comfortablyFits) {
            setCompactActionBarMode(false)
          }
        }
      }

      const activeBarEl = compactActionBarModeRef.current
        ? compactBarRef.current
        : composerSectionRef.current
      const activeBarHeight = activeBarEl ? activeBarEl.getBoundingClientRect().height : 0
      document.documentElement.style.scrollPaddingBottom =
        activeBarHeight > 0 ? `${Math.ceil(activeBarHeight + 16)}px` : ''
    }

    measureBar()

    let observer: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(measureBar)
      if (composerSectionRef.current) observer.observe(composerSectionRef.current)
      if (compactBarRef.current) observer.observe(compactBarRef.current)
      const headerEl = document.querySelector('header')
      if (headerEl) observer.observe(headerEl)
    }
    window.addEventListener('resize', measureBar)
    window.visualViewport?.addEventListener('resize', measureBar)

    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', measureBar)
      window.visualViewport?.removeEventListener('resize', measureBar)
      document.documentElement.style.scrollPaddingBottom = ''
    }
  }, [callLoaded, isTerminal, compactActionBarMode, followUpError])

  const handleJumpToComposer = useCallback(() => {
    const input = followUpTextareaRef.current
    if (input && !input.disabled) {
      input.scrollIntoView({ block: 'center', behavior: 'auto' })
      input.focus()
      return
    }
    composerSectionRef.current?.scrollIntoView({ block: 'center', behavior: 'auto' })
  }, [])

  // In 320px/200%-text compact mode, the composer sits below Answers so far in normal flow;
  // if new answers expand above it while the user is actively focused in the composer, keep it in view.
  const findingsCount = call?.findings.length ?? 0
  useLayoutEffect(() => {
    if (!compactActionBarMode) return
    const input = followUpTextareaRef.current
    if (input && document.activeElement === input) {
      input.scrollIntoView({ block: 'center', behavior: 'auto' })
    }
  }, [compactActionBarMode, findingsCount])

  const followUpMutation = useMutation({
    // Never queue follow-ups for silent offline replay (Finding 5).
    networkMode: 'always',
    retry: false,
    mutationFn: async (vars: {
      clientMessageId: string
      text: string
      reconcileFirst?: boolean
    }) => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        throw new OfflineMutationError()
      }

      // Before retrying an uncertain send, check snapshot to see if server already accepted/spoke it.
      if (vars.reconcileFirst) {
        try {
          const { snapshot: fresh, serverTimeMs, receivedAtMs } =
            await getCallSnapshotWithMeta(callId)
          if (fresh.id === callId) {
            dispatch({ type: 'hydrate_snapshot', snapshot: fresh, serverTimeMs, receivedAtMs })
            const existingOnServer = fresh.followUps.find(
              (f) => f.clientMessageId === vars.clientMessageId,
            )
            if (existingOnServer) {
              return {
                messageId: existingOnServer.messageId,
                status: existingOnServer.status,
              }
            }
          }
        } catch {
          // Fall through to idempotent retry with the same clientMessageId.
        }
      }

      return sendFollowUp(
        callId,
        { clientMessageId: vars.clientMessageId, text: vars.text },
        vars.clientMessageId,
      )
    },
    onMutate: (vars) => {
      setFollowUpError(null)
      dispatch({
        type: 'follow_up_sending',
        clientMessageId: vars.clientMessageId,
        text: vars.text,
      })
    },
    onSuccess: (response, vars) => {
      const currentCall = callRef.current
      const existing = currentCall?.followUps.find(
        (f) => f.clientMessageId === vars.clientMessageId || f.messageId === response.messageId,
      )
      const buffered = currentCall?.pendingMessageEvents[response.messageId]
      const resolvedStatus = resolveFollowUpResponseStatus(existing, buffered, response.status)

      dispatch({
        type: 'follow_up_response',
        clientMessageId: vars.clientMessageId,
        messageId: response.messageId,
        status: response.status,
      })

      // Clear draft ONLY when accepted or spoken; preserve draft text if server confirmed 'failed' (Finding 6).
      if (draftClientMessageIdRef.current === vars.clientMessageId) {
        draftClientMessageIdRef.current = null
        if (resolvedStatus !== 'failed') {
          setFollowUpText('')
        }
      }
    },
    onError: (error, vars) => {
      if (error instanceof OfflineMutationError) {
        dispatch({ type: 'follow_up_not_sent', clientMessageId: vars.clientMessageId })
        setFollowUpError(t('live.followUpOfflineError'))
        return
      }

      if (isDefiniteFollowUpRejection(error)) {
        dispatch({ type: 'follow_up_not_sent', clientMessageId: vars.clientMessageId })
        if (error instanceof ApiError && error.status === 403 && error.sessionRefreshed) {
          setFollowUpError(t('errors.sessionRefreshedRetry'))
          return
        }
        setFollowUpError(t('live.followUpStatusNotSent'))
        return
      }

      // Ambiguous failure (lost response / 5xx): server may still have accepted or spoken it!
      // NEVER claim "Not asked" here (Finding 6).
      dispatch({ type: 'follow_up_send_uncertain', clientMessageId: vars.clientMessageId })
      setFollowUpError(t('live.followUpSendError'))
    },
    onSettled: () => {
      isSendingFollowUpRef.current = false
    },
  })

  const activeOfferId = call?.booking?.offer?.id ?? null
  useEffect(() => {
    setBookingAnswerError(null)
  }, [activeOfferId])

  const bookingAnswerMutation = useMutation({
    networkMode: 'always',
    retry: false,
    mutationFn: async (vars: {
      offerId: string
      decision: 'book' | 'decline'
      startedEpoch: number
    }) => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        throw new OfflineMutationError()
      }
      return answerOffer(callId, { offerId: vars.offerId, decision: vars.decision })
    },
    onMutate: () => {
      setBookingAnswerError(null)
    },
    onSuccess: (response, vars) => {
      if (getAuthEpoch() !== vars.startedEpoch) return
      dispatch({
        type: 'booking_answer_applied',
        offerId: vars.offerId,
        booking: response.booking,
      })
    },
    onError: (error, vars) => {
      if (getAuthEpoch() !== vars.startedEpoch) return
      if (error instanceof OfflineMutationError) {
        setBookingAnswerError(t('booking.offer.offlineError'))
        return
      }
      if (error instanceof ApiError && (error.status === 409 || error.code === 'conflict')) {
        setBookingAnswerError(t('booking.offer.endedError'))
        void snapshotQuery.refetch()
        return
      }
      if (error instanceof ApiError && error.status === 403 && error.sessionRefreshed) {
        setBookingAnswerError(t('errors.sessionRefreshedRetry'))
        return
      }
      setBookingAnswerError(t('booking.offer.networkError'))
    },
  })

  const endCallMutation = useMutation({
    // Never queue hang-up requests for silent offline replay (Finding 5).
    networkMode: 'always',
    retry: false,
    mutationFn: async () => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        throw new OfflineMutationError()
      }
      if (!endIdempotencyKeyRef.current) {
        endIdempotencyKeyRef.current = generateClientId('end')
      }
      return endCall(callId, endIdempotencyKeyRef.current)
    },
    onMutate: () => {
      setEndCallError(null)
    },
    onSuccess: () => {
      setEndDialogOpen(false)
      if (callRef.current) {
        dispatch({ type: 'ending_requested' })
        if (streamStatusRef.current === 'reconnecting') {
          void getCallSnapshotWithMeta(callId)
            .then(({ snapshot: fresh, serverTimeMs, receivedAtMs }) => {
              if (fresh.id === callId) {
                dispatch({ type: 'hydrate_snapshot', snapshot: fresh, serverTimeMs, receivedAtMs })
              }
            })
            .catch(() => undefined)
        }
      } else {
        // Recovery screen End call succeeded while initial snapshot was still unavailable (Finding 12).
        setRecoveryEndingRequested(true)
        void snapshotQuery.refetch()
      }
    },
    onError: (error) => {
      setEndDialogOpen(false)
      if (error instanceof OfflineMutationError) {
        setEndCallError(t('live.endCallOfflineError'))
        return
      }
      if (error instanceof ApiError && error.status === 403 && error.sessionRefreshed) {
        setEndCallError(t('errors.sessionRefreshedRetry'))
        return
      }
      setEndCallError(t('live.endCallError'))
    },
  })

  const handleCloseEndDialog = useCallback(() => {
    setEndDialogOpen(false)
  }, [])

  function handleSubmitFollowUp(event: React.FormEvent) {
    event.preventDefault()
    if (!call || call.state !== 'connected' || isSendingFollowUpRef.current || followUpMutation.isPending) {
      return
    }
    const trimmed = followUpText.trim()
    if (!trimmed) return

    if (!draftClientMessageIdRef.current) {
      draftClientMessageIdRef.current = generateClientId('msg')
    }
    const clientMessageId = draftClientMessageIdRef.current

    const existing = call.followUps.find((f) => f.clientMessageId === clientMessageId)
    if (existing && (existing.status === 'accepted' || existing.status === 'spoken')) {
      return
    }

    isSendingFollowUpRef.current = true
    followUpMutation.mutate({
      clientMessageId,
      text: trimmed,
      reconcileFirst: existing?.status === 'uncertain',
    })
  }

  function handleRetryUncertainOrNotSentFollowUp(item: LiveFollowUpItem) {
    if (
      !call ||
      call.state !== 'connected' ||
      isSendingFollowUpRef.current ||
      followUpMutation.isPending ||
      !item.text
    ) {
      return
    }
    isSendingFollowUpRef.current = true
    // Reuse exact same clientMessageId when retrying an uncertain or not-sent message.
    followUpMutation.mutate({
      clientMessageId: item.clientMessageId,
      text: item.text,
      reconcileFirst: item.status === 'uncertain',
    })
  }

  function handleResendConfirmedFailedFollowUp(item: LiveFollowUpItem) {
    if (
      !call ||
      call.state !== 'connected' ||
      isSendingFollowUpRef.current ||
      followUpMutation.isPending ||
      !item.text
    ) {
      return
    }
    isSendingFollowUpRef.current = true
    // Confirmed server failure -> explicitly requested resend uses a FRESH clientMessageId (Finding 6).
    const freshClientMessageId = generateClientId('msg')
    draftClientMessageIdRef.current = freshClientMessageId
    followUpMutation.mutate({
      clientMessageId: freshClientMessageId,
      text: item.text,
      reconcileFirst: false,
    })
  }

  const isSessionActiveCall = Boolean(session?.user && session.activeCallId === callId)

  const endConfirmationDialog = (
    <Dialog
      open={endDialogOpen}
      title={t('live.endDialogTitle')}
      onClose={handleCloseEndDialog}
      footer={
        <div className="flex flex-col gap-2.5 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={handleCloseEndDialog}>
            {t('live.endDialogKeepGoing')}
          </Button>
          <Button
            variant="destructive"
            disabled={endCallMutation.isPending}
            onClick={() => endCallMutation.mutate()}
          >
            {endCallMutation.isPending ? t('live.endingCallButton') : t('live.endDialogConfirm')}
          </Button>
        </div>
      }
    >
      <p className="m-0 text-base text-ink">{t('live.endDialogBody')}</p>
    </Dialog>
  )

  if (snapshotQuery.isPending && !call) {
    return (
      <div className="mx-auto max-w-[680px] px-5 pt-5">
        <h1 tabIndex={-1} data-route-loading="true" className="m-0">
          {t('live.heading')}
        </h1>
        <p className="mt-4 text-base text-ink-secondary">{t('live.loading')}</p>

        {isSessionActiveCall ? (
          <div className="mt-5 space-y-3">
            {endCallError ? (
              <p
                role="alert"
                className="m-0 rounded-xl border border-destructive/40 bg-canvas px-3.5 py-2.5 text-sm font-semibold text-destructive"
              >
                {endCallError}
              </p>
            ) : null}
            <Button
              variant="destructive"
              disabled={endCallMutation.isPending || recoveryEndingRequested}
              onClick={() => setEndDialogOpen(true)}
            >
              <PhoneIcon size={18} />
              <span>
                {endCallMutation.isPending || recoveryEndingRequested
                  ? t('live.endingCallButton')
                  : t('live.endCallButton')}
              </span>
            </Button>
          </div>
        ) : null}

        {endConfirmationDialog}
      </div>
    )
  }

  if (snapshotQuery.isError && !call) {
    const isNotFound = snapshotQuery.error instanceof ApiError && snapshotQuery.error.status === 404
    const isUnauthorized =
      snapshotQuery.error instanceof ApiError &&
      (snapshotQuery.error.status === 401 || snapshotQuery.error.code === 'sign_in_required')

    return (
      <div className="mx-auto max-w-[680px] px-5 pt-5">
        <h1 tabIndex={-1} className="m-0">
          {isNotFound ? t('live.notFoundTitle') : t('live.heading')}
        </h1>
        <div className="mt-5 space-y-4">
          {isNotFound ? (
            <EmptyState
              title={t('live.notFoundTitle')}
              description={t('live.notFoundDescription')}
              action={
                <LinkButton to="/" variant="primary">
                  {t('placeholders.backToExplore')}
                </LinkButton>
              }
            />
          ) : (
            <>
              {isSessionActiveCall ? (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-2xl border border-unknown-text/40 bg-unknown px-4 py-3 text-unknown-text"
                >
                  <AlertIcon size={18} className="mt-0.5 shrink-0" />
                  <p className="m-0 text-sm font-semibold">
                    {recoveryEndingRequested
                      ? t('live.recoveryEndingRequested')
                      : t('live.recoveryActiveWarning')}
                  </p>
                </div>
              ) : null}

              <ErrorNotice
                title={t('live.errorTitle')}
                message={isUnauthorized ? t('errors.signInRequired') : t('live.errorTitle')}
                action={
                  isUnauthorized ? (
                    <LinkButton to={buildSignInPath(`/calls/${callId}/live`)} variant="primary">
                      {t('common.signIn')}
                    </LinkButton>
                  ) : isSessionActiveCall ? (
                    <Button
                      variant="destructive"
                      disabled={endCallMutation.isPending || recoveryEndingRequested}
                      onClick={() => setEndDialogOpen(true)}
                    >
                      <PhoneIcon size={18} />
                      <span>
                        {endCallMutation.isPending || recoveryEndingRequested
                          ? t('live.endingCallButton')
                          : t('live.endCallButton')}
                      </span>
                    </Button>
                  ) : undefined
                }
                onRetry={() => {
                  void snapshotQuery.refetch()
                }}
              />

              {endCallError ? (
                <div
                  role="alert"
                  className="rounded-xl border border-destructive/40 bg-canvas px-3.5 py-2.5 text-sm font-semibold text-destructive"
                >
                  {endCallError}
                </div>
              ) : null}
            </>
          )}
        </div>

        {endConfirmationDialog}
      </div>
    )
  }

  if (!call) return null

  const callKindLabel =
    call.kind === 'demo'
      ? t('callKind.demo')
      : call.kind === 'simulated'
        ? t('callKind.simulated')
        : null

  const canSendFollowUp = call.state === 'connected'
  const canEndCall = !isTerminal && call.state !== 'ending' && !endCallMutation.isPending
  const showElapsedTimer = Boolean(call.startedAt)

  function getFollowUpStatusLabel(status: LiveFollowUpItem['status']): string {
    switch (status) {
      case 'sending':
        return t('live.followUpStatusSending')
      case 'accepted':
        return t('live.followUpStatusAccepted')
      case 'spoken':
        return t('live.followUpStatusSpoken')
      case 'failed':
        return t('live.followUpStatusFailed')
      case 'uncertain':
        return t('live.followUpStatusUncertain')
      case 'not_sent':
        return t('live.followUpStatusNotSent')
    }
  }

  const hasAnswersToShow = isTerminal
    ? !terminalSnapshotLoaded || call.findings.length > 0
    : true

  return (
    <div className="flex flex-1 flex-col">
      {/* Dedicated screen reader live regions: polite log for final captions + separate status for call state.
          Elapsed timer is NEVER inside these regions. */}
      <div
        role="log"
        aria-live={announcementsPaused ? 'off' : 'polite'}
        aria-relevant="additions text"
        data-testid="live-caption-announcements"
        className="sr-only"
      >
        {captionAnnouncements.map((item) => (
          <p key={item.id}>{item.text}</p>
        ))}
      </div>

      <div
        role="status"
        aria-live={announcementsPaused ? 'off' : 'polite'}
        aria-atomic="true"
        data-testid="live-state-announcements"
        className="sr-only"
      >
        {stateAnnouncement}
      </div>

      <div className="ca-live-shell flex-1 px-3 pt-2 pb-4 sm:px-5 sm:pt-3">
        {/* Compact top header & status strip: keeps captions >= 50% of 390x844 and leaves room for side-by-side laptop columns */}
        <section
          aria-label={t('live.heading')}
          className="ca-card rounded-2xl border border-border-subtle bg-surface px-3 py-2 sm:px-4 sm:py-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2.5">
            <h1
              tabIndex={-1}
              className="m-0 flex min-w-0 flex-wrap items-baseline gap-x-2 text-lg leading-tight font-bold text-ink sm:text-xl"
            >
              <span>{t('live.heading')}</span>
              <span className="text-base font-bold text-ink-secondary sm:text-lg">
                {call.branch.name}
              </span>
            </h1>

            <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
              {callKindLabel ? (
                <StatusBadge label={callKindLabel} tone="selected" icon="info" />
              ) : null}
              {showElapsedTimer ? (
                <div
                  aria-label={t('live.elapsedLabel')}
                  className="shrink-0 rounded-full bg-section-band px-2.5 py-0.5 text-sm font-bold tabular-nums text-ink sm:px-3 sm:text-base"
                >
                  {formatElapsedSeconds(elapsedSeconds)}
                </div>
              ) : null}
            </div>
          </div>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge
                label={t(`callState.${call.state}`)}
                tone={getCallStateTone(call.state)}
                icon={
                  call.state === 'failed' ||
                  call.state === 'busy' ||
                  call.state === 'no_answer' ||
                  call.state === 'declined'
                    ? 'alert'
                    : 'info'
                }
              />
              {call.statusDetail ? (
                <span className="text-xs font-semibold text-ink-secondary sm:text-sm">
                  {call.statusDetail}
                </span>
              ) : null}
            </div>

            <span className="text-xs font-bold text-ink-secondary sm:text-sm">
              {t('live.languagePair', {
                spoken: formatLanguageName(call.spokenLang),
                reading: formatLanguageName(call.readingLang),
              })}
            </span>
          </div>

          {call.state === 'queued' && call.scheduledFor ? (
            <p className="mt-2 mb-0 rounded-xl bg-selected px-3 py-1.5 text-xs font-semibold text-selected-text sm:text-sm">
              {t('callState.scheduledFor', {
                time: formatLocalDateTime(call.scheduledFor, call.branch.timeZone),
              })}
            </p>
          ) : null}

          {/* Disconnect / Reconnecting banner: keeps all captions and End call available */}
          {streamStatus === 'reconnecting' && !isTerminal ? (
            <div
              role="alert"
              className="mt-2 flex items-start gap-2 rounded-xl border border-unknown-text/40 bg-unknown px-3 py-2 text-unknown-text"
            >
              <AlertIcon size={18} className="mt-0.5 shrink-0" />
              <div className="min-w-0 text-xs sm:text-sm">
                <p className="m-0 font-bold">{t('live.reconnectingTitle')}</p>
                <p className="m-0 font-medium">{t('live.reconnectingBody')}</p>
              </div>
            </div>
          ) : null}

          {endCallError ? (
            <div
              role="alert"
              className="mt-2 rounded-xl border border-destructive/40 bg-canvas px-3 py-2 text-sm font-semibold text-destructive"
            >
              {endCallError}
            </div>
          ) : null}

          {/* Terminal CTA to view Call summary */}
          {isTerminal ? (
            <div className="mt-2.5">
              <LinkButton to={`/calls/${call.callId}`} variant="primary" fullWidth>
                {t('live.viewSummaryButton')}
              </LinkButton>
            </div>
          ) : null}
        </section>

        {/* Booking offer popup / panel / status when a table booking is part of this call */}
        {call.booking ? (
          <BookingOffer
            booking={call.booking}
            timeZone={call.branch.timeZone}
            offerDeadlineMs={
              call.offerClock && call.offerClock.offerId === call.booking.offer?.id
                ? call.offerClock.deadlineMs
                : undefined
            }
            isSubmitting={bookingAnswerMutation.isPending}
            answerError={bookingAnswerError}
            onAnswer={(offerId, decision) => {
              if (bookingAnswerMutation.isPending) return
              bookingAnswerMutation.mutate({
                offerId,
                decision,
                startedEpoch: getAuthEpoch(),
              })
            }}
          />
        ) : null}

        {/* Main live call workspace: stacked on phone/tablet, side-by-side captions & Answers so far from 1100px (Issue #5) */}
        <div className="ca-live-columns mt-2 sm:mt-3">
          {/* Left column: Live captions */}
          <section aria-labelledby="live-captions-heading" className="min-w-0 space-y-1.5 sm:space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="live-captions-heading" className="m-0 text-base font-bold text-ink sm:text-lg">
                {t('live.captionsHeading')}
              </h2>
              <Button
                variant="secondary"
                aria-pressed={announcementsPaused}
                className="!px-3 !py-1.5 !text-sm"
                onClick={() => setAnnouncementsPaused((paused) => !paused)}
              >
                {announcementsPaused ? t('live.resumeAnnouncements') : t('live.pauseAnnouncements')}
              </Button>
            </div>

            {announcementsPaused ? (
              <p className="m-0 rounded-xl bg-surface-subtle px-3 py-1.5 text-xs font-medium text-ink-secondary sm:text-sm">
                {t('live.announcementsPausedNotice')}
              </p>
            ) : null}

            <div className="relative">
              <div
                ref={captionsScrollRef}
                onScroll={handleCaptionsScroll}
                data-testid="captions-scroll-region"
                tabIndex={0}
                aria-label={t('live.captionsHeading')}
                className="ca-card ca-live-captions-box relative space-y-2.5 overflow-y-auto rounded-2xl border border-border-subtle bg-surface p-3 sm:space-y-3 sm:p-4"
              >
                {call.captions.length === 0 ? (
                  <p className="m-0 py-8 text-center text-base text-ink-secondary">
                    {t('live.captionsEmpty')}
                  </p>
                ) : (
                  call.captions.map((caption) => {
                    const isAssistant = caption.speaker === 'assistant'
                    const showTranslated =
                      caption.translationStatus !== 'not_needed' &&
                      caption.translationStatus !== 'failed' &&
                      Boolean(caption.translated)

                    return (
                      <article
                        key={caption.utteranceId}
                        data-utterance-id={caption.utteranceId}
                        data-final={String(caption.final)}
                        className={`rounded-2xl border px-3 py-2.5 sm:px-3.5 sm:py-3 ${
                          isAssistant
                            ? 'border-action/25 bg-[#EAF5F2]'
                            : 'border-border-subtle bg-canvas'
                        } ${!caption.final ? 'border-dashed opacity-90' : ''}`}
                      >
                        <div className="mb-1 flex flex-wrap items-center gap-2">
                          <span className="text-sm font-bold text-ink">
                            {isAssistant ? t('live.speakerAssistant') : t('live.speakerStaff')}
                          </span>
                          {!caption.final ? (
                            <StatusBadge label={t('live.interimBadge')} tone="checking" icon="none" />
                          ) : null}
                          {caption.translationStatus === 'pending' ? (
                            <StatusBadge
                              label={t('live.translationPending')}
                              tone="neutral"
                              icon="none"
                            />
                          ) : null}
                          {caption.translationStatus === 'uncertain' ? (
                            <StatusBadge
                              label={t('live.translationUncertain')}
                              tone="unknown"
                              icon="info"
                            />
                          ) : null}
                          {caption.translationStatus === 'failed' ? (
                            <StatusBadge
                              label={t('live.translationFailed')}
                              tone="warning"
                              icon="alert"
                            />
                          ) : null}
                        </div>

                        {/* Primary reading-language text when translated */}
                        {showTranslated ? (
                          <p lang={call.readingLang} className="m-0 text-base font-medium text-ink">
                            {caption.translated}
                          </p>
                        ) : null}

                        {/* Original words, always shown with originalLang */}
                        <p
                          lang={caption.original ? caption.originalLang : undefined}
                          className={
                            showTranslated
                              ? 'mt-1.5 mb-0 border-t border-border-subtle/70 pt-1.5 text-sm text-ink-secondary'
                              : 'm-0 text-base font-medium text-ink'
                          }
                        >
                          {showTranslated ? (
                            <span className="sr-only">
                              {t('live.originalLabel', {
                                lang: formatLanguageName(caption.originalLang),
                              })}
                              :{' '}
                            </span>
                          ) : null}
                          {caption.original || t('live.captionNotHeard')}
                        </p>
                      </article>
                    )
                  })
                )}
              </div>

              {userScrolledUp && hasUnreadCaptions ? (
                <div className="mt-2 flex justify-center">
                  <Button variant="primary" onClick={handleJumpToLatest}>
                    {t('live.newCaptionsButton')}
                  </Button>
                </div>
              ) : null}
            </div>
          </section>

          {/* Right column (side-by-side on 1100px+): Answers so far / Checked answers + sent follow-up questions */}
          <div tabIndex={0} className="ca-live-answers-column min-w-0 space-y-4 rounded-2xl">
            {isTerminal && !terminalSnapshotLoaded ? (
              <section aria-labelledby="findings-terminal-status-heading" className="space-y-2.5">
                <div className="ca-band rounded-xl bg-section-band px-4 py-2">
                  <h2
                    id="findings-terminal-status-heading"
                    className="m-0 text-base font-bold text-ink"
                  >
                    {t('live.findingsCheckedHeading')}
                  </h2>
                </div>
                {terminalRefreshStatus === 'error' ? (
                  <ErrorNotice
                    title={t('live.finalAnswersLoadErrorTitle')}
                    message={t('live.finalAnswersLoadErrorBody')}
                    onRetry={() => {
                      void fetchTerminalSnapshot()
                    }}
                  />
                ) : (
                  <div className="ca-card rounded-2xl border border-border-subtle bg-surface p-4">
                    <p className="m-0 text-sm font-semibold text-ink-secondary">
                      {t('live.finalAnswersLoading')}
                    </p>
                  </div>
                )}
              </section>
            ) : hasAnswersToShow ? (
              <section aria-labelledby="findings-so-far-heading" className="space-y-2.5">
                <div className="ca-band rounded-xl bg-section-band px-4 py-2">
                  <h2 id="findings-so-far-heading" className="m-0 text-base font-bold text-ink">
                    {isTerminal ? t('live.findingsCheckedHeading') : t('live.findingsSoFarHeading')}
                  </h2>
                </div>

                {!isTerminal ? (
                  <p className="m-0 rounded-xl border border-unknown-text/35 bg-unknown px-3.5 py-2 text-sm font-semibold text-unknown-text">
                    {t('live.findingsProvisionalNote')}
                  </p>
                ) : null}

                {call.findings.length === 0 ? (
                  <div className="ca-card rounded-2xl border border-border-subtle bg-surface p-4">
                    <p className="m-0 text-sm text-ink-secondary">{t('live.findingsEmpty')}</p>
                  </div>
                ) : (
                  <div className="ca-card divide-y divide-border-subtle rounded-2xl border border-border-subtle bg-surface px-4 py-2">
                    {call.findings.map((finding) => {
                      const topicLabel =
                        finding.questionId === 'custom'
                          ? t('summary.customQuestionTopic')
                          : TOPICS[finding.questionId].label
                      return (
                        <div key={finding.id} className="py-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-bold text-ink">{topicLabel}</span>
                            {finding.status === 'unsure' ? (
                              <StatusBadge
                                label={t('summary.statusUnsure')}
                                tone="unknown"
                                icon="info"
                              />
                            ) : null}
                            {finding.status === 'no_answer' ? (
                              <StatusBadge
                                label={t('summary.statusNoAnswer')}
                                tone="neutral"
                                icon="info"
                              />
                            ) : null}
                            {finding.status === 'not_asked' ? (
                              <StatusBadge
                                label={t('summary.statusNotAsked')}
                                tone="neutral"
                                icon="none"
                              />
                            ) : null}
                          </div>
                          <p className="mt-1 mb-0 text-sm text-ink">{finding.text}</p>
                          {finding.caveats.length > 0 ? (
                            <ul
                              aria-label={t('restaurant.caveatsLabel')}
                              className="mt-1.5 mb-0 list-disc space-y-1 pl-5 text-sm text-ink-secondary"
                            >
                              {finding.caveats.map((caveat, index) => (
                                <li key={`${index}-${caveat}`}>{caveat}</li>
                              ))}
                            </ul>
                          ) : null}
                        </div>
                      )
                    })}
                  </div>
                )}
              </section>
            ) : null}

            {/* List of sent follow-ups with status in words */}
            {call.followUps.length > 0 ? (
              <section
                aria-labelledby="sent-follow-ups-heading"
                className="ca-card rounded-2xl border border-border-subtle bg-surface p-4"
              >
                <h3 id="sent-follow-ups-heading" className="mt-0 mb-2 text-sm font-bold text-ink-secondary">
                  {t('live.followUpSentHeading')}
                </h3>
                <ul className="m-0 list-none space-y-2 p-0">
                  {call.followUps.map((item) => (
                    <li
                      key={item.clientMessageId}
                      className="rounded-xl border border-border-subtle bg-canvas p-3"
                    >
                      <p className="m-0 text-sm font-semibold text-ink">
                        {item.text ?? t('summary.followUpDeletedText')}
                      </p>
                      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-xs font-bold text-ink-secondary">
                          {item.status === 'failed' ||
                          item.status === 'uncertain' ||
                          item.status === 'not_sent' ? (
                            <AlertIcon size={14} className="text-destructive" />
                          ) : (
                            <InfoIcon size={14} className="text-action" />
                          )}
                          <span>{getFollowUpStatusLabel(item.status)}</span>
                        </span>

                        {item.status === 'uncertain' && canSendFollowUp && item.text ? (
                          <Button
                            variant="secondary"
                            disabled={followUpMutation.isPending}
                            onClick={() => handleRetryUncertainOrNotSentFollowUp(item)}
                          >
                            {t('live.followUpCheckAndRetryButton')}
                          </Button>
                        ) : null}

                        {item.status === 'not_sent' && canSendFollowUp && item.text ? (
                          <Button
                            variant="secondary"
                            disabled={followUpMutation.isPending}
                            onClick={() => handleRetryUncertainOrNotSentFollowUp(item)}
                          >
                            {t('live.followUpRetryButton')}
                          </Button>
                        ) : null}

                        {item.status === 'failed' && canSendFollowUp && item.text ? (
                          <Button
                            variant="secondary"
                            disabled={followUpMutation.isPending}
                            onClick={() => handleResendConfirmedFailedFollowUp(item)}
                          >
                            {t('live.followUpResendButton')}
                          </Button>
                        ) : null}
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </div>
        </div>
      </div>

      {/* Active call compact sticky bottom bar (Issue #1):
          - Sticks to the bottom with safe-area padding and rises above mobile keyboards.
          - One-line textarea that grows to three lines, Send, and End call.
          - If the full composer would exceed 40% of viewport height (e.g. 320px at 200% text),
            it stops sticking and a compact bar keeps "Type a question" and "End call" in view. */}
      {!isTerminal ? (
        <>
          <section
            ref={composerSectionRef}
            id="follow-up-composer"
            aria-label={t('live.followUpHeading')}
            data-testid={compactActionBarMode ? 'live-inline-composer' : 'live-bottom-bar'}
            style={
              !compactActionBarMode && keyboardOffset > 0
                ? { bottom: `${keyboardOffset}px` }
                : undefined
            }
            className={
              compactActionBarMode
                ? 'ca-live-shell px-3 pb-4 sm:px-5'
                : `sticky bottom-0 z-20 mt-auto border-t border-border-subtle bg-surface/98 shadow-[0_-4px_14px_rgba(16,42,37,0.1)] backdrop-blur-xs ${
                    keyboardOffset > 0
                      ? 'pb-2'
                      : 'pb-[calc(0.5rem+env(safe-area-inset-bottom))]'
                  }`
            }
          >
            <div
              className={
                compactActionBarMode
                  ? 'ca-card rounded-2xl border border-border-subtle bg-surface p-3'
                  : 'ca-live-shell px-3 pt-2 sm:px-5'
              }
            >
              <form onSubmit={handleSubmitFollowUp} className="space-y-1.5">
                {followUpError ? (
                  <p
                    role="alert"
                    className="m-0 rounded-xl border border-destructive/40 bg-canvas px-3 py-1.5 text-sm font-semibold text-destructive"
                  >
                    {followUpError}
                  </p>
                ) : null}

                <label
                  htmlFor="follow-up-input"
                  className={
                    compactActionBarMode
                      ? 'block text-sm font-bold text-ink'
                      : 'sr-only'
                  }
                >
                  {t('live.followUpLabel')}
                </label>

                <div
                  className={
                    compactActionBarMode
                      ? 'flex flex-col items-stretch gap-2'
                      : 'grid grid-cols-[minmax(0,1fr)_auto] items-end gap-x-2 gap-y-1.5 sm:grid-cols-[minmax(0,1fr)_auto_auto]'
                  }
                >
                  <textarea
                    ref={followUpTextareaRef}
                    id="follow-up-input"
                    rows={1}
                    maxLength={FOLLOW_UP_MAX_LENGTH}
                    disabled={!canSendFollowUp || followUpMutation.isPending}
                    value={followUpText}
                    placeholder={t('live.followUpPlaceholder')}
                    aria-describedby="follow-up-hint follow-up-count"
                    onChange={(e) => {
                      const nextValue = e.target.value.slice(0, FOLLOW_UP_MAX_LENGTH)
                      setFollowUpText(nextValue)
                      setFollowUpError(null)
                      // Keep clientMessageId only when retrying the exact same uncertain/not-sent message;
                      // changing the text creates a new clientMessageId on send.
                      if (draftClientMessageIdRef.current) {
                        const existing = call.followUps.find(
                          (f) => f.clientMessageId === draftClientMessageIdRef.current,
                        )
                        if (
                          !existing ||
                          existing.text !== nextValue.trim() ||
                          existing.status === 'failed'
                        ) {
                          draftClientMessageIdRef.current = null
                        }
                      }
                    }}
                    className="col-start-1 row-start-1 min-h-12 w-full min-w-0 flex-1 resize-none rounded-xl border border-border-control bg-canvas px-3 py-2.5 text-base leading-6 text-ink placeholder:text-ink-secondary disabled:opacity-60"
                  />

                  <Button
                    type="submit"
                    variant="primary"
                    disabled={
                      !canSendFollowUp ||
                      followUpMutation.isPending ||
                      followUpText.trim().length === 0
                    }
                    className="col-start-2 row-start-1 shrink-0 !min-h-12 !px-4 !py-2"
                  >
                    {followUpMutation.isPending ? t('live.followUpSending') : t('live.followUpSend')}
                  </Button>

                  {!compactActionBarMode ? (
                    <Button
                      variant="destructive"
                      disabled={!canEndCall}
                      onClick={() => setEndDialogOpen(true)}
                      className="col-start-2 row-start-2 justify-self-end shrink-0 !min-h-12 !px-3.5 !py-1.5 text-sm sm:col-start-3 sm:row-start-1 sm:!px-4 sm:!py-2 sm:text-base"
                    >
                      <PhoneIcon size={16} />
                      <span>
                        {call.state === 'ending' || endCallMutation.isPending
                          ? t('live.endingCallButton')
                          : t('live.endCallButton')}
                      </span>
                    </Button>
                  ) : null}

                  <div
                    className={
                      compactActionBarMode
                        ? 'flex w-full min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-ink-secondary'
                        : 'col-start-1 row-start-2 self-center flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-ink-secondary sm:col-span-3 sm:row-start-2'
                    }
                  >
                    <span id="follow-up-count" className="font-semibold tabular-nums">
                      {t('live.followUpCountShort', {
                        count: followUpText.length,
                        max: FOLLOW_UP_MAX_LENGTH,
                      })}
                    </span>
                    <span
                      id="follow-up-hint"
                      className={compactActionBarMode ? '' : 'sr-only sm:not-sr-only'}
                    >
                      {canSendFollowUp
                        ? t('live.followUpHint', { max: FOLLOW_UP_MAX_LENGTH })
                        : t('live.followUpUnavailable')}
                    </span>
                  </div>
                </div>
              </form>
            </div>
          </section>

          {/* Compact sticky action bar for 320px at 200% text (when full composer would exceed 40% height) */}
          {compactActionBarMode ? (
            <div
              ref={compactBarRef}
              data-testid="live-bottom-bar"
              style={keyboardOffset > 0 ? { bottom: `${keyboardOffset}px` } : undefined}
              className={`sticky bottom-0 z-20 mt-auto border-t border-border-subtle bg-surface/98 px-3 pt-1.5 shadow-[0_-4px_14px_rgba(16,42,37,0.1)] backdrop-blur-xs ${
                keyboardOffset > 0
                  ? 'pb-1.5'
                  : 'pb-[calc(0.375rem+env(safe-area-inset-bottom))]'
              }`}
            >
              <div className="ca-live-shell flex flex-wrap items-center justify-between gap-1.5">
                <Button
                  variant="secondary"
                  onClick={handleJumpToComposer}
                  className="min-w-0 flex-1 !min-h-[48px] !px-2.5 !py-1 !text-xs leading-tight"
                >
                  {t('live.typeQuestionButton')}
                </Button>
                <Button
                  variant="destructive"
                  disabled={!canEndCall}
                  onClick={() => setEndDialogOpen(true)}
                  className="min-w-0 flex-1 !min-h-[48px] !px-2.5 !py-1 !text-xs leading-tight"
                >
                  <PhoneIcon size={16} />
                  <span>
                    {call.state === 'ending' || endCallMutation.isPending
                      ? t('live.endingCallButton')
                      : t('live.endCallButton')}
                  </span>
                </Button>
              </div>
            </div>
          ) : null}
        </>
      ) : null}

      <BookingLeaveGuard
        active={Boolean(
          !isTerminal &&
            call.booking &&
            (call.booking.status === 'requested' ||
              call.booking.status === 'offered' ||
              call.booking.status === 'booking'),
        )}
      />

      {endConfirmationDialog}
    </div>
  )
}

export default LiveCallScreen
