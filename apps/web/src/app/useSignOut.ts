import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router'
import { getSession, logout, queryKeys, setCsrfToken } from '../api'
import { useCallSessionMemory } from './CallSessionMemoryContext'
import { useExploreState } from './ExploreStateContext'

/**
 * Signs out the current user via POST /auth/logout, wipes every private cache
 * and the CSRF token, clears in-memory private drafts, fetches a fresh guest
 * session, and returns to Explore.
 */
export function useSignOut() {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const { clearAll } = useCallSessionMemory()
  const { resetPrivateExploreState } = useExploreState()

  return useMutation({
    networkMode: 'always',
    retry: false,
    mutationFn: async () => {
      await logout()
    },
    onSuccess: async () => {
      // Clear CSRF token and in-memory private drafts immediately.
      setCsrfToken(null)
      clearAll()
      resetPrivateExploreState()

      try {
        // Update the active ['session'] query in place so every mounted observer
        // (including PreferencesProvider above AppShell) immediately sees user: null.
        const guestSession = await getSession()
        queryClient.setQueryData(queryKeys.session(), guestSession)
      } catch {
        // If fetching a guest session fails, clear user data in place so no private state lingers.
        queryClient.setQueryData(queryKeys.session(), (current: unknown) => {
          if (typeof current === 'object' && current !== null) {
            return {
              ...(current as Record<string, unknown>),
              user: null,
              activeCallId: null,
            }
          }
          return current
        })
      }

      // Now remove every private cached query (calls and preferences).
      queryClient.removeQueries({ queryKey: ['calls'] })
      queryClient.removeQueries({ queryKey: ['preferences'] })
      resetPrivateExploreState()

      void navigate('/', { replace: true })
    },
  })
}
