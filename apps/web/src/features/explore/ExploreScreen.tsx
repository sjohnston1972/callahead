import { TOPICS, type SearchRequest } from '@callahead/contract'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ApiError, queryKeys, searchRestaurants } from '../../api'
import { useExploreState } from '../../app/ExploreStateContext'
import { hasSevereAllergyTopic } from '../../lib/format'
import {
  Button,
  ChevronDownIcon,
  CloseIcon,
  EmptyState,
  ErrorNotice,
  InfoIcon,
  PinIcon,
  SearchIcon,
  SlidersIcon,
} from '../../ui'
import { LocationDialog } from './LocationDialog'
import { RestaurantCard } from './RestaurantCard'
import { TopicFilterDialog } from './TopicFilterDialog'

function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value)

  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delayMs)
    return () => window.clearTimeout(timer)
  }, [value, delayMs])

  return debounced
}

export function ExploreScreen() {
  const { t, i18n } = useTranslation()
  const { state, setLocation, setQuery, setTopics, removeTopic, clearFilters, scrollYRef } =
    useExploreState()
  const [locationDialogOpen, setLocationDialogOpen] = useState(false)
  const [topicsDialogOpen, setTopicsDialogOpen] = useState(false)

  const debouncedQuery = useDebouncedValue(state.query, 300)

  const searchRequest: SearchRequest = useMemo(() => {
    const trimmedQuery = debouncedQuery.trim()
    return {
      ...(state.location.mode === 'city'
        ? { city: state.location.city }
        : {
            coordinates: {
              latitude: state.location.latitude,
              longitude: state.location.longitude,
            },
          }),
      ...(trimmedQuery ? { query: trimmedQuery } : {}),
      topics: state.topics,
    }
  }, [debouncedQuery, state.location, state.topics])

  const searchQuery = useQuery({
    queryKey: queryKeys.restaurantsSearch(i18n.language, searchRequest),
    queryFn: ({ signal }) => searchRestaurants(searchRequest, signal),
    staleTime: 30_000,
  })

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

  const locationLabel =
    state.location.mode === 'city' ? state.location.city : t('explore.nearMe')

  const hasActiveFilters = state.query.trim().length > 0 || state.topics.length > 0
  const showMedicationWarning = hasSevereAllergyTopic(state.topics)

  const results = searchQuery.data?.results ?? []
  const isFilteredByTopics = state.topics.length > 0
  const matchedResults = isFilteredByTopics
    ? results.filter((card) => card.filterResult === 'match')
    : []
  const unknownResults = isFilteredByTopics
    ? results.filter((card) => card.filterResult === 'unknown')
    : []

  function renderErrorMessage(): string {
    if (searchQuery.error instanceof ApiError) {
      if (searchQuery.error.code === 'rate_limited' && searchQuery.error.retryAfterSeconds) {
        return t('explore.errorRateLimited', { seconds: searchQuery.error.retryAfterSeconds })
      }
      if (searchQuery.error.message) {
        return searchQuery.error.message
      }
    }
    return t('explore.errorGeneric')
  }

  return (
    <div className="mx-auto max-w-[1200px] px-5 pt-5">
      {/* Page title and location picker */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 tabIndex={-1} className="m-0">
          {t('explore.heading')}
        </h1>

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
      </div>

      {/* Labelled search box */}
      <div className="mt-4">
        <label htmlFor="restaurant-search" className="mb-1.5 block text-sm font-bold text-ink">
          {t('explore.searchLabel')}
        </label>
        <div className="relative flex items-center">
          <span className="pointer-events-none absolute left-4 text-ink-secondary">
            <SearchIcon size={20} />
          </span>
          <input
            id="restaurant-search"
            type="search"
            value={state.query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('explore.searchPlaceholder')}
            className="min-h-12 w-full rounded-full border border-border-control bg-surface py-2.5 pr-12 pl-12 text-base text-ink placeholder:text-ink-secondary"
          />
          {state.query ? (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label={t('explore.clearSearch')}
              className="absolute right-1 inline-flex min-h-12 min-w-12 cursor-pointer items-center justify-center rounded-full text-ink hover:bg-surface-subtle"
            >
              <CloseIcon size={18} />
            </button>
          ) : null}
        </div>
      </div>

      {/* Topic filter controls and removable chips */}
      <section aria-label={t('explore.topicsHeading')} className="mt-4">
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" onClick={() => setTopicsDialogOpen(true)}>
            <SlidersIcon size={18} />
            <span>{t('explore.editTopics')}</span>
          </Button>

          {state.topics.map((topic) => (
            <span
              key={topic}
              className="ca-chip ca-selected inline-flex min-h-12 items-center gap-1 rounded-full border border-selected-text/35 bg-selected pl-4 pr-1 text-sm font-bold text-selected-text"
            >
              <span>{TOPICS[topic].label}</span>
              <button
                type="button"
                onClick={() => removeTopic(topic)}
                aria-label={t('explore.removeTopic', { label: TOPICS[topic].label })}
                className="inline-flex min-h-12 min-w-12 cursor-pointer items-center justify-center rounded-full text-selected-text hover:bg-selected-text/10"
              >
                <CloseIcon size={16} />
              </button>
            </span>
          ))}

          {hasActiveFilters ? (
            <Button variant="ghost" onClick={clearFilters}>
              {t('explore.clearFilters')}
            </Button>
          ) : null}
        </div>

        {showMedicationWarning ? (
          <div className="mt-3 flex items-start gap-2.5 rounded-xl border border-unknown-text/30 bg-unknown px-4 py-2.5 text-sm font-semibold text-unknown-text">
            <InfoIcon size={18} className="mt-0.5 shrink-0" />
            <p className="m-0">{t('warnings.emergencyMedication')}</p>
          </div>
        ) : null}
      </section>

      {/* Results region: strictly distinguishes loading, error with retry, and empty results */}
      <div className="mt-6" aria-busy={searchQuery.isPending || searchQuery.isFetching}>
        {searchQuery.isPending ? (
          <div role="status" aria-live="polite" className="space-y-4">
            <p className="text-base font-medium text-ink-secondary">
              {t('explore.loadingResults')}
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
        ) : searchQuery.isError ? (
          <ErrorNotice
            title={t('explore.errorTitle')}
            message={renderErrorMessage()}
            onRetry={() => {
              void searchQuery.refetch()
            }}
          />
        ) : results.length === 0 ? (
          <EmptyState
            title={t('explore.emptyTitle')}
            description={t('explore.emptyDescription')}
            action={
              hasActiveFilters ||
              (state.location.mode === 'city' &&
                state.location.city.trim().toLowerCase() !== 'lisbon') ? (
                <Button
                  variant="secondary"
                  onClick={() => {
                    clearFilters()
                    setLocation({ mode: 'city', city: 'Lisbon' })
                  }}
                >
                  {t('explore.clearFilters')}
                </Button>
              ) : undefined
            }
          />
        ) : isFilteredByTopics ? (
          <div className="space-y-8">
            <p className="m-0 text-sm font-medium text-ink-secondary" role="status" aria-live="polite">
              {t('explore.resultsCount', { count: results.length })}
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
          </div>
        ) : (
          <section aria-labelledby="explore-results-heading">
            <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
              <h2 id="explore-results-heading" className="m-0">
                {state.location.mode === 'city'
                  ? t('explore.allResultsHeading', { location: state.location.city })
                  : t('explore.allResultsNearHeading')}
              </h2>
              <span className="text-sm font-medium text-ink-secondary" role="status" aria-live="polite">
                {t('explore.resultsCount', { count: results.length })}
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
          </section>
        )}
      </div>

      <LocationDialog
        open={locationDialogOpen}
        currentLocation={state.location}
        onSelect={setLocation}
        onClose={() => setLocationDialogOpen(false)}
      />

      <TopicFilterDialog
        open={topicsDialogOpen}
        selectedTopics={state.topics}
        onApply={setTopics}
        onClose={() => setTopicsDialogOpen(false)}
      />
    </div>
  )
}
