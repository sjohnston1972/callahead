import type { SearchRequest } from '@callahead/contract'

export const queryKeys = {
  session: () => ['session'] as const,
  preferences: (userId: string) => ['preferences', userId] as const,
  restaurantsSearch: (locale: string, params: SearchRequest) =>
    ['restaurants', 'search', locale, params] as const,
  restaurantDetail: (locale: string, id: string) =>
    ['restaurants', 'detail', locale, id] as const,
  callsList: (userId: string) => ['calls', 'list', userId] as const,
  callSnapshot: (callId: string) => ['calls', 'detail', callId] as const,
} as const
