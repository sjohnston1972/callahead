import { useContext, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { UNSAFE_DataRouterContext, useBlocker, useLocation, useNavigate } from 'react-router'
import { Button, Dialog } from '../../ui'

export interface BookingLeaveGuardProps {
  /** True while a booking is wanted and not finished on an active live call. */
  active: boolean
}

function useBeforeUnloadGuard(active: boolean) {
  useEffect(() => {
    if (!active) return
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload)
    }
  }, [active])
}

/**
 * Data-router implementation using React Router's useBlocker so browser Back,
 * the header back arrow, and in-app links all show the same confirmation dialog,
 * and confirming leaves with a single press (#43).
 */
function DataRouterBookingLeaveGuard({ active }: BookingLeaveGuardProps) {
  const { t } = useTranslation()
  useBeforeUnloadGuard(active)

  const blocker = useBlocker(({ currentLocation, nextLocation }) => {
    if (!active) return false
    return (
      currentLocation.pathname !== nextLocation.pathname ||
      currentLocation.search !== nextLocation.search ||
      currentLocation.hash !== nextLocation.hash
    )
  })

  // If the call ends or the booking settles while the dialog is open, dismiss the block.
  useEffect(() => {
    if (!active && blocker.state === 'blocked') {
      blocker.reset()
    }
  }, [active, blocker])

  return (
    <Dialog
      open={blocker.state === 'blocked'}
      title={t('booking.liveStatus.leaveDialogTitle')}
      onClose={() => {
        if (blocker.state === 'blocked') {
          blocker.reset()
        }
      }}
      footer={
        <div className="flex flex-col gap-2.5 sm:flex-row sm:justify-end">
          <Button
            variant="primary"
            onClick={() => {
              if (blocker.state === 'blocked') {
                blocker.reset()
              }
            }}
          >
            {t('booking.liveStatus.leaveStayButton')}
          </Button>
          <Button
            variant="secondary"
            onClick={() => {
              if (blocker.state === 'blocked') {
                blocker.proceed()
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

/**
 * Fallback guard for isolated unit tests that render LiveCallScreen inside a
 * non-data MemoryRouter without a DataRouterContext.
 */
function FallbackBookingLeaveGuard({ active }: BookingLeaveGuardProps) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const location = useLocation()
  const [pendingPath, setPendingPath] = useState<string | null>(null)

  useBeforeUnloadGuard(active)

  useEffect(() => {
    if (!active) {
      setPendingPath(null)
      return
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

    document.addEventListener('click', handleDocumentClick, true)
    return () => {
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

/**
 * Warns the diner before leaving the live call page while a table booking is still
 * pending, because CallAhead can only ask them to confirm while the page stays open.
 * Handles browser Back, in-app navigation links, and browser tab close/reload.
 */
export function BookingLeaveGuard({ active }: BookingLeaveGuardProps) {
  const dataRouterContext = useContext(UNSAFE_DataRouterContext)
  if (dataRouterContext) {
    return <DataRouterBookingLeaveGuard active={active} />
  }
  return <FallbackBookingLeaveGuard active={active} />
}
