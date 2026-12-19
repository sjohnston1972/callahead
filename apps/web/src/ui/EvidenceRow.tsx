import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

export interface EvidenceRowProps {
  topicLabel: string
  text: string
  caveats?: readonly string[]
  snippet?: string
  snippetLang?: string
  badges?: ReactNode
  source?: ReactNode
  meta?: string
}

/**
 * Displays a single piece of restaurant evidence.
 * Stacks cleanly on narrow screens (320px) and shows full finding text plus all caveats.
 */
export function EvidenceRow({
  topicLabel,
  text,
  caveats = [],
  snippet,
  snippetLang,
  badges,
  source,
  meta,
}: EvidenceRowProps) {
  const { t } = useTranslation()

  return (
    <div className="flex flex-col gap-2 py-3.5 first:pt-1 last:pb-1">
      <div className="flex flex-col gap-1.5 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
        <div className="min-w-0">
          <div className="font-bold text-ink">{topicLabel}</div>
          {meta ? <div className="text-sm text-ink-secondary">{meta}</div> : null}
        </div>
        {badges ? <div className="flex flex-wrap items-center gap-2">{badges}</div> : null}
      </div>

      <p className="m-0 text-base text-ink">{text}</p>

      {caveats.length > 0 ? (
        <ul
          aria-label={t('restaurant.caveatsLabel')}
          className="m-0 list-disc space-y-1 pl-5 text-sm text-ink-secondary"
        >
          {caveats.map((caveat, index) => (
            <li key={`${index}-${caveat}`}>{caveat}</li>
          ))}
        </ul>
      ) : null}

      {snippet ? (
        <blockquote className="m-0 rounded-lg border-l-4 border-action/40 bg-surface-subtle px-3 py-2 text-sm text-ink-secondary">
          <span className="sr-only">{t('restaurant.snippetLabel')}: </span>
          <span lang={snippetLang}>&ldquo;{snippet}&rdquo;</span>
        </blockquote>
      ) : null}

      {source ? <div className="flex flex-wrap items-center gap-3">{source}</div> : null}
    </div>
  )
}
