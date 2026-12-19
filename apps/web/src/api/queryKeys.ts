import type { SearchRequest } from '@callahead/contract'

export const queryKeys = {
  session: () => ['session'] as const,
  restaurantsSearch: (locale: string, params: SearchRequest) =>
    ['restaurants', 'search', locale, params] as const,
  restaurantDetail: (locale: string, id: string) =>
    ['restaurants', 'detail', locale, id] as const,
  callSnapshot: (callId: string) => ['calls', 'detail', callId] as const,
} as const
