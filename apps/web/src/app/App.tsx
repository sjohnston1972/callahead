import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useState } from 'react'
import { BrowserRouter, MemoryRouter } from 'react-router'
import '../i18n'
import { ExploreStateProvider } from './ExploreStateContext'
import { AppRoutes } from './router'
import { SavedBranchesProvider } from './SavedBranchesContext'

export function createAppQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        refetchOnWindowFocus: false,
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

  const content = (
    <QueryClientProvider client={client}>
      <SavedBranchesProvider>
        <ExploreStateProvider>
          <AppRoutes />
        </ExploreStateProvider>
      </SavedBranchesProvider>
    </QueryClientProvider>
  )

  if (initialEntries) {
    return <MemoryRouter initialEntries={initialEntries}>{content}</MemoryRouter>
  }

  return <BrowserRouter>{content}</BrowserRouter>
}
