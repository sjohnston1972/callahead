import { TopicRow } from './Patterns'
import type { ReactNode } from 'react'
import { CheckIcon } from './Icons'

export interface CheckboxRowProps {
  id: string
  label: string
  description?: ReactNode
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
  icon?: ReactNode
}

export function CheckboxRow({
  id,
  label,
  description,
  checked,
  onChange,
  disabled = false,
  icon,
}: CheckboxRowProps) {
  return (
    <TopicRow
      htmlFor={id}
      as="label"
      disabled={disabled}
      icon={icon}
      slot={
        <span className="relative flex h-6 w-6 shrink-0 items-center justify-center">
          <input
            id={id}
            type="checkbox"
            checked={checked}
            disabled={disabled}
            onChange={(e) => onChange(e.target.checked)}
            className="peer absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
          />
          <span
            aria-hidden="true"
            className={`ca-checkbox-box pointer-events-none flex h-6 w-6 items-center justify-center rounded-md border-2 peer-focus-visible:outline-3 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-action ${
              checked
                ? 'ca-checkbox-box-checked border-action bg-action text-action-text'
                : 'border-border-control bg-surface'
            }`}
          >
            {checked ? <CheckIcon size={16} strokeWidth={3} /> : null}
          </span>
        </span>
      }
    >
      <strong>{label}</strong>
      {description && <span className="block text-sm text-ink-secondary">{description}</span>}
    </TopicRow>
  )
}
