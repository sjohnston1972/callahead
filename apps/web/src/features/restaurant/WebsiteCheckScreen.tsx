import { TOPICS, type BranchDetail } from '@callahead/contract'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useParams } from 'react-router'
import { ApiError, getRestaurant, queryKeys, startWebsiteCheck } from '../../api'
import { useSavedBranches } from '../../app/SavedBranchesContext'
import { formatLocalDate, formatLocalDateTime, isOlderThan90Days } from '../../lib/format'
import {
  AlertIcon,
  BookmarkIcon,
  Button,
  DocumentIcon,
  EmptyState,
  ErrorNotice,
  EvidenceRow,
  InfoIcon,
  LinkButton,
  RestaurantPhoto,
  SourceLink,
  StatusBadge,
  WebsiteStatusBadge,
} from '../../ui'
import {
  getStillUnansweredTopics,
  groupStaffEvidence,
  nextCheckPollDelayMs,
} from './evidenceHelpers'
import { PdfTextDialog } from './PdfTextDialog'

export function WebsiteCheckScreen() {
  const { id = '' } = useParams()
  const { t, i18n } = useTranslation()
  const queryClient = useQueryClient()
  const { isSaved, toggleSaved } = useSavedBranches()

  const [pdfDialogOpen, setPdfDialogOpen] = useState(false)
  const [reportErrorNoticeOpen, setReportErrorNoticeOpen] = useState(false)
  const [checkStartError, setCheckStartError] = useState<string | null>(null)
  const pollAttemptRef = useRef(0)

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
    },
    onSuccess: (result) => {
      pollAttemptRef.current = 0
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
    },
    onError: () => {
      setCheckStartError(t('restaurant.checkFailedStart'))
    },
  })

  const branch = branchQuery.data
  const websiteStatus = branch?.website.status
  const refetchBranch = branchQuery.refetch

  // Poll with increasing backoff while the website check is running.
  useEffect(() => {
    if (websiteStatus !== 'checking') {
      pollAttemptRef.current = 0
      return
    }

    const delayMs = nextCheckPollDelayMs(pollAttemptRef.current)
    const timer = window.setTimeout(() => {
      pollAttemptRef.current += 1
      void refetchBranch()
    }, delayMs)

    return () => window.clearTimeout(timer)
  }, [websiteStatus, branchQuery.dataUpdatedAt, refetchBranch])

  if (branchQuery.isPending) {
    return (
      <div className="mx-auto max-w-[680px] px-5 pt-5">
        <h1 tabIndex={-1} className="m-0">
          {t('restaurant.heading')}
        </h1>
        <p role="status" aria-live="polite" className="mt-4 text-base text-ink-secondary">
          {t('restaurant.loading')}
        </p>
      </div>
    )
  }

  if (branchQuery.isError) {
    const isNotFound = branchQuery.error instanceof ApiError && branchQuery.error.status === 404

    return (
      <div className="mx-auto max-w-[680px] px-5 pt-5">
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
              message={branchQuery.error.message}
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
  const { conflicts, regularReports } = groupStaffEvidence(branch.reports)
  const unansweredTopics = getStillUnansweredTopics(branch)
  const hasPdfText = branch.website.pdfTexts.length > 0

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
        return t('restaurant.evidenceWebsiteChecking')
      case 'no_website':
        return t('restaurant.evidenceWebsiteNoSite')
      case 'could_not_check':
        return t('restaurant.evidenceWebsiteCouldNotCheck')
      case 'no_guide_found':
      case 'guide_found':
        return t('restaurant.evidenceWebsiteEmpty')
    }
  }

  return (
    <div className="mx-auto max-w-[680px] px-5 pt-5 pb-6 md:pb-12">
      {/* Hero image with reserved 16:9 space */}
      <div className="mb-5">
        <RestaurantPhoto name={branch.name} photo={branch.photo} eager roundedTop={false} />
      </div>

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
          <BookmarkIcon size={18} filled={saved} />
          <span className="ml-1.5">{saved ? t('common.saved') : t('common.save')}</span>
        </button>
      </div>

      {/* Branch address, official website, and check status */}
      <section
        aria-label={branch.name}
        className="ca-card mt-4 space-y-3 rounded-2xl border border-border-subtle bg-surface p-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <WebsiteStatusBadge status={branch.website.status} />
          {branch.website.checkedAt ? (
            <span className="text-sm text-ink-secondary">
              {t('restaurant.lastChecked', {
                date: formatLocalDateTime(branch.website.checkedAt, branch.timeZone),
              })}
            </span>
          ) : null}
        </div>

        <dl className="m-0 space-y-2 text-sm">
          <div>
            <dt className="font-bold text-ink-secondary">{t('restaurant.addressLabel')}</dt>
            <dd className="m-0 text-base text-ink">{branch.address}</dd>
          </div>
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
        </dl>

        {branch.website.status === 'checking' ? (
          <p
            role="status"
            aria-live="polite"
            className="m-0 rounded-xl bg-selected px-3.5 py-2.5 text-sm font-semibold text-selected-text"
          >
            {t('restaurant.checkingHint')}
          </p>
        ) : null}

        {checkStartError ? (
          <p role="alert" className="m-0 text-sm font-semibold text-destructive">
            {checkStartError}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center gap-3 pt-1">
          {branch.websiteUrl && branch.website.status !== 'checking' ? (
            <Button
              variant="secondary"
              disabled={startCheckMutation.isPending}
              onClick={() => startCheckMutation.mutate()}
            >
              {startCheckMutation.isPending
                ? t('restaurant.startingCheck')
                : branch.website.status === 'not_checked'
                  ? t('restaurant.checkWebsite')
                  : t('restaurant.checkAgain')}
            </Button>
          ) : null}

          {hasPdfText ? (
            <Button variant="secondary" onClick={() => setPdfDialogOpen(true)}>
              <DocumentIcon size={18} />
              <span>{t('restaurant.readPdfAsText')}</span>
            </Button>
          ) : null}
        </div>
      </section>

      {/* Required warning from SPEC section 13, word for word */}
      <aside
        aria-label={t('warnings.importantNotice')}
        className="ca-card mt-4 flex items-start gap-3 rounded-2xl border border-unknown-text/35 bg-unknown px-4 py-3.5 text-unknown-text"
      >
        <InfoIcon size={20} className="mt-0.5 shrink-0" />
        <p className="m-0 text-sm font-semibold leading-relaxed">
          {t('warnings.branchAndReport')}
        </p>
      </aside>

      {/* Evidence group 1: Website */}
      <section aria-labelledby="evidence-website-heading" className="mt-6">
        <div className="ca-band rounded-xl bg-section-band px-4 py-2.5">
          <h2 id="evidence-website-heading" className="m-0">
            {t('restaurant.evidenceWebsiteHeading')}
          </h2>
        </div>

        <div className="ca-card mt-3 rounded-2xl border border-border-subtle bg-surface px-4 py-3">
          {branch.website.claims.length > 0 ? (
            <div className="divide-y divide-border-subtle">
              {branch.website.claims.map((claim) => (
                <EvidenceRow
                  key={claim.id}
                  topicLabel={TOPICS[claim.topic].label}
                  text={claim.text}
                  snippet={claim.snippet}
                  source={
                    <SourceLink
                      href={claim.sourceUrl}
                      label={
                        claim.pdfPage
                          ? t('restaurant.viewSourcePage', { page: claim.pdfPage })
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

          <p className="mt-3 mb-0 border-t border-border-subtle pt-3 text-sm text-ink-secondary">
            {t('restaurant.evidenceWebsiteMissingNote')}
          </p>
        </div>
      </section>

      {/* Evidence group 2: Staff reports with dates */}
      <section aria-labelledby="evidence-staff-heading" className="mt-6">
        <div className="ca-band rounded-xl bg-section-band px-4 py-2.5">
          <h2 id="evidence-staff-heading" className="m-0">
            {t('restaurant.evidenceStaffHeading')}
          </h2>
        </div>

        <div className="mt-3 space-y-4">
          {/* Conflicting answers shown side by side under "Reports differ" */}
          {conflicts.map((conflict) => (
            <div
              key={conflict.topic}
              className="ca-card rounded-2xl border-2 border-unknown-text/45 bg-surface p-4"
            >
              <div className="flex flex-wrap items-center gap-2">
                <AlertIcon size={20} className="shrink-0 text-unknown-text" />
                <h3 className="m-0 text-lg font-bold text-ink">
                  {t('restaurant.reportsDifferHeading')}: {TOPICS[conflict.topic].label}
                </h3>
              </div>
              <p className="mt-1.5 mb-3 text-sm text-ink-secondary">
                {t('restaurant.reportsDifferDescription')}
              </p>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {conflict.entries.map((entry) => {
                  const outOfDate = isOlderThan90Days(entry.observedAt)
                  return (
                    <div
                      key={`${entry.reportId}-${conflict.topic}`}
                      className="rounded-xl border border-border-subtle bg-canvas p-3.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-sm font-bold text-ink-secondary">
                          {t('restaurant.reportDateLabel', {
                            date: formatLocalDate(entry.observedAt, branch.timeZone),
                          })}
                        </span>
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
                    </div>
                  )
                })}
              </div>
            </div>
          ))}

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

      {/* Evidence group 3: Community corrections */}
      <section aria-labelledby="evidence-community-heading" className="mt-6">
        <div className="ca-band rounded-xl bg-section-band px-4 py-2.5">
          <h2 id="evidence-community-heading" className="m-0">
            {t('restaurant.evidenceCommunityHeading')}
          </h2>
        </div>

        <div className="ca-card mt-3 space-y-4 rounded-2xl border border-border-subtle bg-surface p-4">
          {branch.corrections.length > 0 ? (
            <div className="divide-y divide-border-subtle">
              {branch.corrections.map((correction) => (
                <EvidenceRow
                  key={correction.id}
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
          ) : (
            <p className="m-0 text-base text-ink-secondary">
              {t('restaurant.evidenceCommunityEmpty')}
            </p>
          )}

          <div className="border-t border-border-subtle pt-3">
            <Button
              variant="secondary"
              onClick={() => setReportErrorNoticeOpen((open) => !open)}
              aria-expanded={reportErrorNoticeOpen}
            >
              {t('restaurant.reportError')}
            </Button>

            {reportErrorNoticeOpen ? (
              <p
                role="status"
                aria-live="polite"
                className="mt-3 mb-0 rounded-xl border border-border-subtle bg-canvas px-3.5 py-2.5 text-sm font-medium text-ink"
              >
                {t('restaurant.reportErrorSoonBody')}
              </p>
            ) : null}
          </div>
        </div>
      </section>

      {/* Evidence group 4: Google listing */}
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
            <p className="m-0 text-base text-ink-secondary">{t('restaurant.evidenceGoogleEmpty')}</p>
          )}
        </div>
      </section>

      {/* Still unanswered summary */}
      {unansweredTopics.length > 0 ? (
        <section aria-labelledby="still-unanswered-heading" className="mt-6">
          <div className="ca-band rounded-xl bg-section-band px-4 py-2.5">
            <h2 id="still-unanswered-heading" className="m-0">
              {t('restaurant.stillUnansweredHeading')}
            </h2>
          </div>

          <div className="ca-card mt-3 rounded-2xl border border-border-subtle bg-surface p-4">
            <p className="mt-0 mb-3 text-sm text-ink-secondary">
              {t('restaurant.stillUnansweredDescription')}
            </p>
            <ul className="m-0 list-disc space-y-1.5 pl-5 text-base font-medium text-ink">
              {unansweredTopics.map((topic) => (
                <li key={topic}>{TOPICS[topic].label}</li>
              ))}
            </ul>
          </div>
        </section>
      ) : null}

      {/* Always-available Choose questions CTA (sticky above safe-area on mobile) */}
      <div className="sticky bottom-0 z-20 -mx-5 mt-8 border-t border-border-subtle bg-canvas px-5 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] shadow-[0_-4px_12px_rgba(16,42,37,0.08)] md:static md:mx-0 md:border-0 md:bg-transparent md:p-0 md:shadow-none">
        <div className="mx-auto max-w-[680px]">
          <LinkButton to={`/restaurants/${branch.id}/ask`} variant="primary" fullWidth>
            <DocumentIcon size={20} />
            <span>{t('restaurant.chooseQuestions')}</span>
          </LinkButton>
        </div>
      </div>

      <PdfTextDialog
        open={pdfDialogOpen}
        pdfTexts={branch.website.pdfTexts}
        onClose={() => setPdfDialogOpen(false)}
      />
    </div>
  )
}

export default WebsiteCheckScreen
