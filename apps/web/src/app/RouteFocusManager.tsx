import { useEffect, useRef } from 'react'
import { useLocation } from 'react-router'

/**
 * Moves keyboard focus to the new page's <h1> on client-side route transitions.
 * Scrolls new task routes to the top so the focused heading is always visible,
 * preserves Explore's scroll restoration, and coordinates with route loading
 * completion via `data-route-loading="true"` rather than a fixed timeout.
 */
export function RouteFocusManager() {
  const { pathname } = useLocation()
  const initialPathnameRef = useRef(pathname)
  const hasNavigatedRef = useRef(false)

  useEffect(() => {
    if (!hasNavigatedRef.current && pathname === initialPathnameRef.current) {
      return
    }
    hasNavigatedRef.current = true

    const isExploreRoute = pathname === '/'
    if (!isExploreRoute) {
      window.scrollTo(0, 0)
    }

    const main = document.getElementById('main-content')
    if (!main) return

    let focusedHeading: HTMLHeadingElement | null = null
    let userMovedFocus = false
    let observer: MutationObserver | null = null

    const stopObserving = (): void => {
      observer?.disconnect()
      observer = null
      document.removeEventListener('pointerdown', handleUserInteraction, true)
      document.removeEventListener('focusin', handleFocusIn, true)
    }

    const handleUserInteraction = (): void => {
      userMovedFocus = true
      stopObserving()
    }

    const handleFocusIn = (event: FocusEvent): void => {
      const target = event.target
      if (
        focusedHeading !== null &&
        target instanceof HTMLElement &&
        target !== focusedHeading &&
        target !== document.body &&
        target !== document.documentElement
      ) {
        userMovedFocus = true
        stopObserving()
      }
    }

    const focusHeading = (): void => {
      // An open dialog keeps the focus, for example the introduction on the first visit.
      if (userMovedFocus || document.querySelector('[role="dialog"]')) return
      const heading = main.querySelector<HTMLHeadingElement>('h1')
      if (!heading) return

      const isLoadingHeading = heading.getAttribute('data-route-loading') === 'true'
      if (heading === focusedHeading && document.activeElement === heading) {
        if (!isLoadingHeading) {
          stopObserving()
        }
        return
      }

      if (!heading.hasAttribute('tabindex')) {
        heading.setAttribute('tabindex', '-1')
      }

      if (!isExploreRoute) {
        window.scrollTo(0, 0)
      }
      heading.focus({ preventScroll: true })
      focusedHeading = heading

      if (!isLoadingHeading) {
        stopObserving()
      }
    }

    document.addEventListener('pointerdown', handleUserInteraction, true)
    document.addEventListener('focusin', handleFocusIn, true)

    observer = new MutationObserver(() => {
      focusHeading()
    })

    observer.observe(main, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-route-loading'],
    })

    focusHeading()

    return () => {
      stopObserving()
    }
  }, [pathname])

  return null
}
