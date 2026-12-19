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

export function LiveCallScreen({
  streamAdapter = defaultCallStreamAdapter,
}: LiveCallScreenProps) {
  const { id: callId = '' } = useParams()
  const { t } = useTranslation()
  const queryClient = useQueryClient()

  // Keep session query warm so CSRF token is available for follow-ups and End call.
  useSessionQuery()

  const [call, dispatch] = useReducer(liveCallReducer, null)
  const [streamStatus, setStreamStatus] = useState<'idle' | 'connected' | 'reconnecting'>('idle')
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

  // End-call dialog state
  const [endDialogOpen, setEndDialogOpen] = useState(false)
  const [endCallError, setEndCallError] = useState<string | null>(null)
  const endIdempotencyKeyRef = useRef<string | null>(null)

  // Refs for scroll, stream seq, and deduplicated screen reader announcements
  const captionsScrollRef = useRef<HTMLDivElement>(null)
  const userScrolledUpRef = useRef(false)
  const lastSeqRef = useRef(0)
  const announcedUtterancesRef = useRef<Set<string>>(new Set())
  const previousStateKeyRef = useRef<string | null>(null)
  const previousCaptionSignatureRef = useRef<string>('')
  const reconnectingNotifiedRef = useRef(false)
  const hydratedInitialCallIdRef = useRef<string | null>(null)

  const snapshotQuery = useQuery({
    queryKey: queryKeys.callSnapshot(callId),
    queryFn: ({ signal }) => getCallSnapshot(callId, signal),
    enabled: Boolean(callId),
  })

  // Hydrate reducer state whenever snapshot data arrives.
  useEffect(() => {
    const snapshot = snapshotQuery.data
    if (!snapshot) return

    // On initial hydration of a call, seed already-present final captions into announced set
    // if the call is already terminal (or announce them once if active).
    if (hydratedInitialCallIdRef.current !== snapshot.id) {
      hydratedInitialCallIdRef.current = snapshot.id
      announcedUtterancesRef.current = new Set()
      setCaptionAnnouncements([])
      setStateAnnouncement('')
      previousStateKeyRef.current = null
      endIdempotencyKeyRef.current = null
      draftClientMessageIdRef.current = null
    }

    dispatch({ type: 'hydrate_snapshot', snapshot })
  }, [snapshotQuery.data])

  // Keep latest seq in a ref so reconnect / polling always knows our current position.
  useEffect(() => {
    if (call) {
      lastSeqRef.current = call.lastSeq
    }
  }, [call])

  const callLoaded = call !== null && call.callId === callId
  const callState = call?.state
  const isTerminal = callState ? isTerminalState(callState) : false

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

  // If disconnected for a longer gap (5s), reload the snapshot every 5s while active.
  useEffect(() => {
    if (!callLoaded || !callId || isTerminal || streamStatus !== 'reconnecting') {
      return
    }

    const timer = window.setInterval(() => {
      void getCallSnapshot(callId)
        .then((fresh) => {
          dispatch({ type: 'hydrate_snapshot', snapshot: fresh })
          queryClient.setQueryData(queryKeys.callSnapshot(callId), fresh)
        })
        .catch(() => {
          // Stay in reconnecting state and keep existing captions intact.
        })
    }, SNAPSHOT_FALLBACK_POLL_MS)

    return () => {
      window.clearInterval(timer)
    }
  }, [callLoaded, callId, isTerminal, queryClient, streamStatus])

  // When the call reaches a terminal state, refresh snapshot & session cache (clearing active call banner).
  useEffect(() => {
    if (!callLoaded || !callId || !isTerminal) return
    void queryClient.invalidateQueries({ queryKey: queryKeys.callSnapshot(callId) })
    void queryClient.invalidateQueries({ queryKey: queryKeys.session() })
  }, [callLoaded, callId, isTerminal, queryClient])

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

  // Announce ONLY final captions once their translation is ready, and NEVER the same utteranceId twice.
  // Interim captions (final === false) are NEVER announced.
  useEffect(() => {
    if (!call) return

    const newlyReady: CaptionAnnouncement[] = []
    for (const caption of call.captions) {
      if (!caption.final) continue
      if (caption.translationStatus === 'pending') continue
      if (announcedUtterancesRef.current.has(caption.utteranceId)) continue

      announcedUtterancesRef.current.add(caption.utteranceId)
      newlyReady.push({
        id: caption.utteranceId,
        text: formatCaptionAnnouncement(caption, t),
      })
    }

    if (newlyReady.length > 0) {
      setCaptionAnnouncements((prev) => [...prev, ...newlyReady])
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
    mutationFn: async (vars: { clientMessageId: string; text: string }) => {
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
      dispatch({
        type: 'follow_up_accepted',
        clientMessageId: vars.clientMessageId,
        messageId: response.messageId,
        status: response.status,
      })
      // Clear draft only after acceptance so failed sends preserve user text & clientMessageId.
      if (draftClientMessageIdRef.current === vars.clientMessageId) {
        draftClientMessageIdRef.current = null
        setFollowUpText('')
      }
    },
    onError: (error, vars) => {
      dispatch({ type: 'follow_up_send_failed', clientMessageId: vars.clientMessageId })
      if (error instanceof ApiError && error.status === 403 && error.sessionRefreshed) {
        setFollowUpError(t('errors.sessionRefreshedRetry'))
        return
      }
      setFollowUpError(t('live.followUpSendError'))
    },
  })

  const endCallMutation = useMutation({
    mutationFn: async () => {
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
      dispatch({ type: 'ending_requested' })
      // Trigger a quick snapshot poll if stream is currently reconnecting.
      if (streamStatus === 'reconnecting') {
        void getCallSnapshot(callId)
          .then((fresh) => {
            dispatch({ type: 'hydrate_snapshot', snapshot: fresh })
          })
          .catch(() => undefined)
      }
    },
    onError: (error) => {
      setEndDialogOpen(false)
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
    if (!call || call.state !== 'connected' || followUpMutation.isPending) return
    const trimmed = followUpText.trim()
    if (!trimmed) return

    if (!draftClientMessageIdRef.current) {
      draftClientMessageIdRef.current = generateClientId('msg')
    }
    const clientMessageId = draftClientMessageIdRef.current

    // Prevent resending an already accepted or spoken message.
    const existing = call.followUps.find((f) => f.clientMessageId === clientMessageId)
    if (existing && (existing.status === 'accepted' || existing.status === 'spoken')) {
      return
    }

    followUpMutation.mutate({ clientMessageId, text: trimmed })
  }

  function handleRetryFollowUp(item: LiveFollowUpItem) {
    if (!call || call.state !== 'connected' || followUpMutation.isPending || !item.text) return
    // Reuse exact same clientMessageId on retry!
    followUpMutation.mutate({ clientMessageId: item.clientMessageId, text: item.text })
  }

  if (snapshotQuery.isPending && !call) {
    return (
      <div className="mx-auto max-w-[680px] px-5 pt-5">
        <h1 tabIndex={-1} data-route-loading="true" className="m-0">
          {t('live.heading')}
        </h1>
        <p className="mt-4 text-base text-ink-secondary">{t('live.loading')}</p>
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
        <div className="mt-5">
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
            <ErrorNotice
              title={t('live.errorTitle')}
              message={isUnauthorized ? t('errors.signInRequired') : t('live.errorTitle')}
              action={
                isUnauthorized ? (
                  <LinkButton to="/sign-in" variant="primary">
                    {t('common.signIn')}
                  </LinkButton>
                ) : undefined
              }
              onRetry={() => {
                void snapshotQuery.refetch()
              }}
            />
          )}
        </div>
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
    }
  }

  return (
    <div className="mx-auto max-w-[680px] px-5 pt-5 pb-6 md:pb-12">
      {/* Dedicated screen reader live regions: polite log for final captions + separate status for call state.
          Elapsed timer is NEVER inside these regions. */}
      <div
        role="log"
        aria-live={announcementsPaused ? 'off' : 'polite'}
        aria-relevant="additions"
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

      {/* Live answers gathered so far */}
      {call.findings.length > 0 ? (
        <section aria-labelledby="findings-so-far-heading" className="mt-5 space-y-2.5">
          <div className="ca-band rounded-xl bg-section-band px-4 py-2">
            <h2 id="findings-so-far-heading" className="m-0 text-base font-bold text-ink">
              {t('live.findingsSoFarHeading')}
            </h2>
          </div>
          <div className="ca-card divide-y divide-border-subtle rounded-2xl border border-border-subtle bg-surface px-4 py-2">
            {call.findings.map((finding) => {
              const topicLabel =
                finding.questionId === 'custom'
                  ? t('summary.customQuestionTopic')
                  : TOPICS[finding.questionId].label
              return (
                <div key={finding.id} className="py-2.5">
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
              // Keep clientMessageId only when retrying the exact same failed message;
              // changing the message text creates a new clientMessageId on send.
              if (draftClientMessageIdRef.current) {
                const existing = call.followUps.find(
                  (f) => f.clientMessageId === draftClientMessageIdRef.current,
                )
                if (!existing || existing.text !== nextValue.trim()) {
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
                      {item.status === 'failed' ? (
                        <AlertIcon size={14} className="text-destructive" />
                      ) : (
                        <InfoIcon size={14} className="text-action" />
                      )}
                      <span>{getFollowUpStatusLabel(item.status)}</span>
                    </span>

                    {item.status === 'failed' && canSendFollowUp && item.text ? (
                      <Button
                        variant="secondary"
                        disabled={followUpMutation.isPending}
                        onClick={() => handleRetryFollowUp(item)}
                      >
                        {t('live.followUpRetryButton')}
                      </Button>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </section>

      {/* Confirmation dialog before ending the call */}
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
    </div>
  )
}

export default LiveCallScreen
