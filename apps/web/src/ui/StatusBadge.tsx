import type { WebsiteStatus } from '@callahead/contract'
import { useTranslation } from 'react-i18next'
import { AlertIcon, CheckIcon, DocumentIcon, InfoIcon } from './Icons'

export type BadgeTone = 'positive' | 'unknown' | 'warning' | 'neutral' | 'checking' | 'selected'

const toneClasses: Record<BadgeTone, string> = {
  positive: 'bg-[#E2F2EE] text-ink border-action/40',
  unknown: 'bg-unknown text-unknown-text border-unknown-text/30',
  warning: 'bg-unknown text-unknown-text border-unknown-text/40',
  neutral: 'bg-surface-subtle text-ink border-border-control/40',
  checking: 'bg-selected text-selected-text border-selected-text/30',
  selected: 'bg-selected text-selected-text border-selected-text/30',
}

export interface StatusBadgeProps {
  label: string
  tone?: BadgeTone
  icon?: 'check' | 'document' | 'alert' | 'info' | 'none'
  className?: string
}

export function StatusBadge({
  label,
  tone = 'neutral',
  icon = 'info',
  className = '',
}: StatusBadgeProps) {
  return (
    <span
      className={`ca-badge inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-sm font-semibold leading-snug ${toneClasses[tone]} ${className}`.trim()}
    >
      {icon === 'check' ? <CheckIcon size={15} /> : null}
      {icon === 'document' ? <DocumentIcon size={15} /> : null}
      {icon === 'alert' ? <AlertIcon size={15} /> : null}
      {icon === 'info' ? <InfoIcon size={15} /> : null}
      <span>{label}</span>
    </span>
  )
}

const websiteStatusConfig: Record<
  WebsiteStatus,
  { tone: BadgeTone; icon: StatusBadgeProps['icon'] }
> = {
  guide_found: { tone: 'positive', icon: 'document' },
  no_guide_found: { tone: 'neutral', icon: 'info' },
  partly_checked: { tone: 'warning', icon: 'info' },
  could_not_check: { tone: 'warning', icon: 'alert' },
  no_website: { tone: 'neutral', icon: 'info' },
  checking: { tone: 'checking', icon: 'info' },
  not_checked: { tone: 'unknown', icon: 'info' },
}

export function WebsiteStatusBadge({
  status,
  className = '',
}: {
  status: WebsiteStatus
  className?: string
}) {
  const { t } = useTranslation()
  const config = websiteStatusConfig[status]
  return (
    <StatusBadge
      label={t(`websiteStatus.${status}`)}
      tone={config.tone}
      icon={config.icon}
      className={className}
    />
  )
}
