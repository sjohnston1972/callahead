import {
  API_BASE,
  BranchDetailSchema,
  CheckStartedSchema,
  CorrectionRequestSchema,
  CorrectionSchema,
  SearchRequestSchema,
  SearchResponseSchema,
  type BranchDetail,
  type CheckStarted,
  type Correction,
  type CorrectionRequest,
  type SearchRequest,
  type SearchResponse,
} from '@callahead/contract'
import { apiRequest } from './client'

export async function searchRestaurants(
  request: SearchRequest,
  signal?: AbortSignal,
): Promise<SearchResponse> {
  const validated = SearchRequestSchema.parse(request)
  return apiRequest('/restaurants/search', {
    method: 'POST',
    body: validated,
    schema: SearchResponseSchema,
    signal,
    retryOnceOnStaleSession: true,
  })
}

export async function getRestaurant(id: string, signal?: AbortSignal): Promise<BranchDetail> {
  return apiRequest(`/restaurants/${encodeURIComponent(id)}`, {
    method: 'GET',
    schema: BranchDetailSchema,
    signal,
  })
}

export async function startWebsiteCheck(id: string, signal?: AbortSignal): Promise<CheckStarted> {
  return apiRequest(`/restaurants/${encodeURIComponent(id)}/checks`, {
    method: 'POST',
    schema: CheckStartedSchema,
    signal,
  })
}

export async function submitCorrection(
  id: string,
  request: CorrectionRequest,
  signal?: AbortSignal,
): Promise<Correction> {
  const validated = CorrectionRequestSchema.parse(request)
  return apiRequest(`/restaurants/${encodeURIComponent(id)}/corrections`, {
    method: 'POST',
    body: validated,
    schema: CorrectionSchema,
    signal,
  })
}

export function photoUrl(ref: string): string {
  return `${API_BASE}/photos/${encodeURIComponent(ref)}`
}
