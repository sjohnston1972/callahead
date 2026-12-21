import type { QueryClient } from '@tanstack/react-query'
import { bumpAuthEpoch } from '../api'

export interface PrivateCleanupCallbacks {
  clearCallMemory: () => void
  resetExplore: () => void
}

export const LOGOUT_MUTATION_KEY = ['auth', 'logout'] as const
export const DELETE_ACCOUNT_MUTATION_KEY = ['auth', 'delete-account'] as const

function isAuthCleanupMutationKey(key: readonly unknown[] | undefined): boolean {
  return (
    (key?.[0] === LOGOUT_MUTATION_KEY[0] && key?.[1] === LOGOUT_MUTATION_KEY[1]) ||
    (key?.[0] === DELETE_ACCOUNT_MUTATION_KEY[0] && key?.[1] === DELETE_ACCOUNT_MUTATION_KEY[1])
  )
}

/**
 * Immediately bumps the auth epoch (invalidating any in-flight private callbacks),
 * clears every private in-memory draft, Explore filter/location, private React Query
 * cache (calls, preferences, sensitive search keys), and ALL private mutation cache
 * entries — including pending mutations that may still hold phone numbers, questions,
 * access codes, or allergy needs.
 */
export function clearPrivateClientState(
  queryClient: QueryClient,
  callbacks: PrivateCleanupCallbacks,
): void {
  bumpAuthEpoch()
  callbacks.clearCallMemory()
  callbacks.resetExplore()

  void queryClient.cancelQueries({ queryKey: ['calls'] })
  void queryClient.cancelQueries({ queryKey: ['preferences'] })
  void queryClient.cancelQueries({ queryKey: ['restaurants'] })

  queryClient.removeQueries({ queryKey: ['calls'] })
  queryClient.removeQueries({ queryKey: ['preferences'] })
  // Details too: some accounts see a restaurant that others do not.
  queryClient.removeQueries({ queryKey: ['restaurants'] })

  // Remove EVERY private mutation record, including pending ones, so submitted phone numbers,
  // access codes, custom questions, and allergy preferences never linger after sign-out.
  const mutationCache = queryClient.getMutationCache()
  for (const mutation of mutationCache.getAll()) {
    if (!isAuthCleanupMutationKey(mutation.options.mutationKey)) {
      mutationCache.remove(mutation)
    }
  }
}
