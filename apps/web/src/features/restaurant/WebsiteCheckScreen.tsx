import { useCallSessionMemory } from '../../app/CallSessionMemoryContext'
import { usePreferences } from '../../app/PreferencesContext'
import {
  TOPICS,
  type Topic,
  type BranchDetail,
  type SearchResponse,
  type WebsiteStatus,
} from '@callahead/contract'
import {
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
} from '@tanstack/react-query'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useParams } from 'react-router'
import {
  ApiError,
  buildSignInPath,
  getRestaurant,
  queryKeys,
  startWebsiteCheck,
  getSessionScope,
  useSessionQuery,
} from '../../api'
import { useExploreState } from '../../app/ExploreStateContext'
import { useSavedBranches } from '../../app/SavedBranchesContext'
import {
  formatWait,
  hasSevereAllergyTopic,
  formatLocalDate,
  formatLocalDateTime,
  isOlderThan90Days,
} from '../../lib/format'
import {
  AlertIcon,
  BookmarkIcon,
  Button,
  DocumentIcon,
  EmptyState,
  ErrorNotice,
  EvidenceRow,
  getLoadErrorMessage,
  InfoIcon,
  LinkButton,
  PhoneIcon,
  RestaurantPhoto,
  SourceLink,
  StatusBadge,
  StickyActions,
  TopicIcon,
  TopicRow,
  CheckboxRow,
} from '../../ui'
import {
  getStillUnansweredTopics,
  groupStaffEvidence,
  needsAutomaticWebsiteCheck,
  nextCheckPollDelayMs,
  WEBSITE_CHECK_POLL_TIMEOUT_MS,
} from './evidenceHelpers'
import { WebsiteReading } from './WebsiteReading'
import { PdfTextDialog } from './PdfTextDialog'
import { ReportErrorForm } from './ReportErrorForm'

function syncSearchCacheWebsiteStatus(
  queryClient: QueryClient,
  branchId: string,
  status: WebsiteStatus,
): void {
  queryClient.setQueriesData<InfiniteData<SearchResponse>>(
    { queryKey: ['restaurants', 'search'] },
    (existing) => {
      if (!existing) return existing
      let changed = false
      const pages = existing.pages.map((page) => {
        let pageChanged = false
        const nextResults = page.results.map((card) => {
          if (card.id !== branchId || card.websiteStatus === status) return card
          pageChanged = true
          changed = true
          return { ...card, websiteStatus: status }
        })
        return pageChanged ? { ...page, results: nextResults } : page
      })
      return changed ? { ...existing, pages } : existing
    },
  )
}

interface ActionErrorState {
  message: string
  requiresSignIn: boolean
}

