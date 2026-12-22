import emptyCalls from '../../assets/empty-calls.webp'
import { isTerminalState, type CallListItem } from '@callahead/contract'
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation, useNavigate } from 'react-router'
import {
  ApiError,
  buildSignInPath,
  endCall,
  getAuthEpoch,
  getSessionScope,
  listCalls,
  queryKeys,
  useSessionQuery,
  withdrawReport,
} from '../../api'
import { formatLocalDateTime, generateClientId } from '../../lib/format'
import {
  Button,
  Dialog,
  EmptyState,
  ErrorNotice,
  getLoadErrorMessage,
  LinkButton,
  StatusBadge,
} from '../../ui'

export function CallsListScreen() {
  const { t } = useTranslation()
  const location = useLocation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const sessionQuery = useSessionQuery()
  const sessionScope = getSessionScope(sessionQuery.data)
  const user = sessionQuery.data?.user ?? null
  const incomingFlashNotice = (location.state as { flashNotice?: string } | null)?.flashNotice

  const [withdrawTarget, setWithdrawTarget] = useState<CallListItem | null>(null)
  const [cancelTarget, setCancelTarget] = useState<CallListItem | null>(null)
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [statusFocusCount, setStatusFocusCount] = useState(0)
  const [actionError, setActionError] = useState<string | null>(null)
  const cancelKeyRef = useRef<{ callId: string; key: string } | null>(null)
  const statusRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (incomingFlashNotice !== 'call_deleted' || sessionQuery.isPending) return
    const timer = window.setTimeout(() => {
      // Announced by the live region only. Focus stays on the heading, or it would be read twice.
      setStatusMessage(t('calls.deletedSuccess'))
      void navigate(location.pathname, { replace: true, state: null })
    }, 0)
    return () => window.clearTimeout(timer)
  }, [incomingFlashNotice, location.pathname, navigate, sessionQuery.isPending, t])

  useEffect(() => {
    if (statusMessage && statusFocusCount > 0) {
      statusRef.current?.focus()
    }
  }, [statusMessage, statusFocusCount])

  const callsQuery = useInfiniteQuery({
    queryKey: user ? queryKeys.callsList(sessionScope) : ['guest', 'calls-disabled'],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => listCalls(pageParam, signal),
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    enabled: Boolean(user),
    staleTime: 15_000,
  })

  const withdrawMutation = useMutation({
    networkMode: 'always',
    retry: false,
    mutationFn: async (vars: { reportId: string; startedEpoch: number }) => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        throw new Error('offline')
      }
      await withdrawReport(vars.reportId)
    },
    onMutate: () => {
      setActionError(null)
      setStatusMessage(null)
    },
    onSuccess: (_data, vars) => {
      if (getAuthEpoch() !== vars.startedEpoch) return
      const branchName = withdrawTarget?.branch.name ?? ''
      setWithdrawTarget(null)
      setStatusMessage(t('calls.withdrawSuccess', { branch: branchName }))
      setStatusFocusCount((c) => c + 1)
      void queryClient.invalidateQueries({ queryKey: ['calls'] })
      void queryClient.invalidateQueries({ queryKey: ['restaurants'] })
    },
    onError: (error, vars) => {
      if (getAuthEpoch() !== vars.startedEpoch) return
      setWithdrawTarget(null)
      if (error instanceof Error && error.message === 'offline') {
        setActionError(t('calls.offlineError'))
        return
      }
      if (error instanceof ApiError && error.status === 403 && error.sessionRefreshed) {
        setActionError(t('errors.sessionRefreshedRetry'))
        return
      }
      setActionError(t('calls.withdrawError'))
    },
  })

  const cancelMutation = useMutation({
    networkMode: 'always',
    retry: false,
    mutationFn: async (vars: { callId: string; startedEpoch: number }) => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        throw new Error('offline')
      }
      if (!cancelKeyRef.current || cancelKeyRef.current.callId !== vars.callId) {
        cancelKeyRef.current = { callId: vars.callId, key: generateClientId('cancel') }
      }
      return endCall(vars.callId, cancelKeyRef.current.key)
    },
    onMutate: () => {
      setActionError(null)
      setStatusMessage(null)
    },
    onSuccess: (response, vars) => {
      if (getAuthEpoch() !== vars.startedEpoch) return
      const branchName = cancelTarget?.branch.name ?? ''
      setCancelTarget(null)
      cancelKeyRef.current = null
      if (response.state === 'cancelled') {
        setStatusMessage(t('calls.cancelSuccess', { branch: branchName }))
      } else if (response.state === 'ending') {
        setStatusMessage(t('calls.cancelPending', { branch: branchName }))
      } else if (response.state === 'complete') {
        setStatusMessage(t('calls.cancelAlreadyComplete', { branch: branchName }))
      } else {
        setStatusMessage(
          t('calls.cancelAlreadyEnded', {
            branch: branchName,
            state: t(`callState.${response.state}`),
          }),
        )
      }
      setStatusFocusCount((c) => c + 1)
      void queryClient.invalidateQueries({ queryKey: ['calls'] })
      void queryClient.invalidateQueries({ queryKey: queryKeys.session() })
    },
    onError: (error, vars) => {
      if (getAuthEpoch() !== vars.startedEpoch) return
      setCancelTarget(null)
      if (error instanceof Error && error.message === 'offline') {
        setActionError(t('calls.offlineError'))
        return
      }
      if (error instanceof ApiError && error.status === 403 && error.sessionRefreshed) {
        setActionError(t('errors.sessionRefreshedRetry'))
        return
      }
      setActionError(t('calls.cancelError'))
    },
  })

  const allCalls = useMemo(() => {
    const seen = new Set<string>()
    const merged: CallListItem[] = []
    for (const page of callsQuery.data?.pages ?? []) {
      for (const item of page.calls) {
        if (!seen.has(item.id)) {
          seen.add(item.id)
          merged.push(item)
        }
      }
    }
    return merged
  }, [callsQuery.data?.pages])

  const activeCalls = useMemo(
    () => allCalls.filter((call) => !isTerminalState(call.state)),
    [allCalls],
  )
  const pastCalls = useMemo(
    () => allCalls.filter((call) => isTerminalState(call.state)),
    [allCalls],
  )

  // Keep the polite status live region mounted while empty so screen readers announce text inserted into it.
  const statusBanner = (
    <div
      ref={statusRef}
      tabIndex={-1}
      role="status"
      aria-live="polite"
      aria-atomic="true"
      data-testid="calls-live-status"
      className={
        statusMessage
          ? 'ca-card mt-4 rounded-2xl border border-action/40 bg-surface p-3.5 text-sm font-semibold text-ink'
          : 'sr-only'
      }
    >
      {statusMessage ?? ''}
    </div>
  )

  if (sessionQuery.isPending) {
    return (
      <div className="mx-auto max-w-[680px] px-5 pt-5">
        <h1 tabIndex={-1} data-route-loading="true" className="m-0">
          {t('calls.heading')}
        </h1>
        {statusBanner}
        <p className="mt-4 text-base text-ink-secondary">{t('calls.loading')}</p>
      </div>
    )
  }

  if (sessionQuery.isError) {
    return (
      <div className="mx-auto max-w-[680px] px-5 pt-5">
        <h1 tabIndex={-1} className="m-0">
          {t('calls.heading')}
        </h1>
        {statusBanner}
        <div className="mt-5">
          <ErrorNotice
            title={t('calls.errorTitle')}
            message={getLoadErrorMessage(sessionQuery.error, t, t('errors.sessionInitFailed'))}
            onRetry={() => {
              void sessionQuery.refetch()
            }}
          />
        </div>
      </div>
    )
  }

  if (!user) {
    return (
      <div className="mx-auto max-w-[680px] px-5 pt-5 pb-10">
        <h1 tabIndex={-1} className="m-0">
          {t('calls.heading')}
        </h1>
        {statusBanner}
        <div className="mt-5">
          <EmptyState
            image={emptyCalls}
            title={t('calls.guestTitle')}
            description={t('calls.guestDescription')}
            action={
              <LinkButton to={buildSignInPath('/calls')} variant="primary">
                {t('common.signIn')}
              </LinkButton>
            }
          />
        </div>
      </div>
    )
  }

  function renderCallCard(call: CallListItem) {
    const isActive = !isTerminalState(call.state)
    const isScheduled = call.state === 'queued' && Boolean(call.scheduledFor)
    const displayTimestamp = call.endedAt ?? call.startedAt ?? call.createdAt
    const formattedDateTime = formatLocalDateTime(displayTimestamp, call.branch.timeZone)
    const kindLabel =
      call.kind === 'demo'
        ? t('callKind.demo')
        : call.kind === 'simulated'
          ? t('callKind.simulated')
          : null

    const visibilityLabel =
      call.sharing.status === 'published'
        ? t('calls.visibilityPublished')
        : call.sharing.status === 'withdrawn'
          ? t('calls.visibilityWithdrawn')
          : t('calls.visibilityPrivate')

    return (
      <article
        key={call.id}
        data-call-id={call.id}
        className="call-row relative border-b border-border-subtle py-3"
      >
        <div className="flex items-center gap-2">
          {/* The labels move below the text when both do not fit. Otherwise a long label squeezes the name on a phone. */}
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
            <div className="min-w-0 shrink grow basis-48">
              <h3 className="m-0 text-lg font-bold text-ink">{call.branch.name}</h3>
              {call.branch.address ? <p className="sr-only">{call.branch.address}</p> : null}
              <div className="space-y-1 text-sm">
                <p className="m-0 font-semibold text-ink">
                  <span>{t(`callState.${call.state}`)}</span>
                  {call.statusDetail ? (
                    <span className="font-normal text-ink-secondary"> ({call.statusDetail})</span>
                  ) : null}
                </p>
                {isScheduled && call.scheduledFor ? (
                  <p className="m-0 font-semibold text-selected-text">
                    {t('callState.scheduledFor', {
                      time: formatLocalDateTime(call.scheduledFor, call.branch.timeZone),
                    })}
                  </p>
                ) : null}
                <p className="m-0 text-ink-secondary">{formattedDateTime}</p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {kindLabel ? <StatusBadge label={kindLabel} tone="selected" icon="info" /> : null}
              <StatusBadge
                label={visibilityLabel}
                tone={call.sharing.status === 'published' ? 'positive' : 'neutral'}
                icon={call.sharing.status === 'published' ? 'check' : 'none'}
              />
            </div>
          </div>
          {!isActive && (
            <span aria-hidden="true" className="shrink-0 text-2xl">
              ›
            </span>
          )}
        </div>

        <div className="flex flex-wrap gap-2.5">
          {isActive ? (
            <>
              <LinkButton to={`/calls/${call.id}/live`} variant="primary">
                {t('activeCall.returnLink')}
              </LinkButton>
              {isScheduled ? (
                <Button
                  variant="secondary"
                  disabled={cancelMutation.isPending}
                  onClick={() => setCancelTarget(call)}
                >
                  {t('common.cancel')}
                </Button>
              ) : null}
            </>
          ) : (
            <>
              <LinkButton to={`/calls/${call.id}`} className="open-call" variant="ghost">
                <span className="sr-only">
                  {t('calls.openSummary')} {call.branch.name}
                </span>
              </LinkButton>
              {call.sharing.status === 'published' && call.sharing.reportId ? (
                <Button
                  variant="destructive"
                  disabled={withdrawMutation.isPending}
                  onClick={() => setWithdrawTarget(call)}
                >
                  {t('calls.withdrawButton')}
                </Button>
              ) : null}
            </>
          )}
        </div>
      </article>
    )
  }

  return (
    <div className="mx-auto max-w-[680px] px-5 pt-5 pb-10">
      <h1 tabIndex={-1} className="m-0">
        {t('calls.heading')}
      </h1>

      {statusBanner}

      {actionError ? (
        <div className="mt-4">
          <ErrorNotice title={t('calls.actionErrorTitle')} message={actionError} />
        </div>
      ) : null}

      {callsQuery.isPending ? (
        <p className="mt-5 text-base text-ink-secondary">{t('calls.loading')}</p>
      ) : callsQuery.isError ? (
        (() => {
          const isUnauthorized =
            callsQuery.error instanceof ApiError &&
            (callsQuery.error.status === 401 || callsQuery.error.code === 'sign_in_required')
          return (
            <div className="mt-5">
              <ErrorNotice
                title={t('calls.errorTitle')}
                message={
                  isUnauthorized
                    ? t('errors.signInRequired')
                    : getLoadErrorMessage(callsQuery.error, t, t('calls.errorBody'))
                }
                action={
                  isUnauthorized ? (
                    <LinkButton to={buildSignInPath('/calls')} variant="primary">
                      {t('common.signIn')}
                    </LinkButton>
                  ) : undefined
                }
                onRetry={() => {
                  void callsQuery.refetch()
                }}
              />
            </div>
          )
        })()
      ) : allCalls.length === 0 ? (
        <div className="mt-5">
          <EmptyState
            image={emptyCalls}
            title={t('calls.emptyTitle')}
            description={
              user.isDemo ? t('calls.emptyDemoDescription') : t('calls.emptyDescription')
            }
            action={
              user.isDemo ? (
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
        </div>
      ) : (
        <div className="mt-5 space-y-6">
          {activeCalls.length > 0 ? (
            <section aria-labelledby="active-calls-heading" className="space-y-3">
              <div className="ca-band rounded-xl bg-section-band px-4 py-2.5">
                <h2 id="active-calls-heading" className="m-0">
                  {t('calls.activeHeading')}
                </h2>
              </div>
              <div>{activeCalls.map(renderCallCard)}</div>
            </section>
          ) : null}

          {pastCalls.length > 0 ? (
            <section aria-labelledby="past-calls-heading" className="space-y-3">
              <div className="ca-band rounded-xl bg-section-band px-4 py-2.5">
                <h2 id="past-calls-heading" className="m-0">
                  {t('calls.pastHeading')}
                </h2>
              </div>
              <div>{pastCalls.map(renderCallCard)}</div>
            </section>
          ) : null}

          {callsQuery.hasNextPage ? (
            <div className="flex justify-center pt-2">
              <Button
                variant="secondary"
                disabled={callsQuery.isFetchingNextPage}
                onClick={() => void callsQuery.fetchNextPage()}
              >
                {callsQuery.isFetchingNextPage ? t('calls.loadingMore') : t('calls.loadMore')}
              </Button>
            </div>
          ) : null}
        </div>
      )}

      {/* Withdraw confirmation dialog */}
      <Dialog
        open={withdrawTarget !== null}
        title={t('calls.withdrawDialogTitle')}
        dismissible={!withdrawMutation.isPending}
        onClose={() => {
          if (!withdrawMutation.isPending) {
            setWithdrawTarget(null)
          }
        }}
        footer={
          <div className="flex flex-col gap-2.5 sm:flex-row sm:justify-end">
            <Button
              variant="secondary"
              disabled={withdrawMutation.isPending}
              onClick={() => setWithdrawTarget(null)}
            >
              {t('common.cancel')}
            </Button>
            <Button
              variant="destructive"
              disabled={withdrawMutation.isPending}
              onClick={() => {
                const reportId = withdrawTarget?.sharing.reportId
                if (reportId) {
                  withdrawMutation.mutate({ reportId, startedEpoch: getAuthEpoch() })
                }
              }}
            >
              {withdrawMutation.isPending
                ? t('calls.withdrawingButton')
                : t('calls.withdrawConfirmButton')}
            </Button>
          </div>
        }
      >
        <p className="m-0 text-base text-ink">
          {t('calls.withdrawDialogBody', { branch: withdrawTarget?.branch.name ?? '' })}
        </p>
      </Dialog>

      {/* Cancel scheduled call confirmation dialog */}
      <Dialog
        open={cancelTarget !== null}
        title={t('calls.cancelDialogTitle')}
        dismissible={!cancelMutation.isPending}
        onClose={() => {
          if (!cancelMutation.isPending) {
            setCancelTarget(null)
          }
        }}
        footer={
          <div className="flex flex-col gap-2.5 sm:flex-row sm:justify-end">
            <Button
              variant="secondary"
              disabled={cancelMutation.isPending}
              onClick={() => setCancelTarget(null)}
            >
              {t('calls.cancelDialogKeep')}
            </Button>
            <Button
              variant="destructive"
              disabled={cancelMutation.isPending}
              onClick={() => {
                if (cancelTarget) {
                  cancelMutation.mutate({ callId: cancelTarget.id, startedEpoch: getAuthEpoch() })
                }
              }}
            >
              {cancelMutation.isPending
                ? t('calls.cancellingButton')
                : t('calls.cancelConfirmButton')}
            </Button>
          </div>
        }
      >
        <p className="m-0 text-base text-ink">
          {t('calls.cancelDialogBody', { branch: cancelTarget?.branch.name ?? '' })}
        </p>
      </Dialog>
    </div>
  )
}

export default CallsListScreen
