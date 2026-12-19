import {
  API_BASE,
  CSRF_HEADER,
  FollowUpRequestSchema,
  IDEMPOTENCY_HEADER,
  SearchRequestSchema,
  StartCallRequestSchema,
  type BranchCard,
  type BranchDetail,
  type SessionResponse,
  type Topic,
} from '@callahead/contract'
import { http, HttpResponse } from 'msw'
import { isWithin14Days } from '../lib/format'
import {
  addMockFollowUp,
  createMockCall,
  getActiveMockCallId,
  getExistingStartCallResponse,
  getMockCallSnapshot,
  requestEndMockCall,
  resetMockCalls,
  subscribeToMockCall,
} from './callEngine'
import {
  createInitialLisbonBranches,
  createInitialSession,
  type MockBranchRecord,
} from './fixtures/lisbon'
import { renderMockPhotoSvg } from './photos'

let branches: MockBranchRecord[] = createInitialLisbonBranches()
const pollCounts = new Map<string, number>()
let failedOnceTriggered = false
let activeCsrfToken: string | null = null
let sessionSequence = 0

interface MockSessionOverrides {
  signedIn: boolean
  usedToday: number
  dailyLimit: number
  usedThisMonth: number
  monthlyLimit: number
  dailyCapReached: boolean
  callsDisabled: boolean
}

function defaultSessionOverrides(): MockSessionOverrides {
  return {
    signedIn: true,
    usedToday: 0,
    dailyLimit: 3,
    usedThisMonth: 0,
    monthlyLimit: 10,
    dailyCapReached: false,
    callsDisabled: false,
  }
}

let sessionOverrides: MockSessionOverrides = defaultSessionOverrides()

export function resetMockState(): void {
  branches = createInitialLisbonBranches()
  pollCounts.clear()
  failedOnceTriggered = false
  activeCsrfToken = null
  sessionSequence = 0
  sessionOverrides = defaultSessionOverrides()
  resetMockCalls()
}

/** Simulates server-side session expiry or replacement so the client's cached token becomes stale. */
export function expireMockSession(): void {
  activeCsrfToken = null
}

/** Configures mock auth, quota, daily cap, or calls-disabled state for tests. */
export function configureMockSession(patch: Partial<MockSessionOverrides>): void {
  sessionOverrides = { ...sessionOverrides, ...patch }
}

/** Overrides a branch's calling settings in the mock store (for testing unavailable reasons). */
export function configureMockBranchCalling(
  branchId: string,
  calling: Partial<BranchDetail['calling']>,
): void {
  const record = branches.find((b) => b.detail.id === branchId)
  if (!record) return
  record.detail = {
    ...record.detail,
    calling: {
      ...record.detail.calling,
      ...calling,
    },
  }
}

function buildCurrentSession(): SessionResponse {
  const base = createInitialSession()
  const activeCallId = getActiveMockCallId()

  if (!sessionOverrides.signedIn) {
    return {
      ...base,
      user: null,
      csrfToken: activeCsrfToken ?? base.csrfToken,
      activeCallId: null,
      calling: {
        allowed: false,
        reason: 'sign_in_required',
        quota: null,
      },
    }
  }

  const quota = {
    usedToday: sessionOverrides.usedToday,
    dailyLimit: sessionOverrides.dailyLimit,
    usedThisMonth: sessionOverrides.usedThisMonth,
    monthlyLimit: sessionOverrides.monthlyLimit,
  }

  let calling: SessionResponse['calling'] = { allowed: true, quota }
  if (sessionOverrides.callsDisabled) {
    calling = { allowed: false, reason: 'calls_disabled', quota }
  } else if (sessionOverrides.dailyCapReached) {
    calling = { allowed: false, reason: 'daily_cap_reached', quota }
  } else if (
    quota.usedToday >= quota.dailyLimit ||
    quota.usedThisMonth >= quota.monthlyLimit
  ) {
    calling = { allowed: false, reason: 'quota_reached', quota }
  }

  return {
    ...base,
    csrfToken: activeCsrfToken ?? base.csrfToken,
    activeCallId,
    calling,
  }
}

function requireValidSessionAndCsrf(request: Request): Response | null {
  const url = new URL(request.url)
  const origin = request.headers.get('Origin')
  const csrf = request.headers.get(CSRF_HEADER)

  if (!activeCsrfToken || csrf !== activeCsrfToken || (origin !== null && origin !== url.origin)) {
    return HttpResponse.json(
      {
        error: {
          code: 'not_allowed',
          message: 'Your session is missing or has expired.',
        },
      },
      { status: 403 },
    )
  }

  return null
}

