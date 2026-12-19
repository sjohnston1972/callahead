import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation, useNavigate } from 'react-router'
import { Button, Dialog } from '../../ui'

export interface BookingLeaveGuardProps {
  /** True while a booking is wanted and not finished on an active live call. */
  active: boolean
}

/**
 * Warns the diner before leaving the live call page while a table booking is still
 * pending, because CallAhead can only ask them to confirm while the page stays open.
 * Handles both browser tab close/reload (beforeunload) and in-app navigation links.
 */
export function BookingLeaveGuard({ active }: BookingLeaveGuardProps) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const location = useLocation()
  const [pendingPath, setPendingPath] = useState<string | null>(null)

  useEffect(() => {
    if (!active) {
      setPendingPath(null)
      return
    }

    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }

    const handleDocumentClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0) return
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
      const target = event.target
      if (!(target instanceof Element)) return
      const anchor = target.closest('a[href]')
      if (!(anchor instanceof HTMLAnchorElement)) return
      if (anchor.target && anchor.target !== '_self') return
      const href = anchor.getAttribute('href')
      if (!href || href.startsWith('#') || href.startsWith('tel:') || href.startsWith('mailto:')) {
        return
      }
      let nextUrl: URL
      try {
        nextUrl = new URL(href, window.location.origin)
      } catch {
        return
      }
      if (nextUrl.origin !== window.location.origin) return
      const nextFullPath = `${nextUrl.pathname}${nextUrl.search}${nextUrl.hash}`
      const currentFullPath = `${location.pathname}${location.search}${location.hash}`
      if (nextFullPath === currentFullPath) return

      event.preventDefault()
      event.stopPropagation()
      setPendingPath(nextFullPath)
    }

    window.addEventListener('beforeunload', handleBeforeUnload)
    document.addEventListener('click', handleDocumentClick, true)
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload)
      document.removeEventListener('click', handleDocumentClick, true)
    }
  }, [active, location.hash, location.pathname, location.search])

  return (
    <Dialog
      open={pendingPath !== null}
      title={t('booking.liveStatus.leaveDialogTitle')}
      onClose={() => setPendingPath(null)}
      footer={
        <div className="flex flex-col gap-2.5 sm:flex-row sm:justify-end">
          <Button variant="primary" onClick={() => setPendingPath(null)}>
            {t('booking.liveStatus.leaveStayButton')}
          </Button>
          <Button
            variant="secondary"
            onClick={() => {
              const target = pendingPath
              setPendingPath(null)
              if (target) {
                void navigate(target)
              }
            }}
          >
            {t('booking.liveStatus.leaveAnywayButton')}
          </Button>
        </div>
      }
    >
      <p className="m-0 text-base text-ink">{t('booking.liveStatus.leaveDialogBody')}</p>
    </Dialog>
  )
}
