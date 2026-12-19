import type { ReactNode } from 'react'

export interface EmptyStateProps {
  title: string
  description: string
  action?: ReactNode
}

export function EmptyState({ title, description, action }: EmptyStateProps) {
  return (
    <div className="ca-card rounded-2xl border border-border-subtle bg-surface p-6 text-center">
      <h2 className="m-0 text-xl font-bold text-ink">{title}</h2>
      <p className="mx-auto mt-2 max-w-md text-base text-ink-secondary">{description}</p>
      {action ? <div className="mt-4 flex justify-center">{action}</div> : null}
    </div>
  )
}
