import { AskReview } from './AskReview'
import { AskForm } from './AskForm'
import { useAskDraft } from './useAskDraft'
import { TOPICS, type BranchDetail, type SessionResponse } from '@callahead/contract'
import type { TFunction } from 'i18next'
import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useParams } from 'react-router'
import {
  ApiError,
  buildSignInPath,
  getAuthEpoch,
  getSessionScope,
  useSessionQuery,
} from '../../api'
import { formatLocalDate, formatLocalDateTime, isOlderThan90Days } from '../../lib/format'
import {
  AlertIcon,
  Button,
  CheckboxRow,
  EmptyState,
  ErrorNotice,
  getLoadErrorMessage,
  InfoIcon,
  LinkButton,
  RestaurantPhoto,
  StatusBadge,
} from '../../ui'
import { getStillUnansweredTopics } from '../restaurant/evidenceHelpers'
import {
  validateRealBookingDraft,
  type BookingFieldKey,
  type BookingValidationMessages,
} from '../booking/bookingForm'
import { buildStartCallPayload, resolveIdempotencyKey, type IntroduceChoice } from './askReducer'
import { useSignOut } from '../../app/useSignOut'

interface BlockingReason {
  id: string
  message: string
  requiresSignIn?: boolean
  isDemoAccount?: boolean
  offerDemo?: boolean
  activeCallId?: string
}

function getBlockingReasons(
  session: SessionResponse | undefined,
  branch: BranchDetail | undefined,
  t: TFunction,
): BlockingReason[] {
  const reasons: BlockingReason[] = []

  const branchReason = branch && !branch.calling.available ? branch.calling.reason : undefined
  const branchCallsDisabled = Boolean(
    branch && !branch.calling.available && (branchReason === 'calls_disabled' || !branchReason),
  )
  const sessionCallsDisabled = Boolean(
    session &&
      !session.calling.allowed &&
      (session.calling.reason === 'calls_disabled' ||
        (Boolean(session.user) && !session.user?.isDemo && !session.calling.reason)),
  )
  // For these branch-level blocks, signing in never enables calling this restaurant.
  const branchPreventsSignInHelp = Boolean(
    branchCallsDisabled ||
      branchReason === 'do_not_call' ||
      branchReason === 'unsupported_country' ||
      branchReason === 'no_phone_number' ||
      branchReason === 'details_unavailable',
  )

  if (branchCallsDisabled || sessionCallsDisabled) {
    reasons.push({
      id: sessionCallsDisabled ? 'session-disabled' : 'branch-disabled',
      message: t('ask.reasonCallsDisabled'),
      offerDemo: true,
    })
  }

  if (session) {
    if (!session.user || session.calling.reason === 'sign_in_required') {
      if (!branchPreventsSignInHelp && !sessionCallsDisabled) {
        reasons.push({
          id: 'sign-in',
          message: t('ask.reasonSignIn'),
          requiresSignIn: true,
        })
      }
    } else if (session.user.isDemo) {
      reasons.push({
        id: 'demo-account',
        message: t('ask.reasonDemoAccount'),
        isDemoAccount: true,
      })
    } else {
      if (session.activeCallId) {
        reasons.push({
          id: 'active-call',
          message: t('ask.reasonActiveCall'),
          activeCallId: session.activeCallId,
        })
      }

      if (!session.calling.allowed && !sessionCallsDisabled) {
        switch (session.calling.reason) {
          case 'quota_reached': {
            const quota = session.calling.quota
            if (quota && quota.usedToday >= quota.dailyLimit) {
              reasons.push({
                id: 'quota-daily',
                message: t('ask.reasonQuotaDaily', { dailyLimit: quota.dailyLimit }),
              })
            } else if (quota && quota.usedThisMonth >= quota.monthlyLimit) {
              reasons.push({
                id: 'quota-monthly',
                message: t('ask.reasonQuotaMonthly', { monthlyLimit: quota.monthlyLimit }),
              })
            } else {
              reasons.push({ id: 'quota', message: t('ask.reasonQuotaGeneric') })
            }
            break
          }
          case 'daily_cap_reached':
            reasons.push({ id: 'session-daily-cap', message: t('ask.reasonDailyCap') })
            break
          default:
            break
        }
      }
    }
  }

  if (branch && !branch.calling.available && !branchCallsDisabled) {
    switch (branch.calling.reason) {
      case 'details_unavailable':
        reasons.push({
          id: 'branch-details-unavailable',
          message: t('ask.reasonDetailsUnavailable'),
        })
        break
      case 'no_phone_number':
        reasons.push(
          branch.detailsMissing
            ? {
                id: 'branch-details-unavailable',
                message: t('ask.reasonDetailsUnavailable'),
              }
            : {
                id: 'branch-no-phone',
                message: t('ask.reasonNoPhone'),
                offerDemo: true,
              },
        )
        break
      case 'do_not_call':
        reasons.push({
          id: 'branch-dnc',
          message: t('ask.reasonDoNotCall'),
          offerDemo: true,
        })
        break
      case 'unsupported_country':
        reasons.push({
          id: 'branch-country',
          message: t('ask.reasonUnsupportedCountry'),
          offerDemo: true,
        })
        break
      case 'daily_cap_reached':
        if (!reasons.some((r) => r.id === 'session-daily-cap')) {
          reasons.push({ id: 'branch-daily-cap', message: t('ask.reasonDailyCap') })
        }
        break
      default:
        break
    }
  }

  return reasons
}

