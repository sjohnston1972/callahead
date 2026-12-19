import { useEffect, useRef } from 'react'
import { useLocation } from 'react-router'

/**
 * Moves keyboard focus to the new page's <h1> on client-side route transitions.
 * Keeps observing briefly so lazy-loaded routes and loading-to-loaded transitions
 * cannot drop focus back to document.body if the heading element is replaced.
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

    const main = document.getElementById('main-content')
    if (!main) return

    let focusedHeading: HTMLHeadingElement | null = null

    const focusHeading = (): void => {
      const heading = main.querySelector<HTMLHeadingElement>('h1')
      if (!heading) return
      if (heading === focusedHeading && document.activeElement === heading) return

      // Only reclaim focus if no user-focused element inside the page currently has it.
      const active = document.activeElement
      const userMovedFocus =
        focusedHeading !== null &&
        active instanceof HTMLElement &&
        active !== document.body &&
        active !== document.documentElement &&
        active !== focusedHeading

      if (userMovedFocus) return

      if (!heading.hasAttribute('tabindex')) {
        heading.setAttribute('tabindex', '-1')
      }
      heading.focus({ preventScroll: true })
      focusedHeading = heading
    }

    focusHeading()

    const observer = new MutationObserver(() => {
      focusHeading()
    })

    observer.observe(main, { childList: true, subtree: true })

    // Stop observing once initial async loading for the route has settled.
    const stopTimer = window.setTimeout(() => {
      observer.disconnect()
    }, 3000)

    return () => {
      window.clearTimeout(stopTimer)
      observer.disconnect()
    }
  }, [pathname])

  return null
}
