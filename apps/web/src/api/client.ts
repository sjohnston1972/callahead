import {
  API_BASE,
  CSRF_HEADER,
  ErrorResponseSchema,
  IDEMPOTENCY_HEADER,
  SessionResponseSchema,
  type ErrorCode,
  type SessionResponse,
} from '@callahead/contract'
import type { z } from 'zod'

let cachedCsrfToken: string | null = null
let inFlightSessionRefresh: Promise<SessionResponse> | null = null

type SessionListener = (session: SessionResponse) => void
const sessionListeners = new Set<SessionListener>()

export function setCsrfToken(token: string | null): void {
  cachedCsrfToken = token
}

export function getCsrfToken(): string | null {
  return cachedCsrfToken
}

export function subscribeSessionUpdates(listener: SessionListener): () => void {
  sessionListeners.add(listener)
  return () => {
    sessionListeners.delete(listener)
  }
}

function notifySessionListeners(session: SessionResponse): void {
  for (const listener of sessionListeners) {
    listener(session)
  }
}

export class ApiError extends Error {
  readonly status: number
  readonly code: ErrorCode
  readonly retryAfterSeconds?: number
  /** True when a 403 triggered a successful /session refresh without replaying a write. */
  readonly sessionRefreshed: boolean

  constructor(
    status: number,
    code: ErrorCode,
    message: string,
    retryAfterSeconds?: number,
    sessionRefreshed = false,
  ) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.retryAfterSeconds = retryAfterSeconds
    this.sessionRefreshed = sessionRefreshed
  }
}

export interface RequestOptions<TResponse> {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE'
  body?: unknown
  schema: z.ZodType<TResponse>
  signal?: AbortSignal
  idempotencyKey?: string
  /**
   * When true, a 403 after a session was previously initialized will refresh /session
   * and retry this request once only. Allowed ONLY for read-only search POSTs.
   */
  retryOnceOnStaleSession?: boolean
  /**
   * Internal flag to prevent recursive session refreshes on a retried request.
   */
  allowSessionRefresh?: boolean
}

export async function fetchSession(signal?: AbortSignal): Promise<SessionResponse> {
  const session = await apiRequest('/session', {
    method: 'GET',
    schema: SessionResponseSchema,
    signal,
    allowSessionRefresh: false,
  })
  setCsrfToken(session.csrfToken)
  notifySessionListeners(session)
  return session
}

/**
 * Clears the cached CSRF token and fetches a fresh session once, deduplicating
 * concurrent refresh calls.
 */
export async function refreshSession(): Promise<SessionResponse> {
  if (!inFlightSessionRefresh) {
    setCsrfToken(null)
    inFlightSessionRefresh = fetchSession().finally(() => {
      inFlightSessionRefresh = null
    })
  }
  return inFlightSessionRefresh
}

export async function apiRequest<TResponse>(
  path: string,
  options: RequestOptions<TResponse>,
): Promise<TResponse> {
  const method = options.method ?? 'GET'
  const headers = new Headers({
    Accept: 'application/json',
  })

  if (options.body !== undefined) {
    headers.set('Content-Type', 'application/json')
  }

  const hadCsrfToken = cachedCsrfToken !== null
  if (method !== 'GET' && cachedCsrfToken) {
    headers.set(CSRF_HEADER, cachedCsrfToken)
  }

  if (options.idempotencyKey) {
    headers.set(IDEMPOTENCY_HEADER, options.idempotencyKey)
  }

  const response = await fetch(`${API_BASE}${path}`, {
    method,
    headers,
    credentials: 'same-origin',
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    signal: options.signal,
  })

  if (!response.ok) {
    const retryAfterHeader = response.headers.get('Retry-After')
    const parsedHeaderRetry =
      retryAfterHeader && /^\d+$/.test(retryAfterHeader)
        ? Number.parseInt(retryAfterHeader, 10)
        : undefined

    let rawError: unknown
    try {
      rawError = await response.json()
    } catch {
      rawError = null
    }

    const parsedError = ErrorResponseSchema.safeParse(rawError)
    const errorCode: ErrorCode = parsedError.success ? parsedError.data.error.code : 'internal'
    const errorMessage = parsedError.success
      ? parsedError.data.error.message
      : `Request failed with status ${response.status}`
    const retryAfter = parsedError.success
      ? (parsedError.data.error.retryAfterSeconds ?? parsedHeaderRetry)
      : parsedHeaderRetry

    // If a write failed with 403 after a session was established, refresh /session once.
    // Only read-only search is retried once; mutations never replay automatically.
    const canRefreshSession =
      method !== 'GET' &&
      response.status === 403 &&
      hadCsrfToken &&
      options.allowSessionRefresh !== false

    if (canRefreshSession) {
      let refreshed = false
      try {
        await refreshSession()
        refreshed = true
      } catch {
        // Keep refreshed as false when session refresh fails.
      }

      if (refreshed && options.retryOnceOnStaleSession) {
        return apiRequest(path, {
          ...options,
          retryOnceOnStaleSession: false,
          allowSessionRefresh: false,
        })
      }

      throw new ApiError(response.status, errorCode, errorMessage, retryAfter, refreshed)
    }

    throw new ApiError(response.status, errorCode, errorMessage, retryAfter, false)
  }

  const json: unknown = await response.json()
  return options.schema.parse(json)
}
