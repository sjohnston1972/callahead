import { useTranslation } from 'react-i18next'
import { LinkButton } from '../ui'

export function NotFoundScreen() {
  const { t } = useTranslation()

  return (
    <div className="mx-auto max-w-[680px] px-5 py-10">
      <div className="ca-card rounded-2xl border border-border-subtle bg-surface p-6">
        <h1 tabIndex={-1} className="m-0">
          {t('errors.notFoundTitle')}
        </h1>
        <p className="mt-3 text-base text-ink-secondary">{t('errors.notFoundBody')}</p>
        <div className="mt-6">
          <LinkButton to="/" variant="primary">
            {t('placeholders.backToExplore')}
          </LinkButton>
        </div>
      </div>
    </div>
  )
}
