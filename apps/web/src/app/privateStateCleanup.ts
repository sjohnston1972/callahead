import type { QueryClient } from '@tanstack/react-query'

export interface PrivateCleanupCallbacks {
  clearCallMemory: () => void
  resetExplore: () => void
}

/**
 * Immediately clears every private in-memory draft, Explore filter/location,
 * private React Query cache (calls, preferences, sensitive search keys), and
 * mutation cache entries (which may hold phone numbers, questions, codes, or needs).
 */
export function clearPrivateClientState(
  queryClient: QueryClient,
  callbacks: PrivateCleanupCallbacks,
): void {
  callbacks.clearCallMemory()
  callbacks.resetExplore()

  void queryClient.cancelQueries({ queryKey: ['calls'] })
  void queryClient.cancelQueries({ queryKey: ['preferences'] })
  void queryClient.cancelQueries({ queryKey: ['restaurants', 'search'] })

  queryClient.removeQueries({ queryKey: ['calls'] })
  queryClient.removeQueries({ queryKey: ['preferences'] })
  queryClient.removeQueries({ queryKey: ['restaurants', 'search'] })

  // Clear mutation cache so submitted phone numbers, access codes, custom questions,
  // and allergy preferences do not linger in memory after sign-out or account change.
  const mutationCache = queryClient.getMutationCache()
  for (const mutation of mutationCache.getAll()) {
    if (mutation.state.status !== 'pending') {
      mutationCache.remove(mutation)
    }
  }
}
