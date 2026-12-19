import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Link, useLocation } from 'react-router'
import { getSession, queryKeys } from '../api'

export function ActiveCallBanner() {
  const { t } = useTranslation()
  const { pathname } = useLocation()
  const { data: session } = useQuery({
    queryKey: queryKeys.session(),
    queryFn: ({ signal }) => getSession(signal),
    staleTime: 60_000,
  })

  const activeCallId = session?.activeCallId
  if (!activeCallId) return null

  const livePath = `/calls/${activeCallId}/live`
  if (pathname === livePath) return null

  return (
    <div
      role="region"
      aria-label={t('activeCall.banner')}
      className="border-b border-selected-text/30 bg-selected px-5 py-2.5 text-selected-text"
    >
      <div className="mx-auto flex max-w-[1200px] flex-wrap items-center justify-between gap-2">
        <span className="font-semibold">{t('activeCall.banner')}</span>
        <Link
          to={livePath}
          className="inline-flex min-h-12 items-center font-bold text-selected-text underline underline-offset-4"
        >
          {t('activeCall.returnLink')}
        </Link>
      </div>
    </div>
  )
}
