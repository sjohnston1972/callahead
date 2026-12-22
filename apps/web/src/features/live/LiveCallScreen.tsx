import { LiveActions } from './LiveActions'
import { LiveTranscript } from './LiveTranscript'
import { useLiveConnection } from './useLiveConnection'
import { LanguageFlag } from '../../ui'
import { useMutation } from '@tanstack/react-query'
import type { TFunction } from 'i18next'
import { useCallback, useEffect, useRef } from 'react'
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
  formatWait,
  generateClientId,
} from '../../lib/format'
import {
  AlertIcon,
  Button,
  Dialog,
  EmptyState,
  ErrorNotice,
  getLoadErrorMessage,
  LinkButton,
  PhoneIcon,
  StatusBadge,
} from '../../ui'
import { resolveFollowUpResponseStatus, type LiveFollowUpItem } from './liveCallReducer'

class OfflineMutationError extends Error {
  constructor() {
    super('Browser is offline')
    this.name = 'OfflineMutationError'
  }
}

export interface LiveCallScreenProps {
  streamAdapter?: CallStreamAdapter
}

function isDefiniteFollowUpRejection(error: unknown): boolean {
  if (error instanceof OfflineMutationError) return true
  if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
    return true
  }
  return false
}

function getFollowUpRejectionMessage(error: unknown, t: TFunction): string {
  if (error instanceof ApiError) {
    if (error.code === 'question_limit') {
      return t('live.followUpQuestionLimit')
    }
    if (error.code === 'rate_limited') {
      return error.retryAfterSeconds
        ? t('live.followUpRateLimited', { wait: formatWait(error.retryAfterSeconds) })
        : t('live.followUpRateLimitedGeneric')
    }
    if (error.status === 409 || error.code === 'conflict') {
      return t('live.followUpNotConnectedError')
    }
    if (error.status === 401 || error.code === 'sign_in_required') {
      return t('errors.signInRequired')
    }
    if (error.status === 403) {
      return error.sessionRefreshed ? t('errors.sessionRefreshedRetry') : t('errors.forbidden')
    }
    const trimmed = error.message.trim()
    if (trimmed && !/^Request failed with status \d+$/.test(trimmed)) {
      return trimmed
    }
    if (error.status === 400 || error.code === 'invalid_request') {
      return t('live.followUpInvalidError')
    }
  }
  return t('live.followUpStatusNotSent')
}

/**
 * After a follow-up is accepted, removes the sent question from the start of the
 * composer box and keeps any new words typed while it was in flight.
 * `onlyAdded`: the sent words stood in the box all the time. If they were cleared or changed,
 * what is there now is a new question, even when it begins in the same way.
 */
function stripSentFollowUpPrefix(current: string, sentText: string, onlyAdded: boolean): string {
  const trimmedStart = current.trimStart()
  if (!onlyAdded || !trimmedStart.startsWith(sentText)) return current
  const rest = trimmedStart.slice(sentText.length)
  // "Is the oil" is not the start of "Is the oily fish grilled?".
  return rest === '' || /^\s/.test(rest) ? rest.trimStart() : current
}

/**
 * Keyed wrapper (Finding 3): changing the route call ID completely remounts the
 * live call view so reducer state, drafts, dialogs, streams, and requests reset together.
 */
export function LiveCallScreen({ streamAdapter = defaultCallStreamAdapter }: LiveCallScreenProps) {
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
      sessionQuery={sessionQuery}
    />
  )
}

interface LiveCallScreenContentProps {
  callId: string
  streamAdapter: CallStreamAdapter
  sessionQuery: ReturnType<typeof useSessionQuery>
}

