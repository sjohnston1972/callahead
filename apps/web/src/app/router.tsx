import { lazy, type ComponentType, type LazyExoticComponent } from 'react'
import type { RouteObject } from 'react-router'
import { ExploreScreen } from '../features/explore/ExploreScreen'
import { AppShell } from './AppShell'
import { clearChunkReload } from './chunkReload'
import { NotFoundScreen } from './NotFoundScreen'

const failedLazyResetters = new Set<() => void>()

/** Resets any lazy route wrappers whose dynamic import failed (e.g. while offline) so "Try again" retries cleanly. */
export function resetFailedLazyRoutes(): void {
  for (const reset of failedLazyResetters) {
    reset()
  }
  failedLazyResetters.clear()
}

/**
 * Wraps React.lazy so a failed dynamic import propagates straight to ErrorBoundary
 * (never looping in Suspense) and can be retried cleanly when ErrorBoundary calls
 * resetFailedLazyRoutes() on "Try again" (#42).
 */
function lazyRoute(loader: () => Promise<{ default: ComponentType }>) {
  const make = (): LazyExoticComponent<ComponentType> =>
    lazy(() =>
      loader().then(
        (page) => {
          clearChunkReload()
          return page
        },
        (error: unknown) => {
          failedLazyResetters.add(() => {
            Component = make()
          })
          throw error
        },
      ),
    )
  let Component = make()
  return function LazyRoute() {
    const Comp = Component
    return <Comp />
  }
}

// Every route except Explore is lazy-loaded so the initial bundle stays small.
const WebsiteCheckScreen = lazyRoute(() => import('../features/restaurant/WebsiteCheckScreen'))
const AskRestaurantScreen = lazyRoute(() => import('../features/ask/AskRestaurantScreen'))
const LiveCallScreen = lazyRoute(() => import('../features/live/LiveCallScreen'))
const CallSummaryScreen = lazyRoute(() => import('../features/summary/CallSummaryScreen'))
const ShareReportScreen = lazyRoute(() => import('../features/sharing/ShareReportScreen'))
const CallsListScreen = lazyRoute(() => import('../features/calls/CallsListScreen'))
const DemoScreen = lazyRoute(() => import('../features/demo/DemoScreen'))
const PreferencesScreen = lazyRoute(() => import('../features/account/PreferencesScreen'))
const SavedScreen = lazyRoute(() => import('../features/account/SavedScreen'))
const SignInScreen = lazyRoute(() => import('../features/account/SignInScreen'))

export const appRoutes: RouteObject[] = [
  {
    element: <AppShell />,
    children: [
      { index: true, element: <ExploreScreen /> },
      { path: '/restaurants/:id', element: <WebsiteCheckScreen /> },
      { path: '/restaurants/:id/ask', element: <AskRestaurantScreen /> },
      { path: '/calls', element: <CallsListScreen /> },
      { path: '/calls/:id', element: <CallSummaryScreen /> },
      { path: '/calls/:id/live', element: <LiveCallScreen /> },
      { path: '/calls/:id/share', element: <ShareReportScreen /> },
      { path: '/saved', element: <SavedScreen /> },
      { path: '/preferences', element: <PreferencesScreen /> },
      { path: '/sign-in', element: <SignInScreen /> },
      { path: '/demo', element: <DemoScreen /> },
      { path: '*', element: <NotFoundScreen /> },
    ],
  },
]