export function WebsiteCheckScreen() {
  const { id = '' } = useParams()
  const { t, i18n } = useTranslation()
  const queryClient = useQueryClient()
  const { isSaved, toggleSaved } = useSavedBranches()
  const { state: exploreState } = useExploreState()

  const { savedNeeds } = usePreferences()
  const { setAskPreselect } = useCallSessionMemory()
  const [selection, setSelection] = useState<{
    id: string
    scope: string
    topics: Topic[]
  } | null>(null)
  // Ticks belong to one account: another person on this device must not see them.
  const [pdfDialogOpen, setPdfDialogOpen] = useState(false)
  const [reportErrorOpen, setReportErrorOpen] = useState(false)
  const [reportErrorSubmitted, setReportErrorSubmitted] = useState(false)
  const [checkStartError, setCheckStartError] = useState<ActionErrorState | null>(null)
  const [checkCooldown, setCheckCooldown] = useState<{
    branchId: string
    untilMs: number
    announcedText: string
  } | null>(null)
  const [cooldownTick, setCooldownTick] = useState(0)
  const [pollTimedOut, setPollTimedOut] = useState(false)
  const [completedAnnouncement, setCompletedAnnouncement] = useState<string | null>(null)

  const reportErrorButtonRef = useRef<HTMLButtonElement>(null)
  const pollAttemptRef = useRef(0)
  const pollStartedAtRef = useRef<number | null>(null)
  const autoCheckedBranchIdRef = useRef<string | null>(null)
  const previousStatusRef = useRef<{ branchId: string; status: WebsiteStatus } | null>(null)

  useEffect(() => {
    setReportErrorOpen(false)
    setReportErrorSubmitted(false)
  }, [id])

  const sessionQuery = useSessionQuery()
  const sessionScope = getSessionScope(sessionQuery.data)

  const branchQueryKey = queryKeys.restaurantDetail(i18n.language, id)
  const branchQuery = useQuery({
    queryKey: branchQueryKey,
    queryFn: ({ signal }) => getRestaurant(id, signal),
    enabled: Boolean(id),
  })

  const startCheckMutation = useMutation({
    mutationFn: () => startWebsiteCheck(id),
    onMutate: () => {
      setCheckStartError(null)
      setCheckCooldown(null)
      setPollTimedOut(false)
      setCompletedAnnouncement(null)
    },
    onSuccess: (result) => {
      pollAttemptRef.current = 0
      pollStartedAtRef.current = result.status === 'checking' ? Date.now() : null
      setPollTimedOut(false)
      if (result.retryAfter && result.retryAfter > 0) {
        setCheckCooldown({
          branchId: id,
          untilMs: Date.now() + result.retryAfter * 1000,
          announcedText: t('restaurant.checkRetryAfter', { count: result.retryAfter }),
        })
      } else {
        setCheckCooldown(null)
      }
      queryClient.setQueryData<BranchDetail>(branchQueryKey, (current) => {
        if (!current) return current
        return {
          ...current,
          website: {
            ...current.website,
            status: result.status,
          },
        }
      })
      syncSearchCacheWebsiteStatus(queryClient, id, result.status)
    },
    onError: (error) => {
      if (error instanceof ApiError) {
        if (error.status === 401 || error.code === 'sign_in_required') {
          setCheckStartError({ message: t('errors.signInRequired'), requiresSignIn: true })
          return
        }
        if (error.status === 403 || error.code === 'not_allowed') {
          setCheckStartError({
            message: error.sessionRefreshed
              ? t('errors.sessionRefreshedRetry')
              : t('errors.forbidden'),
            requiresSignIn: false,
          })
          return
        }
        if (error.code === 'rate_limited' && error.retryAfterSeconds) {
          setCheckStartError({
            message: t('restaurant.checkRateLimited', { wait: formatWait(error.retryAfterSeconds) }),
            requiresSignIn: false,
          })
          return
        }
      }
      setCheckStartError({ message: t('restaurant.checkFailedStart'), requiresSignIn: false })
    },
  })

  const branch = branchQuery.data
  const websiteStatus = branch?.website.status
  const refetchBranch = branchQuery.refetch
  const mutateStartCheck = startCheckMutation.mutate
  const isStartingCheck = startCheckMutation.isPending

  // Sync Explore cached cards whenever this branch's website status is loaded or changes.
  useEffect(() => {
    if (!branch) return
    syncSearchCacheWebsiteStatus(queryClient, branch.id, branch.website.status)
  }, [branch, queryClient])

  // Track completion transition so the persistent live region reliably announces outcomes.
  useEffect(() => {
    if (!branch) return
    const prev = previousStatusRef.current
    if (
      prev &&
      prev.branchId === branch.id &&
      prev.status === 'checking' &&
      branch.website.status !== 'checking'
    ) {
      setCompletedAnnouncement(
        t('restaurant.checkCompletedAnnouncement', {
          status: t(`websiteStatus.${branch.website.status}`),
        }),
      )
    } else if (branch.website.status === 'checking') {
      setCompletedAnnouncement(null)
    }
    previousStatusRef.current = { branchId: branch.id, status: branch.website.status }
  }, [branch, t])

  // SPEC section 8: automatically start a website check once per visit when no check
  // occurred in the last 30 days, only after the session is ready, and never for no_website.
  useEffect(() => {
    if (
      !sessionQuery.isSuccess ||
      !branch ||
      branch.id !== id ||
      autoCheckedBranchIdRef.current === branch.id ||
      isStartingCheck
    ) {
      return
    }
    if (!branch.detailsMissing && needsAutomaticWebsiteCheck(branch.website, branch.websiteUrl)) {
      autoCheckedBranchIdRef.current = branch.id
      mutateStartCheck()
    }
  }, [branch, id, isStartingCheck, mutateStartCheck, sessionQuery.isSuccess])

  // Poll with increasing backoff while checking, stopping cleanly after 45 seconds.
  useEffect(() => {
    if (websiteStatus !== 'checking') {
      pollAttemptRef.current = 0
      pollStartedAtRef.current = null
      setPollTimedOut(false)
      return
    }

    if (pollTimedOut || branchQuery.isError) {
      return
    }

    if (pollStartedAtRef.current === null) {
      pollStartedAtRef.current = Date.now()
    }

    const elapsed = Date.now() - pollStartedAtRef.current
    const remaining = WEBSITE_CHECK_POLL_TIMEOUT_MS - elapsed
    if (remaining <= 0) {
      setPollTimedOut(true)
      return
    }

    const deadlineTimer = window.setTimeout(() => {
      setPollTimedOut(true)
    }, remaining)

    let pollTimer: number | undefined
    if (!branchQuery.isFetching) {
      const delayMs = nextCheckPollDelayMs(pollAttemptRef.current)
      if (delayMs < remaining) {
        pollTimer = window.setTimeout(() => {
          pollAttemptRef.current += 1
          void refetchBranch()
        }, delayMs)
      }
    }

    return () => {
      window.clearTimeout(deadlineTimer)
      if (pollTimer !== undefined) {
        window.clearTimeout(pollTimer)
      }
    }
  }, [
    websiteStatus,
    pollTimedOut,
    branchQuery.isError,
    branchQuery.isFetching,
    branchQuery.dataUpdatedAt,
    refetchBranch,
  ])

  const handleClosePdfDialog = useCallback(() => setPdfDialogOpen(false), [])

  const activeCooldown = checkCooldown && checkCooldown.branchId === id ? checkCooldown : null
  const cooldownRemainingMs = activeCooldown ? activeCooldown.untilMs - Date.now() : 0
  const cooldownRemainingSeconds =
    activeCooldown && cooldownRemainingMs > 0
      ? Math.max(1, Math.ceil(cooldownRemainingMs / 1000))
      : null
  const isCooldownActive = cooldownRemainingSeconds !== null

  useEffect(() => {
    if (!activeCooldown) return
    const remainingMs = activeCooldown.untilMs - Date.now()
    if (remainingMs <= 0) {
      setCheckCooldown((current) =>
        current && current.branchId === activeCooldown.branchId ? null : current,
      )
      return
    }
    const delayMs = remainingMs <= 1000 ? remainingMs : ((remainingMs - 1) % 1000) + 1
    const timer = window.setTimeout(() => {
      if (Date.now() >= activeCooldown.untilMs) {
        setCheckCooldown((current) =>
          current && current.branchId === activeCooldown.branchId ? null : current,
        )
      } else {
        setCooldownTick((tick) => tick + 1)
      }
    }, delayMs)
    return () => window.clearTimeout(timer)
  }, [activeCooldown, cooldownTick])

  function getBranchErrorDetails(error: unknown): ActionErrorState {
    const requiresSignIn =
      error instanceof ApiError &&
      (error.status === 401 || error.code === 'sign_in_required')
    return {
      message: getLoadErrorMessage(error, t),
      requiresSignIn,
    }
  }

  const isCheckingActive =
    isStartingCheck || (websiteStatus === 'checking' && !pollTimedOut && !branchQuery.isError)

  function handleCheckButtonClick() {
    if (isCheckingActive || isCooldownActive) return
    if (!sessionQuery.isSuccess) {
      void sessionQuery.refetch().then((refreshed) => {
        if (refreshed.isSuccess) {
          mutateStartCheck()
        } else {
          setCheckStartError({ message: t('errors.sessionInitFailed'), requiresSignIn: false })
        }
      })
      return
    }
    mutateStartCheck()
  }

  const isDemoSessionOrBranch = Boolean(branch?.isDemo || sessionQuery.data?.user?.isDemo)
  const checkTimedOutMessage = isDemoSessionOrBranch
    ? t('restaurant.checkTimedOutDemo')
    : t('restaurant.checkTimedOut')

  // Persistent polite status message kept mounted across loading, checking, completion and errors.
  let liveStatusMessage = ''
  if (branchQuery.isPending) {
    liveStatusMessage = t('restaurant.loading')
  } else if (branchQuery.isError && branch) {
    liveStatusMessage = t('restaurant.refreshFailedBody')
  } else if (pollTimedOut && websiteStatus === 'checking') {
    liveStatusMessage = checkTimedOutMessage
  } else if (isStartingCheck) {
    liveStatusMessage = t('restaurant.startingCheck')
  } else if (activeCooldown) {
    liveStatusMessage = activeCooldown.announcedText
  } else if (websiteStatus === 'checking') {
    liveStatusMessage = t('restaurant.checkingHint')
  } else if (completedAnnouncement) {
    liveStatusMessage = completedAnnouncement
  }

  const persistentLiveRegion = (
    <div
      role="status"
      aria-live="polite"
      aria-atomic="true"
      data-testid="website-check-live-status"
      className="sr-only"
    >
      {liveStatusMessage}
    </div>
  )

  if (branchQuery.isPending) {
    return (
      <div className="mx-auto max-w-[680px] px-5 pt-5">
        {persistentLiveRegion}
        <h1 tabIndex={-1} data-route-loading="true" className="m-0">
          {t('restaurant.heading')}
        </h1>
        <p className="mt-4 text-base text-ink-secondary">{t('restaurant.loading')}</p>
      </div>
    )
  }

  // Full-page error ONLY when there is no cached branch data available.
  if (branchQuery.isError && !branch) {
    const isNotFound = branchQuery.error instanceof ApiError && branchQuery.error.status === 404
    const errorDetails = getBranchErrorDetails(branchQuery.error)

    return (
      <div className="mx-auto max-w-[680px] px-5 pt-5">
        {persistentLiveRegion}
        <h1 tabIndex={-1} className="m-0">
          {isNotFound ? t('restaurant.notFoundTitle') : t('restaurant.heading')}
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
              title={t('restaurant.errorTitle')}
              message={errorDetails.message}
              action={
                errorDetails.requiresSignIn ? (
                  <LinkButton to={buildSignInPath(`/restaurants/${id}`)} variant="primary">
                    {t('common.signIn')}
                  </LinkButton>
                ) : undefined
              }
              onRetry={() => {
                void branchQuery.refetch()
              }}
            />
          )}
        </div>
      </div>
    )
  }

  if (!branch) return null

  const saved = isSaved(branch.id)
  const detailsMissing = Boolean(branch.detailsMissing)
  const suppressNoWebsiteStatus = detailsMissing && branch.website.status === 'no_website'
  const showAddressRow = Boolean(branch.address)
  const showWebsiteRow = Boolean(branch.websiteUrl) || !detailsMissing
  const { conflicts, regularReports } = groupStaffEvidence(branch.reports)
  const needs = exploreState.topicsCustomised
    ? exploreState.topics
    : savedNeeds.length
      ? savedNeeds
      : exploreState.topics
  const unansweredTopics = getStillUnansweredTopics(branch, needs)
  const chosen =
    selection?.id === id && selection.scope === sessionScope
      ? selection.topics
      : needs.filter((topic) => unansweredTopics.some((item) => item.topic === topic))
  const hasBackgroundRefreshError = branchQuery.isError
  const backgroundErrorDetails = hasBackgroundRefreshError
    ? getBranchErrorDetails(branchQuery.error)
    : null
  const showGuidePanel =
    !suppressNoWebsiteStatus ||
    hasBackgroundRefreshError ||
    Boolean(checkStartError) ||
    branch.website.pdfTexts.length > 0
  const showWebsiteSection = !suppressNoWebsiteStatus || branch.website.claims.length > 0
  const showEmergencyMedication = hasSevereAllergyTopic([...needs, ...chosen])
  const isCallsDisabled =
    !isDemoSessionOrBranch &&
    ((!branch.calling.available && branch.calling.reason === 'calls_disabled') ||
      (sessionQuery.isSuccess &&
        !sessionQuery.data.calling.allowed &&
        sessionQuery.data.calling.reason === 'calls_disabled'))

  function renderGoogleValue(value: boolean | null): string {
    if (value === true) return t('restaurant.googleYes')
    if (value === false) return t('restaurant.googleNo')
    return t('restaurant.googleUnknown')
  }

  function renderWebsiteEmptyMessage(): string {
    if (!branch) return ''
    switch (branch.website.status) {
      case 'not_checked':
        return t('restaurant.evidenceWebsiteNotChecked')
      case 'checking':
        return pollTimedOut ? checkTimedOutMessage : t('restaurant.evidenceWebsiteChecking')
      case 'no_website':
        return t('restaurant.evidenceWebsiteNoSite')
      case 'partly_checked':
        return t('restaurant.evidenceWebsitePartly')
      case 'could_not_check':
        return t('restaurant.evidenceWebsiteCouldNotCheck')
      case 'no_guide_found':
      case 'guide_found':
        return t('restaurant.evidenceWebsiteEmpty')
    }
  }

  function getCheckButtonLabel(): string {
    if (isStartingCheck) return t('restaurant.startingCheck')
    if (branch?.website.status === 'checking' && !pollTimedOut && !hasBackgroundRefreshError) {
      return t('restaurant.checkingButton')
    }
    if (pollTimedOut) return t('restaurant.checkAgainShort')
    if (branch?.website.status === 'not_checked') return t('restaurant.checkWebsite')
    return t('restaurant.checkAgainShort')
  }

  return (
    <div className="website mx-auto max-w-[680px] px-5">
      {persistentLiveRegion}

      {branch.photo && (
        <div className="mb-3">
          <RestaurantPhoto name={branch.name} photo={branch.photo} eager roundedTop={false} />
        </div>
      )}

      {/* Heading and Save button */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h1 tabIndex={-1} className="m-0 min-w-0 flex-1">
          <span className="block">{t('restaurant.heading')}</span>
          <span className="mt-1 block text-2xl font-bold text-ink">{branch.name}</span>
        </h1>

        <button
          type="button"
          aria-pressed={saved}
          aria-label={
            saved
              ? t('common.removeSavedRestaurant', { name: branch.name })
              : t('common.saveRestaurant', { name: branch.name })
          }
          onClick={() => toggleSaved(branch.id)}
          className={`inline-flex min-h-12 min-w-12 shrink-0 cursor-pointer items-center justify-center rounded-full border px-3.5 text-sm font-bold transition-colors ${
            saved
              ? 'ca-selected border-selected-text/40 bg-selected text-selected-text'
              : 'border-border-control bg-surface text-ink hover:bg-surface-subtle'
          }`}
        >
          <BookmarkIcon size={22} filled={saved} />
        </button>
      </div>

      {/* Calm notice when Google details could not be loaded right now */}
      {detailsMissing ? (
        <p
          data-testid="details-missing-notice"
          className="mt-3 mb-0 flex items-start gap-2 rounded-xl border border-border-subtle bg-surface-subtle px-3.5 py-2.5 text-sm text-ink-secondary"
        >
          <InfoIcon size={18} className="mt-0.5 shrink-0 text-ink" />
          <span>{t('restaurant.detailsMissingNotice')}</span>
        </p>
      ) : null}

      {/* Branch address, official website, and check status */}
      {showGuidePanel ? (
      <section
        aria-label={branch.name}
        className="guide-panel mt-4 rounded-2xl bg-section-band px-3 pt-2 pb-3"
      >
        {!suppressNoWebsiteStatus || hasBackgroundRefreshError ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              {!suppressNoWebsiteStatus ? (
                <>
                  {branch.website.status === 'guide_found' ? (
                    <DocumentIcon size={28} />
                  ) : (
                    <InfoIcon size={28} />
                  )}
                  <strong>
                    {branch.website.status === 'guide_found'
                      ? t('guide.title')
                      : t(`websiteStatus.${branch.website.status}`)}
                  </strong>
                </>
              ) : null}
              {hasBackgroundRefreshError ? (
                <StatusBadge
                  label={t('restaurant.previouslyRetrievedBadge')}
                  tone="warning"
                  icon="alert"
                />
              ) : null}
            </div>
            {branch.website.checkedAt ? (
              <span className="rounded-xl bg-canvas px-2 py-1 text-xs">
                {formatLocalDate(branch.website.checkedAt, branch.timeZone) ===
                formatLocalDate(new Date().toISOString(), branch.timeZone)
                  ? t('guide.today')
                  : t('restaurant.lastChecked', {
                      date: formatLocalDate(branch.website.checkedAt, branch.timeZone),
                    })}
              </span>
            ) : null}
          </div>
        ) : null}
        {branch.website.status === 'partly_checked' ? (
          <p className="m-0 mt-1 text-sm text-ink">{t('guide.partlyHint')}</p>
        ) : null}
        {branch.website.status === 'checking' && !pollTimedOut && !hasBackgroundRefreshError ? (
          // Two boxes, because the last box in this panel has no space around its text (index.css).
          <div>
            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2 overflow-hidden rounded-xl bg-selected px-3.5 py-3">
              <WebsiteReading />
              <p className="m-0 min-w-36 flex-1 text-base font-semibold text-selected-text">
                {t('restaurant.checkingHint')}
              </p>
            </div>
          </div>
        ) : null}

        {branch.website.status === 'checking' && pollTimedOut ? (
          <p className="m-0 rounded-xl border border-unknown-text/30 bg-unknown px-3.5 py-2.5 text-sm font-semibold text-unknown-text">
            {checkTimedOutMessage}
          </p>
        ) : null}

        {hasBackgroundRefreshError && backgroundErrorDetails ? (
          <ErrorNotice
            title={t('restaurant.refreshFailedTitle')}
            message={
              backgroundErrorDetails.requiresSignIn
                ? backgroundErrorDetails.message
                : t('restaurant.refreshFailedBody')
            }
            action={
              backgroundErrorDetails.requiresSignIn ? (
                <LinkButton to={buildSignInPath(`/restaurants/${branch.id}`)} variant="primary">
                  {t('common.signIn')}
                </LinkButton>
              ) : undefined
            }
            onRetry={() => {
              void branchQuery.refetch()
            }}
          />
        ) : null}

        {checkStartError ? (
          <div
            role="alert"
            className="space-y-2 rounded-xl border border-destructive/40 bg-canvas p-3"
          >
            <p className="m-0 text-sm font-semibold text-destructive">{checkStartError.message}</p>
            {checkStartError.requiresSignIn ? (
              <div>
                <LinkButton to={buildSignInPath(`/restaurants/${branch.id}`)} variant="primary">
                  {t('common.signIn')}
                </LinkButton>
              </div>
            ) : null}
          </div>
        ) : null}

        {branch.website.pdfTexts[0] ? (
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <SourceLink href={branch.website.pdfTexts[0].sourceUrl} label={t('guide.pdf')} />
            <Button variant="secondary" onClick={() => setPdfDialogOpen(true)}>
              <DocumentIcon size={18} />
              <span>{t('restaurant.readPdfAsText')}</span>
            </Button>
          </div>
        ) : null}
      </section>
      ) : null}
      {/* Evidence group 1: Website */}
      {showWebsiteSection ? (
      <section aria-labelledby="evidence-website-heading" className="mt-6">
        <div className="ca-band rounded-xl bg-section-band px-4 py-2.5">
          <h2 id="evidence-website-heading" className="m-0">
            {branch.website.status === 'guide_found'
              ? t('guide.heading')
              : t('restaurant.evidenceWebsiteHeading')}
          </h2>
        </div>

        <div className="ca-card mt-3 rounded-2xl border border-border-subtle bg-surface px-4 py-3">
          {branch.website.claims.length > 0 ? (
            <div className="divide-y divide-border-subtle">
              {branch.website.claims.map((claim) => (
                <EvidenceRow
                  key={claim.id}
                  topic={claim.topic}
                  topicLabel={TOPICS[claim.topic].label}
                  text={claim.text}
                  snippet={claim.snippet}
                  snippetLang={claim.snippetLang}
                  source={
                    <SourceLink
                      href={claim.sourceUrl}
                      context={t('evidence.source', { topic: TOPICS[claim.topic].label })}
                      label={
                        claim.pdfPage
                          ? t('evidence.page', { page: claim.pdfPage })
                          : t('restaurant.viewSource')
                      }
                    />
                  }
                />
              ))}
            </div>
          ) : (
            <p className="m-0 py-1 text-base text-ink-secondary">{renderWebsiteEmptyMessage()}</p>
          )}
        </div>
      </section>
      ) : null}

      {/* Still to check summary */}
      {unansweredTopics.length > 0 ? (
        <section aria-labelledby="still-unanswered-heading" className="mt-6">
          <div className="ca-band flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 rounded-xl bg-section-band px-4 py-2.5">
            <h2 id="still-unanswered-heading" className="m-0">
              {t('restaurant.stillUnansweredHeading')}
            </h2>
            {!isDemoSessionOrBranch ? (
              <p className="m-0 text-sm text-ink-secondary">
                {t('restaurant.stillToCheckHint')}
              </p>
            ) : null}
          </div>
          {isDemoSessionOrBranch ? (
            <>
              <p className="mt-2 mb-1 text-sm text-ink-secondary">
                {t('restaurant.demoTopicsNote')}
              </p>
              {unansweredTopics.map(({ topic, mentionedOnWebsite }) => (
                <TopicRow key={topic} icon={<TopicIcon topic={topic} />}>
                  <span className="block font-bold text-ink">{TOPICS[topic].label}</span>
                  {mentionedOnWebsite ? (
                    <span className="block text-sm text-ink-secondary">
                      {t('restaurant.mentionedOnWebsiteNotConfirmed')}
                    </span>
                  ) : null}
                </TopicRow>
              ))}
            </>
          ) : (
            unansweredTopics.map(({ topic, mentionedOnWebsite }) => (
              <CheckboxRow
                description={
                  mentionedOnWebsite ? t('restaurant.mentionedOnWebsiteNotConfirmed') : undefined
                }
                key={topic}
                id={'website-' + topic}
                label={TOPICS[topic].label}
                icon={<TopicIcon topic={topic} />}
                checked={chosen.includes(topic)}
                onChange={(checked) =>
                  setSelection({
                    id,
                    scope: sessionScope,
                    topics: checked ? [...chosen, topic] : chosen.filter((item) => item !== topic),
                  })
                }
              />
            ))
          )}
        </section>
      ) : null}

      {/* Required warning from SPEC section 13, word for word */}
      <aside
        aria-label={t('warnings.importantNotice')}
        className="ca-card mt-4 flex items-start gap-3 rounded-2xl border border-unknown-text/35 bg-unknown px-4 py-3.5 text-unknown-text"
      >
        <InfoIcon size={20} className="mt-0.5 shrink-0" />
        <p className="m-0 text-sm font-semibold leading-relaxed">
          {t('warnings.branchAndReport')}{' '}
          {showEmergencyMedication && t('warnings.emergencyMedication')}
        </p>
      </aside>

      {showAddressRow || showWebsiteRow ? (
        <dl className="m-0 space-y-2 text-sm">
          {showAddressRow ? (
            <div>
              <dt className="font-bold text-ink-secondary">{t('restaurant.addressLabel')}</dt>
              <dd className="m-0 text-base text-ink">{branch.address}</dd>
            </div>
          ) : null}
          {showWebsiteRow ? (
            <div>
              <dt className="font-bold text-ink-secondary">{t('restaurant.websiteLabel')}</dt>
              <dd className="m-0 text-base text-ink">
                {branch.websiteUrl ? (
                  <SourceLink href={branch.websiteUrl} label={t('restaurant.visitWebsite')} />
                ) : (
                  <span className="text-ink-secondary">{t('restaurant.noWebsiteListed')}</span>
                )}
              </dd>
            </div>
          ) : null}
        </dl>
      ) : null}

      <div className="guide-time flex flex-wrap items-center gap-2 text-sm">
        {branch.website.checkedAt && (
          <p className="text-sm">
            {t('restaurant.lastChecked', {
              date: formatLocalDateTime(branch.website.checkedAt, branch.timeZone),
            })}
          </p>
        )}
        {/* Keep the check button mounted and focusable during checking and cooldown so keyboard focus stays put */}
        {branch.websiteUrl ? (
          <Button
            variant="secondary"
            aria-disabled={isCheckingActive || isCooldownActive || undefined}
            onClick={handleCheckButtonClick}
          >
            {getCheckButtonLabel()}
          </Button>
        ) : null}
        {cooldownRemainingSeconds !== null ? (
          <p data-testid="check-retry-after" className="m-0 text-sm text-ink-secondary">
            {t('restaurant.checkRetryAfter', { count: cooldownRemainingSeconds })}
          </p>
        ) : null}
      </div>
      <p className="mt-3 mb-0 border-t border-border-subtle pt-3 text-sm text-ink-secondary">
        {t('restaurant.evidenceWebsiteMissingNote')}
      </p>
      {/* Evidence group 2: Staff reports with dates */}
      <section aria-labelledby="evidence-staff-heading" className="mt-6">
        <div className="ca-band rounded-xl bg-section-band px-4 py-2.5">
          <h2 id="evidence-staff-heading" className="m-0">
            {t('restaurant.evidenceStaffHeading')}
          </h2>
        </div>

        <div className="mt-3 space-y-4">
          {/* Conflicting answers shown side by side under "Reports differ" */}
          {conflicts.map((conflict) => {
            const conflictHeadingId = `conflict-${conflict.topic}-heading`
            return (
              <section
                key={conflict.topic}
                aria-labelledby={conflictHeadingId}
                className="ca-card rounded-2xl border-2 border-unknown-text/45 bg-surface p-4"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <AlertIcon size={20} className="shrink-0 text-unknown-text" />
                  <h3 id={conflictHeadingId} className="m-0 text-lg font-bold text-ink">
                    {t('restaurant.reportsDifferHeading')}: {TOPICS[conflict.topic].label}
                  </h3>
                </div>
                <p className="mt-1.5 mb-3 text-sm text-ink-secondary">
                  {t('restaurant.reportsDifferDescription')}
                </p>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {conflict.entries.map((entry) => {
                    const outOfDate = isOlderThan90Days(entry.observedAt)
                    const dateLabel = t('restaurant.reportDateLabel', {
                      date: formatLocalDate(entry.observedAt, branch.timeZone),
                    })
                    return (
                      <article
                        key={`${entry.reportId}-${conflict.topic}`}
                        aria-label={dateLabel}
                        className="rounded-xl border border-border-subtle bg-canvas p-3.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-sm font-bold text-ink-secondary">{dateLabel}</span>
                          <div className="flex flex-wrap gap-1.5">
                            {entry.finding.status === 'unsure' ? (
                              <StatusBadge
                                label={t('restaurant.staffUnsure')}
                                tone="unknown"
                                icon="info"
                              />
                            ) : null}
                            {outOfDate ? (
                              <StatusBadge
                                label={t('warnings.outOfDate')}
                                tone="warning"
                                icon="alert"
                              />
                            ) : null}
                          </div>
                        </div>
                        <p className="mt-2 mb-0 text-base text-ink">{entry.finding.text}</p>
                        {entry.finding.caveats.length > 0 ? (
                          <ul
                            aria-label={t('restaurant.caveatsLabel')}
                            className="mt-2 mb-0 list-disc space-y-1 pl-5 text-sm text-ink-secondary"
                          >
                            {entry.finding.caveats.map((caveat, index) => (
                              <li key={`${index}-${caveat}`}>{caveat}</li>
                            ))}
                          </ul>
                        ) : null}
                      </article>
                    )
                  })}
                </div>
              </section>
            )
          })}

          {/* Non-conflicting dated staff reports */}
          {regularReports.map(({ report, findings }) => {
            const outOfDate = isOlderThan90Days(report.observedAt)
            return (
              <div
                key={report.id}
                className="ca-card rounded-2xl border border-border-subtle bg-surface px-4 py-3.5"
              >
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle pb-2.5">
                  <span className="text-sm font-bold text-ink-secondary">
                    {t('restaurant.reportDateLabel', {
                      date: formatLocalDate(report.observedAt, branch.timeZone),
                    })}
                  </span>
                  {outOfDate ? (
                    <StatusBadge label={t('warnings.outOfDate')} tone="warning" icon="alert" />
                  ) : null}
                </div>

                <div className="divide-y divide-border-subtle">
                  {findings.map((finding) => (
                    <EvidenceRow
                      key={`${report.id}-${finding.topic}`}
                      topic={finding.topic}
                      topicLabel={TOPICS[finding.topic].label}
                      text={finding.text}
                      caveats={finding.caveats}
                      badges={
                        finding.status === 'unsure' ? (
                          <StatusBadge
                            label={t('restaurant.staffUnsure')}
                            tone="unknown"
                            icon="info"
                          />
                        ) : undefined
                      }
                    />
                  ))}
                </div>
              </div>
            )
          })}

          {conflicts.length === 0 && regularReports.length === 0 ? (
            <div className="ca-card rounded-2xl border border-border-subtle bg-surface p-4">
              <p className="m-0 text-base text-ink-secondary">
                {t('restaurant.evidenceStaffEmpty')}
              </p>
            </div>
          ) : null}
        </div>
      </section>

      {/* Evidence group 3: Community corrections / Report an error */}
      <section aria-labelledby="evidence-community-heading" className="mt-6">
        <div className="ca-band rounded-xl bg-section-band px-4 py-2.5">
          <h2 id="evidence-community-heading" className="m-0">
            {branch.corrections.length > 0
              ? t('restaurant.evidenceCommunityHeading')
              : t('restaurant.reportError')}
          </h2>
        </div>

        <div className="ca-card mt-3 space-y-4 rounded-2xl border border-border-subtle bg-surface p-4">
          {branch.corrections.length > 0 ? (
            <div className="divide-y divide-border-subtle">
              {branch.corrections.map((correction) => (
                <EvidenceRow
                  key={correction.id}
                  topic={correction.topic ?? undefined}
                  topicLabel={
                    correction.topic
                      ? TOPICS[correction.topic].label
                      : t('restaurant.evidenceCommunityHeading')
                  }
                  meta={t('restaurant.correctionDate', {
                    date: formatLocalDate(correction.createdAt, branch.timeZone),
                  })}
                  text={correction.text}
                />
              ))}
            </div>
          ) : null}

          <div
            className={
              branch.corrections.length > 0
                ? 'space-y-3 border-t border-border-subtle pt-3'
                : 'space-y-3'
            }
          >
            <p className="m-0 text-sm text-ink-secondary">
              {branch.corrections.length > 0
                ? t('restaurant.reportErrorTeamNoteWithCorrections')
                : t('restaurant.reportErrorTeamNote')}
            </p>
            <Button
              ref={reportErrorButtonRef}
              variant="secondary"
              onClick={() => {
                setReportErrorOpen((open) => {
                  const next = !open
                  if (next) {
                    setReportErrorSubmitted(false)
                  }
                  return next
                })
              }}
              aria-expanded={reportErrorOpen}
              aria-controls={reportErrorOpen ? 'report-error-panel' : undefined}
            >
              {t('restaurant.reportError')}
            </Button>

            <div role="status" aria-live="polite">
              {reportErrorSubmitted ? (
                <p className="mt-3 mb-0 rounded-xl border border-action/40 bg-canvas px-3.5 py-2.5 text-sm font-semibold text-ink">
                  {t('restaurant.reportErrorSuccess')}
                </p>
              ) : null}
            </div>

            {reportErrorOpen ? (
              <ReportErrorForm
                key={branch.id}
                branchId={branch.id}
                claims={branch.website.claims}
                onSubmitted={() => {
                  setReportErrorOpen(false)
                  setReportErrorSubmitted(true)
                  reportErrorButtonRef.current?.focus()
                }}
                onCancel={() => {
                  setReportErrorOpen(false)
                  reportErrorButtonRef.current?.focus()
                }}
              />
            ) : null}
          </div>
        </div>
      </section>

      {/* Evidence group 4: Google listing (omitted when Google details could not be loaded) */}
      {!(detailsMissing && !branch.googleListing) ? (
      <section aria-labelledby="evidence-google-heading" className="mt-6">
        <div className="ca-band rounded-xl bg-section-band px-4 py-2.5">
          <h2 id="evidence-google-heading" className="m-0">
            {t('restaurant.evidenceGoogleHeading')}
          </h2>
        </div>

        <div className="ca-card mt-3 space-y-3 rounded-2xl border border-border-subtle bg-surface p-4">
          <p className="m-0 rounded-xl bg-surface-subtle px-3.5 py-2 text-sm font-semibold text-ink-secondary">
            {t('warnings.googleListing')}
          </p>

          {branch.googleListing ? (
            <dl className="m-0 divide-y divide-border-subtle">
              <div className="flex flex-col gap-1 py-2.5 sm:flex-row sm:items-center sm:justify-between">
                <dt className="font-semibold text-ink">{t('restaurant.googleEntrance')}</dt>
                <dd className="m-0 text-ink-secondary">
                  {renderGoogleValue(branch.googleListing.wheelchairEntrance)}
                </dd>
              </div>
              <div className="flex flex-col gap-1 py-2.5 sm:flex-row sm:items-center sm:justify-between">
                <dt className="font-semibold text-ink">{t('restaurant.googleToilet')}</dt>
                <dd className="m-0 text-ink-secondary">
                  {renderGoogleValue(branch.googleListing.wheelchairToilet)}
                </dd>
              </div>
              <div className="flex flex-col gap-1 py-2.5 sm:flex-row sm:items-center sm:justify-between">
                <dt className="font-semibold text-ink">{t('restaurant.googleSeating')}</dt>
                <dd className="m-0 text-ink-secondary">
                  {renderGoogleValue(branch.googleListing.wheelchairSeating)}
                </dd>
              </div>
            </dl>
          ) : (
            <p className="m-0 text-base text-ink-secondary">
              {t('restaurant.evidenceGoogleEmpty')}
            </p>
          )}
        </div>
      </section>
      ) : null}

      {isDemoSessionOrBranch && unansweredTopics.length === 0 ? (
        <p className="mt-6 mb-0 text-sm text-ink-secondary">{t('restaurant.demoTopicsNote')}</p>
      ) : null}

      <StickyActions>
        <div className="mx-auto max-w-[680px]">
          {isCallsDisabled ? (
            <p
              data-testid="restaurant-calls-disabled-note"
              className="mt-0 mb-2 text-center text-sm text-ink-secondary"
            >
              {t('ask.reasonCallsDisabled')}
            </p>
          ) : null}
          {isDemoSessionOrBranch || isCallsDisabled ? (
            <LinkButton to="/demo" variant="primary" fullWidth>
              <PhoneIcon size={20} />
              <span>{t('calls.tryDemoCall')}</span>
            </LinkButton>
          ) : (
            <LinkButton
              onClick={() => setAskPreselect({ branchId: branch.id, topics: chosen })}
              to={`/restaurants/${branch.id}/ask`}
              variant="primary"
              fullWidth
            >
              <PhoneIcon size={20} />
              <span>{t('restaurant.callAhead')}</span>
            </LinkButton>
          )}
        </div>
      </StickyActions>

      <PdfTextDialog
        open={pdfDialogOpen}
        pdfTexts={branch.website.pdfTexts}
        onClose={handleClosePdfDialog}
      />
    </div>
  )
}

export default WebsiteCheckScreen
