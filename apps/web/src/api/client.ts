import {
  API_BASE,
  CSRF_HEADER,
  ErrorResponseSchema,
  IDEMPOTENCY_HEADER,
  type ErrorCode,
} from '@callahead/contract'
import type { z } from 'zod'

let cachedCsrfToken: string | null = null

export function setCsrfToken(token: string | null): void {
  cachedCsrfToken = token
}

export function getCsrfToken(): string | null {
  return cachedCsrfToken
}

export class ApiError extends Error {
  readonly status: number
  readonly code: ErrorCode
  readonly retryAfterSeconds?: number

  constructor(status: number, code: ErrorCode, message: string, retryAfterSeconds?: number) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.retryAfterSeconds = retryAfterSeconds
  }
}

export interface RequestOptions<TResponse> {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE'
  body?: unknown
  schema: z.ZodType<TResponse>
  signal?: AbortSignal
  idempotencyKey?: string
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
    if (parsedError.success) {
      throw new ApiError(
        response.status,
        parsedError.data.error.code,
        parsedError.data.error.message,
        parsedError.data.error.retryAfterSeconds ?? parsedHeaderRetry,
      )
    }

    throw new ApiError(
      response.status,
      'internal',
      `Request failed with status ${response.status}`,
      parsedHeaderRetry,
    )
  }

  const json: unknown = await response.json()
  return options.schema.parse(json)
}
