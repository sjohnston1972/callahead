import type { SessionResponse } from '@callahead/contract'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router'
import {
  getCsrfToken,
  getSession,
  logout,
  queryKeys,
  refreshSession,
  setCsrfToken,
} from '../api'
import { useCallSessionMemory } from './CallSessionMemoryContext'
import { useExploreState } from './ExploreStateContext'
import { clearPrivateClientState } from './privateStateCleanup'

/**
 * Signs out the current user via POST /auth/logout, immediately clears every private
 * query/mutation cache, CSRF token, and in-memory private state, fetches a fresh guest
 * session, and returns to Explore. On failure, keeps the session intact for retry.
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
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        throw new Error('offline')
      }
      if (!getCsrfToken()) {
        await refreshSession()
      }
      await logout()
    },
    onSuccess: async () => {
      // Immediately clear CSRF token, in-memory private state, and private caches
      // BEFORE issuing any follow-up guest session request.
      setCsrfToken(null)
      queryClient.setQueryData<SessionResponse>(queryKeys.session(), (current) => {
        if (!current) return current
        return {
          ...current,
          user: null,
          activeCallId: null,
          calling: {
            allowed: false,
            reason: 'sign_in_required',
            quota: null,
          },
        }
      })

      clearPrivateClientState(queryClient, {
        clearCallMemory: clearAll,
        resetExplore: resetPrivateExploreState,
      })

      void navigate('/', { replace: true })

      try {
        const guestSession = await getSession()
        queryClient.setQueryData(queryKeys.session(), guestSession)
      } catch {
        // Explore will retry /session if needed.
      }
    },
    onSettled: (_data, error) => {
      if (!error) {
        // Remove the settled sign-out mutation record too so the mutation cache is completely empty.
        queueMicrotask(() => {
          const cache = queryClient.getMutationCache()
          for (const m of cache.getAll()) {
            if (m.state.status !== 'pending') {
              cache.remove(m)
            }
          }
        })
      }
    },
  })
}