function LiveCallScreenContent({
  callId,
  streamAdapter,
  sessionQuery,
}: LiveCallScreenContentProps) {
  const model = useLiveConnection({ callId, streamAdapter, sessionQuery })
  const {
    t,
    session,
    call,
    dispatch,
    streamStatus,
    announcementsPaused,
    waveSpeaking,
    captionAnnouncements,
    stateAnnouncement,
    followUpAnnouncement,
    elapsedSeconds,
    followUpText,
    setFollowUpText,
    setFollowUpError,
    questionLimitReached,
    setQuestionLimitReached,
    unsentOnCallEnd,
    viewSummaryLinkRef,
    draftClientMessageIdRef,
    isSendingFollowUpRef,
    followUpTextareaRef,
    composerOpen,
    endDialogOpen,
    setEndDialogOpen,
    endCallError,
    setEndCallError,
    recoveryEndingRequested,
    setRecoveryEndingRequested,
    bookingAnswerError,
    setBookingAnswerError,
    endIdempotencyKeyRef,
    streamStatusRef,
    callRef,
    snapshotQuery,
    isTerminal,
  } = model
  /** The question being sent, and whether its words have stood in the box ever since. */
  const sentBoxRef = useRef<{ clientMessageId: string; text: string; onlyAdded: boolean } | null>(null)
  useEffect(() => {
    const box = sentBoxRef.current
    if (box && !followUpText.trimStart().startsWith(box.text)) box.onlyAdded = false
  }, [followUpText])
  const followUpMutation = useMutation({
    // Never queue follow-ups for silent offline replay (Finding 5).
    networkMode: 'always',
    retry: false,
    mutationFn: async (vars: {
      clientMessageId: string
      text: string
      reconcileFirst?: boolean
      fromComposer?: boolean
    }) => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        throw new OfflineMutationError()
      }

      // Before retrying an uncertain send, check snapshot to see if server already accepted/spoke it.
      if (vars.reconcileFirst) {
        try {
          const {
            snapshot: fresh,
            serverTimeMs,
            receivedAtMs,
          } = await getCallSnapshotWithMeta(callId)
          if (fresh.id === callId) {
            dispatch({ type: 'hydrate_snapshot', snapshot: fresh, serverTimeMs, receivedAtMs })
            const existingOnServer = fresh.followUps.find(
              (f) => f.clientMessageId === vars.clientMessageId,
            )
            if (existingOnServer) {
              return {
                messageId: existingOnServer.messageId,
                status: existingOnServer.status,
                ...(existingOnServer.reason !== undefined ? { reason: existingOnServer.reason } : {}),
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
        reason: response.reason,
      })

      // Remove the sent text from the start of the box once accepted or spoken, keeping any
      // new words typed while sending; leave the box untouched if edited in another way,
      // and preserve draft text if the server confirmed 'failed' (Finding 6 / #45 / #48).
      const wasDraft = draftClientMessageIdRef.current === vars.clientMessageId
      if (wasDraft) {
        draftClientMessageIdRef.current = null
      }
      if (resolvedStatus !== 'failed' && (vars.fromComposer || wasDraft)) {
        const box = sentBoxRef.current
        const onlyAdded = box?.clientMessageId === vars.clientMessageId && box.onlyAdded
        setFollowUpText((current) => stripSentFollowUpPrefix(current, vars.text, onlyAdded))
      }
    },
    onError: (error, vars) => {
      if (error instanceof OfflineMutationError) {
        dispatch({ type: 'follow_up_not_sent', clientMessageId: vars.clientMessageId })
        setFollowUpError(t('live.followUpOfflineError'))
        return
      }

      if (isDefiniteFollowUpRejection(error)) {
        if (error instanceof ApiError && error.code === 'question_limit') {
          setQuestionLimitReached(true)
        }
        const reason = getFollowUpRejectionMessage(error, t)
        dispatch({
          type: 'follow_up_not_sent',
          clientMessageId: vars.clientMessageId,
          reason,
        })
        setFollowUpError(reason)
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
    if (
      !call ||
      call.state !== 'connected' ||
      questionLimitReached ||
      isSendingFollowUpRef.current ||
      followUpMutation.isPending
    ) {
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

    // Keep keyboard focus inside the text box while sending so typing is never lost (#45).
    followUpTextareaRef.current?.focus()
    isSendingFollowUpRef.current = true
    sentBoxRef.current = { clientMessageId, text: trimmed, onlyAdded: true }
    followUpMutation.mutate({
      clientMessageId,
      text: trimmed,
      reconcileFirst: existing?.status === 'uncertain',
      fromComposer: true,
    })
  }

  function handleRetryUncertainOrNotSentFollowUp(item: LiveFollowUpItem) {
    if (
      !call ||
      call.state !== 'connected' ||
      questionLimitReached ||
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
      questionLimitReached ||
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
                session?.user?.isDemo ? (
                  <LinkButton to="/demo" variant="primary">
                    {t('calls.tryDemoCall')}
                  </LinkButton>
                ) : (
                  <LinkButton to="/" variant="primary">
                    {t('placeholders.backToExplore')}
                  </LinkButton>
                )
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
                message={getLoadErrorMessage(snapshotQuery.error, t)}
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

      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid="live-followup-announcements"
        className="sr-only"
      >
        {followUpAnnouncement ? (
          <span key={followUpAnnouncement.id}>{followUpAnnouncement.text}</span>
        ) : null}
      </div>

      <div className={'ca-live-shell flex-1 px-5 ' + (composerOpen ? 'composing' : '')}>
        <section aria-label={t('live.heading')}>
          <h1 tabIndex={-1}>{t('live.heading')}</h1>
          <div className="flex flex-wrap items-center justify-between gap-1">
            <strong className="text-2xl">{call.branch.name}</strong>
            {callKindLabel && <StatusBadge label={callKindLabel} tone="selected" icon="info" />}
          </div>
          <div
            aria-hidden="true"
            data-testid="live-sound-wave"
            data-speaking={String(waveSpeaking)}
            className={'wave ' + (waveSpeaking ? 'speaking' : '')}
          >
            {[6, 8, 14, 22, 36, 22, 14, 34, 42, 54, 38, 16, 24, 14, 30, 20, 12, 8, 6].map(
              (height, i) => (
                <i
                  key={i}
                  style={{
                    height: waveSpeaking ? (height / 54) * 100 + '%' : 5,
                    animationDelay: -i * 0.17 + 's',
                  }}
                />
              ),
            )}
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2 text-sm">
            {showElapsedTimer && (
              <span
                aria-label={t('live.elapsedLabel')}
                className="rounded-full bg-section-band px-5 text-xl font-bold tabular-nums"
              >
                {formatElapsedSeconds(elapsedSeconds)}
              </span>
            )}
            <strong>{t(`callState.${call.state}`)}</strong>
            {call.statusDetail && <span>{call.statusDetail}</span>}
          </div>
          <div className="mt-2 flex items-center gap-3 rounded-xl bg-section-band px-3 py-2 font-bold">
            <LanguageFlag locale={call.spokenLang} />
            <span className="sr-only">
              {t('live.languagePair', {
                spoken: formatLanguageName(call.spokenLang),
                reading: formatLanguageName(call.readingLang),
              })}
            </span>
            <span aria-hidden="true">
              {formatLanguageName(call.spokenLang).split(' (')[0]} →{' '}
              {formatLanguageName(call.readingLang).split(' (')[0]}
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

          {/* Preserved draft/in-flight question if the call ended while typing or sending (#45) */}
          {isTerminal && unsentOnCallEnd ? (
            <div
              role="alert"
              data-testid="live-unsent-on-end"
              className="mt-2.5 space-y-1.5 rounded-xl border border-unknown-text/40 bg-unknown px-3.5 py-2.5 text-sm text-unknown-text"
            >
              <p className="m-0 font-bold">{t('live.followUpCallEndedUnsent')}</p>
              <p className="m-0 rounded-lg bg-canvas px-3 py-2 text-ink">{unsentOnCallEnd}</p>
            </div>
          ) : null}

          {/* Terminal CTA to view Call summary */}
          {isTerminal ? (
            <div className="mt-2.5">
              <LinkButton
                ref={viewSummaryLinkRef}
                to={`/calls/${call.callId}`}
                variant="primary"
                fullWidth
              >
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
        <LiveTranscript
          model={model}
          canSendFollowUp={canSendFollowUp}
          sending={followUpMutation.isPending}
          handleRetryUncertainOrNotSentFollowUp={handleRetryUncertainOrNotSentFollowUp}
          handleResendConfirmedFailedFollowUp={handleResendConfirmedFailedFollowUp}
        />
      </div>

      {!isTerminal && (
        <LiveActions
          model={model}
          canSendFollowUp={canSendFollowUp}
          canEndCall={canEndCall}
          sending={followUpMutation.isPending}
          ending={endCallMutation.isPending}
          handleSubmitFollowUp={handleSubmitFollowUp}
        />
      )}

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