function requireSignedIn(): Response | null {
  if (!sessionOverrides.signedIn) {
    return HttpResponse.json(
      {
        error: {
          code: 'sign_in_required',
          message: 'Sign in to place or view calls.',
        },
      },
      { status: 401 },
    )
  }
  return null
}

function requireIdempotencyKey(request: Request): string | Response {
  const key = request.headers.get(IDEMPOTENCY_HEADER)?.trim()
  if (!key) {
    return HttpResponse.json(
      {
        error: {
          code: 'invalid_request',
          message: 'An Idempotency-Key header is required.',
        },
      },
      { status: 400 },
    )
  }
  return key
}

function haversineMetres(
  a: { latitude: number; longitude: number },
  b: { latitude: number; longitude: number },
): number {
  const R = 6_371_000
  const toRad = (deg: number) => (deg * Math.PI) / 180
  const dLat = toRad(b.latitude - a.latitude)
  const dLon = toRad(b.longitude - a.longitude)
  const lat1 = toRad(a.latitude)
  const lat2 = toRad(b.latitude)

  const sinLat = Math.sin(dLat / 2)
  const sinLon = Math.sin(dLon / 2)
  const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLon * sinLon
  return Math.round(2 * R * Math.asin(Math.min(1, Math.sqrt(h))))
}

/**
 * Matches classify() in apps/worker/src/api/places.ts exactly.
 * Unsure reports cannot undo a refusal, but they prevent a definite match.
 */
function classify(
  branch: BranchDetail,
  topics: readonly Topic[],
): 'not_filtered' | 'match' | 'unknown' | null {
  if (!topics.length) return 'not_filtered'
  const answers = branch.reports.flatMap((report) => report.findings)
  let match = true
  for (const topic of new Set(topics)) {
    const values = new Set(answers.filter((a) => a.topic === topic).map((a) => a.value))
    // Unsure reports cannot undo a refusal, but they prevent a definite match.
    const known = [...values].filter((value) => value !== 'unknown')
    if (known.length === 1 && known[0] === 'no') return null
    if (values.size !== 1 || !values.has('yes')) match = false
  }
  return match ? 'match' : 'unknown'
}

function toCard(
  record: MockBranchRecord,
  filterResult: 'not_filtered' | 'match' | 'unknown',
  coordinates?: { latitude: number; longitude: number },
): BranchCard {
  const { detail } = record
  return {
    id: detail.id,
    name: detail.name,
    neighbourhood: detail.neighbourhood,
    cuisine: detail.cuisine,
    photo: detail.photo,
    websiteStatus: detail.website.status,
    filterResult,
    ...(coordinates
      ? { distanceMetres: haversineMetres(coordinates, record.coordinates) }
      : {}),
  }
}

