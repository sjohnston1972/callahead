import { useTranslation } from 'react-i18next'
import { useSavedBranches } from '../../app/SavedBranchesContext'
import { LinkButton } from '../../ui'

export type PlaceholderPageKey =
  | 'askTitle'
  | 'callsTitle'
  | 'callSummaryTitle'
  | 'liveCallTitle'
  | 'shareReportTitle'
  | 'savedTitle'
  | 'preferencesTitle'
  | 'signInTitle'
  | 'demoTitle'

export function PlaceholderScreen({ titleKey }: { titleKey: PlaceholderPageKey }) {
  const { t } = useTranslation()
  const { savedIds } = useSavedBranches()

  return (
    <div className="mx-auto max-w-[680px] px-5 py-8">
      <div className="ca-card rounded-2xl border border-border-subtle bg-surface p-6">
        <h1 tabIndex={-1} className="m-0">
          {t(`placeholders.${titleKey}`)}
        </h1>
        <p className="mt-3 text-base text-ink-secondary">{t('placeholders.notBuiltYet')}</p>
        {titleKey === 'savedTitle' && savedIds.length > 0 ? (
          <p className="mt-2 text-sm text-ink-secondary">
            {t('placeholders.savedCount', { count: savedIds.length })}
          </p>
        ) : null}
        <div className="mt-6">
          <LinkButton to="/" variant="secondary">
            {t('placeholders.backToExplore')}
          </LinkButton>
        </div>
      </div>
    </div>
  )
}

export default PlaceholderScreen
