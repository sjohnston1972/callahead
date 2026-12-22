import type { ComponentPropsWithRef, ReactNode } from 'react'
import { Link } from 'react-router'

export type ButtonVariant = 'primary' | 'secondary' | 'destructive' | 'ghost'

const variantClasses: Record<ButtonVariant, string> = {
  primary:
    'min-h-14 bg-action text-action-text hover:bg-action-hover border border-transparent shadow-xs',
  secondary:
    'min-h-12 bg-surface text-ink border border-border-control hover:bg-surface-subtle',
  destructive:
    'min-h-14 bg-destructive text-destructive-text hover:bg-destructive-hover border border-transparent shadow-xs',
  ghost:
    'min-h-12 bg-transparent text-ink hover:bg-surface-subtle border border-transparent',
}

const baseClasses =
  'inline-flex items-center justify-center gap-2 rounded-[14px] px-5 py-2.5 text-base font-bold transition-colors cursor-pointer disabled:opacity-55 disabled:cursor-not-allowed aria-disabled:opacity-55 aria-disabled:cursor-not-allowed text-center'

export interface ButtonProps extends ComponentPropsWithRef<'button'> {
  variant?: ButtonVariant
  fullWidth?: boolean
  children: ReactNode
}

export function Button({
  variant = 'primary',
  fullWidth = false,
  type = 'button',
  className = '',
  children,
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      className={`${baseClasses} ${variantClasses[variant]} ${fullWidth ? 'w-full' : ''} ${className}`.trim()}
      {...rest}
    >
      {children}
    </button>
  )
}

export interface LinkButtonProps extends ComponentPropsWithRef<typeof Link> {
  variant?: ButtonVariant
  fullWidth?: boolean
  children: ReactNode
}

export function LinkButton({
  variant = 'primary',
  fullWidth = false,
  className = '',
  children,
  ...rest
}: LinkButtonProps) {
  return (
    <Link
      className={`${baseClasses} no-underline ${variantClasses[variant]} ${fullWidth ? 'w-full' : ''} ${className}`.trim()}
      {...rest}
    >
      {children}
    </Link>
  )
}