export const handlers = [
  http.get(`${API_BASE}/session`, () => {
    if (!activeCsrfToken) {
      sessionSequence += 1
      activeCsrfToken = `mock-csrf-token-${sessionSequence}`
    }
    return HttpResponse.json(buildCurrentSession(), {
      headers: { 'Cache-Control': 'no-store' },
    })
  }),

  http.post(`${API_BASE}/restaurants/search`, async ({ request }) => {
    const rejected = requireValidSessionAndCsrf(request)
    if (rejected) return rejected

    const rawBody: unknown = await request.json().catch(() => null)
    const parsed = SearchRequestSchema.safeParse(rawBody)

    if (!parsed.success) {
      return HttpResponse.json(
        {
          error: {
            code: 'invalid_request',
            message: 'Send either a city name or coordinates to search.',
          },
        },
        { status: 400 },
      )
    }

    const { query, city, coordinates, topics, cursor } = parsed.data
    const normalizedQuery = (query ?? '').trim().toLowerCase()
    const normalizedCity = (city ?? '').trim().toLowerCase()

    // Deterministic triggers for failed search tests.
    if (
      normalizedQuery === 'error' ||
      normalizedQuery === 'fail' ||
      normalizedCity === 'error' ||
      normalizedCity === 'fail'
    ) {
      return HttpResponse.json(
        {
          error: {
            code: 'internal',
            message: 'Could not reach the restaurant directory right now.',
          },
        },
        { status: 500 },
      )
    }

    if (normalizedQuery === 'fail-once' && !failedOnceTriggered) {
      failedOnceTriggered = true
      return HttpResponse.json(
        {
          error: {
            code: 'internal',
            message: 'Temporary error while searching restaurants. Try again.',
          },
        },
        { status: 500 },
      )
    }

    // Deterministic empty-first-page pagination fixture (Coimbra or query "paged").
    if (normalizedCity === 'coimbra' || normalizedQuery === 'paged') {
      if (!cursor) {
        return HttpResponse.json({ results: [], nextCursor: 'mock-cursor-page-2' })
      }
      if (cursor === 'mock-cursor-page-2') {
        const pageTwoCards = branches.slice(0, 2).flatMap((record) => {
          const outcome = classify(record.detail, topics)
          return outcome ? [toCard(record, outcome, coordinates)] : []
        })
        return HttpResponse.json({ results: pageTwoCards, nextCursor: 'mock-cursor-page-3' })
      }
      if (cursor === 'mock-cursor-page-3') {
        const pageThreeCards = branches.slice(2, 3).flatMap((record) => {
          const outcome = classify(record.detail, topics)
          return outcome ? [toCard(record, outcome, coordinates)] : []
        })
        return HttpResponse.json({ results: pageThreeCards, nextCursor: null })
      }
      return HttpResponse.json(
        { error: { code: 'invalid_request', message: 'Invalid pagination cursor.' } },
        { status: 400 },
      )
    }

    // Deterministic >3 empty pages fixture to verify the 3-page auto-fetch limit.
    if (normalizedQuery === 'many-empty-pages') {
      const emptyChain: Record<string, string> = {
        '': 'empty-page-2',
        'empty-page-2': 'empty-page-3',
        'empty-page-3': 'empty-page-4',
        'empty-page-4': 'empty-page-5',
      }
      const key = cursor ?? ''
      if (key in emptyChain) {
        return HttpResponse.json({ results: [], nextCursor: emptyChain[key] })
      }
      if (cursor === 'empty-page-5') {
        const first = branches[0]
        const outcome = first ? classify(first.detail, topics) : null
        return HttpResponse.json({
          results: first && outcome ? [toCard(first, outcome, coordinates)] : [],
          nextCursor: null,
        })
      }
      return HttpResponse.json(
        { error: { code: 'invalid_request', message: 'Invalid pagination cursor.' } },
        { status: 400 },
      )
    }

    if (cursor) {
      return HttpResponse.json(
        { error: { code: 'invalid_request', message: 'Invalid pagination cursor.' } },
        { status: 400 },
      )
    }

    // Only Lisbon / Lisboa has fixture restaurants when searching by city.
    if (city && normalizedCity !== 'lisbon' && normalizedCity !== 'lisboa') {
      return HttpResponse.json({ results: [], nextCursor: null })
    }

    const results: BranchCard[] = []

    for (const record of branches) {
      const { detail } = record

      if (normalizedQuery && normalizedQuery !== 'fail-once') {
        const haystack = [detail.name, detail.neighbourhood ?? '', detail.cuisine ?? '']
          .join(' ')
          .toLowerCase()
        if (!haystack.includes(normalizedQuery)) {
          continue
        }
      }

      const filterOutcome = classify(detail, topics)
      if (!filterOutcome) {
        continue
      }

      results.push(toCard(record, filterOutcome, coordinates))
    }

    if (coordinates) {
      results.sort((a, b) => (a.distanceMetres ?? 0) - (b.distanceMetres ?? 0))
    }

    return HttpResponse.json({ results, nextCursor: null })
  }),

  http.get(`${API_BASE}/restaurants/:id`, ({ params }) => {
    const id = String(params.id ?? '')
    const record = branches.find((b) => b.detail.id === id)

    if (!record) {
      return HttpResponse.json(
        {
          error: {
            code: 'not_found',
            message: 'Restaurant not found.',
          },
        },
        { status: 404 },
      )
    }

    // If a website check is in progress, advance poll count and resolve on the 2nd refetch.
    if (record.detail.website.status === 'checking' && record.resolvedCheck) {
      const count = (pollCounts.get(id) ?? 0) + 1
      pollCounts.set(id, count)
      if (count >= 2) {
        record.detail = {
          ...record.detail,
          website: {
            status: record.resolvedCheck.status,
            checkedAt: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
            claims: record.resolvedCheck.claims,
            pdfTexts: record.resolvedCheck.pdfTexts,
          },
        }
      }
    }

    return HttpResponse.json(record.detail)
  }),

  http.post(`${API_BASE}/restaurants/:id/checks`, ({ params, request }) => {
    const rejected = requireValidSessionAndCsrf(request)
    if (rejected) return rejected

    const id = String(params.id ?? '')
    const record = branches.find((b) => b.detail.id === id)

    if (!record) {
      return HttpResponse.json(
        {
          error: {
            code: 'not_found',
            message: 'Restaurant not found.',
          },
        },
        { status: 404 },
      )
    }

    if (!record.detail.websiteUrl) {
      return HttpResponse.json({ status: 'no_website' }, { status: 202 })
    }

    // Transition to checking; subsequent GET polls will resolve it.
    pollCounts.set(id, 0)
    if (!record.resolvedCheck) {
      record.resolvedCheck = {
        status:
          record.detail.website.status === 'not_checked'
            ? 'no_guide_found'
            : record.detail.website.status,
        claims: record.detail.website.claims,
        pdfTexts: record.detail.website.pdfTexts,
      }
    }

    record.detail = {
      ...record.detail,
      website: {
        ...record.detail.website,
        status: 'checking',
      },
    }

    return HttpResponse.json({ status: 'checking' }, { status: 202 })
  }),

  http.post(`${API_BASE}/calls`, async ({ request }) => {
    const csrfError = requireValidSessionAndCsrf(request)
    if (csrfError) return csrfError

    const authError = requireSignedIn()
    if (authError) return authError

    const keyOrError = requireIdempotencyKey(request)
    if (keyOrError instanceof Response) return keyOrError

    const rawBody: unknown = await request.json().catch(() => null)
    const parsed = StartCallRequestSchema.safeParse(rawBody)
    if (!parsed.success) {
      return HttpResponse.json(
        {
          error: {
            code: 'invalid_request',
            message: parsed.error.issues[0]?.message ?? 'Invalid call request.',
          },
        },
        { status: 400 },
      )
    }

    const record = branches.find((b) => b.detail.id === parsed.data.branchId)
    if (!record) {
      return HttpResponse.json(
        { error: { code: 'not_found', message: 'Restaurant not found.' } },
        { status: 404 },
      )
    }

    // Check idempotency BEFORE quota/recent-check so retries of an already-created call return 201!
    const existingResponse = getExistingStartCallResponse(keyOrError)
    if (existingResponse) {
      return HttpResponse.json(existingResponse, { status: 201 })
    }

    if (sessionOverrides.callsDisabled) {
      return HttpResponse.json(
        { error: { code: 'calls_disabled', message: 'Calling is currently disabled.' } },
        { status: 503 },
      )
    }

    if (sessionOverrides.dailyCapReached) {
      return HttpResponse.json(
        {
          error: {
            code: 'quota_reached',
            message: 'CallAhead has reached its daily call limit.',
          },
        },
        { status: 429 },
      )
    }

    if (
      sessionOverrides.usedToday >= sessionOverrides.dailyLimit ||
      sessionOverrides.usedThisMonth >= sessionOverrides.monthlyLimit
    ) {
      return HttpResponse.json(
        { error: { code: 'quota_reached', message: 'You have reached your call limit.' } },
        { status: 429 },
      )
    }

    if (!record.detail.calling.available) {
      return HttpResponse.json(
        { error: { code: 'not_allowed', message: 'Calling is not available for this restaurant.' } },
        { status: 403 },
      )
    }

    if (
      isWithin14Days(record.detail.calling.lastPhoneCheckAt) &&
      parsed.data.confirmRecentCheck !== true
    ) {
      return HttpResponse.json(
        {
          error: {
            code: 'recent_check_exists',
            message: 'This restaurant was checked by phone recently. Confirm before calling again.',
          },
        },
        { status: 409 },
      )
    }

    const { response, created } = createMockCall(record.detail, parsed.data, keyOrError)
    if (created) {
      sessionOverrides.usedToday += 1
      sessionOverrides.usedThisMonth += 1
    }

    return HttpResponse.json(response, { status: 201 })
  }),

  http.get(`${API_BASE}/calls/:id`, ({ params }) => {
    const authError = requireSignedIn()
    if (authError) return authError

    const callId = String(params.id ?? '')
    const snapshot = getMockCallSnapshot(callId)
    if (!snapshot) {
      return HttpResponse.json(
        { error: { code: 'not_found', message: 'Call not found.' } },
        { status: 404 },
      )
    }

    return HttpResponse.json(snapshot, { headers: { 'Cache-Control': 'no-store' } })
  }),

  http.get(`${API_BASE}/calls/:id/events`, ({ params, request }) => {
    const authError = requireSignedIn()
    if (authError) return authError

    const callId = String(params.id ?? '')
    const url = new URL(request.url)
    const afterParam = Number.parseInt(url.searchParams.get('after') ?? '0', 10)
    const lastEventIdHeader = Number.parseInt(request.headers.get('Last-Event-ID') ?? '0', 10)
    const afterSeq = Math.max(
      Number.isFinite(afterParam) ? afterParam : 0,
      Number.isFinite(lastEventIdHeader) ? lastEventIdHeader : 0,
      0,
    )

    if (!getMockCallSnapshot(callId)) {
      return HttpResponse.json(
        { error: { code: 'not_found', message: 'Call not found.' } },
        { status: 404 },
      )
    }

    const encoder = new TextEncoder()
    let unsubscribe: (() => void) | null = null
    let closed = false

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        // Send an initial SSE comment and reconnect hint so EventSource fires "open"
        // immediately and reconnects reliably with Last-Event-ID after a simulated drop.
        controller.enqueue(encoder.encode('retry: 900\n: connected\n\n'))

        unsubscribe = subscribeToMockCall(callId, afterSeq, {
          send: (event) => {
            if (closed) return
            try {
              const frame = `id: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`
              controller.enqueue(encoder.encode(frame))
            } catch {
              closed = true
              unsubscribe?.()
            }
          },
          error: () => {
            if (closed) return
            closed = true
            unsubscribe?.()
            try {
              // Closing a 200 text/event-stream mid-call triggers W3C EventSource
              // error + automatic Last-Event-ID reconnect in Chromium and FetchEventSource.
              controller.close()
            } catch {
              // Ignore if controller is already closed.
            }
          },
          close: () => {
            if (closed) return
            closed = true
            unsubscribe?.()
            try {
              controller.close()
            } catch {
              // Ignore if controller is already closed.
            }
          },
        })

        request.signal.addEventListener('abort', () => {
          closed = true
          unsubscribe?.()
        })
      },
      cancel() {
        closed = true
        unsubscribe?.()
      },
    })

    return new HttpResponse(stream, {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Resumed-After': String(afterSeq),
      },
    })
  }),

  http.post(`${API_BASE}/calls/:id/follow-ups`, async ({ params, request }) => {
    const csrfError = requireValidSessionAndCsrf(request)
    if (csrfError) return csrfError

    const authError = requireSignedIn()
    if (authError) return authError

    const keyOrError = requireIdempotencyKey(request)
    if (keyOrError instanceof Response) return keyOrError

    const rawBody: unknown = await request.json().catch(() => null)
    const parsed = FollowUpRequestSchema.safeParse(rawBody)
    if (!parsed.success) {
      return HttpResponse.json(
        {
          error: {
            code: 'invalid_request',
            message: parsed.error.issues[0]?.message ?? 'Invalid follow-up question.',
          },
        },
        { status: 400 },
      )
    }

    const callId = String(params.id ?? '')
    const result = await addMockFollowUp(
      callId,
      parsed.data.clientMessageId,
      parsed.data.text,
      keyOrError,
    )
    return HttpResponse.json(result.body, { status: result.status })
  }),

  http.post(`${API_BASE}/calls/:id/end`, ({ params, request }) => {
    const csrfError = requireValidSessionAndCsrf(request)
    if (csrfError) return csrfError

    const authError = requireSignedIn()
    if (authError) return authError

    const keyOrError = requireIdempotencyKey(request)
    if (keyOrError instanceof Response) return keyOrError

    const callId = String(params.id ?? '')
    const result = requestEndMockCall(callId, keyOrError)
    return HttpResponse.json(result.body, { status: result.status })
  }),

  http.get(`${API_BASE}/photos/:ref`, ({ params }) => {
    const ref = String(params.ref ?? '')
    const svg = renderMockPhotoSvg(ref)
    if (!svg) {
      return new HttpResponse(null, { status: 404 })
    }
    return new HttpResponse(svg, {
      status: 200,
      headers: {
        'Content-Type': 'image/svg+xml; charset=utf-8',
        'Cache-Control': 'public, max-age=3600',
      },
    })
  }),
]