/**
 * Outer wrapper keyed by authenticated identity scope + branch ID so switching
 * accounts (guest, demo, or another user) resets the Ask form cleanly, while an
 * ordinary CSRF token refresh for the same user preserves half-filled form state.
 */
export function AskRestaurantScreen() {
  const { id = '' } = useParams()
  const { t } = useTranslation()
  const sessionQuery = useSessionQuery()

  // Always check /session on mount so navigating away/returning or reloading detects an active call.
  const { refetch: refetchSession } = sessionQuery
  useEffect(() => {
    void refetchSession()
  }, [id, refetchSession])

  if (sessionQuery.isPending) {
    return (
      <div className="mx-auto max-w-[680px] px-5 pt-5">
        <h1 tabIndex={-1} data-route-loading="true" className="m-0">
          {t('ask.heading')}
        </h1>
        <p className="mt-4 text-base text-ink-secondary">{t('ask.loading')}</p>
      </div>
    )
  }

  const sessionScope = getSessionScope(sessionQuery.data)
  return (
    <AskRestaurantScreenContent key={`${sessionScope}:${id}`} id={id} sessionQuery={sessionQuery} />
  )
}

function AskRestaurantScreenContent({
  id,
  sessionQuery,
}: {
  id: string
  sessionQuery: ReturnType<typeof useSessionQuery>
}) {
  const signOutMutation = useSignOut()
  const model = useAskDraft({ id, sessionQuery })
  const {
    t,
    exploreState,
    setAskPreselect,
    unresolvedStart,
    topicsTouchedRef,
    draft,
    dispatch,
    setValidationError,
    setValidationFocusCount,
    bookingDraft,
    setBookingErrors,
    setBookingFocusField,
    setBookingFocusCount,
    submitError,
    setSubmitError,
    checkingActiveCall,
    idempotencyRef,
    isStartingRef,
    branchQuery,
    session,
    branch,
    recentCheckWithin14Days,
    reconcileSessionAfterAmbiguity,
    startCallMutation,
  } = model
  if (branchQuery.isPending || sessionQuery.isPending) {
    return (
      <div className="mx-auto max-w-[680px] px-5 pt-5">
        <h1 tabIndex={-1} data-route-loading="true" className="m-0">
          {t('ask.heading')}
        </h1>
        <p className="mt-4 text-base text-ink-secondary">{t('ask.loading')}</p>
      </div>
    )
  }

  if (branchQuery.isError || !branch) {
    const isNotFound = branchQuery.error instanceof ApiError && branchQuery.error.status === 404
    return (
      <div className="mx-auto max-w-[680px] px-5 pt-5">
        <h1 tabIndex={-1} className="m-0">
          {isNotFound ? t('restaurant.notFoundTitle') : t('ask.heading')}
        </h1>
        <div className="mt-5">
          {isNotFound ? (
            <EmptyState
              title={t('restaurant.notFoundTitle')}
              description={t('restaurant.notFoundDescription')}
              action={
                <LinkButton to="/" variant="primary">
                  {t('placeholders.backToExplore')}
                </LinkButton>
              }
            />
          ) : (
            <ErrorNotice
              title={t('ask.errorTitle')}
              message={getLoadErrorMessage(branchQuery.error, t)}
              onRetry={() => {
                void branchQuery.refetch()
              }}
            />
          )}
        </div>
      </div>
    )
  }

  if (sessionQuery.isError || !session) {
    return (
      <div className="mx-auto max-w-[680px] px-5 pt-5">
        <h1 tabIndex={-1} className="m-0">
          {t('ask.heading')}
        </h1>
        <div className="mt-5">
          <ErrorNotice
            title={t('ask.errorTitle')}
            message={getLoadErrorMessage(sessionQuery.error, t, t('errors.sessionInitFailed'))}
            onRetry={() => {
              void sessionQuery.refetch()
            }}
          />
        </div>
      </div>
    )
  }

  const blockingReasons = getBlockingReasons(session, branch, t)
  const hasUnresolvedStart = unresolvedStart !== null && !session.activeCallId
  const isUnresolvedStartForThisBranch =
    hasUnresolvedStart && unresolvedStart.branchId === branch.id
  const canCall = blockingReasons.length === 0 && !hasUnresolvedStart
  const unansweredSuggestions = getStillUnansweredTopics(branch, exploreState.topics)
  const trimmedCustom = draft.customQuestion.trim()
  const hasAnyQuestion = draft.selectedTopics.length > 0 || trimmedCustom.length > 0
  const allSuggestedSelected =
    unansweredSuggestions.length > 0 &&
    unansweredSuggestions.every((item) => draft.selectedTopics.includes(item.topic))

  const sortedRecentReports = [...branch.reports].sort(
    (a, b) => Date.parse(b.observedAt) - Date.parse(a.observedAt),
  )

  function getBookingValidationMessages(): BookingValidationMessages {
    return {
      invalidDate: t('booking.validation.invalidDate'),
      invalidTime: t('booking.validation.invalidTime'),
      nonExistentTime: t('booking.validation.nonExistentTime'),
      inPast: t('booking.validation.inPast'),
      tooFar: t('booking.validation.tooFar'),
      invalidPartySize: t('booking.validation.invalidPartySize'),
      invalidFirstName: t('booking.validation.invalidFirstName'),
      invalidLastName: t('booking.validation.invalidLastName'),
      invalidPhone: t('booking.validation.invalidPhone'),
      noteTooLong: t('booking.validation.noteTooLong'),
    }
  }

  function handleAdvanceToReview(event: React.FormEvent) {
    event.preventDefault()
    setValidationError(null)
    setBookingErrors({})
    setSubmitError(null)

    if (!branch || !canCall) return

    if (recentCheckWithin14Days && !draft.confirmRecentCheck) {
      setValidationError(t('ask.recentCheckRequiredError'))
      setValidationFocusCount((c) => c + 1)
      return
    }

    if (!hasAnyQuestion) {
      setValidationError(t('ask.validationNoQuestion'))
      setValidationFocusCount((c) => c + 1)
      return
    }

    let validatedBooking: ReturnType<typeof validateRealBookingDraft> extends infer R
      ? R extends { ok: true; booking: infer B }
        ? B | undefined
        : never
      : never

    if (session?.calling.bookings === true && bookingDraft.enabled) {
      const check = validateRealBookingDraft(
        bookingDraft,
        branch.timeZone,
        getBookingValidationMessages(),
      )
      if (!check.ok) {
        setBookingErrors(check.errors)
        const firstField = (Object.keys(check.errors)[0] ?? 'date') as BookingFieldKey
        setBookingFocusField(firstField)
        setBookingFocusCount((c) => c + 1)
        return
      }
      validatedBooking = check.booking
    }

    // Freeze the reviewed call payload so late async preferences can never mutate what the user confirmed.
    topicsTouchedRef.current = true
    const frozenPayload = buildStartCallPayload(
      draft,
      branch.id,
      recentCheckWithin14Days,
      validatedBooking,
    )
    dispatch({ type: 'go_to_review', payload: frozenPayload })
  }

  function handleStartCall() {
    if (!branch || !canCall || isStartingRef.current || startCallMutation.isPending) return
    const payload = draft.reviewedPayload
    if (!payload) return
    isStartingRef.current = true
    const resolved = resolveIdempotencyKey(idempotencyRef.current, payload)
    idempotencyRef.current = { fingerprint: resolved.fingerprint, key: resolved.key }
    dispatch({ type: 'set_idempotency', fingerprint: resolved.fingerprint, key: resolved.key })
    startCallMutation.mutate({
      payload,
      key: resolved.key,
      branchName: branch.name,
      startedEpoch: getAuthEpoch(),
    })
  }

  function handleRetryUnresolvedStart() {
    if (
      !unresolvedStart ||
      !branch ||
      unresolvedStart.branchId !== branch.id ||
      isStartingRef.current ||
      startCallMutation.isPending
    ) {
      return
    }
    isStartingRef.current = true
    startCallMutation.mutate({
      payload: unresolvedStart.payload,
      key: unresolvedStart.key,
      branchName: unresolvedStart.branchName,
      startedEpoch: getAuthEpoch(),
    })
  }

  function handleCheckForActiveCall() {
    if (!unresolvedStart || checkingActiveCall) return
    void reconcileSessionAfterAmbiguity({
      branchId: unresolvedStart.branchId,
      branchName: unresolvedStart.branchName,
      key: unresolvedStart.key,
      payload: unresolvedStart.payload,
    })
  }

  function getIntroduceLabel(choice: IntroduceChoice): string {
    switch (choice) {
      case 'cannot_phone':
        return t('ask.introduceCannotPhone')
      case 'language_barrier':
        return t('ask.introduceLanguageBarrier')
      case 'none':
      default:
        return t('ask.introduceJustCustomer')
    }
  }

  const activeCallBlocker = blockingReasons.find((r) => r.activeCallId)
  const offerDemo = blockingReasons.some((r) => r.offerDemo)
  const hasDemoAccount = blockingReasons.some((r) => r.isDemoAccount)
  const showSignInAction = blockingReasons.some((r) => r.requiresSignIn)

  return (
    <div className="mx-auto ask-screen max-w-[680px] px-5">
      {draft.step === 'form' && branch.photo && (
        <RestaurantPhoto name={branch.name} photo={branch.photo} eager roundedTop={false} />
      )}
      <h1 tabIndex={-1} className="m-0">
        <span className="block text-2xl font-bold">{branch.name}</span>
        {draft.step === 'review' && branch.address && (
          <span className="block text-sm font-normal text-ink-secondary">{branch.address}</span>
        )}

        <span className="mt-0.5 block">{t('ask.heading')}</span>
      </h1>

      {branch.detailsMissing ? (
        <div
          data-testid="ask-details-missing-notice"
          className="mt-3 flex flex-col gap-1 rounded-xl border border-border-subtle bg-surface-subtle px-3.5 py-2.5 text-sm text-ink-secondary"
        >
          <p className="m-0 flex items-start gap-2">
            <InfoIcon size={18} className="mt-0.5 shrink-0 text-ink" />
            <span>{t('saved.detailsMissingCard')}</span>
          </p>
          <div>
            <Link
              to={`/restaurants/${branch.id}`}
              className="inline-flex min-h-12 items-center text-sm font-bold text-action underline underline-offset-4"
            >
              {t('ask.viewSavedDetailsLink')}
            </Link>
          </div>
        </div>
      ) : null}

      {/* Explain every reason calling is unavailable BEFORE the user fills in the form */}
      {blockingReasons.length > 0 ? (
        <section
          aria-labelledby="cannot-call-heading"
          className="ca-card mt-5 rounded-2xl border-2 border-unknown-text/50 bg-unknown p-4 text-unknown-text"
        >
          <div className="flex items-start gap-3">
            <AlertIcon size={22} className="mt-0.5 shrink-0" />
            <div className="min-w-0 flex-1 space-y-2">
              <h2 id="cannot-call-heading" className="m-0 text-lg font-bold text-unknown-text">
                {t('ask.cannotCallTitle')}
              </h2>
              <ul className="m-0 list-disc space-y-1 pl-5 text-base font-medium">
                {blockingReasons.map((reason) => (
                  <li key={reason.id}>{reason.message}</li>
                ))}
              </ul>
              <div className="flex flex-wrap gap-2.5 pt-2">
                {activeCallBlocker?.activeCallId ? (
                  <LinkButton
                    to={`/calls/${activeCallBlocker.activeCallId}/live`}
                    variant="primary"
                  >
                    {t('ask.openActiveCall')}
                  </LinkButton>
                ) : null}
                {offerDemo || hasDemoAccount ? (
                  <LinkButton to="/demo" variant={activeCallBlocker ? 'secondary' : 'primary'}>
                    {t('calls.tryDemoCall')}
                  </LinkButton>
                ) : null}
                {hasDemoAccount ? (
                  <Button
                    variant="secondary"
                    disabled={signOutMutation.isPending}
                    onClick={() => signOutMutation.mutate()}
                  >
                    {signOutMutation.isPending ? t('auth.signingOut') : t('auth.signOut')}
                  </Button>
                ) : null}
                {showSignInAction ? (
                  <div className="w-full space-y-2">
                    <p className="m-0 text-sm font-medium">{t('ask.signInLeaveNotice')}</p>
                    <LinkButton
                      to={buildSignInPath(`/restaurants/${branch.id}/ask`)}
                      onClick={() => {
                        if (draft.selectedTopics.length > 0) {
                          setAskPreselect({
                            branchId: branch.id,
                            topics: draft.selectedTopics,
                          })
                        }
                      }}
                      variant="primary"
                    >
                      {t('common.signIn')}
                    </LinkButton>
                  </div>
                ) : null}
              </div>
            </div>
          </div>
        </section>
      ) : null}

      {/* Ambiguous / unresolved start reconciliation panel (scoped per restaurant) */}
      {hasUnresolvedStart ? (
        <section
          role="alert"
          aria-labelledby="unresolved-start-heading"
          className="ca-card mt-5 space-y-3 rounded-2xl border-2 border-unknown-text/50 bg-unknown p-4 text-unknown-text"
        >
          <div className="flex items-start gap-3">
            <AlertIcon size={22} className="mt-0.5 shrink-0" />
            <div className="min-w-0 flex-1 space-y-2">
              {isUnresolvedStartForThisBranch ? (
                <>
                  <h2
                    id="unresolved-start-heading"
                    className="m-0 text-lg font-bold text-unknown-text"
                  >
                    {t('ask.startUncertainTitle')}
                  </h2>
                  <p className="m-0 text-sm font-medium leading-relaxed">
                    {unresolvedStart.sessionCheckFailed
                      ? t('ask.startUncertainSessionFailed')
                      : t('ask.startUncertainNoActive')}
                  </p>
                  <div className="flex flex-wrap gap-2.5 pt-1">
                    <Button
                      variant="primary"
                      disabled={checkingActiveCall || startCallMutation.isPending}
                      onClick={handleCheckForActiveCall}
                    >
                      {checkingActiveCall
                        ? t('ask.checkingActiveCallButton')
                        : t('ask.checkActiveCallButton')}
                    </Button>
                    <Button
                      variant="secondary"
                      disabled={checkingActiveCall || startCallMutation.isPending}
                      onClick={handleRetryUnresolvedStart}
                    >
                      {startCallMutation.isPending
                        ? t('ask.startingCallButton')
                        : t('ask.retrySameCallButton')}
                    </Button>
                  </div>
                </>
              ) : (
                <>
                  <h2
                    id="unresolved-start-heading"
                    className="m-0 text-lg font-bold text-unknown-text"
                  >
                    {t('ask.startUncertainOtherBranchTitle', {
                      name: unresolvedStart.branchName,
                    })}
                  </h2>
                  <p className="m-0 text-sm font-medium leading-relaxed">
                    {unresolvedStart.sessionCheckFailed
                      ? t('ask.startUncertainOtherBranchSessionFailed', {
                          name: unresolvedStart.branchName,
                        })
                      : t('ask.startUncertainOtherBranchBody', {
                          name: unresolvedStart.branchName,
                        })}
                  </p>
                  <div className="flex flex-wrap gap-2.5 pt-1">
                    <LinkButton
                      to={`/restaurants/${unresolvedStart.branchId}/ask`}
                      variant="primary"
                    >
                      {t('ask.goToUnresolvedBranch', { name: unresolvedStart.branchName })}
                    </LinkButton>
                    <Button
                      variant="secondary"
                      disabled={checkingActiveCall}
                      onClick={handleCheckForActiveCall}
                    >
                      {checkingActiveCall
                        ? t('ask.checkingActiveCallButton')
                        : t('ask.checkActiveCallButton')}
                    </Button>
                  </div>
                </>
              )}
            </div>
          </div>
        </section>
      ) : null}

      {/* Recent phone check within 14 days: show existing report first and require confirmation */}
      {recentCheckWithin14Days ? (
        <section
          aria-labelledby="recent-check-heading"
          className="ca-card mt-5 space-y-3 rounded-2xl border-2 border-unknown-text/45 bg-surface p-4"
        >
          <div className="flex items-start gap-2.5">
            <InfoIcon size={20} className="mt-0.5 shrink-0 text-unknown-text" />
            <div className="min-w-0 flex-1">
              <h2 id="recent-check-heading" className="m-0 text-lg font-bold text-ink">
                {t('ask.recentCheckTitle')}
              </h2>
              {branch.calling.lastPhoneCheckAt ? (
                <p className="mt-1 mb-0 text-sm text-ink-secondary">
                  {sortedRecentReports.length > 0
                    ? t('ask.recentCheckBody', {
                        date: formatLocalDateTime(branch.calling.lastPhoneCheckAt, branch.timeZone),
                      })
                    : t('ask.recentCheckBodyNoReport', {
                        date: formatLocalDateTime(branch.calling.lastPhoneCheckAt, branch.timeZone),
                      })}
                </p>
              ) : null}
            </div>
          </div>

          {sortedRecentReports.length > 0 ? (
            <div className="space-y-2.5">
              {sortedRecentReports.slice(0, 2).map((report) => (
                <article
                  key={report.id}
                  className="rounded-xl border border-border-subtle bg-canvas p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="m-0 text-xs font-bold text-ink-secondary">
                      {t('restaurant.reportDateLabel', {
                        date: formatLocalDate(report.observedAt, branch.timeZone),
                      })}
                    </p>
                    {isOlderThan90Days(report.observedAt) ? (
                      <StatusBadge label={t('warnings.outOfDate')} tone="unknown" icon="info" />
                    ) : null}
                  </div>
                  <ul className="mt-2 mb-0 space-y-2 pl-0 list-none">
                    {report.findings.map((finding) => (
                      <li key={`${report.id}-${finding.topic}`} className="text-sm text-ink">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-bold">{TOPICS[finding.topic].label}:</span>
                          {finding.status === 'unsure' ? (
                            <StatusBadge
                              label={t('restaurant.staffUnsure')}
                              tone="unknown"
                              icon="info"
                            />
                          ) : null}
                        </div>
                        <span className="block">{finding.text}</span>
                        {finding.caveats.length > 0 ? (
                          <span className="block text-xs text-ink-secondary">
                            {finding.caveats.join(' ')}
                          </span>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </article>
              ))}
            </div>
          ) : null}

          <div>
            <Link
              to={`/restaurants/${branch.id}`}
              className="inline-flex min-h-12 items-center text-sm font-bold text-action underline underline-offset-4"
            >
              {t('ask.viewBranchReportLink')}
            </Link>
          </div>

          <CheckboxRow
            id="confirm-recent-check"
            label={t('ask.recentCheckConfirm')}
            checked={
              draft.step === 'review'
                ? Boolean(draft.reviewedPayload?.confirmRecentCheck)
                : draft.confirmRecentCheck
            }
            onChange={(checked) => {
              if (draft.step === 'review') return
              setValidationError(null)
              dispatch({ type: 'set_confirm_recent_check', confirmed: checked })
            }}
            disabled={!canCall || draft.step === 'review'}
          />
        </section>
      ) : null}

      {/* Inline server submit error (definite rejections / offline) */}
      {submitError ? (
        <div className="mt-5">
          <ErrorNotice
            title={t('ask.startFailedTitle')}
            message={submitError.message}
            action={
              submitError.requiresSignIn ? (
                <div className="space-y-2">
                  <p className="m-0 text-sm font-medium text-ink">{t('ask.signInLeaveNotice')}</p>
                  <LinkButton
                    to={buildSignInPath(`/restaurants/${branch.id}/ask`)}
                    onClick={() => {
                      if (draft.selectedTopics.length > 0) {
                        setAskPreselect({
                          branchId: branch.id,
                          topics: draft.selectedTopics,
                        })
                      }
                    }}
                    variant="primary"
                  >
                    {t('common.signIn')}
                  </LinkButton>
                </div>
              ) : submitError.callsDisabled ? (
                <LinkButton to="/demo" variant="primary">
                  {t('calls.tryDemoCall')}
                </LinkButton>
              ) : undefined
            }
          />
        </div>
      ) : null}

      {draft.step === 'form' ? (
        <AskForm
          model={model}
          canCall={canCall}
          getIntroduceLabel={getIntroduceLabel}
          unansweredSuggestions={unansweredSuggestions}
          allSuggestedSelected={allSuggestedSelected}
          onReview={handleAdvanceToReview}
        />
      ) : (
        <AskReview
          model={model}
          canCall={canCall}
          getIntroduceLabel={getIntroduceLabel}
          handleStartCall={handleStartCall}
          hasUnresolvedStart={hasUnresolvedStart}
        />
      )}
    </div>
  )
}

export default AskRestaurantScreen
