import {
  isTerminalState,
  TOPICS,
  type Finding,
  type PreviewResponse,
} from '@callahead/contract'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { TFunction } from 'i18next'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate, useParams } from 'react-router'
import {
  ApiError,
  buildSignInPath,
  createReportPreview,
  getAuthEpoch,
  getCallSnapshot,
  getSessionScope,
  publishReport,
  queryKeys,
  useSessionQuery,
} from '../../api'
import {
  formatLocalDate,
  formatLocalDateTime,
  generateClientId,
  isInPast,
  isOlderThan90Days,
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
  StatusBadge,
} from '../../ui'

function getIneligibleReason(finding: Finding, t: TFunction): string {
  if (finding.questionId === 'custom') {
    return t('share.ineligibleCustom')
  }
  if (finding.status === 'not_asked') {
    return t('share.ineligibleNotAsked')
  }
  if (finding.status === 'no_answer') {
    return t('share.ineligibleNoAnswer')
  }
  if (finding.source !== 'staff') {
    return t('share.ineligibleNotStaff')
  }
  return t('share.ineligiblePersonalOrUnverified')
}

export function ShareReportScreen() {
  const { id: callId = '' } = useParams()
  const { t } = useTranslation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  const sessionQuery = useSessionQuery()
  const sessionScope = getSessionScope(sessionQuery.data)
  const snapshotQuery = useQuery({
    queryKey: queryKeys.callSnapshot(sessionScope, callId),
    queryFn: ({ signal }) => getCallSnapshot(callId, signal),
    enabled: Boolean(callId) && !sessionQuery.isPending,
    refetchOnMount: 'always',
  })

  // Private by default: nothing is ticked initially.
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [preview, setPreview] = useState<PreviewResponse | null>(null)
  const [confirmedPublish, setConfirmedPublish] = useState(false)
  const [publishedReportId, setPublishedReportId] = useState<string | null>(null)
  const [validationError, setValidationError] = useState<string | null>(null)
  const [validationFocusCount, setValidationFocusCount] = useState(0)
  const [actionError, setActionError] = useState<{
    message: string
    requiresSignIn: boolean
  } | null>(null)
  const [staleNotice, setStaleNotice] = useState<string | null>(null)

  // One Idempotency-Key per publish decision (tied to a previewId), reused across retries.
  const publishKeyRef = useRef<{ previewId: string; key: string } | null>(null)
  const isPublishingRef = useRef(false)
  const previewHeadingRef = useRef<HTMLHeadingElement>(null)
  const successHeadingRef = useRef<HTMLHeadingElement>(null)
  const validationRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (preview && !publishedReportId) {
      window.scrollTo(0, 0)
      previewHeadingRef.current?.focus()
    }
  }, [preview, publishedReportId])

  useEffect(() => {
    if (publishedReportId) {
      window.scrollTo(0, 0)
      successHeadingRef.current?.focus()
    }
  }, [publishedReportId])

  useEffect(() => {
    if (validationError && validationFocusCount > 0) {
      validationRef.current?.focus()
    }
  }, [validationError, validationFocusCount])

  const previewMutation = useMutation({
    networkMode: 'always',
    retry: false,
    mutationFn: async (vars: { findingIds: string[]; revision: number; startedEpoch: number }) => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        throw new Error('offline')
      }
      return createReportPreview(callId, {
        findingIds: vars.findingIds,
        revision: vars.revision,
      })
    },
    onMutate: () => {
      setActionError(null)
      setValidationError(null)
    },
    onSuccess: (nextPreview, vars) => {
      if (getAuthEpoch() !== vars.startedEpoch) return
      setPreview(nextPreview)
      setConfirmedPublish(false)
      publishKeyRef.current = {
        previewId: nextPreview.previewId,
        key: generateClientId('publish'),
      }
    },
    onError: (error, vars) => {
      if (getAuthEpoch() !== vars.startedEpoch) return
      if (error instanceof Error && error.message === 'offline') {
        setActionError({ message: t('share.offlineError'), requiresSignIn: false })
        return
      }
      if (error instanceof ApiError) {
        if (error.status === 401 || error.code === 'sign_in_required') {
          setActionError({ message: t('errors.signInRequired'), requiresSignIn: true })
          return
        }
        if (error.code === 'stale_preview') {
          setStaleNotice(t('share.stalePreviewRefreshing'))
          void refreshSnapshotAndPreview()
          return
        }
        if (error.code === 'conflict') {
          setActionError({ message: t('share.alreadyPublishedError'), requiresSignIn: false })
          void snapshotQuery.refetch()
          return
        }
        if (error.status === 403) {
          setActionError({
            message: error.sessionRefreshed
              ? t('errors.sessionRefreshedRetry')
              : t('share.notAllowedError'),
            requiresSignIn: false,
          })
          return
        }
      }
      setActionError({ message: t('share.previewError'), requiresSignIn: false })
    },
  })

  async function refreshSnapshotAndPreview() {
    const startedEpoch = getAuthEpoch()
    setPreview(null)
    setConfirmedPublish(false)
    publishKeyRef.current = null
    setActionError(null)

    try {
      const fresh = await getCallSnapshot(callId)
      if (getAuthEpoch() !== startedEpoch) return
      queryClient.setQueryData(queryKeys.callSnapshot(sessionScope, callId), fresh)

      if (fresh.sharing.status === 'published' || fresh.kind !== 'real') {
        setStaleNotice(null)
        return
      }

      const eligibleSet = new Set(
        fresh.findings.filter((f) => f.eligibleForSharing).map((f) => f.id),
      )
      const stillEligibleSelected = selectedIds.filter((fid) => eligibleSet.has(fid))
      setSelectedIds(stillEligibleSelected)

      if (stillEligibleSelected.length === 0) {
        setStaleNotice(t('share.stalePreviewSelectionChanged'))
        return
      }

      const nextPreview = await createReportPreview(callId, {
        findingIds: stillEligibleSelected,
        revision: fresh.revision,
      })
      if (getAuthEpoch() !== startedEpoch) return
      setPreview(nextPreview)
      setConfirmedPublish(false)
      publishKeyRef.current = {
        previewId: nextPreview.previewId,
        key: generateClientId('publish'),
      }
      setStaleNotice(t('share.stalePreviewUpdated'))
    } catch (error) {
      if (getAuthEpoch() !== startedEpoch) return
      if (error instanceof ApiError && (error.status === 401 || error.code === 'sign_in_required')) {
        setActionError({ message: t('errors.signInRequired'), requiresSignIn: true })
      } else {
        setActionError({ message: t('share.stalePreviewRetryFailed'), requiresSignIn: false })
      }
    }
  }

  const publishMutation = useMutation({
    networkMode: 'always',
    retry: false,
    mutationFn: async (vars: {
      previewId: string
      idempotencyKey: string
      startedEpoch: number
    }) => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        throw new Error('offline')
      }
      return publishReport({ previewId: vars.previewId }, vars.idempotencyKey)
    },
    onMutate: () => {
      setActionError(null)
      setValidationError(null)
    },
    onSuccess: (response, vars) => {
      if (getAuthEpoch() !== vars.startedEpoch) return
      setPublishedReportId(response.reportId)
      setStaleNotice(null)
      // Refresh both the branch page (and Explore filters) and the calls list / snapshot.
      void queryClient.invalidateQueries({ queryKey: ['restaurants'] })
      void queryClient.invalidateQueries({ queryKey: ['calls'] })
    },
    onError: (error, vars) => {
      if (getAuthEpoch() !== vars.startedEpoch) return
      if (error instanceof Error && error.message === 'offline') {
        setActionError({ message: t('share.offlineError'), requiresSignIn: false })
        return
      }
      if (error instanceof ApiError) {
        if (error.status === 401 || error.code === 'sign_in_required') {
          setActionError({ message: t('errors.signInRequired'), requiresSignIn: true })
          return
        }
        if (error.code === 'stale_preview') {
          setStaleNotice(t('share.stalePreviewExpiredOrChanged'))
          void refreshSnapshotAndPreview()
          return
        }
        if (error.code === 'conflict') {
          setActionError({ message: t('share.alreadyPublishedError'), requiresSignIn: false })
          void snapshotQuery.refetch()
          return
        }
        if (error.status === 403) {
          setActionError({
            message: error.sessionRefreshed
              ? t('errors.sessionRefreshedRetry')
              : t('share.notAllowedError'),
            requiresSignIn: false,
          })
          return
        }
      }
      setActionError({ message: t('share.publishError'), requiresSignIn: false })
    },
    onSettled: () => {
      isPublishingRef.current = false
    },
  })

  if (snapshotQuery.isPending || sessionQuery.isPending) {
    return (
      <div className="mx-auto max-w-[680px] px-5 pt-5">
        <h1 tabIndex={-1} data-route-loading="true" className="m-0">
          {t('share.heading')}
        </h1>
        <p className="mt-4 text-base text-ink-secondary">{t('share.loading')}</p>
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
          {isNotFound ? t('share.notFoundTitle') : t('share.heading')}
        </h1>
        <div className="mt-5">
          {isNotFound ? (
            <EmptyState
              title={t('share.notFoundTitle')}
              description={t('share.notFoundDescription')}
              action={
                <LinkButton to="/calls" variant="primary">
                  {t('share.backToCalls')}
                </LinkButton>
              }
            />
          ) : (
            <ErrorNotice
              title={t('share.errorTitle')}
              message={isUnauthorized ? t('errors.signInRequired') : t('share.errorTitle')}
              action={
                isUnauthorized ? (
                  <LinkButton to={buildSignInPath(`/calls/${callId}/share`)} variant="primary">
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
  const signInHref = buildSignInPath(`/calls/${callId}/share`)

  // Success state (shown ONLY after the server acknowledged POST /reports)
  if (publishedReportId) {
    return (
      <div className="mx-auto max-w-[680px] px-5 pt-5 pb-10">
        <h1 tabIndex={-1} ref={successHeadingRef} className="m-0">
          {t('share.successHeading')}
        </h1>

        <section className="ca-card mt-5 space-y-4 rounded-2xl border border-action/40 bg-surface p-5">
          <div className="flex items-start gap-3">
            <CheckIcon size={22} className="mt-0.5 shrink-0 text-action" />
            <div className="space-y-1.5">
              <p className="m-0 text-base font-bold text-ink">
                {t('share.successBody', { branch: snapshot.branch.name })}
              </p>
              <p className="m-0 text-sm text-ink-secondary">{t('share.successWithdrawHint')}</p>
            </div>
          </div>

          <div className="flex flex-col gap-3 pt-2 sm:flex-row sm:flex-wrap">
            <LinkButton to={`/restaurants/${snapshot.branch.id}`} variant="primary">
              {t('share.viewBranchPage')}
            </LinkButton>
            <LinkButton to="/calls" variant="secondary">
              {t('share.viewCallsList')}
            </LinkButton>
            <LinkButton to={`/calls/${snapshot.id}`} variant="ghost">
              {t('share.backToSummary')}
            </LinkButton>
          </div>
        </section>
      </div>
    )
  }

  // Block demo and simulated calls explicitly
  if (snapshot.kind === 'demo' || snapshot.kind === 'simulated') {
    return (
      <div className="mx-auto max-w-[680px] px-5 pt-5 pb-10">
        <h1 tabIndex={-1} className="m-0">
          {t('share.heading')}
        </h1>
        <p className="mt-1 mb-0 text-base font-bold text-ink-secondary">{snapshot.branch.name}</p>

        <section className="ca-card mt-5 space-y-4 rounded-2xl border-2 border-unknown-text/45 bg-unknown p-5 text-unknown-text">
          <div className="flex items-start gap-3">
            <AlertIcon size={22} className="mt-0.5 shrink-0" />
            <div className="space-y-1.5">
              <h2 className="m-0 text-lg font-bold text-unknown-text">
                {t('share.cannotShareTitle')}
              </h2>
              <p className="m-0 text-base font-medium">
                {snapshot.kind === 'demo'
                  ? t('share.cannotShareDemo')
                  : t('share.cannotShareSimulated')}
              </p>
            </div>
          </div>
          <div>
            <LinkButton to={`/calls/${snapshot.id}`} variant="primary">
              {t('share.backToSummary')}
            </LinkButton>
          </div>
        </section>
      </div>
    )
  }

  // Block active calls
  if (!isTerminalState(snapshot.state)) {
    return (
      <div className="mx-auto max-w-[680px] px-5 pt-5 pb-10">
        <h1 tabIndex={-1} className="m-0">
          {t('share.heading')}
        </h1>
        <section className="ca-card mt-5 space-y-4 rounded-2xl border border-border-subtle bg-surface p-5">
          <p className="m-0 text-base font-semibold text-ink">{t('summary.stillActiveNotice')}</p>
          <p className="m-0 text-sm text-ink-secondary">{t('summary.stillActiveHint')}</p>
          <LinkButton to={`/calls/${snapshot.id}/live`} variant="primary">
            {t('summary.goToLiveCall')}
          </LinkButton>
        </section>
      </div>
    )
  }

  // Already published (one published report per call)
  if (snapshot.sharing.status === 'published') {
    return (
      <div className="mx-auto max-w-[680px] px-5 pt-5 pb-10">
        <h1 tabIndex={-1} className="m-0">
          {t('share.heading')}
        </h1>
        <p className="mt-1 mb-0 text-base font-bold text-ink-secondary">{snapshot.branch.name}</p>

        <section className="ca-card mt-5 space-y-4 rounded-2xl border border-border-subtle bg-surface p-5">
          <h2 className="m-0 text-lg font-bold text-ink">{t('share.alreadyPublishedTitle')}</h2>
          <p className="m-0 text-base text-ink-secondary">{t('share.alreadyPublishedBody')}</p>
          <div className="flex flex-wrap gap-3">
            <LinkButton to={`/restaurants/${snapshot.branch.id}`} variant="primary">
              {t('share.viewBranchPage')}
            </LinkButton>
            <LinkButton to="/calls" variant="secondary">
              {t('share.manageInCalls')}
            </LinkButton>
          </div>
        </section>
      </div>
    )
  }

  const eligibleFindings = snapshot.findings.filter((f) => f.eligibleForSharing)
  const ineligibleFindings = snapshot.findings.filter((f) => !f.eligibleForSharing)
  const callObservedAt = snapshot.endedAt ?? snapshot.startedAt ?? snapshot.createdAt
  const callIsOlderThan90Days = isOlderThan90Days(callObservedAt)

  function toggleFinding(findingId: string) {
    setValidationError(null)
    setActionError(null)
    setSelectedIds((prev) =>
      prev.includes(findingId) ? prev.filter((item) => item !== findingId) : [...prev, findingId],
    )
  }

  function handleKeepPrivate() {
    // Makes ZERO network requests.
    void navigate(`/calls/${snapshot.id}`)
  }

  function handleCreatePreview(event: React.FormEvent) {
    event.preventDefault()
    setValidationError(null)
    setActionError(null)
    setStaleNotice(null)

    if (selectedIds.length === 0) {
      setValidationError(t('share.selectAtLeastOneError'))
      setValidationFocusCount((c) => c + 1)
      return
    }

    previewMutation.mutate({
      findingIds: selectedIds,
      revision: snapshot.revision,
      startedEpoch: getAuthEpoch(),
    })
  }

  function handlePublish() {
    if (!preview || isPublishingRef.current || publishMutation.isPending) return
    setValidationError(null)
    setActionError(null)

    if (!confirmedPublish) {
      setValidationError(t('share.confirmRequiredError'))
      setValidationFocusCount((c) => c + 1)
      return
    }

    // Never submit a preview we already know has expired; generate a fresh preview for review.
    if (isInPast(preview.expiresAt)) {
      setStaleNotice(t('share.stalePreviewExpiredOrChanged'))
      void refreshSnapshotAndPreview()
      return
    }

    if (!publishKeyRef.current || publishKeyRef.current.previewId !== preview.previewId) {
      publishKeyRef.current = {
        previewId: preview.previewId,
        key: generateClientId('publish'),
      }
    }

    isPublishingRef.current = true
    publishMutation.mutate({
      previewId: preview.previewId,
      idempotencyKey: publishKeyRef.current.key,
      startedEpoch: getAuthEpoch(),
    })
  }

  return (
    <div className="mx-auto max-w-[680px] px-5 pt-5 pb-10">
      <h1 tabIndex={-1} className="m-0">
        <span className="block">{t('share.heading')}</span>
        <span className="mt-0.5 block text-2xl font-bold text-ink-secondary">
          {snapshot.branch.name}
        </span>
      </h1>
      <p className="mt-1 mb-0 text-sm text-ink-secondary">{snapshot.branch.address}</p>

      <div className="ca-card mt-4 flex items-start gap-2.5 rounded-2xl border border-border-subtle bg-surface p-4 text-sm text-ink-secondary">
        <InfoIcon size={18} className="mt-0.5 shrink-0 text-ink" />
        <div className="space-y-1">
          <p className="m-0 font-bold text-ink">{t('share.privateByDefaultHeading')}</p>
          <p className="m-0">{t('share.privacyExclusions')}</p>
        </div>
      </div>

      {staleNotice ? (
        <div
          role="alert"
          className="ca-card mt-4 flex items-start gap-2.5 rounded-2xl border-2 border-unknown-text/45 bg-unknown p-4 text-sm font-semibold text-unknown-text"
        >
          <AlertIcon size={20} className="mt-0.5 shrink-0" />
          <p className="m-0">{staleNotice}</p>
        </div>
      ) : null}

      {actionError ? (
        <div className="mt-4">
          <ErrorNotice
            title={t('share.actionErrorTitle')}
            message={actionError.message}
            action={
              actionError.requiresSignIn ? (
                <LinkButton to={signInHref} variant="primary">
                  {t('common.signIn')}
                </LinkButton>
              ) : undefined
            }
          />
        </div>
      ) : null}

      {!preview ? (
        /* Step 1: Select individual eligible findings */
        <form onSubmit={handleCreatePreview} noValidate className="mt-6 flex flex-col gap-6">
          {eligibleFindings.length === 0 ? (
            <section className="ca-card space-y-3 rounded-2xl border border-border-subtle bg-surface p-5">
              <p className="m-0 text-base text-ink">{t('share.noEligibleFindings')}</p>
              <Button variant="secondary" onClick={handleKeepPrivate}>
                {t('share.keepPrivateButton')}
              </Button>
            </section>
          ) : (
            <fieldset className="flex flex-col gap-4 border-0 p-0">
              <legend className="ca-band mb-2 w-full rounded-xl bg-section-band px-4 py-2.5 text-lg font-bold text-ink">
                {t('share.eligibleHeading')}
              </legend>
              <div className="flex flex-wrap items-center gap-2">
                <p className="m-0 text-sm text-ink-secondary">{t('share.eligibleHint')}</p>
                {callIsOlderThan90Days ? (
                  <StatusBadge label={t('warnings.outOfDate')} tone="unknown" icon="info" />
                ) : null}
              </div>

              <div className="flex flex-col gap-3">
                {eligibleFindings.map((finding) => {
                  const checked = selectedIds.includes(finding.id)
                  const topicLabel =
                    finding.questionId === 'custom'
                      ? t('summary.customQuestionTopic')
                      : TOPICS[finding.questionId].label
                  const inputId = `share-finding-${finding.id}`

                  return (
                    <div
                      key={finding.id}
                      className={`ca-card rounded-2xl border p-4 transition-colors ${
                        checked
                          ? 'ca-selected border-selected-text/45 bg-selected text-selected-text'
                          : 'border-border-subtle bg-surface text-ink'
                      }`}
                    >
                      <label htmlFor={inputId} className="flex cursor-pointer items-start gap-3">
                        <input
                          id={inputId}
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleFinding(finding.id)}
                          className="mt-1 h-5 w-5 shrink-0 accent-action"
                        />
                        <span className="min-w-0 flex-1 space-y-1.5">
                          <span className="flex flex-wrap items-center gap-2">
                            <span className="text-base font-bold">{topicLabel}</span>
                            {finding.status === 'unsure' ? (
                              <StatusBadge
                                label={t('summary.statusUnsure')}
                                tone="unknown"
                                icon="info"
                              />
                            ) : null}
                            {callIsOlderThan90Days ? (
                              <StatusBadge
                                label={t('warnings.outOfDate')}
                                tone="unknown"
                                icon="info"
                              />
                            ) : null}
                          </span>
                          <span className="block text-base font-medium">{finding.text}</span>
                          {finding.caveats.length > 0 ? (
                            <span className="block pt-1">
                              <span className="block text-xs font-bold">
                                {t('share.lockedCaveatsLabel')}
                              </span>
                              <ul className="mt-1 mb-0 list-disc space-y-0.5 pl-5 text-sm">
                                {finding.caveats.map((caveat, index) => (
                                  <li key={`${index}-${caveat}`}>{caveat}</li>
                                ))}
                              </ul>
                            </span>
                          ) : null}
                        </span>
                      </label>
                    </div>
                  )
                })}
              </div>
            </fieldset>
          )}

          {ineligibleFindings.length > 0 ? (
            <section
              aria-labelledby="ineligible-findings-heading"
              className="flex flex-col gap-3 pt-2"
            >
              <div className="ca-band rounded-xl bg-section-band px-4 py-2.5">
                <h2 id="ineligible-findings-heading" className="m-0">
                  {t('share.ineligibleHeading')}
                </h2>
              </div>
              <ul className="m-0 flex list-none flex-col gap-3 p-0">
                {ineligibleFindings.map((finding) => {
                  const topicLabel =
                    finding.questionId === 'custom'
                      ? t('summary.customQuestionTopic')
                      : TOPICS[finding.questionId].label
                  return (
                    <li
                      key={finding.id}
                      className="ca-card space-y-1 rounded-2xl border border-dashed border-border-subtle bg-surface-subtle p-4"
                    >
                      <p className="m-0 text-base font-bold text-ink">{topicLabel}</p>
                      <p className="m-0 text-sm text-ink-secondary">{finding.text}</p>
                      <p className="m-0 text-sm font-semibold text-ink">
                        {getIneligibleReason(finding, t)}
                      </p>
                    </li>
                  )
                })}
              </ul>
            </section>
          ) : null}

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

          {eligibleFindings.length > 0 ? (
            <div className="flex flex-col gap-3 pt-1 sm:flex-row">
              <Button
                type="submit"
                variant="primary"
                fullWidth
                disabled={previewMutation.isPending}
              >
                {previewMutation.isPending
                  ? t('share.creatingPreviewButton')
                  : t('share.previewButton')}
              </Button>
              <Button
                type="button"
                variant="secondary"
                fullWidth
                disabled={previewMutation.isPending}
                onClick={handleKeepPrivate}
              >
                {t('share.keepPrivateButton')}
              </Button>
            </div>
          ) : null}
        </form>
      ) : (
        /* Step 2: Public preview & explicit publish confirmation */
        <section aria-labelledby="share-preview-heading" className="mt-6 flex flex-col gap-5">
          <div className="ca-band rounded-xl bg-section-band px-4 py-2.5">
            <h2
              id="share-preview-heading"
              ref={previewHeadingRef}
              tabIndex={-1}
              className="m-0"
            >
              {t('share.previewHeading')}
            </h2>
          </div>

          <p className="m-0 text-sm text-ink-secondary">{t('share.previewIntro')}</p>

          {/* Exact public report preview card */}
          <article
            data-testid="public-report-preview"
            className="ca-card space-y-4 rounded-2xl border-2 border-action/40 bg-surface p-5"
          >
            <header className="space-y-1 border-b border-border-subtle pb-3">
              <p className="m-0 text-xl font-bold text-ink">{snapshot.branch.name}</p>
              <p className="m-0 text-sm text-ink-secondary">{snapshot.branch.address}</p>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <p className="m-0 text-sm font-bold text-ink">
                  <span>{t('summary.sourceStaffReport')}</span>
                  <span aria-hidden="true"> · </span>
                  <span>{formatLocalDate(preview.report.observedAt, snapshot.branch.timeZone)}</span>
                </p>
                {isOlderThan90Days(preview.report.observedAt) ? (
                  <StatusBadge label={t('warnings.outOfDate')} tone="unknown" icon="info" />
                ) : null}
              </div>
            </header>

            <div className="flex flex-col gap-3">
              {preview.report.findings.map((finding, index) => (
                <div
                  key={`${finding.topic}-${index}`}
                  className="rounded-xl border border-border-subtle bg-canvas p-3.5"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="m-0 text-base font-bold text-ink">
                      {TOPICS[finding.topic].label}
                    </h3>
                    {finding.status === 'unsure' ? (
                      <StatusBadge
                        label={t('summary.statusUnsure')}
                        tone="unknown"
                        icon="info"
                      />
                    ) : null}
                  </div>
                  <p className="mt-1.5 mb-0 text-base text-ink">{finding.text}</p>
                  {finding.caveats.length > 0 ? (
                    <ul
                      aria-label={t('restaurant.caveatsLabel')}
                      className="mt-2 mb-0 list-disc space-y-1 pl-5 text-sm text-ink-secondary"
                    >
                      {finding.caveats.map((caveat, caveatIndex) => (
                        <li key={`${caveatIndex}-${caveat}`}>{caveat}</li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              ))}
            </div>

            {/* Required SPEC section 13 warning word for word */}
            <aside
              aria-label={t('warnings.importantNotice')}
              className="flex items-start gap-2.5 rounded-xl border border-unknown-text/35 bg-unknown px-3.5 py-3 text-sm font-semibold text-unknown-text"
            >
              <InfoIcon size={18} className="mt-0.5 shrink-0" />
              <p className="m-0">{t('warnings.branchAndReport')}</p>
            </aside>
          </article>

          <p className="my-1 text-sm text-ink-secondary">
            {t('share.previewExpiresAt', {
              time: formatLocalDateTime(preview.expiresAt, snapshot.branch.timeZone),
            })}
          </p>

          <CheckboxRow
            id="confirm-publish-report"
            label={t('share.confirmPublishCheckbox')}
            checked={confirmedPublish}
            disabled={publishMutation.isPending}
            onChange={(checked) => {
              setConfirmedPublish(checked)
              if (checked) setValidationError(null)
            }}
          />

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

          <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap">
            <Button
              variant="primary"
              fullWidth
              disabled={publishMutation.isPending}
              onClick={handlePublish}
            >
              {publishMutation.isPending
                ? t('share.publishingButton')
                : t('share.publishButton')}
            </Button>
            <Button
              variant="secondary"
              fullWidth
              disabled={publishMutation.isPending}
              onClick={() => {
                setPreview(null)
                setConfirmedPublish(false)
                setValidationError(null)
                setActionError(null)
                publishKeyRef.current = null
              }}
            >
              {t('share.changeSelectionButton')}
            </Button>
            <Button
              variant="ghost"
              fullWidth
              disabled={publishMutation.isPending}
              onClick={handleKeepPrivate}
            >
              {t('share.keepPrivateButton')}
            </Button>
          </div>
        </section>
      )}
    </div>
  )
}

export default ShareReportScreen
