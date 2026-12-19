import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { BrowserRouter, MemoryRouter } from 'react-router'
import { queryKeys, subscribeSessionUpdates } from '../api'
import '../i18n'
import { CallSessionMemoryProvider } from './CallSessionMemoryContext'
import { ExploreStateProvider } from './ExploreStateContext'
import { PreferencesProvider } from './PreferencesContext'
import { AppRoutes } from './router'
import { SavedBranchesProvider } from './SavedBranchesContext'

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
  initialEntries?: string[]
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
