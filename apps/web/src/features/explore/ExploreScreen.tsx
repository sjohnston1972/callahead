import { createPortal } from 'react-dom'
import { TopicIcon } from '../../ui'
import { TOPICS, type BranchCard, type SearchRequest, type Topic } from '@callahead/contract'
import { useInfiniteQuery } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useRef, useState, useLayoutEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation, useNavigate } from 'react-router'
import {
  ApiError,
  buildSignInPath,
  getCsrfToken,
  queryKeys,
  searchRestaurants,
  useSessionQuery,
} from '../../api'
import { useExploreState } from '../../app/ExploreStateContext'
import { usePreferences } from '../../app/PreferencesContext'
import { CUISINES } from '../../lib/cuisines'
import { formatWait, hasSevereAllergyTopic } from '../../lib/format'
import {
  Button,
  ChevronDownIcon,
  CloseIcon,
  EmptyState,
  ErrorNotice,
  InfoIcon,
  LinkButton,
  PinIcon,
  SearchIcon,
  SlidersIcon,
} from '../../ui'
import { FindWizard, type FindResult } from './FindWizard'
import { LocationDialog } from './LocationDialog'
import { RestaurantCard } from './RestaurantCard'
import { IntroDialog, isIntroSeen } from '../intro/IntroDialog'
import { TopicFilterDialog } from './TopicFilterDialog'

const MAX_AUTO_EMPTY_PAGES = 3
const KEEP_RESULTS_MS = 15 * 60_000

