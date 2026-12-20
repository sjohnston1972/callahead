import type { ReactNode } from 'react'

export interface EmptyStateProps {
  title: string
  description: string
  action?: ReactNode
  /** Decorative drawing above the title. */
  image?: string
}

export function EmptyState({ title, description, action, image }: EmptyStateProps) {
  return (
    <div className="ca-card rounded-2xl border border-border-subtle bg-surface p-6 text-center">
      {image ? (
        <img src={image} alt="" width={112} height={112} className="mx-auto mb-3 rounded-full" />
      ) : null}
      <h2 className="m-0 text-xl font-bold text-ink">{title}</h2>
      <p className="mx-auto mt-2 max-w-md text-base text-ink-secondary">{description}</p>
      {action ? <div className="mt-4 flex justify-center">{action}</div> : null}
    </div>
  )
}
