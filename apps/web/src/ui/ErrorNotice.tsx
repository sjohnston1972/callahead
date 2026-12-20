import type { TFunction } from 'i18next'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ApiError } from '../api/client'
import { Button } from './Button'
import { AlertIcon } from './Icons'

/**
 * Turns a page-load error into a clear body sentence that never repeats the heading,
 * and explains when the device is offline or could not connect (#23).
 */
export function getLoadErrorMessage(
  error: unknown,
  t: TFunction,
  fallbackMessage?: string,
): string {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return t('errors.offlineBody')
  }
  if (error instanceof ApiError) {
    if (error.status === 401 || error.code === 'sign_in_required') {
      return t('errors.signInRequired')
    }
    if (error.status === 403 || error.code === 'not_allowed') {
      return t('errors.forbidden')
    }
    const trimmed = error.message.trim()
    if (trimmed && !/^Request failed with status \d+$/.test(trimmed)) {
      return trimmed
    }
    return fallbackMessage ?? t('errors.loadFailedGeneric')
  }
  if (error instanceof TypeError) {
    return t('errors.connectionFailedBody')
  }
  return fallbackMessage ?? t('errors.loadFailedGeneric')
}

export interface ErrorNoticeProps {
  title: string
  message: string
  onRetry?: () => void
  retryLabel?: string
  action?: ReactNode
}

export function ErrorNotice({ title, message, onRetry, retryLabel, action }: ErrorNoticeProps) {
  const { t } = useTranslation()

  return (
    <div
      role="alert"
      className="ca-card rounded-2xl border-2 border-destructive bg-surface p-5 text-ink"
    >
      <div className="flex items-start gap-3">
        <span className="mt-0.5 shrink-0 text-destructive">
          <AlertIcon size={22} />
        </span>
        <div className="min-w-0 flex-1 space-y-2">
          <h2 className="m-0 text-lg font-bold text-ink">{title}</h2>
          <p className="m-0 text-base text-ink-secondary">{message}</p>
          {onRetry || action ? (
            <div className="flex flex-wrap items-center gap-3 pt-2">
              {action}
              {onRetry ? (
                <Button variant="secondary" onClick={onRetry}>
                  {retryLabel ?? t('common.retry')}
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  )
}
