import { useTranslation } from 'react-i18next'
import { Button } from './Button'
import { AlertIcon } from './Icons'

export interface ErrorNoticeProps {
  title: string
  message: string
  onRetry?: () => void
  retryLabel?: string
}

export function ErrorNotice({ title, message, onRetry, retryLabel }: ErrorNoticeProps) {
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
          {onRetry ? (
            <div className="pt-2">
              <Button variant="secondary" onClick={onRetry}>
                {retryLabel ?? t('common.retry')}
              </Button>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  )
}
