import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import {
  createBrowserRouter,
  createMemoryRouter,
  RouterProvider,
  type InitialEntry,
} from 'react-router'
import { getSessionScope, queryKeys, subscribeSessionUpdates, useSessionQuery } from '../api'
import '../i18n'
import { CallSessionMemoryProvider, useCallSessionMemory } from './CallSessionMemoryContext'
import { ExploreStateProvider, useExploreState } from './ExploreStateContext'
import { PreferencesProvider } from './PreferencesContext'
import { clearPrivateClientState } from './privateStateCleanup'
import { appRoutes } from './router'
import { SavedBranchesProvider } from './SavedBranchesContext'

const AUTH_BROADCAST_CHANNEL = 'callahead-auth'

/**
 * Watches authenticated identity changes (including sign-out, demo sign-in,
 * account switches, or cross-tab session changes) and immediately clears all
 * private queries, mutation records, Explore filters/location, and call drafts.
 * Also revalidates /session whenever the tab regains focus or another tab signs in/out.
 */
function AccountTransitionMonitor() {
  const queryClient = useQueryClient()
  const sessionQuery = useSessionQuery()
  const { clearAll } = useCallSessionMemory()
  const { resetPrivateExploreState } = useExploreState()

  const scope = sessionQuery.isSuccess ? getSessionScope(sessionQuery.data) : null
  const previousScopeRef = useRef<string | null>(null)
  const channelRef = useRef<BroadcastChannel | null>(null)

  // Revalidate /session when the browser tab regains focus, becomes visible,
  // or another tab announces a sign-in / sign-out.
  // Opened before the scope effect so a newly opened signed-in tab can notify
  // already-open tabs on its very first session load (#40).
  useEffect(() => {
    const revalidateSession = () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.session() })
    }
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        revalidateSession()
      }
    }
    window.addEventListener('focus', revalidateSession)
    document.addEventListener('visibilitychange', handleVisibilityChange)

    let channel: BroadcastChannel | null = null
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        channel = new BroadcastChannel(AUTH_BROADCAST_CHANNEL)
        channelRef.current = channel
        channel.onmessage = () => {
          revalidateSession()
        }
      } catch {
        channel = null
      }
    }

    return () => {
      window.removeEventListener('focus', revalidateSession)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      if (channel) {
        if (channelRef.current === channel) {
          channelRef.current = null
        }
        channel.close()
      }
    }
  }, [queryClient])

  useEffect(() => {
    if (scope === null) return
    const prev = previousScopeRef.current
    previousScopeRef.current = scope

    // Whenever an established authenticated identity changes (to another account,
    // a new demo session, or guest), wipe every private cache and in-memory draft.
    if (prev !== null && prev !== scope) {
      if (prev !== 'guest') {
        clearPrivateClientState(queryClient, {
          clearCallMemory: clearAll,
          resetExplore: resetPrivateExploreState,
        })
      }
    }

    // Notify other open tabs (no personal data) both when this tab changes account
    // and when a newly opened tab arrives already signed in (e.g. from a magic link).
    const changed = prev !== null && prev !== scope
    const newSignedInTab = prev === null && scope !== 'guest'
    if (changed || newSignedInTab) {
      try {
        channelRef.current?.postMessage({ type: 'session_changed' })
      } catch {
        // Ignore if BroadcastChannel is unavailable or closed.
      }
    }
  }, [clearAll, queryClient, resetPrivateExploreState, scope])

  return null
}

export function createAppQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        // Fail immediately when offline so screens show the offline notice instead of hanging on "Loading...".
        networkMode: 'always',
        retry: false,
        refetchOnWindowFocus: false,
      },
      mutations: {
        // Never queue call starts, follow-ups, or hang-ups for silent offline replay.
        networkMode: 'always',
        retry: false,
      },
    },
  })
}

export interface AppProps {
  queryClient?: QueryClient
  initialEntries?: InitialEntry[]
}

export function App({ queryClient: externalQueryClient, initialEntries }: AppProps = {}) {
  const [internalQueryClient] = useState(() => createAppQueryClient())
  const client = externalQueryClient ?? internalQueryClient
  const [router] = useState(() =>
    initialEntries
      ? createMemoryRouter(appRoutes, { initialEntries })
      : createBrowserRouter(appRoutes),
  )

  // Keep React Query's cached session in sync when apiRequest refreshes /session after a 403.
  useEffect(() => {
    return subscribeSessionUpdates((session) => {
      client.setQueryData(queryKeys.session(), session)
    })
  }, [client])

  return (
    <QueryClientProvider client={client}>
      <PreferencesProvider>
        <SavedBranchesProvider>
          <ExploreStateProvider>
            <CallSessionMemoryProvider>
              <AccountTransitionMonitor />
              <RouterProvider router={router} />
            </CallSessionMemoryProvider>
          </ExploreStateProvider>
        </SavedBranchesProvider>
      </PreferencesProvider>
    </QueryClientProvider>
  )
}
