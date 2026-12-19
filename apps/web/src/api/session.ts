import type { SessionResponse } from '@callahead/contract'
import { useQuery } from '@tanstack/react-query'
import { fetchSession } from './client'
import { queryKeys } from './queryKeys'

export async function getSession(signal?: AbortSignal): Promise<SessionResponse> {
  return fetchSession(signal)
}

/**
 * Shared session query used across the shell, Explore, and Website check screens
 * so CSRF protection is ready before protected POST requests run.
 */
export function useSessionQuery() {
  return useQuery({
    queryKey: queryKeys.session(),
    queryFn: ({ signal }) => getSession(signal),
    staleTime: 60_000,
  })
}
