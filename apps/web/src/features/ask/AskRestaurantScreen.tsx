import {
  TOPICS,
  type BranchDetail,
  type Language,
  type SessionResponse,
  type StartCallRequest,
  type Topic,
} from '@callahead/contract'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { TFunction } from 'i18next'
import { useEffect, useReducer, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate, useParams } from 'react-router'
import {
  ApiError,
  getRestaurant,
  getSession,
  queryKeys,
  startCall,
  useSessionQuery,
} from '../../api'
import { useCallSessionMemory } from '../../app/CallSessionMemoryContext'
import { useExploreState } from '../../app/ExploreStateContext'
import {
  formatLanguageName,
  formatLocalDate,
  formatLocalDateTime,
  hasSevereAllergyTopic,
  isOlderThan90Days,
  isWithin14Days,
  topicsByGroup,
} from '../../lib/format'
import {
  AlertIcon,
  Button,
  CheckboxRow,
  CheckIcon,
  EmptyState,
  ErrorNotice,
  InfoIcon,
  LinkButton,
  PhoneIcon,
  RestaurantPhoto,
  StatusBadge,
} from '../../ui'
import { getStillUnansweredTopics } from '../restaurant/evidenceHelpers'
import {
  askDraftReducer,
  buildStartCallPayload,
  createInitialAskState,
  resolveIdempotencyKey,
  type IntroduceChoice,
} from './askReducer'

const CUSTOM_QUESTION_MAX = 300

class OfflineMutationError extends Error {
  constructor() {
    super('Browser is offline')
    this.name = 'OfflineMutationError'
  }
}

interface BlockingReason {
  id: string
  message: string
  requiresSignIn?: boolean
  activeCallId?: string
}

function isAmbiguousStartError(error: unknown): boolean {
  if (error instanceof OfflineMutationError) return false
  if (error instanceof ApiError) {
    // 4xx and explicit 503 calls_disabled confirm that no call was created.
    if (error.status >= 400 && error.status < 500) return false
    if (error.code === 'calls_disabled') return false
    return true
  }
  // Network drops, aborted responses, or unknown errors may have reached the server.
  return true
}

function getBlockingReasons(
  session: SessionResponse | undefined,
  branch: BranchDetail | undefined,
  t: TFunction,
): BlockingReason[] {
  const reasons: BlockingReason[] = []

  if (session) {
    if (!session.user || session.calling.reason === 'sign_in_required') {
      reasons.push({
        id: 'sign-in',
        message: t('ask.reasonSignIn'),
        requiresSignIn: true,
      })
    } else {
      if (session.activeCallId) {
        reasons.push({
          id: 'active-call',
          message: t('ask.reasonActiveCall'),
          activeCallId: session.activeCallId,
        })
      }

      if (!session.calling.allowed) {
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
          case 'calls_disabled':
            reasons.push({ id: 'session-disabled', message: t('ask.reasonCallsDisabled') })
            break
          default:
            reasons.push({ id: 'session-blocked', message: t('ask.reasonCallsDisabled') })
            break
        }
      }
    }
  }

  if (branch && !branch.calling.available) {
    switch (branch.calling.reason) {
      case 'no_phone_number':
        reasons.push({ id: 'branch-no-phone', message: t('ask.reasonNoPhone') })
        break
      case 'do_not_call':
        reasons.push({ id: 'branch-dnc', message: t('ask.reasonDoNotCall') })
        break
      case 'unsupported_country':
        reasons.push({ id: 'branch-country', message: t('ask.reasonUnsupportedCountry') })
        break
      case 'daily_cap_reached':
        if (!reasons.some((r) => r.id === 'session-daily-cap')) {
          reasons.push({ id: 'branch-daily-cap', message: t('ask.reasonDailyCap') })
        }
        break
      case 'calls_disabled':
      default:
        if (!reasons.some((r) => r.id === 'session-disabled')) {
          reasons.push({ id: 'branch-disabled', message: t('ask.reasonCallsDisabled') })
        }
        break
    }
  }

  return reasons
}