export function ExploreScreen() {
  // The header exists once the page is in the document, so look for its slot before the first paint.
  const [locationSlot, setLocationSlot] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => setLocationSlot(document.getElementById('location-slot')), [])
  const { t, i18n } = useTranslation()
  const location = useLocation()
  const navigate = useNavigate()
  const incomingFlashNotice = (location.state as { flashNotice?: string } | null)?.flashNotice
  const {
    state,
    setLocation,
    findStartLocation,
    resetLocation,
    setCuisine,
    setName,
    setTopics,
    seedTopicsFromPreferences,
    removeTopic,
    clearFilters,
    scrollYRef,
    resetCount,
  } = useExploreState()
  const { savedNeeds } = usePreferences()
  const [accountDeletedNotice, setAccountDeletedNotice] = useState<string | null>(null)
  const accountDeletedRef = useRef<HTMLDivElement>(null)
  const [introOpen, setIntroOpen] = useState(
    () => !isIntroSeen() && incomingFlashNotice !== 'account_deleted',
  )
  useEffect(() => {
    if (incomingFlashNotice !== 'account_deleted') return
    setIntroOpen(false)
    const timer = window.setTimeout(() => {
      // Announced by the live region only, so that it is not read twice.
      setAccountDeletedNotice(t('auth.accountDeleted'))
      void navigate(location.pathname, { replace: true, state: null })
    }, 0)
    return () => window.clearTimeout(timer)
  }, [incomingFlashNotice, location.pathname, navigate, t])

  // First explain the app, then let the browser ask for the location.
  useEffect(() => {
    if (!introOpen) findStartLocation()
  }, [findStartLocation, introOpen, resetCount])
  const [locationDialogOpen, setLocationDialogOpen] = useState(false)
  const [topicsDialogOpen, setTopicsDialogOpen] = useState(false)
  // Open only for the account it was opened for: a sign-out closes it with everything in it.
  const [findOpenFor, setFindOpenFor] = useState<number | null>(null)
  const findOpen = findOpenFor === resetCount

  // Offer saved preference needs as a starting point on Explore, and clear previously
  // seeded topics if saved preferences are cleared (Finding 9). Any manual edits stay temporary.
  const savedNeedsKey = savedNeeds.join(',')
  useEffect(() => {
    if (state.topicsCustomised) return
    const currentKey = state.topics.join(',')
    if (currentKey !== savedNeedsKey) {
      seedTopicsFromPreferences(savedNeeds)
    }
  }, [savedNeeds, savedNeedsKey, seedTopicsFromPreferences, state.topics, state.topicsCustomised])

  const findButtonRef = useRef<HTMLButtonElement>(null)
  const chooseTopicsButtonRef = useRef<HTMLButtonElement>(null)
  const chipRemoveRefs = useRef<Map<Topic, HTMLButtonElement>>(new Map())

  const searchRequest: SearchRequest = useMemo(() => {
    const query = state.name || (state.cuisine ? CUISINES[state.cuisine] : '')
    return {
      ...(state.location.mode === 'city'
        ? { city: state.location.city }
        : {
            coordinates: {
              latitude: state.location.latitude,
              longitude: state.location.longitude,
            },
          }),
      ...(query ? { query } : {}),
      // A name can belong to a café or a bar just as well.
      ...(state.name || state.cuisine === 'informal' ? { places: 'all' as const } : {}),
      topics: state.topics,
    }
  }, [state.cuisine, state.location, state.name, state.topics])

  const searchRequestKey = useMemo(() => JSON.stringify(searchRequest), [searchRequest])

  // Wait for /session to establish CSRF protection before sending protected search POSTs.
  const sessionQuery = useSessionQuery()

  const searchQuery = useInfiniteQuery({
    queryKey: queryKeys.restaurantsSearch(i18n.language, searchRequest),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      searchRestaurants(
        pageParam ? { ...searchRequest, cursor: pageParam } : searchRequest,
        signal,
      ),
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    enabled: sessionQuery.isSuccess && state.locationSettled,
    // Coming back to Explore shows the same results again. Every search costs one of the day's limit.
    staleTime: KEEP_RESULTS_MS,
    gcTime: KEEP_RESULTS_MS,
  })

  // Track automatic follow-up fetches when a filtered page returns empty with a nextCursor.
  const [autoEmptyTracker, setAutoEmptyTracker] = useState({
    key: searchRequestKey,
    count: 0,
  })
  const autoFetchPageCountRef = useRef<{ key: string; fetchedForPageCount: number }>({
    key: searchRequestKey,
    fetchedForPageCount: 0,
  })

  const effectiveAutoEmptyCount =
    autoEmptyTracker.key === searchRequestKey ? autoEmptyTracker.count : 0

  const pages = searchQuery.data?.pages ?? []
  const lastPage = pages.length > 0 ? pages[pages.length - 1] : undefined
  const shouldAutoFetchEmptyPage =
    sessionQuery.isSuccess &&
    lastPage !== undefined &&
    lastPage.results.length === 0 &&
    Boolean(searchQuery.hasNextPage) &&
    !searchQuery.isFetchingNextPage &&
    !searchQuery.isFetchNextPageError &&
    effectiveAutoEmptyCount < MAX_AUTO_EMPTY_PAGES

  const fetchNextPage = searchQuery.fetchNextPage
  useEffect(() => {
    if (autoFetchPageCountRef.current.key !== searchRequestKey) {
      autoFetchPageCountRef.current = { key: searchRequestKey, fetchedForPageCount: 0 }
    }

    if (!lastPage) return

    if (lastPage.results.length > 0) {
      if (effectiveAutoEmptyCount !== 0) {
        setAutoEmptyTracker({ key: searchRequestKey, count: 0 })
      }
      return
    }

    if (
      shouldAutoFetchEmptyPage &&
      autoFetchPageCountRef.current.fetchedForPageCount < pages.length
    ) {
      autoFetchPageCountRef.current.fetchedForPageCount = pages.length
      setAutoEmptyTracker({ key: searchRequestKey, count: effectiveAutoEmptyCount + 1 })
      void fetchNextPage()
    }
  }, [
    effectiveAutoEmptyCount,
    fetchNextPage,
    lastPage,
    pages.length,
    searchRequestKey,
    shouldAutoFetchEmptyPage,
  ])

  // Restore scroll position when returning to Explore from a restaurant page.
  useEffect(() => {
    if (scrollYRef.current > 0) {
      window.scrollTo(0, scrollYRef.current)
    }
    const handleScroll = () => {
      scrollYRef.current = window.scrollY
    }
    window.addEventListener('scroll', handleScroll, { passive: true })
    return () => {
      window.removeEventListener('scroll', handleScroll)
    }
  }, [scrollYRef])

  const handleCloseLocationDialog = useCallback(() => setLocationDialogOpen(false), [])
  const handleCloseTopicsDialog = useCallback(() => setTopicsDialogOpen(false), [])

  const locationLabel = !state.locationSettled
    ? t('explore.locatingShort')
    : state.location.mode === 'city'
      ? state.location.city
      : t('explore.nearMe')
  const loadingLabel = t(state.locationSettled ? 'explore.loadingResults' : 'explore.locating')

  const hasActiveFilters = state.cuisine !== null || state.name !== '' || state.topics.length > 0
  // One tag shows what was looked for: a restaurant name or a kind of food.
  const foodLabel = state.name || (state.cuisine ? t(`cuisines.${state.cuisine}`) : '')
  const showMedicationWarning = hasSevereAllergyTopic(state.topics)

  const nearestFirst = state.location.mode === 'coordinates' && !state.name
  const results = useMemo(() => {
    const seen = new Set<string>()
    const merged: BranchCard[] = []
    for (const page of pages) {
      for (const card of page.results) {
        if (!seen.has(card.id)) {
          seen.add(card.id)
          merged.push(card)
        }
      }
    }
    // City results have no distance. With a name, the best match matters more than the nearest place.
    if (!nearestFirst) return merged
    const metres = (card: BranchCard) => card.distanceMetres ?? Number.MAX_SAFE_INTEGER
    return merged.sort((a, b) => metres(a) - metres(b))
  }, [nearestFirst, pages])

  const isFilteredByTopics = state.topics.length > 0
  const matchedResults = isFilteredByTopics
    ? results.filter((card) => card.filterResult === 'match')
    : []
  const unknownResults = isFilteredByTopics
    ? results.filter((card) => card.filterResult === 'unknown')
    : []

  const isInitialLoading =
    sessionQuery.isPending ||
    (sessionQuery.isSuccess && searchQuery.isPending) ||
    (results.length === 0 &&
      Boolean(searchQuery.hasNextPage) &&
      (searchQuery.isFetchingNextPage || shouldAutoFetchEmptyPage))

  const activeError = sessionQuery.isError
    ? sessionQuery.error
    : searchQuery.isError && results.length === 0
      ? searchQuery.error
      : null

  function getErrorDetails(
    error: unknown,
    isSessionError = false,
  ): {
    message: string
    requiresSignIn: boolean
  } {
    if (error instanceof ApiError) {
      if (error.status === 401 || error.code === 'sign_in_required') {
        return { message: t('errors.signInRequired'), requiresSignIn: true }
      }
      if (error.status === 403 || error.code === 'not_allowed') {
        return { message: t('errors.forbidden'), requiresSignIn: false }
      }
      if (error.code === 'rate_limited' && error.retryAfterSeconds) {
        return {
          message: t('explore.errorRateLimited', { wait: formatWait(error.retryAfterSeconds) }),
          requiresSignIn: false,
        }
      }
      if (error.message) {
        return { message: error.message, requiresSignIn: false }
      }
    }
    return {
      message: isSessionError ? t('errors.sessionInitFailed') : t('explore.errorGeneric'),
      requiresSignIn: false,
    }
  }

  async function handleRetrySearch() {
    if (sessionQuery.isError || !getCsrfToken()) {
      const refreshed = await sessionQuery.refetch()
      if (!refreshed.isSuccess) return
    }
    if (searchQuery.isFetchNextPageError) {
      await searchQuery.fetchNextPage()
    } else {
      await searchQuery.refetch()
    }
  }

  function handleShowMore() {
    setAutoEmptyTracker({ key: searchRequestKey, count: 0 })
    void searchQuery.fetchNextPage()
  }

  function handleRemoveFood() {
    findButtonRef.current?.focus()
    setCuisine(null)
    setName('')
  }

  function handleFindFinished(choices: FindResult) {
    if (choices.location) setLocation(choices.location)
    setCuisine(choices.cuisine)
    setName(choices.name)
    const { topics } = choices
    // Untouched saved needs stay "saved needs" instead of becoming a temporary change.
    const changed =
      topics !== null &&
      (topics.length !== state.topics.length || topics.some((item) => !state.topics.includes(item)))
    // After a name search, saved needs that arrive late must not filter the result either.
    if (topics && (changed || choices.name)) setTopics(topics)
    setFindOpenFor(null)
  }

  function handleRemoveTopic(topic: Topic) {
    const index = state.topics.indexOf(topic)
    const nextTopic = state.topics[index + 1] ?? state.topics[index - 1]
    if (nextTopic) {
      chipRemoveRefs.current.get(nextTopic)?.focus()
    } else {
      chooseTopicsButtonRef.current?.focus()
    }
    removeTopic(topic)
  }

  function handleClearFilters() {
    if (state.topics.length > 0) {
      chooseTopicsButtonRef.current?.focus()
    } else {
      findButtonRef.current?.focus()
    }
    clearFilters()
  }

  const countLabel = t(
    !nearestFirst
      ? 'explore.resultsCount'
      : state.cuisine
        ? 'explore.nearestMatches'
        : 'explore.nearestCount',
    { count: results.length },
  )
  // Persistent polite announcement for loading, counts, empty and pagination outcomes.
  let liveAnnouncement: string
  if (isInitialLoading) {
    liveAnnouncement = loadingLabel
  } else if (searchQuery.isFetchingNextPage) {
    liveAnnouncement = t('explore.loadingMore')
  } else if (activeError || searchQuery.isFetchNextPageError) {
    liveAnnouncement = ''
  } else if (results.length === 0) {
    liveAnnouncement = searchQuery.hasNextPage
      ? t('explore.moreAvailableTitle')
      : t('explore.emptyAnnouncement')
  } else {
    liveAnnouncement = countLabel
  }

  const nextPageErrorDetails = searchQuery.isFetchNextPageError
    ? getErrorDetails(searchQuery.error, false)
    : null
  const showDemoCallout =
    sessionQuery.isSuccess && (!sessionQuery.data.user || sessionQuery.data.user.isDemo)

  const locationButton = (
    <button
      type="button"
      onClick={() => setLocationDialogOpen(true)}
      aria-label={t('explore.locationButton', { label: locationLabel })}
      className="ca-chip inline-flex min-h-12 cursor-pointer items-center gap-2 rounded-full border border-selected-text/30 bg-selected px-4 py-2 text-base font-bold text-selected-text hover:opacity-90"
    >
      <PinIcon size={18} />
      <span>{locationLabel}</span>
      <ChevronDownIcon size={16} />
    </button>
  )
  return (
    <div className="mx-auto max-w-[1200px] px-5 md:pt-5">
      {/* Page title and location picker */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 tabIndex={-1} className="sr-only">
          {t('explore.heading')}
        </h1>

        {locationSlot && createPortal(locationButton, locationSlot)}
        {!locationSlot && locationButton}
      </div>

      {/* Persistent polite status region kept mounted while empty so deletion notice is announced */}
      <div
        ref={accountDeletedRef}
        tabIndex={-1}
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid="account-deleted-status"
        className={
          accountDeletedNotice
            ? 'ca-card mt-2 mb-3 rounded-2xl border border-action/40 bg-surface px-4 py-3 text-sm font-semibold text-ink'
            : 'sr-only'
        }
      >
        {accountDeletedNotice ?? ''}
      </div>

      {/* Calm demo callout for guests and demo visitors, kept compact so search stays above the fold */}
      {showDemoCallout ? (
        <div
          data-testid="explore-demo-callout"
          className="ca-card mb-3 flex flex-col gap-2.5 rounded-2xl border border-border-subtle bg-surface-subtle px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
        >
          <p className="m-0 text-sm text-ink">{t('explore.demoCallout')}</p>
          <LinkButton to="/demo" variant="secondary" className="shrink-0 self-start sm:self-center">
            {t('calls.tryDemoCall')}
          </LinkButton>
        </div>
      ) : null}

      {/* Opens the short questions that set the filters */}
      <div className="mt-2">
        <button
          ref={findButtonRef}
          id="find-restaurant"
          type="button"
          aria-haspopup="dialog"
          onClick={() => setFindOpenFor(resetCount)}
          className="flex min-h-[52px] w-full cursor-pointer flex-wrap border border-transparent items-center justify-center gap-x-2.5 rounded-[28px] bg-action px-3 py-2.5 md:w-auto md:min-w-80 text-base font-bold text-action-text hover:bg-action-hover"
        >
          <SearchIcon size={20} />
          <span>{t('explore.find.title')}</span>
        </button>
      </div>

      {/* Topic filter controls and removable chips */}
      <section aria-label={t('explore.topicsHeading')} className="mt-2">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            className="ca-chip"
            ref={chooseTopicsButtonRef}
            variant="secondary"
            onClick={() => setTopicsDialogOpen(true)}
          >
            <SlidersIcon size={18} />
            <span>{t('layout.topics')}</span>
          </Button>
          <Button variant="ghost" aria-haspopup="dialog" onClick={() => setIntroOpen(true)}>
            <InfoIcon size={18} />
            <span>{t('intro.open')}</span>
          </Button>

          {foodLabel ? (
            <span className="ca-chip ca-selected inline-flex min-h-12 items-center gap-1 rounded-full border border-selected-text/35 bg-selected pl-4 pr-1 text-sm font-bold text-selected-text">
              <span>{foodLabel}</span>
              <button
                type="button"
                onClick={handleRemoveFood}
                aria-label={t('explore.removeTopic', { label: foodLabel })}
                className="inline-flex min-h-12 min-w-12 cursor-pointer items-center justify-center rounded-full text-selected-text hover:bg-selected-text/10"
              >
                <CloseIcon size={16} />
              </button>
            </span>
          ) : null}

          {state.topics.map((topic) => (
            <span
              key={topic}
              className="ca-chip ca-selected inline-flex min-h-12 items-center gap-1 rounded-full border border-selected-text/35 bg-selected pl-4 pr-1 text-sm font-bold text-selected-text"
            >
              <TopicIcon topic={topic} size={20} />
              <span>{TOPICS[topic].label}</span>
              <button
                ref={(node) => {
                  if (node) {
                    chipRemoveRefs.current.set(topic, node)
                  } else {
                    chipRemoveRefs.current.delete(topic)
                  }
                }}
                type="button"
                onClick={() => handleRemoveTopic(topic)}
                aria-label={t('explore.removeTopic', { label: TOPICS[topic].label })}
                className="inline-flex min-h-12 min-w-12 cursor-pointer items-center justify-center rounded-full text-selected-text hover:bg-selected-text/10"
              >
                <CloseIcon size={16} />
              </button>
            </span>
          ))}

          {hasActiveFilters ? (
            <Button variant="ghost" onClick={handleClearFilters}>
              {t('explore.clearFilters')}
            </Button>
          ) : null}

          {savedNeeds.length > 0 && state.topicsCustomised ? (
            <Button variant="ghost" onClick={() => seedTopicsFromPreferences(savedNeeds)}>
              {t('explore.useSavedNeeds')}
            </Button>
          ) : null}
        </div>

        {savedNeeds.length > 0 ? (
          <p className="mt-2 mb-0 text-xs text-ink-secondary">
            {state.topicsCustomised
              ? t('explore.savedNeedsTemporaryChanged')
              : t('explore.savedNeedsStartedNote')}
          </p>
        ) : null}

        {showMedicationWarning ? (
          <div className="mt-3 flex items-start gap-2.5 rounded-xl border border-unknown-text/30 bg-unknown px-4 py-2.5 text-sm font-semibold text-unknown-text">
            <InfoIcon size={18} className="mt-0.5 shrink-0" />
            <p className="m-0">{t('warnings.emergencyMedication')}</p>
          </div>
        ) : null}
      </section>

      {/* Persistent polite status region for screen-reader announcements */}
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid="explore-live-status"
        className="sr-only"
      >
        {liveAnnouncement}
      </div>

      {/* Results region: strictly distinguishes loading, error with retry, and empty results */}
      <div
        className="mt-2"
        aria-busy={isInitialLoading || searchQuery.isFetching || searchQuery.isFetchingNextPage}
      >
        {isInitialLoading ? (
          <div className="space-y-4">
            <p className="text-base font-medium text-ink-secondary">
              {loadingLabel}
            </p>
            <div className="ca-explore-grid">
              {[0, 1, 2].map((skeleton) => (
                <div
                  key={skeleton}
                  aria-hidden="true"
                  className="overflow-hidden rounded-2xl border border-border-subtle bg-surface"
                >
                  <div className="aspect-video w-full bg-surface-subtle" />
                  <div className="space-y-3 p-4">
                    <div className="h-6 w-2/3 rounded bg-surface-subtle" />
                    <div className="h-4 w-1/2 rounded bg-surface-subtle" />
                    <div className="h-8 w-36 rounded-full bg-surface-subtle" />
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : activeError ? (
          (() => {
            const details = getErrorDetails(activeError, sessionQuery.isError)
            return (
              <ErrorNotice
                title={t('explore.errorTitle')}
                message={details.message}
                action={
                  details.requiresSignIn ? (
                    <LinkButton to={buildSignInPath('/')} variant="primary">
                      {t('common.signIn')}
                    </LinkButton>
                  ) : undefined
                }
                onRetry={() => {
                  void handleRetrySearch()
                }}
              />
            )
          })()
        ) : results.length === 0 && searchQuery.hasNextPage ? (
          <EmptyState
            title={t('explore.moreAvailableTitle')}
            description={t('explore.moreAvailableDescription')}
            action={
              <Button
                variant="secondary"
                disabled={searchQuery.isFetchingNextPage}
                onClick={handleShowMore}
              >
                {searchQuery.isFetchingNextPage ? t('explore.loadingMore') : t('explore.showMore')}
              </Button>
            }
          />
        ) : results.length === 0 ? (
          <EmptyState
            title={t('explore.emptyTitle')}
            description={t('explore.emptyDescription')}
            action={
              hasActiveFilters ||
              JSON.stringify(state.location) !== JSON.stringify(state.defaultLocation) ? (
                <Button
                  variant="secondary"
                  onClick={() => {
                    findButtonRef.current?.focus()
                    clearFilters()
                    resetLocation()
                  }}
                >
                  {t('explore.clearFilters')}
                </Button>
              ) : undefined
            }
          />
        ) : isFilteredByTopics ? (
          <div className="space-y-8">
            <p className="m-0 text-sm font-medium text-ink-secondary">
              {countLabel}
            </p>

            {matchedResults.length > 0 ? (
              <section aria-labelledby="explore-matches-heading">
                <div className="ca-band mb-4 rounded-xl bg-section-band px-4 py-2.5">
                  <h2 id="explore-matches-heading" className="m-0">
                    {t('explore.matchesHeading')}
                  </h2>
                  <p className="mt-1 mb-0 text-sm text-ink-secondary">
                    {t('explore.matchesDescription')}
                  </p>
                </div>
                <div className="ca-explore-grid">
                  {matchedResults.map((card) => (
                    <RestaurantCard
                      key={card.id}
                      card={card}
                      onBeforeNavigate={() => {
                        scrollYRef.current = window.scrollY
                      }}
                    />
                  ))}
                </div>
              </section>
            ) : null}

            {unknownResults.length > 0 ? (
              <section aria-labelledby="explore-unknown-heading">
                <div className="ca-band mb-4 rounded-xl border border-unknown-text/25 bg-unknown px-4 py-2.5">
                  <h2 id="explore-unknown-heading" className="m-0 text-unknown-text">
                    {t('explore.unknownHeading')}
                  </h2>
                  <p className="mt-1 mb-0 text-sm text-unknown-text">
                    {t('explore.unknownDescription')}
                  </p>
                </div>
                <div className="ca-explore-grid">
                  {unknownResults.map((card) => (
                    <RestaurantCard
                      key={card.id}
                      card={card}
                      onBeforeNavigate={() => {
                        scrollYRef.current = window.scrollY
                      }}
                    />
                  ))}
                </div>
              </section>
            ) : null}

            {nextPageErrorDetails ? (
              <ErrorNotice
                title={t('explore.loadMoreError')}
                message={nextPageErrorDetails.message}
                action={
                  nextPageErrorDetails.requiresSignIn ? (
                    <LinkButton to="/sign-in" variant="primary">
                      {t('common.signIn')}
                    </LinkButton>
                  ) : undefined
                }
                onRetry={() => {
                  void handleRetrySearch()
                }}
              />
            ) : null}

            {searchQuery.hasNextPage ? (
              <div className="flex justify-center pt-2">
                <Button
                  variant="secondary"
                  disabled={searchQuery.isFetchingNextPage}
                  onClick={handleShowMore}
                >
                  {searchQuery.isFetchingNextPage
                    ? t('explore.loadingMore')
                    : t('explore.showMore')}
                </Button>
              </div>
            ) : null}
          </div>
        ) : (
          <section aria-labelledby="explore-results-heading">
            <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
              <h2 id="explore-results-heading" className="sr-only">
                {state.location.mode === 'city'
                  ? t('explore.allResultsHeading', { location: state.location.city })
                  : t('explore.allResultsNearHeading')}
              </h2>
              <span className="text-sm font-medium text-ink-secondary">
                {countLabel}
              </span>
            </div>

            <div className="ca-explore-grid">
              {results.map((card) => (
                <RestaurantCard
                  key={card.id}
                  card={card}
                  onBeforeNavigate={() => {
                    scrollYRef.current = window.scrollY
                  }}
                />
              ))}
            </div>

            {nextPageErrorDetails ? (
              <div className="mt-2">
                <ErrorNotice
                  title={t('explore.loadMoreError')}
                  message={nextPageErrorDetails.message}
                  action={
                    nextPageErrorDetails.requiresSignIn ? (
                      <LinkButton to="/sign-in" variant="primary">
                        {t('common.signIn')}
                      </LinkButton>
                    ) : undefined
                  }
                  onRetry={() => {
                    void handleRetrySearch()
                  }}
                />
              </div>
            ) : null}

            {searchQuery.hasNextPage ? (
              <div className="mt-6 flex justify-center">
                <Button
                  variant="secondary"
                  disabled={searchQuery.isFetchingNextPage}
                  onClick={handleShowMore}
                >
                  {searchQuery.isFetchingNextPage
                    ? t('explore.loadingMore')
                    : t('explore.showMore')}
                </Button>
              </div>
            ) : null}
          </section>
        )}
      </div>

      {findOpen ? (
        <FindWizard
          initial={{ location: state.location, cuisine: state.cuisine, name: state.name, topics: state.topics }}
          locating={!state.locationSettled}
          onFinish={handleFindFinished}
          onClose={() => setFindOpenFor(null)}
        />
      ) : null}

      <IntroDialog
        open={introOpen}
        bookingsEnabled={sessionQuery.data?.calling.bookings === true}
        onClose={() => setIntroOpen(false)}
      />

      <LocationDialog
        open={locationDialogOpen}
        currentLocation={state.location}
        onSelect={setLocation}
        onClose={handleCloseLocationDialog}
      />

      <TopicFilterDialog
        open={topicsDialogOpen}
        selectedTopics={state.topics}
        onApply={setTopics}
        onClose={handleCloseTopicsDialog}
      />
    </div>
  )
}
