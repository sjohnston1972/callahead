import { outcome } from './outcome'
import { TopicIcon, TopicRow, StickyActions, SectionBand } from '../../ui'
import {
  isTerminalState,
  TOPICS,
  type CallListResponse,
  type CallSnapshot,
  type Finding,
  type SessionResponse,
  type Topic,
} from '@callahead/contract'
import {
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
} from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate, useParams } from 'react-router'
import {
  ApiError,
  buildSignInPath,
  deleteCall,
  getAuthEpoch,
  getCallSnapshot,
  getCsrfToken,
  getSessionScope,
  queryKeys,
  refreshSession,
  useSessionQuery,
} from '../../api'
import { BookingResult } from '../booking/BookingResult'
import { useCallSessionMemory } from '../../app/CallSessionMemoryContext'
import {
  formatLanguageName,
  formatLocalDateTime,
  hasSevereAllergyTopic,
  isInPast,
  isOlderThan90Days,
} from '../../lib/format'
import {
  AlertIcon,
  Button,
  Dialog,
  DocumentIcon,
  EmptyState,
  ErrorNotice,
  getLoadErrorMessage,
  InfoIcon,
  LinkButton,
  PhoneIcon,
  StatusBadge,
} from '../../ui'

function getUnresolvedTopics(snapshot: CallSnapshot): Topic[] {
  const answeredTopics = new Set<string>(
    snapshot.findings
      .filter((f) => f.status === 'answered' && f.questionId !== 'custom')
      .map((f) => f.questionId),
  )
  const unresolved = snapshot.questionIds.filter((topic) => !answeredTopics.has(topic))
  return unresolved.length > 0 ? unresolved : [...snapshot.questionIds]
}

function removeCallFromListCaches(queryClient: QueryClient, callId: string): void {
  queryClient.setQueriesData<InfiniteData<CallListResponse> | CallListResponse>(
    { queryKey: ['calls', 'list'] },
    (existing) => {
      if (!existing) return existing
      if ('pages' in existing && Array.isArray(existing.pages)) {
        let changed = false
        const pages = existing.pages.map((page) => {
          const nextCalls = page.calls.filter((call) => call.id !== callId)
          if (nextCalls.length === page.calls.length) return page
          changed = true
          return { ...page, calls: nextCalls }
        })
        return changed ? { ...existing, pages } : existing
      }
      if ('calls' in existing && Array.isArray(existing.calls)) {
        const nextCalls = existing.calls.filter((call) => call.id !== callId)
        if (nextCalls.length === existing.calls.length) return existing
        return { ...existing, calls: nextCalls }
      }
      return existing
    },
  )
}

