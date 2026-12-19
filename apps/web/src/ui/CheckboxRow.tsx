import type { ReactNode } from 'react'
import { CheckIcon } from './Icons'

export interface CheckboxRowProps {
  id: string
  label: string
  description?: string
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
    <label
      htmlFor={id}
      className={`flex min-h-12 cursor-pointer items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 transition-colors ${
        checked
          ? 'ca-selected border-selected-text/40 bg-selected text-selected-text'
          : 'border-border-subtle bg-surface text-ink hover:bg-surface-subtle'
      } ${disabled ? 'cursor-not-allowed opacity-60' : ''}`}
    >
      <span className="flex min-w-0 items-center gap-3">
        {icon ? <span className="shrink-0">{icon}</span> : null}
        <span className="min-w-0">
          <span className="block text-base font-semibold leading-snug">{label}</span>
          {description ? (
            <span
              className={`block text-sm leading-snug ${checked ? 'text-selected-text' : 'text-ink-secondary'}`}
            >
              {description}
            </span>
          ) : null}
        </span>
      </span>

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
    </label>
  )
}
