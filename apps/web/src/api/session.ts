import { SessionResponseSchema, type SessionResponse } from '@callahead/contract'
import { apiRequest, setCsrfToken } from './client'

export async function getSession(signal?: AbortSignal): Promise<SessionResponse> {
  const session = await apiRequest('/session', {
    method: 'GET',
    schema: SessionResponseSchema,
    signal,
  })
  setCsrfToken(session.csrfToken)
  return session
}
