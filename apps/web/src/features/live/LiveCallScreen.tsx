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
  ApiError,
  defaultCallStreamAdapter,
  endCall,
  getCallSnapshot,
  queryKeys,
  sendFollowUp,
  useSessionQuery,
  type CallStreamAdapter,
} from '../../api'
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
import { liveCallReducer, type LiveFollowUpItem } from './liveCallReducer'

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
      ? caption.original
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
  return <LiveCallScreenContent key={callId} callId={callId} streamAdapter={streamAdapter} />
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

  // End-call dialog state (shared with initial-load recovery screen)
  const [endDialogOpen, setEndDialogOpen] = useState(false)
  const [endCallError, setEndCallError] = useState<string | null>(null)
  const [recoveryEndingRequested, setRecoveryEndingRequested] = useState(false)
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

  const snapshotQuery = useQuery({
    queryKey: queryKeys.callSnapshot(callId),
    queryFn: ({ signal }) => getCallSnapshot(callId, signal),
    enabled: Boolean(callId),
    refetchOnMount: 'always',
  })

  // Hydrate reducer state whenever snapshot query data arrives for this callId.
  useEffect(() => {
    const snapshot = snapshotQuery.data
    if (!snapshot || snapshot.id !== callId) return
    dispatch({ type: 'hydrate_snapshot', snapshot })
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
      const fresh = await getCallSnapshot(callId, controller.signal)
      if (controller.signal.aborted) return
      if (fresh.id !== callId || !isTerminalState(fresh.state)) {
        // Server has not yet returned a terminal snapshot; never display provisional answers.
        setTerminalRefreshStatus('error')
        return
      }
      dispatch({ type: 'hydrate_snapshot', snapshot: fresh })
      queryClient.setQueryData(queryKeys.callSnapshot(callId), fresh)
      setTerminalRefreshStatus('loaded')
      void queryClient.invalidateQueries({ queryKey: queryKeys.session() })
    } catch {
      if (controller.signal.aborted) return
      setTerminalRefreshStatus('error')
    }
  }, [callId, queryClient])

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
        dispatch({ type: 'apply_event', event })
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
          const fresh = await getCallSnapshot(callId, inFlightController.signal)
          if (cancelled || inFlightController.signal.aborted) return
          if (streamStatusRef.current !== 'reconnecting' && !isTerminalState(fresh.state)) {
            return
          }
          if (fresh.id === callId) {
            dispatch({ type: 'hydrate_snapshot', snapshot: fresh })
            if (isTerminalState(fresh.state)) {
              queryClient.setQueryData(queryKeys.callSnapshot(callId), fresh)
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
  }, [callLoaded, callId, isTerminal, queryClient, streamStatus])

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
          const fresh = await getCallSnapshot(callId)
          if (fresh.id === callId) {
            dispatch({ type: 'hydrate_snapshot', snapshot: fresh })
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
      const bufferedStatus = callRef.current?.pendingMessageEvents[response.messageId]?.status
      const resolvedStatus = bufferedStatus ?? response.status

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
          void getCallSnapshot(callId)
            .then((fresh) => {
              if (fresh.id === callId) {
                dispatch({ type: 'hydrate_snapshot', snapshot: fresh })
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
                    <LinkButton to="/sign-in" variant="primary">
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

  return (
    <div className="mx-auto max-w-[680px] px-5 pt-5 pb-6 md:pb-12">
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

      {/* Header: Live call, venue name, and call kind label (demo/simulated only; real has none) */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h1 tabIndex={-1} className="m-0">
            <span className="block">{t('live.heading')}</span>
            <span className="mt-0.5 block text-2xl font-bold text-ink-secondary">
              {call.branch.name}
            </span>
          </h1>
        </div>
        {callKindLabel ? (
          <StatusBadge label={callKindLabel} tone="selected" icon="info" />
        ) : null}
      </div>

      {/* Status, elapsed timer (outside live regions), and language pair */}
      <section
        aria-label={t('live.heading')}
        className="ca-card mt-4 space-y-3 rounded-2xl border border-border-subtle bg-surface p-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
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
              <span className="text-sm font-semibold text-ink-secondary">{call.statusDetail}</span>
            ) : null}
          </div>

          {showElapsedTimer ? (
            <div
              aria-label={t('live.elapsedLabel')}
              className="rounded-full bg-section-band px-3.5 py-1 text-base font-bold tabular-nums text-ink"
            >
              {formatElapsedSeconds(elapsedSeconds)}
            </div>
          ) : null}
        </div>

        {call.state === 'queued' && call.scheduledFor ? (
          <p className="m-0 rounded-xl bg-selected px-3.5 py-2 text-sm font-semibold text-selected-text">
            {t('callState.scheduledFor', {
              time: formatLocalDateTime(call.scheduledFor, call.branch.timeZone),
            })}
          </p>
        ) : null}

        <div className="ca-band flex flex-wrap items-center justify-between gap-2 rounded-xl bg-section-band px-3.5 py-2 text-sm font-bold text-ink">
          <span>
            {t('live.languagePair', {
              spoken: formatLanguageName(call.spokenLang),
              reading: formatLanguageName(call.readingLang),
            })}
          </span>
        </div>

        {/* Disconnect / Reconnecting banner: keeps all captions and End call available */}
        {streamStatus === 'reconnecting' && !isTerminal ? (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-xl border border-unknown-text/40 bg-unknown px-3.5 py-2.5 text-unknown-text"
          >
            <AlertIcon size={18} className="mt-0.5 shrink-0" />
            <div className="min-w-0 text-sm">
              <p className="m-0 font-bold">{t('live.reconnectingTitle')}</p>
              <p className="m-0 font-medium">{t('live.reconnectingBody')}</p>
            </div>
          </div>
        ) : null}

        {endCallError ? (
          <div
            role="alert"
            className="rounded-xl border border-destructive/40 bg-canvas px-3.5 py-2.5 text-sm font-semibold text-destructive"
          >
            {endCallError}
          </div>
        ) : null}

        {/* Terminal CTA to view Call summary */}
        {isTerminal ? (
          <div className="pt-1">
            <LinkButton to={`/calls/${call.callId}`} variant="primary" fullWidth>
              {t('live.viewSummaryButton')}
            </LinkButton>
          </div>
        ) : null}
      </section>

      {/* Live captions section */}
      <section aria-labelledby="live-captions-heading" className="mt-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="live-captions-heading" className="m-0">
            {t('live.captionsHeading')}
          </h2>
          <Button
            variant="secondary"
            aria-pressed={announcementsPaused}
            onClick={() => setAnnouncementsPaused((paused) => !paused)}
          >
            {announcementsPaused ? t('live.resumeAnnouncements') : t('live.pauseAnnouncements')}
          </Button>
        </div>

        {announcementsPaused ? (
          <p className="m-0 rounded-xl bg-surface-subtle px-3.5 py-2 text-sm font-medium text-ink-secondary">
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
            className="ca-card max-h-[52vh] min-h-[240px] space-y-3 overflow-y-auto rounded-2xl border border-border-subtle bg-surface p-4"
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
                    className={`rounded-2xl border px-3.5 py-3 ${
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
                      lang={caption.originalLang}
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
                      {caption.original}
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

      {/* Answers section:
          - While active: show provisional findings with every caveat and a plain note that they are not checked yet (Finding 1).
          - Once terminal: HIDE provisional findings until an authoritative terminal snapshot loads (Finding 2).
            If loading the terminal snapshot fails, hide answers completely, explain why, and offer "Try again". */}
      {isTerminal && !terminalSnapshotLoaded ? (
        <section aria-labelledby="findings-terminal-status-heading" className="mt-5 space-y-2.5">
          <div className="ca-band rounded-xl bg-section-band px-4 py-2">
            <h2 id="findings-terminal-status-heading" className="m-0 text-base font-bold text-ink">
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
      ) : call.findings.length > 0 ? (
        <section aria-labelledby="findings-so-far-heading" className="mt-5 space-y-2.5">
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
                      <StatusBadge label={t('summary.statusUnsure')} tone="unknown" icon="info" />
                    ) : null}
                    {finding.status === 'no_answer' ? (
                      <StatusBadge label={t('summary.statusNoAnswer')} tone="neutral" icon="info" />
                    ) : null}
                    {finding.status === 'not_asked' ? (
                      <StatusBadge label={t('summary.statusNotAsked')} tone="neutral" icon="none" />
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
        </section>
      ) : null}

      {/* Typed follow-up question composer (only allowed while connected) */}
      <section
        aria-labelledby="follow-up-heading"
        className="ca-card mt-5 space-y-3 rounded-2xl border border-border-subtle bg-surface p-4"
      >
        <h2 id="follow-up-heading" className="m-0 text-lg font-bold text-ink">
          {t('live.followUpHeading')}
        </h2>

        <form onSubmit={handleSubmitFollowUp} className="space-y-2.5">
          <label htmlFor="follow-up-input" className="block text-sm font-semibold text-ink">
            {t('live.followUpLabel')}
          </label>
          <textarea
            id="follow-up-input"
            rows={2}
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
            className="w-full rounded-xl border border-border-control bg-canvas px-3.5 py-2.5 text-base text-ink placeholder:text-ink-secondary disabled:opacity-60"
          />

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-secondary">
            <span id="follow-up-hint">
              {canSendFollowUp
                ? t('live.followUpHint', { max: FOLLOW_UP_MAX_LENGTH })
                : t('live.followUpUnavailable')}
            </span>
            <span id="follow-up-count" className="font-semibold">
              {t('ask.characterCount', {
                count: followUpText.length,
                max: FOLLOW_UP_MAX_LENGTH,
              })}
            </span>
          </div>

          {followUpError ? (
            <p
              role="alert"
              className="m-0 rounded-xl border border-destructive/40 bg-canvas px-3 py-2 text-sm font-semibold text-destructive"
            >
              {followUpError}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <Button
              type="submit"
              variant="primary"
              disabled={
                !canSendFollowUp ||
                followUpMutation.isPending ||
                followUpText.trim().length === 0
              }
            >
              {followUpMutation.isPending ? t('live.followUpSending') : t('live.followUpSend')}
            </Button>

            {!isTerminal ? (
              <Button
                variant="destructive"
                disabled={!canEndCall}
                onClick={() => setEndDialogOpen(true)}
              >
                <PhoneIcon size={18} />
                <span>
                  {call.state === 'ending' || endCallMutation.isPending
                    ? t('live.endingCallButton')
                    : t('live.endCallButton')}
                </span>
              </Button>
            ) : null}
          </div>
        </form>

        {/* List of sent follow-ups with status in words */}
        {call.followUps.length > 0 ? (
          <div className="border-t border-border-subtle pt-3">
            <h3 className="mt-0 mb-2 text-sm font-bold text-ink-secondary">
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
          </div>
        ) : null}
      </section>

      {endConfirmationDialog}
    </div>
  )
}

export default LiveCallScreen
