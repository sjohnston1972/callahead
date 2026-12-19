import type { SearchRequest, SessionResponse } from '@callahead/contract'

/**
 * Computes a unique cache-isolation scope for the current authenticated identity.
 * Shared demo accounts are scoped by session CSRF token so judges never share caches.
 */
export function getSessionScope(session: SessionResponse | null | undefined): string {
  if (!session?.user) return 'guest'
  if (session.user.isDemo) return `demo:${session.csrfToken}`
  return `user:${session.user.id}`
}

export const queryKeys = {
  session: () => ['session'] as const,
  preferences: (scope: string) => ['preferences', scope] as const,
  restaurantsSearch: (locale: string, params: SearchRequest) =>
    ['restaurants', 'search', locale, params] as const,
  restaurantDetail: (locale: string, id: string) =>
    ['restaurants', 'detail', locale, id] as const,
  callsList: (scope: string) => ['calls', 'list', scope] as const,
  callSnapshot: (scope: string, callId: string) => ['calls', 'detail', scope, callId] as const,
} as const