export function CallSummaryScreen() {
  const { id: callId = '' } = useParams()
  const { t } = useTranslation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { setAskPreselect } = useCallSessionMemory()

  // Keep session warm so navigation/banner and session-scoped query keys stay consistent.
  const sessionQuery = useSessionQuery()
  const sessionScope = getSessionScope(sessionQuery.data)
  const emailPollStartedAtRef = useRef<number | null>(null)
  const deleteCancelRef = useRef<HTMLButtonElement>(null)
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false)
  const [deleteError, setDeleteError] = useState<{
    message: string
    requiresSignIn: boolean
  } | null>(null)

  const snapshotQuery = useQuery({
    queryKey: queryKeys.callSnapshot(sessionScope, callId),
    queryFn: ({ signal }) => getCallSnapshot(callId, signal),
    enabled: Boolean(callId) && !sessionQuery.isPending,
    refetchOnMount: 'always',
    // Poll while confirmation email is still sending (or booking check still running), for at most 30 seconds.
    refetchInterval: (query) => {
      const booking = query.state.data?.booking
      const shouldPoll = booking?.emailStatus === 'sending' || booking?.status === 'checking'
      if (!shouldPoll) {
        emailPollStartedAtRef.current = null
        return false
      }
      const now = Date.now()
      if (emailPollStartedAtRef.current === null) {
        emailPollStartedAtRef.current = now
      }
      if (now - emailPollStartedAtRef.current >= 30_000) {
        return false
      }
      return 3_000
    },
  })

  // Clear the finished call from the cached session straight away (for both demo and real calls)
  // while leaving any different active call untouched.
  const snapshotState = snapshotQuery.data?.state
  const snapshotId = snapshotQuery.data?.id
  const activeSessionCallId = sessionQuery.data?.activeCallId
  useEffect(() => {
    if (!snapshotState || !snapshotId || !isTerminalState(snapshotState)) return
    if (activeSessionCallId !== snapshotId) return
    queryClient.setQueryData<SessionResponse>(queryKeys.session(), (current) => {
      if (!current || current.activeCallId !== snapshotId) return current
      if (getSessionScope(current) !== sessionScope) return current
      return { ...current, activeCallId: null }
    })
    void queryClient.invalidateQueries({ queryKey: queryKeys.session() })
  }, [activeSessionCallId, queryClient, sessionScope, snapshotId, snapshotState])

  const deleteCallMutation = useMutation({
    networkMode: 'always',
    retry: false,
    mutationFn: async (vars: { targetCallId: string; startedEpoch: number }) => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        throw new Error('offline')
      }
      if (!getCsrfToken()) {
        await refreshSession()
      }
      try {
        await deleteCall(vars.targetCallId)
      } catch (error) {
        // A 404 means the call is already gone; treat it as deleted.
        if (error instanceof ApiError && (error.status === 404 || error.code === 'not_found')) {
          return
        }
        throw error
      }
    },
    onMutate: () => {
      setDeleteError(null)
    },
    onSuccess: (_data, vars) => {
      if (getAuthEpoch() !== vars.startedEpoch) return
      setDeleteDialogOpen(false)
      queryClient.removeQueries({
        queryKey: queryKeys.callSnapshot(sessionScope, vars.targetCallId),
      })
      removeCallFromListCaches(queryClient, vars.targetCallId)
      void queryClient.invalidateQueries({ queryKey: ['calls'] })
      void queryClient.invalidateQueries({ queryKey: ['restaurants'] })
      void queryClient.invalidateQueries({ queryKey: queryKeys.session() })
      void navigate('/calls', { replace: true, state: { flashNotice: 'call_deleted' } })
    },
    onError: (error, vars) => {
      if (getAuthEpoch() !== vars.startedEpoch) return
      setDeleteDialogOpen(false)
      if (
        (error instanceof Error && error.message === 'offline') ||
        (typeof navigator !== 'undefined' && navigator.onLine === false)
      ) {
        setDeleteError({ message: t('errors.offlineBody'), requiresSignIn: false })
        return
      }
      if (error instanceof ApiError) {
        if (error.status === 401 || error.code === 'sign_in_required') {
          setDeleteError({ message: t('errors.signInRequired'), requiresSignIn: true })
          return
        }
        if (error.status === 403 || error.code === 'not_allowed') {
          setDeleteError({
            message: error.sessionRefreshed
              ? t('errors.sessionRefreshedRetry')
              : t('errors.forbidden'),
            requiresSignIn: false,
          })
          return
        }
        if (error.status === 409 || error.code === 'conflict') {
          setDeleteError({ message: t('summary.deleteConflictError'), requiresSignIn: false })
          void snapshotQuery.refetch()
          return
        }
        setDeleteError({ message: t('summary.deleteError'), requiresSignIn: false })
        return
      }
      if (error instanceof TypeError) {
        setDeleteError({ message: t('errors.connectionFailedBody'), requiresSignIn: false })
        return
      }
      setDeleteError({ message: t('summary.deleteError'), requiresSignIn: false })
    },
  })

  if (sessionQuery.isPending || snapshotQuery.isPending) {
    return (
      <div className="mx-auto max-w-[680px] px-5 pt-5">
        <h1 tabIndex={-1} data-route-loading="true" className="m-0">
          {t('summary.heading')}
        </h1>
        <p className="mt-4 text-base text-ink-secondary">{t('summary.loading')}</p>
      </div>
    )
  }

  if (snapshotQuery.isError || !snapshotQuery.data) {
    const isNotFound = snapshotQuery.error instanceof ApiError && snapshotQuery.error.status === 404
    const isUnauthorized =
      snapshotQuery.error instanceof ApiError &&
      (snapshotQuery.error.status === 401 || snapshotQuery.error.code === 'sign_in_required')

    return (
      <div className="mx-auto max-w-[680px] px-5 pt-5">
        <h1 tabIndex={-1} className="m-0">
          {isNotFound ? t('summary.notFoundTitle') : t('summary.heading')}
        </h1>
        <div className="mt-5">
          {isNotFound ? (
            <EmptyState
              title={t('summary.notFoundTitle')}
              description={t('summary.notFoundDescription')}
              action={
                sessionQuery.data?.user?.isDemo ? (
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
            <ErrorNotice
              title={t('summary.errorTitle')}
              message={getLoadErrorMessage(snapshotQuery.error, t)}
              action={
                isUnauthorized ? (
                  <LinkButton to={buildSignInPath(`/calls/${callId}`)} variant="primary">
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

  const snapshot = snapshotQuery.data
  const isTerminal = isTerminalState(snapshot.state)
  const isDemoCall = snapshot.kind === 'demo'
  const timestampIso = snapshot.endedAt ?? snapshot.startedAt ?? snapshot.createdAt
  const localDateTime = formatLocalDateTime(timestampIso, snapshot.branch.timeZone)

  const callKindLabel =
    snapshot.kind === 'demo'
      ? t('callKind.demo')
      : snapshot.kind === 'simulated'
        ? t('callKind.simulated')
        : null

  const sharingVisibilityNotice =
    snapshot.sharing.status === 'published'
      ? t('summary.publishedNotice')
      : snapshot.sharing.status === 'withdrawn'
        ? t('summary.withdrawnNotice')
        : t('summary.privateNotice')

  const foodFindings = snapshot.findings.filter(
    (f) => f.questionId !== 'custom' && TOPICS[f.questionId].summaryGroup === 'food',
  )
  const accessFindings = snapshot.findings.filter(
    (f) => f.questionId !== 'custom' && TOPICS[f.questionId].summaryGroup === 'access',
  )
  const customFindings = snapshot.findings.filter((f) => f.questionId === 'custom')

  const isShareableKind = snapshot.kind === 'real'
  const hasShareableFindings =
    isTerminal && isShareableKind && snapshot.findings.some((f) => f.eligibleForSharing)
  const sharingUnavailableMessage =
    snapshot.kind === 'demo'
      ? t('summary.sharingUnavailableDemo')
      : snapshot.kind === 'simulated'
        ? t('summary.sharingUnavailableSimulated')
        : t('summary.sharingUnavailable')
  const severeAllergyAsked = hasSevereAllergyTopic(snapshot.questionIds)
  const unresolvedTopics = getUnresolvedTopics(snapshot)

  const captionsExpired =
    snapshot.captions.length === 0 &&
    (isInPast(snapshot.captionsExpireAt) ||
      (snapshot.captionsExpireAt === undefined &&
        Boolean(snapshot.startedAt) &&
        snapshot.state === 'complete'))

  const bookingCaptionsDeleted = Boolean(
    isTerminal &&
    snapshot.booking &&
    (snapshot.booking.status === 'confirmed' ||
      snapshot.booking.status === 'unconfirmed' ||
      (snapshot.booking.status === 'not_booked' &&
        snapshot.booking.reason !== undefined &&
        [
          'full',
          'deposit',
          'not_by_phone',
          'answer_taken_back',
          'too_many_changes',
          'call_ended',
        ].includes(snapshot.booking.reason))),
  )

  const findingGroups: Array<{ id: string; title: string; items: Finding[] }> = [
    { id: 'food', title: t('summary.groupFood'), items: foodFindings },
    { id: 'access', title: t('summary.groupAccess'), items: accessFindings },
    { id: 'custom', title: t('summary.groupCustom'), items: customFindings },
  ].filter((group) => group.items.length > 0)

  const askAgain = (
    <LinkButton
      to={`/restaurants/${snapshot.branch.id}/ask`}
      onClick={() => {
        setAskPreselect({
          branchId: snapshot.branch.id,
          topics: unresolvedTopics,
        })
      }}
      variant={hasShareableFindings ? 'secondary' : 'primary'}
      fullWidth
    >
      {t('summary.askAgain')}
    </LinkButton>
  )
  function renderFindingItem(finding: Finding) {
    // Finding 10: every custom finding uses the neutral label "Your question" and never
    // attaches snapshot.customQuestion (the server embeds the asked question in finding.text).
    const topicLabel =
      finding.questionId === 'custom'
        ? t('summary.customQuestionTopic')
        : TOPICS[finding.questionId].label
    const questionText =
      finding.questionId === 'custom' ? undefined : TOPICS[finding.questionId].question
    const isOutOfDate = isOlderThan90Days(finding.observedAt)
    const word = outcome(finding)
    return (
      <article
        key={finding.id}
        data-finding-status={finding.status}
        className="finding border-b border-border-subtle"
      >
        <TopicRow
          icon={<TopicIcon topic={finding.questionId} />}
          slot={
            <div className="flex flex-wrap items-center gap-1">
              {word && <span>{t(`result.${word}`)}</span>}
              {isOutOfDate ? (
                <StatusBadge label={t('warnings.outOfDate')} tone="unknown" icon="info" />
              ) : null}
              {finding.status === 'unsure' ? (
                <StatusBadge label={t('summary.statusUnsure')} tone="unknown" icon="info" />
              ) : null}
              {finding.status === 'no_answer' ? (
                <StatusBadge label={t('summary.statusNoAnswer')} tone="neutral" icon="alert" />
              ) : null}
              {finding.status === 'not_asked' ? (
                <StatusBadge label={t('summary.statusNotAsked')} tone="neutral" icon="none" />
              ) : null}
            </div>
          }
        >
          <strong role="heading" aria-level={3}>
            {topicLabel}
          </strong>
        </TopicRow>
        <p className="m-0 text-base font-medium text-ink">{finding.text}</p>

        {finding.status === 'no_answer' ? (
          <p className="m-0 text-sm text-ink-secondary">{t('summary.statusNoAnswerHint')}</p>
        ) : null}
        {finding.status === 'not_asked' ? (
          <p className="m-0 text-sm text-ink-secondary">{t('summary.statusNotAskedHint')}</p>
        ) : null}

        {finding.caveats.length > 0 ? (
          <ul
            aria-label={t('restaurant.caveatsLabel')}
            className="m-0 list-disc space-y-1 pl-5 text-sm text-ink-secondary"
          >
            {finding.caveats.map((caveat, index) => (
              <li key={`${index}-${caveat}`}>{caveat}</li>
            ))}
          </ul>
        ) : null}

        <details>
          <summary className="text-sm text-action">{t('result.question')}</summary>
          {questionText ? (
            <p className="m-0 text-sm text-ink-secondary">
              <span className="font-semibold">{t('summary.questionAskedLabel')}: </span>
              <span>{questionText}</span>
            </p>
          ) : null}
          <p className="m-0 pt-1 text-xs font-semibold text-ink-secondary">
            {t('summary.sourceLabel', { source: t(`summary.source_${finding.source}`) })}
          </p>
        </details>
      </article>
    )
  }

  return (
    <div className="mx-auto max-w-[680px] px-5">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h1 tabIndex={-1} className="m-0">
            <span className="block">{t('summary.heading')}</span>
            <span className="mt-0.5 block text-2xl font-bold text-ink">
              {snapshot.branch.name}
            </span>
          </h1>
        </div>
        {callKindLabel ? <StatusBadge label={callKindLabel} tone="selected" icon="info" /> : null}
      </div>

      {/* Metadata strip: source, absolute local date/time/timezone, sharing visibility notice */}
      <div className="ca-card mt-1 space-y-1 rounded-2xl border border-border-subtle bg-surface p-4 text-sm">
        <p className="m-0 font-semibold text-ink">
          <span>{t('summary.sourceStaffReport')}</span>
          <span aria-hidden="true"> · </span>
          <span>{localDateTime}</span>
        </p>

        {!isTerminal ? (
          <div className="space-y-2.5 rounded-xl bg-selected px-3.5 py-3 text-selected-text">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="font-bold">{t('summary.stillActiveNotice')}</span>
              <LinkButton to={`/calls/${snapshot.id}/live`} variant="primary">
                {t('summary.goToLiveCall')}
              </LinkButton>
            </div>
            <p className="m-0 text-sm font-medium">{t('summary.stillActiveHint')}</p>
          </div>
        ) : null}

        {isTerminal && snapshot.state !== 'complete' ? (
          <div className="flex items-start gap-2.5 rounded-xl border border-unknown-text/35 bg-unknown px-3.5 py-2.5 text-unknown-text">
            <AlertIcon size={18} className="mt-0.5 shrink-0" />
            <div className="min-w-0">
              <p className="m-0 font-bold">{t(`callState.${snapshot.state}`)}</p>
              {snapshot.statusDetail ? (
                <p className="m-0 text-xs font-medium">{snapshot.statusDetail}</p>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>

      {/* Table booking result at the top of the summary (late warning opens first when set) */}
      {isTerminal && snapshot.booking ? (
        <BookingResult
          booking={snapshot.booking}
          timeZone={snapshot.branch.timeZone}
          isDemo={isDemoCall}
        />
      ) : null}

      {/* Gate summary overview, findings, and sharing strictly on a terminal snapshot (Finding 2). */}
      {isTerminal ? (
        <>
          {/* Findings grouped under Food allergies, Access, and Your questions */}
          {findingGroups.length > 0 ? (
            <div className="mt-6 space-y-6">
              {findingGroups.map((group) => (
                <section key={group.id} aria-labelledby={`summary-group-${group.id}`}>
                  <SectionBand id={`summary-group-${group.id}`}>{group.title}</SectionBand>
                  <div className="mt-2">
                    {group.items.map((finding) => renderFindingItem(finding))}
                  </div>
                </section>
              ))}
            </div>
          ) : (
            <div className="ca-card mt-6 rounded-2xl border border-border-subtle bg-surface p-4">
              <p className="m-0 text-base text-ink-secondary">{t('summary.noFindings')}</p>
            </div>
          )}
        </>
      ) : null}
      {/* Required SPEC section 13 warning, word for word */}
      <aside
        aria-label={t('warnings.importantNotice')}
        className="ca-card mt-4 flex items-start gap-3 rounded-2xl border border-unknown-text/35 bg-unknown px-4 py-3.5 text-unknown-text"
      >
        <InfoIcon size={20} className="mt-0.5 shrink-0" />
        <div className="text-sm italic">
          <p className="m-0">{t('warnings.branchAndReport')}</p>
          {severeAllergyAsked ? <p className="m-0">{t('warnings.emergencyMedication')}</p> : null}
        </div>
      </aside>

      {isTerminal ? (
        <>
          {/* Summary overview text */}
          {snapshot.summaryText ? (
            <section aria-labelledby="summary-overview-heading" className="mt-6">
              <div className="ca-band rounded-xl bg-section-band px-4 py-2.5">
                <h2 id="summary-overview-heading" className="m-0">
                  {t('summary.overviewHeading')}
                </h2>
              </div>
              <div className="ca-card mt-3 rounded-2xl border border-border-subtle bg-surface p-4">
                <p className="m-0 text-base text-ink">{snapshot.summaryText}</p>
              </div>
            </section>
          ) : null}

          {/* Typed follow-ups section when present */}
          {snapshot.followUps.length > 0 ? (
            <section aria-labelledby="summary-followups-heading" className="mt-6">
              <div className="ca-band rounded-xl bg-section-band px-4 py-2.5">
                <h2 id="summary-followups-heading" className="m-0">
                  {t('summary.followUpsHeading')}
                </h2>
              </div>
              <ul className="ca-card mt-3 mb-0 list-none space-y-2 rounded-2xl border border-border-subtle bg-surface p-4">
                {snapshot.followUps.map((fu) => (
                  <li
                    key={fu.messageId}
                    className="rounded-xl border border-border-subtle bg-canvas p-3 text-sm"
                  >
                    <p className="m-0 font-semibold text-ink">
                      {fu.text ?? t('summary.followUpDeletedText')}
                    </p>
                    <p className="mt-1 mb-0 text-xs font-semibold text-ink-secondary">
                      {fu.status === 'spoken'
                        ? t('live.followUpStatusSpoken')
                        : fu.status === 'accepted'
                          ? t('live.followUpStatusAccepted')
                          : fu.reason
                            ? t(`live.followUpReason.${fu.reason}`)
                            : t('live.followUpStatusFailed')}
                    </p>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {/* Captions with both languages + 30-day retention status */}
          <details>
            <summary>{t('result.conversation', { count: snapshot.captions.length })}</summary>
            <section aria-labelledby="summary-captions-heading" className="mt-6">
              <div className="ca-band rounded-xl bg-section-band px-4 py-2.5">
                <h2 id="summary-captions-heading" className="m-0">
                  {t('summary.captionsHeading')}
                </h2>
              </div>

              <div className="ca-card mt-2 space-y-2 rounded-2xl border border-border-subtle bg-surface p-4">
                {/* Retention status */}
                {snapshot.captions.length > 0 && snapshot.captionsExpireAt ? (
                  <p className="m-0 rounded-xl bg-surface-subtle px-3.5 py-2 text-sm font-medium text-ink-secondary">
                    {t('summary.captionsExpireOn', {
                      date: formatLocalDateTime(
                        snapshot.captionsExpireAt,
                        snapshot.branch.timeZone,
                      ),
                    })}
                  </p>
                ) : captionsExpired ? (
                  <p className="m-0 rounded-xl bg-surface-subtle px-3.5 py-2 text-sm font-semibold text-ink-secondary">
                    {t('summary.captionsDeleted')}
                  </p>
                ) : snapshot.captions.length === 0 ? (
                  <p className="m-0 text-sm text-ink-secondary">
                    {t('summary.captionsNoneRecorded')}
                  </p>
                ) : null}

                {snapshot.captions.length > 0 ? (
                  <div className="space-y-3">
                    {snapshot.captions.map((caption) => {
                      const isAssistant = caption.speaker === 'assistant'
                      const showTranslated =
                        caption.translationStatus !== 'not_needed' &&
                        caption.translationStatus !== 'failed' &&
                        Boolean(caption.translated)

                      return (
                        <article
                          key={caption.utteranceId}
                          className={`rounded-2xl border px-3.5 py-3 ${
                            isAssistant
                              ? 'border-action/25 bg-[#EAF5F2]'
                              : 'border-border-subtle bg-canvas'
                          }`}
                        >
                          <div className="mb-1 flex flex-wrap items-center gap-2">
                            <span className="text-sm font-bold text-ink">
                              {isAssistant ? t('live.speakerAssistant') : t('live.speakerStaff')}
                            </span>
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

                          {showTranslated ? (
                            <p
                              lang={snapshot.readingLang}
                              className="m-0 text-base font-medium text-ink"
                            >
                              {caption.translated}
                            </p>
                          ) : null}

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
                    })}
                  </div>
                ) : null}

                {bookingCaptionsDeleted ? (
                  <p
                    data-testid="booking-captions-deleted"
                    className="m-0 rounded-xl border border-dashed border-border-control bg-surface-subtle px-3.5 py-2.5 text-sm font-semibold text-ink-secondary"
                  >
                    {t('booking.result.captionsDeletedNotice')}
                  </p>
                ) : null}
              </div>
            </section>
          </details>
          {deleteError ? (
            <div className="mt-4">
              <ErrorNotice
                title={t('summary.deleteErrorTitle')}
                message={deleteError.message}
                action={
                  deleteError.requiresSignIn ? (
                    <LinkButton to={buildSignInPath(`/calls/${snapshot.id}`)} variant="primary">
                      {t('common.signIn')}
                    </LinkButton>
                  ) : undefined
                }
              />
            </div>
          ) : null}

          {isDemoCall ? (
            <>
              <div className="mt-4 border-t border-border-subtle pt-4">
                <Button
                  variant="secondary"
                  fullWidth
                  aria-disabled={deleteCallMutation.isPending || undefined}
                  onClick={() => {
                    if (deleteCallMutation.isPending) return
                    setDeleteError(null)
                    setDeleteDialogOpen(true)
                  }}
                >
                  {t('summary.deleteButton')}
                </Button>
              </div>
              <StickyActions>
                <LinkButton to="/demo" variant="primary" fullWidth>
                  {t('summary.tryAnotherDemoCall')}
                </LinkButton>
              </StickyActions>
            </>
          ) : (
            <>
              <div className="mt-2 text-sm">{sharingVisibilityNotice}</div>
              {snapshot.branch.address ? (
                <p className="text-sm">{snapshot.branch.address}</p>
              ) : null}
              {hasShareableFindings ? (
                <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <LinkButton
                    to={`/restaurants/${snapshot.branch.id}`}
                    variant="secondary"
                    fullWidth
                  >
                    {t('summary.backToRestaurant')}
                  </LinkButton>
                  {askAgain}
                </div>
              ) : (
                <>
                  <p className="text-sm">{sharingUnavailableMessage}</p>
                  <div className="mt-3">
                    <LinkButton
                      to={`/restaurants/${snapshot.branch.id}`}
                      variant="secondary"
                      fullWidth
                    >
                      {t('summary.backToRestaurant')}
                    </LinkButton>
                  </div>
                </>
              )}
              <div className="mt-4 border-t border-border-subtle pt-4">
                <Button
                  variant="secondary"
                  fullWidth
                  aria-disabled={deleteCallMutation.isPending || undefined}
                  onClick={() => {
                    if (deleteCallMutation.isPending) return
                    setDeleteError(null)
                    setDeleteDialogOpen(true)
                  }}
                >
                  {t('summary.deleteButton')}
                </Button>
              </div>
              <StickyActions>
                {hasShareableFindings ? (
                  <LinkButton to={`/calls/${snapshot.id}/share`} variant="primary" fullWidth>
                    <DocumentIcon size={20} />
                    <span>{t('summary.reviewBeforeSharing')}</span>
                  </LinkButton>
                ) : (
                  askAgain
                )}
              </StickyActions>
            </>
          )}

          <Dialog
            open={deleteDialogOpen}
            title={t('summary.deleteDialogTitle')}
            dismissible={!deleteCallMutation.isPending}
            initialFocusRef={deleteCancelRef}
            onClose={() => {
              if (!deleteCallMutation.isPending) {
                setDeleteDialogOpen(false)
              }
            }}
            footer={
              <div className="flex flex-col gap-2.5 sm:flex-row sm:justify-end">
                <Button
                  ref={deleteCancelRef}
                  variant="secondary"
                  disabled={deleteCallMutation.isPending}
                  onClick={() => setDeleteDialogOpen(false)}
                >
                  {t('common.cancel')}
                </Button>
                <Button
                  variant="destructive"
                  disabled={deleteCallMutation.isPending}
                  onClick={() =>
                    deleteCallMutation.mutate({
                      targetCallId: snapshot.id,
                      startedEpoch: getAuthEpoch(),
                    })
                  }
                >
                  {deleteCallMutation.isPending
                    ? t('summary.deletingButton')
                    : t('summary.deleteConfirmButton')}
                </Button>
              </div>
            }
          >
            <div className="space-y-3 text-base text-ink">
              <p className="m-0">{t('summary.deleteDialogBody')}</p>
              {snapshot.booking?.status === 'confirmed' ||
              snapshot.booking?.status === 'unconfirmed' ||
              snapshot.booking?.status === 'checking' ? (
                <div className="space-y-1.5 rounded-xl border border-unknown-text/35 bg-unknown px-3.5 py-2.5 text-sm font-semibold text-unknown-text">
                  <p className="m-0">{t('summary.deleteDialogBookingWarning')}</p>
                  {snapshot.booking.restaurantPhone ? (
                    <a
                      href={`tel:${snapshot.booking.restaurantPhone}`}
                      className="inline-flex min-h-12 items-center gap-2 font-bold text-action underline underline-offset-4"
                    >
                      <PhoneIcon size={18} />
                      <span>
                        {t('booking.result.ringRestaurantLabel', {
                          phone: snapshot.booking.restaurantPhone,
                        })}
                      </span>
                    </a>
                  ) : null}
                </div>
              ) : null}
            </div>
          </Dialog>
        </>
      ) : !isDemoCall ? (
        <div className="mt-6">
          <LinkButton to={`/restaurants/${snapshot.branch.id}`} variant="secondary" fullWidth>
            {t('summary.backToRestaurant')}
          </LinkButton>
        </div>
      ) : null}
    </div>
  )
}

export default CallSummaryScreen
