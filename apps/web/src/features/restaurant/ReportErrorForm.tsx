import {
  TOPICS,
  type CorrectionRequest,
  type Topic,
  type WebsiteClaim,
} from '@callahead/contract'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  ApiError,
  getCsrfToken,
  getRestaurant,
  queryKeys,
  refreshSession,
  submitCorrection,
} from '../../api'
import { formatWait, topicsByGroup } from '../../lib/format'
import { Button, getLoadErrorMessage } from '../../ui'

const REPORT_MAX_LENGTH = 500

interface ReportErrorFormProps {
  branchId: string
  claims: readonly WebsiteClaim[]
  onSubmitted: () => void
  onCancel: () => void
}

function previewClaimText(text: string): string {
  const trimmed = text.trim()
  if (trimmed.length <= 50) return trimmed
  return `${trimmed.slice(0, 47).trimEnd()}...`
}

export function ReportErrorForm({
  branchId,
  claims,
  onSubmitted,
  onCancel,
}: ReportErrorFormProps) {
  const { t, i18n } = useTranslation()
  const queryClient = useQueryClient()
  const [targetValue, setTargetValue] = useState('branch')
  const [topic, setTopic] = useState<Topic | ''>('')
  const [text, setText] = useState('')
  const [formError, setFormError] = useState<string | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const claimsRef = useRef(claims)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    claimsRef.current = claims
  }, [claims])

  const selectedClaimId = targetValue.startsWith('website_claim:')
    ? targetValue.slice('website_claim:'.length)
    : null
  const isSelectedClaimValid =
    selectedClaimId === null || claims.some((claim) => claim.id === selectedClaimId)
  const effectiveTargetValue = isSelectedClaimValid ? targetValue : 'branch'

  // If the branch's website findings update while the form is open and remove the chosen finding,
  // reset the choice to "The restaurant in general".
  useEffect(() => {
    if (!isSelectedClaimValid) {
      setTargetValue('branch')
    }
  }, [isSelectedClaimValid])

  const submitMutation = useMutation({
    networkMode: 'always',
    retry: false,
    mutationFn: async (payload: CorrectionRequest) => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        throw new Error('offline')
      }
      if (!getCsrfToken()) {
        await refreshSession()
      }
      return submitCorrection(branchId, payload)
    },
    onMutate: () => {
      setFormError(null)
    },
    onSuccess: () => {
      onSubmitted()
    },
    onError: async (error, payload) => {
      if (error instanceof Error && error.message === 'offline') {
        setFormError(t('errors.offlineBody'))
        return
      }
      if (error instanceof ApiError) {
        if (error.status === 400 || error.code === 'invalid_request') {
          if (payload.targetType === 'website_claim') {
            const targetId = payload.targetId
            const stillInCurrentClaims = Boolean(
              targetId && claimsRef.current.some((claim) => claim.id === targetId),
            )
            if (!stillInCurrentClaims) {
              setTargetValue('branch')
              setFormError(t('restaurant.reportErrorTargetRemoved'))
              return
            }
            // Refresh the branch so a 400 caused by a replaced website finding does not blame contact details or links.
            try {
              const fresh = await queryClient.fetchQuery({
                queryKey: queryKeys.restaurantDetail(i18n.language, branchId),
                queryFn: ({ signal }) => getRestaurant(branchId, signal),
                staleTime: 0,
              })
              if (!mountedRef.current) return
              const stillValid = Boolean(
                targetId && fresh.website.claims.some((claim) => claim.id === targetId),
              )
              if (!stillValid) {
                setTargetValue('branch')
                setFormError(t('restaurant.reportErrorTargetRemoved'))
                return
              }
            } catch {
              if (!mountedRef.current) return
              setFormError(t('restaurant.reportErrorFailed'))
              return
            }
          }
          setFormError(t('restaurant.reportErrorContactBlocked'))
          return
        }
        if (error.status === 429 || error.code === 'rate_limited') {
          setFormError(
            error.retryAfterSeconds
              ? t('restaurant.reportErrorRateLimited', {
                  wait: formatWait(error.retryAfterSeconds),
                })
              : t('restaurant.reportErrorRateLimitedGeneric'),
          )
          return
        }
        if (error.status === 403 || error.code === 'not_allowed') {
          setFormError(
            error.sessionRefreshed ? t('errors.sessionRefreshedRetry') : t('errors.forbidden'),
          )
          return
        }
      }
      setFormError(getLoadErrorMessage(error, t, t('restaurant.reportErrorFailed')))
    },
  })

  function handleSubmit(event: React.FormEvent) {
    event.preventDefault()
    if (submitMutation.isPending) return

    const trimmed = text.trim()
    if (!trimmed) {
      setFormError(t('restaurant.reportErrorTextRequired'))
      textareaRef.current?.focus()
      return
    }

    let payload: CorrectionRequest
    if (effectiveTargetValue === 'google_listing') {
      payload = {
        targetType: 'google_listing',
        ...(topic ? { topic } : {}),
        text: trimmed,
      }
    } else if (effectiveTargetValue.startsWith('website_claim:')) {
      payload = {
        targetType: 'website_claim',
        targetId: effectiveTargetValue.slice('website_claim:'.length),
        ...(topic ? { topic } : {}),
        text: trimmed,
      }
    } else {
      payload = {
        targetType: 'branch',
        ...(topic ? { topic } : {}),
        text: trimmed,
      }
    }

    submitMutation.mutate(payload)
  }

  const groupedTopics = topicsByGroup()
  const describedBy = [
    'report-error-guidance',
    'report-error-count',
    ...(formError ? ['report-error-feedback'] : []),
  ].join(' ')

  return (
    <form
      id="report-error-panel"
      aria-label={t('restaurant.reportError')}
      onSubmit={handleSubmit}
      noValidate
      className="mt-3 space-y-4 rounded-2xl border border-border-control/40 bg-canvas p-4"
    >
      <div>
        <label htmlFor="report-error-target" className="mb-1 block text-sm font-bold text-ink">
          {t('restaurant.reportErrorAboutLabel')}
        </label>
        <select
          id="report-error-target"
          value={effectiveTargetValue}
          onChange={(event) => setTargetValue(event.target.value)}
          disabled={submitMutation.isPending}
          className="min-h-12 w-full rounded-xl border border-border-control bg-surface px-3 py-2 text-base font-medium text-ink"
        >
          <option value="branch">{t('restaurant.reportErrorTargetBranch')}</option>
          <option value="google_listing">{t('restaurant.reportErrorTargetGoogle')}</option>
          {claims.map((claim) => (
            <option key={claim.id} value={`website_claim:${claim.id}`}>
              {t('restaurant.reportErrorTargetClaim', {
                topic: TOPICS[claim.topic].label,
                preview: previewClaimText(claim.text),
              })}
            </option>
          ))}
        </select>
      </div>

      <div>
        <label htmlFor="report-error-topic" className="mb-1 block text-sm font-bold text-ink">
          {t('restaurant.reportErrorTopicLabel')}
        </label>
        <select
          id="report-error-topic"
          value={topic}
          onChange={(event) => setTopic(event.target.value as Topic | '')}
          disabled={submitMutation.isPending}
          className="min-h-12 w-full rounded-xl border border-border-control bg-surface px-3 py-2 text-base font-medium text-ink"
        >
          <option value="">{t('restaurant.reportErrorTopicNone')}</option>
          {groupedTopics.map(({ group, topics }) => (
            <optgroup key={group} label={t(`topicGroups.${group}`)}>
              {topics.map((item) => (
                <option key={item} value={item}>
                  {TOPICS[item].label}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </div>

      <div className="space-y-1.5">
        <label htmlFor="report-error-text" className="block text-sm font-bold text-ink">
          {t('restaurant.reportErrorTextLabel')}
        </label>
        <p id="report-error-guidance" className="m-0 text-sm text-ink-secondary">
          {t('restaurant.reportErrorGuidance')}
        </p>
        <textarea
          ref={textareaRef}
          id="report-error-text"
          rows={4}
          maxLength={REPORT_MAX_LENGTH}
          value={text}
          onChange={(event) => {
            setText(event.target.value)
            if (formError) setFormError(null)
          }}
          disabled={submitMutation.isPending}
          placeholder={t('restaurant.reportErrorTextPlaceholder')}
          aria-describedby={describedBy}
          aria-invalid={Boolean(formError) || undefined}
          className="w-full rounded-xl border border-border-control bg-surface px-3 py-2.5 text-base text-ink"
        />
        <p id="report-error-count" className="m-0 text-xs font-medium text-ink-secondary">
          {t('restaurant.reportErrorTextCount', {
            count: text.length,
            max: REPORT_MAX_LENGTH,
          })}
        </p>
      </div>

      {formError ? (
        <div
          id="report-error-feedback"
          role="alert"
          className="rounded-xl border border-destructive/50 bg-surface px-3.5 py-2.5 text-sm font-semibold text-destructive"
        >
          {formError}
        </div>
      ) : null}

      <div className="flex flex-col gap-2.5 sm:flex-row">
        <Button type="submit" variant="primary" disabled={submitMutation.isPending}>
          {submitMutation.isPending
            ? t('restaurant.reportErrorSubmitting')
            : t('restaurant.reportErrorSubmit')}
        </Button>
        <Button
          type="button"
          variant="secondary"
          disabled={submitMutation.isPending}
          onClick={onCancel}
        >
          {t('common.cancel')}
        </Button>
      </div>
    </form>
  )
}
