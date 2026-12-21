import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { BrowserRouter, MemoryRouter, type InitialEntry } from 'react-router'
import { getSessionScope, queryKeys, subscribeSessionUpdates, useSessionQuery } from '../api'
import '../i18n'
import { CallSessionMemoryProvider, useCallSessionMemory } from './CallSessionMemoryContext'
import { ExploreStateProvider, useExploreState } from './ExploreStateContext'
import { PreferencesProvider } from './PreferencesContext'
import { clearPrivateClientState } from './privateStateCleanup'
import { AppRoutes } from './router'
import { SavedBranchesProvider } from './SavedBranchesContext'

/**
 * Watches authenticated identity changes (including sign-out, demo sign-in,
 * account switches, or cross-tab session changes) and immediately clears all
 * private queries, mutation records, Explore filters/location, and call drafts.
 * Also revalidates /session whenever the tab regains focus.
 */
function AccountTransitionMonitor() {
  const queryClient = useQueryClient()
  const sessionQuery = useSessionQuery()
  const { clearAll } = useCallSessionMemory()
  const { resetPrivateExploreState } = useExploreState()

  const scope = sessionQuery.isSuccess ? getSessionScope(sessionQuery.data) : null
  const previousScopeRef = useRef<string | null>(null)

  useEffect(() => {
    if (scope === null) return
    const prev = previousScopeRef.current
    previousScopeRef.current = scope

    // Whenever an established authenticated identity changes (to another account,
    // a new demo session, or guest), wipe every private cache and in-memory draft.
    if (prev !== null && prev !== scope && prev !== 'guest') {
      clearPrivateClientState(queryClient, {
        clearCallMemory: clearAll,
        resetExplore: resetPrivateExploreState,
      })
    }
  }, [clearAll, queryClient, resetPrivateExploreState, scope])

  // Revalidate /session when the browser tab regains focus or becomes visible.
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
    return () => {
      window.removeEventListener('focus', revalidateSession)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [queryClient])

  return null
}

export function createAppQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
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

  // Keep React Query's cached session in sync when apiRequest refreshes /session after a 403.
  useEffect(() => {
    return subscribeSessionUpdates((session) => {
      client.setQueryData(queryKeys.session(), session)
    })
  }, [client])

  const content = (
    <QueryClientProvider client={client}>
      <PreferencesProvider>
        <SavedBranchesProvider>
          <ExploreStateProvider>
            <CallSessionMemoryProvider>
              <AccountTransitionMonitor />
              <AppRoutes />
            </CallSessionMemoryProvider>
          </ExploreStateProvider>
        </SavedBranchesProvider>
      </PreferencesProvider>
    </QueryClientProvider>
  )

  if (initialEntries) {
    return <MemoryRouter initialEntries={initialEntries}>{content}</MemoryRouter>
  }

  return <BrowserRouter>{content}</BrowserRouter>
}
