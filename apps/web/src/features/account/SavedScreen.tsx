import emptySaved from '../../assets/empty-saved.webp'
import { isTerminalState } from '@callahead/contract'
import { useQueries, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import {
  ApiError,
  buildSignInPath,
  getRestaurant,
  getSessionScope,
  listCalls,
  queryKeys,
  useSessionQuery,
} from '../../api'
import { useSavedBranches } from '../../app/SavedBranchesContext'
import { formatLocalDateTime } from '../../lib/format'
import {
  BookmarkIcon,
  Button,
  EmptyState,
  ErrorNotice,
  getLoadErrorMessage,
  InfoIcon,
  LinkButton,
  WebsiteStatusBadge,
} from '../../ui'

const SAVED_PAGE_SIZE = 8
const TEN_MINUTES_MS = 10 * 60 * 1000

export function SavedScreen() {
  const { t, i18n } = useTranslation()
  const { savedIds, toggleSaved } = useSavedBranches()
  const sessionQuery = useSessionQuery()
  const user = sessionQuery.data?.user ?? null
  const sessionScope = getSessionScope(sessionQuery.data)

  const [visibleCount, setVisibleCount] = useState(SAVED_PAGE_SIZE)
  const visibleIds = savedIds.slice(0, visibleCount)
  const hasMoreSaved = savedIds.length > visibleCount

  // Each GET /restaurants/:id costs a paid Google Places lookup:
  // load at most 8 at a time and do not refetch within 10 minutes.
  const branchQueries = useQueries({
    queries: visibleIds.map((branchId) => ({
      queryKey: queryKeys.restaurantDetail(i18n.language, branchId),
      queryFn: ({ signal }: { signal: AbortSignal }) => getRestaurant(branchId, signal),
      staleTime: TEN_MINUTES_MS,
      gcTime: TEN_MINUTES_MS + 5 * 60 * 1000,
      refetchOnMount: false as const,
      refetchOnWindowFocus: false as const,
      refetchOnReconnect: false as const,
    })),
  })

  const recentCallsQuery = useQuery({
    queryKey: user
      ? [...queryKeys.callsList(sessionScope), 'saved-preview']
      : ['guest', 'saved-calls-disabled'],
    queryFn: ({ signal }) => listCalls(undefined, signal),
    enabled: Boolean(user),
    staleTime: 60_000,
  })

  const pastSummaries = (recentCallsQuery.data?.calls ?? [])
    .filter((call) => isTerminalState(call.state))
    .slice(0, 5)

  return (
    <div className="mx-auto max-w-[680px] px-5 pt-5 pb-10">
      <h1 tabIndex={-1} className="m-0">
        {t('saved.heading')}
      </h1>

      <aside
        aria-label={t('saved.deviceOnlyHeading')}
        className="ca-card mt-4 flex items-start gap-2.5 rounded-2xl border border-border-subtle bg-surface p-4 text-sm text-ink-secondary"
      >
        <InfoIcon size={18} className="mt-0.5 shrink-0 text-ink" />
        <p className="m-0">{t('saved.deviceOnlyNotice')}</p>
      </aside>

      {/* Saved restaurants list */}
      <section aria-labelledby="saved-restaurants-heading" className="mt-6 space-y-4">
        <div className="ca-band rounded-xl bg-section-band flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="saved-restaurants-heading" className="m-0">
            {t('saved.listHeading')}
          </h2>
          {savedIds.length > 0 ? (
            <span className="text-sm font-medium text-ink-secondary">
              {t('saved.showingCount', {
                shown: visibleIds.length,
                total: savedIds.length,
              })}
            </span>
          ) : null}
        </div>

        {savedIds.length === 0 ? (
          <EmptyState
            image={emptySaved}
            title={t('saved.emptyTitle')}
            description={t('saved.emptyDescription')}
            action={
              <LinkButton to="/" variant="primary">
                {t('placeholders.backToExplore')}
              </LinkButton>
            }
          />
        ) : (
          <div className="space-y-3">
            {visibleIds.map((branchId, index) => {
              const query = branchQueries[index]
              if (!query || query.isPending) {
                return (
                  <article
                    key={branchId}
                    className="ca-card rounded-2xl border border-border-subtle bg-surface p-4"
                  >
                    <p className="m-0 text-sm text-ink-secondary">{t('saved.loadingBranch')}</p>
                  </article>
                )
              }

              if (query.isError || !query.data) {
                const isNotFound = query.error instanceof ApiError && query.error.status === 404
                return (
                  <article
                    key={branchId}
                    className="ca-card space-y-3 rounded-2xl border border-border-subtle bg-surface p-4"
                  >
                    <p className="m-0 text-sm font-semibold text-ink">
                      {isNotFound
                        ? t('saved.branchNotFound')
                        : getLoadErrorMessage(query.error, t, t('saved.branchLoadError'))}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {!isNotFound ? (
                        <Button variant="secondary" onClick={() => void query.refetch()}>
                          {t('common.retry')}
                        </Button>
                      ) : null}
                      <Button variant="ghost" onClick={() => toggleSaved(branchId)}>
                        {t('saved.removeButton')}
                      </Button>
                    </div>
                  </article>
                )
              }

              const branch = query.data
              const metaParts = [branch.neighbourhood, branch.cuisine].filter(Boolean)

              return (
                <article
                  key={branch.id}
                  data-saved-branch-id={branch.id}
                  className="ca-card flex flex-wrap items-start justify-between gap-3 rounded-2xl border border-border-subtle bg-surface p-4"
                >
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <h3 className="m-0 text-lg font-bold text-ink">
                      <Link
                        to={`/restaurants/${branch.id}`}
                        className="inline-flex min-h-12 items-center text-ink underline-offset-4 hover:underline"
                      >
                        {branch.name}
                      </Link>
                    </h3>
                    {metaParts.length > 0 ? (
                      <p className="m-0 text-sm text-ink-secondary">{metaParts.join(' · ')}</p>
                    ) : null}
                    {branch.address ? (
                      <p className="m-0 text-sm text-ink-secondary">{branch.address}</p>
                    ) : null}
                    {branch.detailsMissing ? (
                      <p className="m-0 text-sm text-ink-secondary">
                        {t('saved.detailsMissingCard')}
                      </p>
                    ) : null}
                    {!(branch.detailsMissing && branch.website.status === 'no_website') ? (
                      <div className="pt-1">
                        <WebsiteStatusBadge status={branch.website.status} />
                      </div>
                    ) : null}
                  </div>

                  <button
                    type="button"
                    aria-label={t('common.removeSavedRestaurant', { name: branch.name })}
                    onClick={() => toggleSaved(branch.id)}
                    className="inline-flex min-h-12 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-border-control bg-canvas px-4 py-2 text-sm font-bold text-ink hover:bg-surface-subtle"
                  >
                    <BookmarkIcon size={16} filled />
                    <span>{t('saved.removeButton')}</span>
                  </button>
                </article>
              )
            })}

            {hasMoreSaved ? (
              <div className="flex justify-center pt-2">
                <Button
                  variant="secondary"
                  onClick={() => setVisibleCount((current) => current + SAVED_PAGE_SIZE)}
                >
                  {t('saved.loadMoreButton')}
                </Button>
              </div>
            ) : null}
          </div>
        )}
      </section>

      {/* Past call summaries section below saved restaurants */}
      <section aria-labelledby="saved-summaries-heading" className="mt-8 space-y-4">
        <div className="ca-band rounded-xl bg-section-band px-4 py-2.5">
          <h2 id="saved-summaries-heading" className="m-0">
            {t('saved.pastSummariesHeading')}
          </h2>
        </div>

        {!user ? (
          <div className="ca-card space-y-3 rounded-2xl border border-border-subtle bg-surface p-4">
            <p className="m-0 text-sm text-ink-secondary">{t('saved.pastSummariesGuestBody')}</p>
            <div className="flex flex-wrap gap-2.5">
              <LinkButton to={buildSignInPath('/saved')} variant="primary">
                {t('common.signIn')}
              </LinkButton>
              <LinkButton to="/calls" variant="secondary">
                {t('saved.viewCallsLink')}
              </LinkButton>
            </div>
          </div>
        ) : recentCallsQuery.isPending ? (
          <p className="text-sm text-ink-secondary">{t('calls.loading')}</p>
        ) : recentCallsQuery.isError ? (
          <ErrorNotice
            title={t('calls.errorTitle')}
            message={getLoadErrorMessage(recentCallsQuery.error, t, t('calls.errorBody'))}
            onRetry={() => {
              void recentCallsQuery.refetch()
            }}
          />
        ) : pastSummaries.length === 0 ? (
          <div className="ca-card space-y-3 rounded-2xl border border-border-subtle bg-surface p-4">
            <p className="m-0 text-sm text-ink-secondary">{t('saved.pastSummariesEmpty')}</p>
            <div className="flex flex-wrap gap-2.5">
              {user.isDemo ? (
                <LinkButton to="/demo" variant="primary">
                  {t('calls.tryDemoCall')}
                </LinkButton>
              ) : null}
              <LinkButton to="/calls" variant="secondary">
                {t('saved.viewCallsLink')}
              </LinkButton>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            {pastSummaries.map((call) => {
              const timestamp = call.endedAt ?? call.startedAt ?? call.createdAt
              return (
                <article
                  key={call.id}
                  className="call-row relative flex flex-wrap items-center justify-between gap-3 border-b border-border-subtle py-3 pr-10"
                >
                  <div className="min-w-0 flex-1">
                    <h3 className="m-0 text-base font-bold text-ink">{call.branch.name}</h3>
                    <p className="mt-0.5 mb-0 text-xs text-ink-secondary">
                      {formatLocalDateTime(timestamp, call.branch.timeZone)}
                    </p>
                  </div>
                  <LinkButton to={`/calls/${call.id}`} variant="ghost" className="open-call">
                    <span className="sr-only">{t('calls.openSummary')} {call.branch.name}</span>
                  </LinkButton>
                </article>
              )
            })}

            <div>
              <LinkButton to="/calls" variant="secondary" fullWidth>
                {t('saved.viewAllCallsLink')}
              </LinkButton>
            </div>
          </div>
        )}
      </section>
    </div>
  )
}

export default SavedScreen
