import type { Topic } from '@callahead/contract'
import { TopicIcon } from './Patterns'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

export interface EvidenceRowProps {
  topic?: Topic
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
  topic,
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

  if (source && !badges && !meta && !caveats.length)
    return (
      <div className="claim flex items-start gap-2">
        {topic && <TopicIcon topic={topic} size={28} />}
        <div className="min-w-0 flex-1">
          <span className="sr-only">{topicLabel}: </span>
          {snippet ? (
            <details>
              <summary>
                <span className="block leading-tight">{text}</span>
                <span className="original text-sm text-ink-secondary">
                  {t('evidence.original')}
                </span>
              </summary>
              <blockquote className="italic text-sm text-ink-secondary">
                <span className="sr-only">{t('restaurant.snippetLabel')}: </span>
                <span lang={snippetLang}>&ldquo;{snippet}&rdquo;</span>
              </blockquote>
            </details>
          ) : (
            <p className="leading-tight">{text}</p>
          )}
        </div>
        <div className="text-sm">{source}</div>
      </div>
    )
  return (
    <div className="flex flex-col gap-1 py-2 first:pt-1 last:pb-1">
      <div className="flex flex-wrap items-center justify-between gap-x-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2 font-bold text-ink">
            {topic && <TopicIcon topic={topic} />}
            {topicLabel}
          </div>
          {meta ? <div className="text-sm text-ink-secondary">{meta}</div> : null}
        </div>
        {source && <div className="text-sm">{source}</div>}
        {badges ? <div className="flex flex-wrap items-center gap-2">{badges}</div> : null}
      </div>

      <p className="m-0 text-base text-ink">{text}</p>

      {/* The original words stay available when the row also has warnings or badges. */}
      {snippet ? (
        <details>
          <summary className="original text-sm text-ink-secondary">{t('evidence.original')}</summary>
          <blockquote className="m-0 text-sm text-ink-secondary italic">
            <span className="sr-only">{t('restaurant.snippetLabel')}: </span>
            <span lang={snippetLang}>&ldquo;{snippet}&rdquo;</span>
          </blockquote>
        </details>
      ) : null}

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
    </div>
  )
}