export function AskRestaurantScreen() {
  const { id = '' } = useParams()
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { state: exploreState } = useExploreState()
  const { askPreselect, setAskPreselect, unresolvedStart, setUnresolvedStart } =
    useCallSessionMemory()

  // Read preselected topics from in-memory context only (never from browser history or storage).
  // useReducer's initializer only uses this value on initial mount.
  const initialTopics: Topic[] =
    askPreselect && askPreselect.branchId === id && askPreselect.topics.length > 0
      ? askPreselect.topics
      : exploreState.topics

  // Clear consumed in-memory preselect after initialisation so revisiting later starts fresh.
  useEffect(() => {
    if (askPreselect && askPreselect.branchId === id) {
      setAskPreselect(null)
    }
  }, [askPreselect, id, setAskPreselect])

  const [draft, dispatch] = useReducer(askDraftReducer, initialTopics, createInitialAskState)
  const [validationError, setValidationError] = useState<string | null>(null)
  const [validationFocusCount, setValidationFocusCount] = useState(0)
  const [submitError, setSubmitError] = useState<{
    message: string
    requiresSignIn: boolean
  } | null>(null)
  const [serverRequiredRecentConfirm, setServerRequiredRecentConfirm] = useState(false)
  const [checkingActiveCall, setCheckingActiveCall] = useState(false)

  const reviewHeadingRef = useRef<HTMLHeadingElement>(null)
  const validationRef = useRef<HTMLDivElement>(null)
  const idempotencyRef = useRef<{ fingerprint: string; key: string } | null>(null)
  // Synchronous guard against double-taps before React Query's isPending updates.
  const isStartingRef = useRef(false)

  const sessionQuery = useSessionQuery()
  const branchQuery = useQuery({
    queryKey: queryKeys.restaurantDetail(i18n.language, id),
    queryFn: ({ signal }) => getRestaurant(id, signal),
    enabled: Boolean(id),
  })

  // Always check /session on mount so navigating away/returning or reloading detects an active call.
  const { refetch: refetchSession } = sessionQuery
  useEffect(() => {
    void refetchSession()
  }, [id, refetchSession])

  const session = sessionQuery.data
  const branch = branchQuery.data

  // Clear unresolvedStart once the session confirms an active call exists.
  useEffect(() => {
    if (session?.activeCallId && unresolvedStart) {
      setUnresolvedStart(null)
    }
  }, [session?.activeCallId, unresolvedStart, setUnresolvedStart])

  // Initialise spoken (branch default) and reading (interface language) once data loads.
  useEffect(() => {
    if (!session || !branch || draft.languagesInitialised) return
    const supportedSpoken = session.languages.spoken
    const supportedReading = session.languages.reading

    const defaultSpoken: Language =
      branch.defaultSpokenLang && supportedSpoken.includes(branch.defaultSpokenLang)
        ? branch.defaultSpokenLang
        : (supportedSpoken[0] ?? 'pt-PT')

    const uiLang = i18n.language as Language
    const defaultReading: Language = supportedReading.includes(uiLang)
      ? uiLang
      : supportedReading.includes('en-GB')
        ? 'en-GB'
        : (supportedReading[0] ?? 'en-GB')

    dispatch({
      type: 'init_languages',
      spokenLang: defaultSpoken,
      readingLang: defaultReading,
    })
  }, [branch, draft.languagesInitialised, i18n.language, session])

  // Move focus cleanly to the review heading when advancing to step 2.
  useEffect(() => {
    if (draft.step === 'review') {
      window.scrollTo(0, 0)
      reviewHeadingRef.current?.focus()
    }
  }, [draft.step])

  // Move focus to the validation alert AFTER it has rendered in the DOM (Finding 15).
  useEffect(() => {
    if (validationError && validationFocusCount > 0) {
      validationRef.current?.focus()
    }
  }, [validationError, validationFocusCount])

  const recentCheckWithin14Days =
    isWithin14Days(branch?.calling.lastPhoneCheckAt) || serverRequiredRecentConfirm

  async function reconcileSessionAfterAmbiguity(intent: {
    branchId: string
    branchName: string
    key: string
    payload: StartCallRequest
  }) {
    setCheckingActiveCall(true)
    try {
      const freshSession = await getSession()
      queryClient.setQueryData(queryKeys.session(), freshSession)
      if (freshSession.activeCallId) {
        setUnresolvedStart(null)
        setSubmitError(null)
      } else {
        setUnresolvedStart({ ...intent, sessionCheckFailed: false })
      }
    } catch {
      setUnresolvedStart({ ...intent, sessionCheckFailed: true })
    } finally {
      setCheckingActiveCall(false)
    }
  }

  const startCallMutation = useMutation({
    // Never queue outbound call starts for automatic replay when connectivity returns (Finding 5).
    networkMode: 'always',
    retry: false,
    mutationFn: async (vars: { payload: StartCallRequest; key: string; branchName: string }) => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        throw new OfflineMutationError()
      }
      return startCall(vars.payload, vars.key)
    },
    onMutate: () => {
      setSubmitError(null)
    },
    onSuccess: (response) => {
      setUnresolvedStart(null)
      queryClient.setQueryData<SessionResponse>(queryKeys.session(), (current) => {
        if (!current) return current
        return {
          ...current,
          activeCallId: response.callId,
        }
      })
      void queryClient.invalidateQueries({ queryKey: queryKeys.session() })
      void navigate(`/calls/${response.callId}/live`)
    },
    onError: (error, vars) => {
      if (error instanceof OfflineMutationError) {
        setSubmitError({ message: t('ask.startOffline'), requiresSignIn: false })
        return
      }

      if (!isAmbiguousStartError(error)) {
        // Definite server rejection: clear any unresolved start so the user can fix and retry.
        setUnresolvedStart(null)

        if (error instanceof ApiError) {
          if (error.status === 401 || error.code === 'sign_in_required') {
            setSubmitError({ message: t('errors.signInRequired'), requiresSignIn: true })
            return
          }
          if (error.status === 403) {
            setSubmitError({
              message: error.sessionRefreshed
                ? t('errors.sessionRefreshedRetry')
                : t('errors.forbidden'),
              requiresSignIn: false,
            })
            return
          }
          if (error.code === 'recent_check_exists') {
            setServerRequiredRecentConfirm(true)
            dispatch({ type: 'back_to_form' })
            setSubmitError({ message: t('ask.startConflictRecent'), requiresSignIn: false })
            return
          }
          if (error.code === 'quota_reached') {
            setSubmitError({ message: t('ask.startQuotaReached'), requiresSignIn: false })
            void queryClient.invalidateQueries({ queryKey: queryKeys.session() })
            return
          }
          if (error.code === 'rate_limited' && error.retryAfterSeconds) {
            setSubmitError({
              message: t('ask.startRateLimited', { seconds: error.retryAfterSeconds }),
              requiresSignIn: false,
            })
            return
          }
          if (error.code === 'calls_disabled') {
            setSubmitError({ message: t('ask.startCallsDisabled'), requiresSignIn: false })
            return
          }
        }

        setSubmitError({ message: t('ask.startFailedGeneric'), requiresSignIn: false })
        return
      }

      // Ambiguous failure: server MAY have created the call. Lock original key/payload in memory
      // scoped to this branch and immediately refresh /session to look for an active call (Finding 4).
      const intent = {
        branchId: vars.payload.branchId,
        branchName: vars.branchName,
        key: vars.key,
        payload: vars.payload,
      }
      setUnresolvedStart({ ...intent, sessionCheckFailed: false })
      void reconcileSessionAfterAmbiguity(intent)
    },
    onSettled: () => {
      isStartingRef.current = false
    },
  })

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
              message={t('restaurant.errorTitle')}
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
            message={t('errors.sessionInitFailed')}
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
  const groupedTopics = topicsByGroup()
  const severeAllergySelected = hasSevereAllergyTopic(draft.selectedTopics)
  const trimmedCustom = draft.customQuestion.trim()
  const hasAnyQuestion = draft.selectedTopics.length > 0 || trimmedCustom.length > 0
  const allSuggestedSelected =
    unansweredSuggestions.length > 0 &&
    unansweredSuggestions.every((item) => draft.selectedTopics.includes(item.topic))

  const sortedRecentReports = [...branch.reports].sort(
    (a, b) => Date.parse(b.observedAt) - Date.parse(a.observedAt),
  )

  function handleAdvanceToReview(event: React.FormEvent) {
    event.preventDefault()
    setValidationError(null)
    setSubmitError(null)

    if (!canCall) return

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

    dispatch({ type: 'go_to_review' })
  }

  function handleStartCall() {
    if (!branch || !canCall || isStartingRef.current || startCallMutation.isPending) return
    isStartingRef.current = true
    const payload = buildStartCallPayload(draft, branch.id, recentCheckWithin14Days)
    const resolved = resolveIdempotencyKey(idempotencyRef.current, payload)
    idempotencyRef.current = { fingerprint: resolved.fingerprint, key: resolved.key }
    dispatch({ type: 'set_idempotency', fingerprint: resolved.fingerprint, key: resolved.key })
    startCallMutation.mutate({ payload, key: resolved.key, branchName: branch.name })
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

  const dailyLimit = session.calling.quota?.dailyLimit ?? 3
  const usedToday = session.calling.quota?.usedToday ?? 0
  const usedThisMonth = session.calling.quota?.usedThisMonth ?? 0
  const monthlyLimit = session.calling.quota?.monthlyLimit ?? 10
  const activeCallBlocker = blockingReasons.find((r) => r.activeCallId)

  return (
    <div className="mx-auto max-w-[680px] px-5 pt-5 pb-6 md:pb-12">
      {/* Compact hero image with reserved 16:9 space */}
      <div className="mb-4">
        <RestaurantPhoto name={branch.name} photo={branch.photo} eager roundedTop={false} />
      </div>

      {/* Back link to branch website check */}
      <div className="mb-2">
        <Link
          to={`/restaurants/${branch.id}`}
          className="inline-flex min-h-12 items-center text-sm font-bold text-action underline underline-offset-4"
        >
          {t('summary.backToRestaurant')} ({branch.name})
        </Link>
      </div>

      <h1 tabIndex={-1} className="m-0">
        <span className="block text-xl font-bold text-ink-secondary">{branch.name}</span>
        <span className="mt-0.5 block">{t('ask.heading')}</span>
      </h1>
      <p className="mt-1 mb-0 text-sm text-ink-secondary">{branch.address}</p>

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
                {blockingReasons.some((r) => r.requiresSignIn) ? (
                  <LinkButton to="/sign-in" variant="primary">
                    {t('common.signIn')}
                  </LinkButton>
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
                  {t('ask.recentCheckBody', {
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
            checked={draft.confirmRecentCheck}
            onChange={(checked) => {
              setValidationError(null)
              dispatch({ type: 'set_confirm_recent_check', confirmed: checked })
            }}
            disabled={!canCall}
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
                <LinkButton to="/sign-in" variant="primary">
                  {t('common.signIn')}
                </LinkButton>
              ) : undefined
            }
          />
        </div>
      ) : null}

      {draft.step === 'form' ? (
        <form onSubmit={handleAdvanceToReview} noValidate className="mt-5 space-y-6">
          {/* Languages bar + separate selectors (never flag-only) */}
          <section
            aria-labelledby="languages-heading"
            className="ca-card space-y-4 rounded-2xl border border-border-subtle bg-surface p-4"
          >
            <div className="ca-band rounded-xl bg-section-band px-3.5 py-2.5">
              <h2 id="languages-heading" className="m-0 text-base font-bold text-ink">
                {t('ask.languagesHeading')}
              </h2>
              <p className="mt-0.5 mb-0 text-sm font-semibold text-selected-text">
                {t('ask.languageSummary', {
                  spoken: formatLanguageName(draft.spokenLang),
                  reading: formatLanguageName(draft.readingLang),
                })}
              </p>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="min-w-0">
                <label
                  htmlFor="spoken-lang-select"
                  className="block text-sm font-bold text-ink"
                >
                  {t('ask.spokenLangLabel')}
                </label>
                <p id="spoken-lang-hint" className="mt-0.5 mb-1.5 text-xs text-ink-secondary">
                  {t('ask.spokenLangHint')}
                </p>
                <select
                  id="spoken-lang-select"
                  aria-describedby="spoken-lang-hint"
                  value={draft.spokenLang}
                  disabled={!canCall}
                  onChange={(e) =>
                    dispatch({ type: 'set_spoken_lang', lang: e.target.value as Language })
                  }
                  className="min-h-12 w-full rounded-xl border border-border-control bg-surface px-3 py-2 text-base font-semibold text-ink disabled:opacity-60"
                >
                  {session.languages.spoken.map((lang) => (
                    <option key={lang} value={lang}>
                      {formatLanguageName(lang)}
                    </option>
                  ))}
                </select>
              </div>

              <div className="min-w-0">
                <label
                  htmlFor="reading-lang-select"
                  className="block text-sm font-bold text-ink"
                >
                  {t('ask.readingLangLabel')}
                </label>
                <p id="reading-lang-hint" className="mt-0.5 mb-1.5 text-xs text-ink-secondary">
                  {t('ask.readingLangHint')}
                </p>
                <select
                  id="reading-lang-select"
                  aria-describedby="reading-lang-hint"
                  value={draft.readingLang}
                  disabled={!canCall}
                  onChange={(e) =>
                    dispatch({ type: 'set_reading_lang', lang: e.target.value as Language })
                  }
                  className="min-h-12 w-full rounded-xl border border-border-control bg-surface px-3 py-2 text-base font-semibold text-ink disabled:opacity-60"
                >
                  {session.languages.reading.map((lang) => (
                    <option key={lang} value={lang}>
                      {formatLanguageName(lang)}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </section>

          {/* Suggested unanswered topics for this branch */}
          {unansweredSuggestions.length > 0 ? (
            <section
              aria-labelledby="suggested-topics-heading"
              className="ca-card space-y-3 rounded-2xl border border-border-subtle bg-surface p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 id="suggested-topics-heading" className="m-0 text-lg font-bold text-ink">
                  {t('ask.suggestedHeading', { name: branch.name })}
                </h2>
                {!allSuggestedSelected ? (
                  <Button
                    variant="secondary"
                    disabled={!canCall}
                    onClick={() => {
                      setValidationError(null)
                      dispatch({
                        type: 'add_topics',
                        topics: unansweredSuggestions.map((item) => item.topic),
                      })
                    }}
                  >
                    {t('ask.suggestedAddAll')}
                  </Button>
                ) : null}
              </div>

              <p className="m-0 text-sm text-ink-secondary">{t('ask.suggestedDescription')}</p>

              <div className="flex flex-wrap gap-2">
                {unansweredSuggestions.map((item) => {
                  const selected = draft.selectedTopics.includes(item.topic)
                  return (
                    <button
                      key={item.topic}
                      type="button"
                      disabled={!canCall}
                      aria-pressed={selected}
                      onClick={() => {
                        setValidationError(null)
                        dispatch({ type: 'toggle_topic', topic: item.topic })
                      }}
                      className={`ca-chip inline-flex min-h-12 cursor-pointer items-center gap-1.5 rounded-full border px-3.5 py-2 text-sm font-bold transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                        selected
                          ? 'ca-selected border-selected-text/40 bg-selected text-selected-text'
                          : 'border-border-control bg-canvas text-ink hover:bg-surface-subtle'
                      }`}
                    >
                      {selected ? <CheckIcon size={15} /> : null}
                      <span>{TOPICS[item.topic].label}</span>
                    </button>
                  )
                })}
              </div>
            </section>
          ) : null}

          {/* All topics from TOPICS grouped in native fieldsets */}
          <section aria-labelledby="questions-heading" className="space-y-4">
            <div className="ca-band rounded-xl bg-section-band px-4 py-2.5">
              <h2 id="questions-heading" className="m-0">
                {t('ask.questionsHeading')}
              </h2>
            </div>
            <p className="m-0 text-sm text-ink-secondary">{t('ask.questionsHelper')}</p>

            {severeAllergySelected ? (
              <aside
                aria-label={t('warnings.importantNotice')}
                className="ca-card flex items-start gap-3 rounded-2xl border border-unknown-text/35 bg-unknown px-4 py-3 text-unknown-text"
              >
                <InfoIcon size={20} className="mt-0.5 shrink-0" />
                <p className="m-0 text-sm font-semibold">{t('warnings.emergencyMedication')}</p>
              </aside>
            ) : null}

            <div className="space-y-5">
              {groupedTopics.map(({ group, topics }) => (
                <fieldset
                  key={group}
                  className="ca-card m-0 space-y-2.5 rounded-2xl border border-border-subtle bg-surface p-4"
                >
                  <legend className="px-1 text-base font-bold text-ink">
                    {t(`topicGroups.${group}`)}
                  </legend>
                  <div className="space-y-2">
                    {topics.map((topic) => (
                      <CheckboxRow
                        key={topic}
                        id={`ask-topic-${topic}`}
                        label={TOPICS[topic].label}
                        description={TOPICS[topic].question}
                        checked={draft.selectedTopics.includes(topic)}
                        disabled={!canCall}
                        onChange={() => {
                          setValidationError(null)
                          dispatch({ type: 'toggle_topic', topic })
                        }}
                      />
                    ))}
                  </div>
                </fieldset>
              ))}
            </div>
          </section>

          {/* Optional custom question (up to 300 chars) */}
          <section
            aria-labelledby="custom-question-heading"
            className="ca-card space-y-2 rounded-2xl border border-border-subtle bg-surface p-4"
          >
            <h2 id="custom-question-heading" className="m-0 text-lg font-bold text-ink">
              {t('ask.customQuestionHeading')}
            </h2>
            <label htmlFor="custom-question-input" className="block text-sm font-semibold text-ink">
              {t('ask.customQuestionLabel')}
            </label>
            <textarea
              id="custom-question-input"
              rows={3}
              maxLength={CUSTOM_QUESTION_MAX}
              disabled={!canCall}
              value={draft.customQuestion}
              placeholder={t('ask.customQuestionPlaceholder')}
              aria-describedby="custom-question-hint custom-question-count"
              onChange={(e) => {
                setValidationError(null)
                dispatch({ type: 'set_custom_question', value: e.target.value })
              }}
              className="w-full rounded-xl border border-border-control bg-canvas px-3.5 py-2.5 text-base text-ink placeholder:text-ink-secondary disabled:opacity-60"
            />
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-secondary">
              <span id="custom-question-hint">
                {t('ask.customQuestionHint', { max: CUSTOM_QUESTION_MAX })}
              </span>
              <span id="custom-question-count" className="font-semibold">
                {t('ask.characterCount', {
                  count: draft.customQuestion.length,
                  max: CUSTOM_QUESTION_MAX,
                })}
              </span>
            </div>
          </section>

          {/* How should we introduce you? */}
          <fieldset className="ca-card m-0 space-y-2.5 rounded-2xl border border-border-subtle bg-surface p-4">
            <legend className="px-1 text-lg font-bold text-ink">
              {t('ask.introduceHeading')}
            </legend>
            <p className="mt-0 mb-2 text-sm text-ink-secondary">{t('ask.introduceHint')}</p>

            {(
              [
                { value: 'none', label: t('ask.introduceJustCustomer') },
                { value: 'cannot_phone', label: t('ask.introduceCannotPhone') },
                { value: 'language_barrier', label: t('ask.introduceLanguageBarrier') },
              ] as const
            ).map((option) => {
              const checked = draft.introduceChoice === option.value
              return (
                <label
                  key={option.value}
                  htmlFor={`introduce-${option.value}`}
                  className={`flex min-h-12 cursor-pointer items-center gap-3 rounded-xl border px-3.5 py-2.5 transition-colors ${
                    checked
                      ? 'ca-selected border-selected-text/40 bg-selected text-selected-text'
                      : 'border-border-subtle bg-canvas text-ink hover:bg-surface-subtle'
                  } ${!canCall ? 'cursor-not-allowed opacity-60' : ''}`}
                >
                  <input
                    id={`introduce-${option.value}`}
                    type="radio"
                    name="introduceAs"
                    value={option.value}
                    checked={checked}
                    disabled={!canCall}
                    onChange={() => dispatch({ type: 'set_introduce', choice: option.value })}
                    className="h-5 w-5 shrink-0 accent-action"
                  />
                  <span className="text-base font-semibold">{option.label}</span>
                </label>
              )
            })}
          </fieldset>

          {/* Inline validation notice */}
          {validationError ? (
            <div
              ref={validationRef}
              tabIndex={-1}
              role="alert"
              className="rounded-2xl border-2 border-destructive bg-surface p-4 text-sm font-bold text-destructive"
            >
              {validationError}
            </div>
          ) : null}

          {/* Primary CTA in normal flow so 200% text on 320px is never obscured */}
          <div className="pt-2 pb-[env(safe-area-inset-bottom)]">
            <Button type="submit" variant="primary" fullWidth disabled={!canCall}>
              {t('ask.reviewButton')}
            </Button>
          </div>
        </form>
      ) : (
        /* Step 2: Review before calling */
        <section
          aria-labelledby="review-call-heading"
          className="mt-5 space-y-5"
        >
          <div className="ca-band rounded-xl bg-section-band px-4 py-2.5">
            <h2
              id="review-call-heading"
              ref={reviewHeadingRef}
              tabIndex={-1}
              className="m-0"
            >
              {t('ask.reviewHeading')}
            </h2>
          </div>

          <div className="ca-card space-y-4 rounded-2xl border border-border-subtle bg-surface p-4">
            <dl className="m-0 space-y-3 text-base">
              <div>
                <dt className="text-sm font-bold text-ink-secondary">
                  {t('ask.reviewRestaurantLabel')}
                </dt>
                <dd className="m-0 mt-0.5 font-bold text-ink">{branch.name}</dd>
                <dd className="m-0 text-sm text-ink-secondary">{branch.address}</dd>
              </div>

              <div className="border-t border-border-subtle pt-3">
                <dt className="text-sm font-bold text-ink-secondary">
                  {t('ask.reviewLanguagesLabel')}
                </dt>
                <dd className="m-0 mt-0.5 text-ink">
                  {t('ask.reviewSpokenRow', { lang: formatLanguageName(draft.spokenLang) })}
                </dd>
                <dd className="m-0 text-ink">
                  {t('ask.reviewReadingRow', { lang: formatLanguageName(draft.readingLang) })}
                </dd>
              </div>

              <div className="border-t border-border-subtle pt-3">
                <dt className="text-sm font-bold text-ink-secondary">
                  {t('ask.reviewIntroduceLabel')}
                </dt>
                <dd className="m-0 mt-0.5 text-ink">{getIntroduceLabel(draft.introduceChoice)}</dd>
              </div>

              <div className="border-t border-border-subtle pt-3">
                <dt className="text-sm font-bold text-ink-secondary">
                  {t('ask.reviewQuestionsLabel')}
                </dt>
                <dd className="m-0 mt-1.5">
                  <ul className="m-0 space-y-2 pl-5 list-disc">
                    {draft.selectedTopics.map((topic) => (
                      <li key={topic}>
                        <span className="font-bold text-ink">{TOPICS[topic].label}: </span>
                        <span className="text-ink-secondary">{TOPICS[topic].question}</span>
                      </li>
                    ))}
                    {trimmedCustom.length > 0 ? (
                      <li>
                        <span className="font-bold text-ink">
                          {t('ask.reviewCustomQuestionLabel')}:{' '}
                        </span>
                        <span className="text-ink-secondary">{trimmedCustom}</span>
                      </li>
                    ) : null}
                  </ul>
                </dd>
              </div>

              <div className="border-t border-border-subtle pt-3">
                <dt className="text-sm font-bold text-ink-secondary">
                  {t('ask.reviewQuotaLabel')}
                </dt>
                <dd className="m-0 mt-0.5 flex flex-wrap items-center gap-2">
                  <StatusBadge
                    label={t('ask.reviewQuotaUse', { dailyLimit })}
                    tone="selected"
                    icon="info"
                  />
                </dd>
                <dd className="m-0 mt-1 text-xs text-ink-secondary">
                  {t('ask.reviewQuotaUsedDetail', {
                    usedToday,
                    dailyLimit,
                    usedThisMonth,
                    monthlyLimit,
                  })}
                </dd>
              </div>
            </dl>
          </div>

          {/* Required disclosures & SPEC section 13 retention wording */}
          <div className="ca-card space-y-2.5 rounded-2xl border border-border-subtle bg-surface p-4">
            <h3 className="m-0 text-base font-bold text-ink">
              {t('ask.reviewBeforeCallHeading')}
            </h3>
            <ul className="m-0 list-disc space-y-2 pl-5 text-sm text-ink">
              <li>{t('ask.reviewAutomatedDisclosure')}</li>
              <li>{t('ask.reviewPrivateByDefault')}</li>
              <li className="font-semibold">{t('warnings.callRetention')}</li>
            </ul>
          </div>

          {severeAllergySelected ? (
            <aside
              aria-label={t('warnings.importantNotice')}
              className="ca-card flex items-start gap-3 rounded-2xl border border-unknown-text/35 bg-unknown px-4 py-3 text-unknown-text"
            >
              <InfoIcon size={20} className="mt-0.5 shrink-0" />
              <p className="m-0 text-sm font-semibold">{t('warnings.emergencyMedication')}</p>
            </aside>
          ) : null}

          <div className="flex flex-col gap-3 pt-2 pb-[env(safe-area-inset-bottom)] sm:flex-row sm:items-center">
            <Button
              variant="primary"
              fullWidth
              disabled={!canCall || startCallMutation.isPending}
              onClick={handleStartCall}
            >
              <PhoneIcon size={20} />
              <span>
                {startCallMutation.isPending
                  ? t('ask.startingCallButton')
                  : t('ask.startCallButton')}
              </span>
            </Button>
            <Button
              variant="secondary"
              fullWidth
              disabled={startCallMutation.isPending || hasUnresolvedStart}
              onClick={() => {
                setSubmitError(null)
                dispatch({ type: 'back_to_form' })
              }}
            >
              {t('ask.editQuestionsButton')}
            </Button>
          </div>
        </section>
      )}
    </div>
  )
}

export default AskRestaurantScreen
