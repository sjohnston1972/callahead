import { type ReactNode, type RefObject, useEffect, useId, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { CloseIcon } from './Icons'

export interface DialogProps {
  open: boolean
  title: string
  onClose: () => void
  /** When false (for example while a destructive request is pending), Escape, backdrop click, and Close are disabled. */
  dismissible?: boolean
  children: ReactNode
  footer?: ReactNode
  /** For text without any control: lets the keyboard reach the text to scroll it. */
  textOnly?: boolean
  /** Optional element to receive initial focus when the dialog opens (defaults to Close button). */
  initialFocusRef?: RefObject<HTMLElement | null>
}

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/**
 * Accessible modal dialog that traps keyboard focus while open, closes on Escape,
 * and returns focus to the triggering element when closed.
 */
export function Dialog({
  open,
  title,
  onClose,
  dismissible = true,
  children,
  footer,
  textOnly = false,
  initialFocusRef,
}: DialogProps) {
  const { t } = useTranslation()
  const titleId = useId()
  const panelRef = useRef<HTMLDivElement>(null)
  const closeButtonRef = useRef<HTMLButtonElement>(null)
  const triggerRef = useRef<HTMLElement | null>(null)
  const onCloseRef = useRef(onClose)
  const dismissibleRef = useRef(dismissible)
  const initialFocusRefHolder = useRef(initialFocusRef)

  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  useEffect(() => {
    dismissibleRef.current = dismissible
  }, [dismissible])

  useEffect(() => {
    initialFocusRefHolder.current = initialFocusRef
  }, [initialFocusRef])

  // Run focus capture and restoration only when the dialog opens or closes.
  useEffect(() => {
    if (!open) return

    triggerRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null

    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'

    // Move initial focus inside the dialog panel (or to a requested control such as Cancel).
    const focusTarget = initialFocusRefHolder.current?.current ?? closeButtonRef.current
    focusTarget?.focus()

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault()
        if (dismissibleRef.current) {
          onCloseRef.current()
        }
        return
      }

      if (event.key !== 'Tab' || !panelRef.current) return
      const focusable = Array.from(
        panelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      )
      if (focusable.length === 0) return

      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (!first || !last) return

      // Focus can fall out when the focused control goes away. Bring it back inside.
      if (!panelRef.current.contains(document.activeElement)) {
        event.preventDefault()
        ;(event.shiftKey ? last : first).focus()
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      document.body.style.overflow = previousOverflow
      triggerRef.current?.focus()
    }
  }, [open])

  if (!open) return null

  return (
    <div
      className="ca-dialog-backdrop fixed inset-0 z-50 flex items-end justify-center bg-ink/50 p-0 sm:items-center sm:p-5"
      onClick={(event) => {
        if (event.target === event.currentTarget && dismissible) {
          onClose()
        }
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="ca-dialog ca-dialog-panel flex max-h-[90dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-2xl bg-canvas text-ink shadow-xl sm:rounded-2xl"
      >
        <div className="flex shrink-0 flex-wrap-reverse items-center justify-between gap-3 border-b border-border-subtle px-5 py-3.5">
          <h2 id={titleId} className="m-0 flex-[1_1_min-content] text-xl font-bold text-ink [overflow-wrap:break-word]">
            {title}
          </h2>
          <button
            ref={closeButtonRef}
            type="button"
            disabled={!dismissible}
            onClick={() => {
              if (dismissible) onClose()
            }}
            aria-label={t('common.close')}
            className="ml-auto inline-flex size-[48px] shrink-0 cursor-pointer items-center justify-center rounded-full border border-border-control bg-surface text-ink hover:bg-surface-subtle disabled:cursor-not-allowed disabled:opacity-50"
          >
            <CloseIcon size={20} />
          </button>
        </div>

        <div
          tabIndex={textOnly ? 0 : undefined}
          role={textOnly ? 'region' : undefined}
          aria-labelledby={textOnly ? titleId : undefined}
          className="ca-dialog-body flex-1 overflow-y-auto px-5 py-4"
        >
          {children}
        </div>

        {footer ? (
          <div className="shrink-0 border-t border-border-subtle bg-canvas px-5 py-3.5">{footer}</div>
        ) : null}
      </div>
    </div>
  )
}
