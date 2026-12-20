import { HttpsUrlSchema } from '@callahead/contract'
import { useTranslation } from 'react-i18next'
import { ExternalLinkIcon } from './Icons'

export interface SourceLinkProps {
  href: string
  label: string
  context?: string
  className?: string
}

/**
 * Renders an external evidence link only after verifying it is a valid HTTPS URL.
 * Rejects non-HTTPS schemes such as javascript: so untrusted links never become clickable.
 */
export function SourceLink({ href, label, context, className = '' }: SourceLinkProps) {
  const { t } = useTranslation()
  const parsed = HttpsUrlSchema.safeParse(href)

  if (!parsed.success) {
    return <span className={`text-sm text-ink-secondary ${className}`.trim()}>{label}</span>
  }

  return (
    <a
      href={parsed.data}
      target="_blank"
      rel="noopener noreferrer"
      className={`inline-flex min-h-12 items-center gap-1.5 font-semibold text-action underline underline-offset-4 hover:text-action-hover ${className}`.trim()}
    >
      <span>{label}</span>
      {context && <span className="sr-only"> {context}</span>}
      <ExternalLinkIcon size={15} className="shrink-0" />
      <span className="sr-only"> ({t('common.opensInNewTab')})</span>
    </a>
  )
}
