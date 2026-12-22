import {
  API_BASE,
  BookingAnswerRequestSchema,
  CorrectionRequestSchema,
  CorrectionSchema,
  CSRF_HEADER,
  DemoCodeRequestSchema,
  FollowUpRequestSchema,
  IDEMPOTENCY_HEADER,
  isTerminalState,
  MagicLinkRequestSchema,
  PreferencesSchema,
  PreviewRequestSchema,
  PreviewResponseSchema,
  PublicFindingSchema,
  PublicReportSchema,
  PublishRequestSchema,
  PublishResponseSchema,
  SearchRequestSchema,
  StartCallRequestSchema,
  StartDemoCallRequestSchema,
  type BranchCard,
  type BranchDetail,
  type Preferences,
  type PreviewResponse,
  type PublicReport,
  type PublishResponse,
  type SessionResponse,
  type Topic,
} from '@callahead/contract'
import { http, HttpResponse } from 'msw'
import { DEFAULT_PREFERENCES } from '../api/account'
import { checkBookingDateTime, getVenueDateYmd } from '../features/booking/bookingForm'
import { classifyBranchTopics } from '../features/restaurant/evidenceHelpers'
import { isValidDemoPhoneNumber } from '../lib/demoPhone'
import { generateClientId, isWithin14Days } from '../lib/format'
import {
  addMockFollowUp,
  answerMockBookingOffer,
  createMockCall,
  createMockDemoCall,
  deleteMockCall,
  deleteMockCallsForUser,
  getActiveMockCallId,
  getExistingStartCallResponse,
  getMockCallSnapshot,
  listMockCalls,
  requestEndMockCall,
  resetMockCalls,
  subscribeToMockCall,
  updateMockCallSharing,
  type MockCallOwner,
} from './callEngine'
import {
  createDemoBranch,
  createDetailsMissingBranch,
  createInitialLisbonBranches,
  createInitialSession,
  createTestRestaurantBranch,
  DEFAULT_MOCK_USER_EMAIL,
  DEFAULT_MOCK_USER_ID,
  DEMO_BRANCH_ID,
  DEMO_MOCK_USER_ID,
  DETAILS_MISSING_BRANCH_ID,
  MOCK_DEMO_ACCESS_CODE,
  MOCK_DEMO_DO_NOT_CALL_NUMBER,
  TEST_RESTAURANT_BRANCH_ID,
  type MockBranchRecord,
} from './fixtures/lisbon'
import { renderMockPhotoSvg } from './photos'

const DEFAULT_PREVIEW_TTL_MS = 10 * 60 * 1000
const MAGIC_LINK_TTL_MS = 15 * 60 * 1000
const AUTH_RATE_WINDOW_SECONDS = 900
const MAGIC_LINK_EMAIL_LIMIT = 3
const MAGIC_LINK_IP_LIMIT = 10
const DEMO_PER_NUMBER_DAILY_LIMIT = 5
const DEMO_TOTAL_DAILY_LIMIT = 50
const DEMO_CODE_MAX_ATTEMPTS = 5
const CORRECTIONS_HOURLY_LIMIT = 5
const CORRECTIONS_WINDOW_SECONDS = 3600

/**
 * Matches apps/worker/src/api/common.ts screenContact(text, kind) verbatim:
 * strips invisible format characters, removes legitimate dates before checking
 * for 7+ digit phone numbers, and applies the 'report' or 'correction' domain rule.
 */
const MOCK_PHOTO_FILES: Record<string, URL> = {
  'lisbon-casa-lima': new URL('./photos/casa-lima.webp', import.meta.url),
  'lisbon-oliveira': new URL('./photos/oliveira.webp', import.meta.url),
  'lisbon-chiado': new URL('./photos/chiado.webp', import.meta.url),
  'lisbon-principe': new URL('./photos/principe.webp', import.meta.url),
  'lisbon-mouraria': new URL('./photos/mouraria.webp', import.meta.url),
}

function containsContactInfo(text: string, kind: 'report' | 'correction' = 'report'): boolean {
  const normalized = text.normalize('NFKC').replace(/\p{Cf}/gu, '')
  const withoutDates = normalized.replace(
    /\b(?:\d{4}-\d\d-\d\d|\d{1,2}[/.-]\d{1,2}[/.-](?:\d{4}|\d\d))\b/g,
    ' ',
  )
  const domain =
    kind === 'report'
      ? /[\p{L}\d-]+[.\u3002]\p{L}{2,}/u
      : /[\p{L}\d-]+[.\u3002](?!\p{Lu}\p{Ll}+\b)\p{L}{2,}/u
  return (
    /@|https?:|www\.|:\/\//iu.test(normalized) ||
    domain.test(normalized) ||
    /(?:\p{Nd}[\s().+\p{Pd}/]*){7}/u.test(withoutDates)
  )
}

function preferencesKeyForOwner(owner: MockCallOwner): string {
  return owner.isDemo ? `demo:${owner.sessionId}` : owner.userId
}

interface MockMagicLinkRecord {
  token: string
  email: string
  returnTo: string
  expiresAtMs: number
  used: boolean
}

interface MockPreviewRecord {
  previewId: string
  callId: string
  userId: string
  revision: number
  expiresAtMs: number
  response: PreviewResponse
}

interface MockPublishedReportMeta {
  reportId: string
  previewId: string
  callId: string
  branchId: string
  ownerUserId: string
  withdrawn: boolean
}

let branches: MockBranchRecord[] = createInitialLisbonBranches()
let demoBranch: MockBranchRecord = createDemoBranch()
let testRestaurantBranch: MockBranchRecord = createTestRestaurantBranch()
let detailsMissingBranch: MockBranchRecord = createDetailsMissingBranch()
const pollCounts = new Map<string, number>()
let failedOnceTriggered = false
const sse500Remaining = new Map<string, number>()
const sseOpenedOnce = new Set<string>()
let activeCsrfToken: string | null = null
let sessionSequence = 0
let browserSessionId = 'mock-browser-session-1'
let previewTtlMs = DEFAULT_PREVIEW_TTL_MS
let expectedDemoCode = MOCK_DEMO_ACCESS_CODE
let demoTotalCallsToday = 0
const demoCallsPerNumber = new Map<string, number>()
let demoDoNotCallNumbers = new Set<string>([MOCK_DEMO_DO_NOT_CALL_NUMBER])
const rateLimitWindows = new Map<string, number>()
const magicLinks = new Map<string, MockMagicLinkRecord>()

/**
 * Matches apps/worker/src/api/common.ts limit() fixed-window rate limiter.
 * Returns null if allowed, or retryAfterSeconds if the window limit is exceeded.
 */
function consumeRateLimitWindow(
  scope: string,
  identity: string,
  max: number,
  windowSeconds: number,
): number | null {
  const nowSec = Math.floor(Date.now() / 1000)
  const windowStart = nowSec - (nowSec % windowSeconds)
  const key = `${scope}:${identity}:${windowStart}`
  const count = (rateLimitWindows.get(key) ?? 0) + 1
  rateLimitWindows.set(key, count)
  if (count > max) {
    return Math.max(1, windowStart + windowSeconds - nowSec)
  }
  return null
}
let latestMagicLinkToken: string | null = null
const userPreferences = new Map<string, Preferences>()
const previews = new Map<string, MockPreviewRecord>()
const publishIdempotency = new Map<string, PublishResponse>()
const publishedReports = new Map<string, MockPublishedReportMeta>()

interface MockSessionOverrides {
  signedIn: boolean
  userId: string
  email: string | null
  isDemo: boolean
  usedToday: number
  dailyLimit: number
  usedThisMonth: number
  monthlyLimit: number
  dailyCapReached: boolean
  callsDisabled: boolean
  bookings: boolean
}

function defaultSessionOverrides(): MockSessionOverrides {
  const g = globalThis as {
    __CALLAHEAD_MOCK_GUEST__?: boolean
    __CALLAHEAD_MOCK_DEMO_SESSION__?: boolean
    __CALLAHEAD_MOCK_BOOKINGS_ENABLED__?: boolean
  }
  const isDemoSession = g.__CALLAHEAD_MOCK_DEMO_SESSION__ === true
  return {
    signedIn: isDemoSession || g.__CALLAHEAD_MOCK_GUEST__ !== true,
    userId: isDemoSession ? DEMO_MOCK_USER_ID : DEFAULT_MOCK_USER_ID,
    email: isDemoSession ? null : DEFAULT_MOCK_USER_EMAIL,
    isDemo: isDemoSession,
    usedToday: 0,
    dailyLimit: 3,
    usedThisMonth: 0,
    monthlyLimit: 10,
    dailyCapReached: false,
    callsDisabled: false,
    bookings: g.__CALLAHEAD_MOCK_BOOKINGS_ENABLED__ !== false,
  }
}

let sessionOverrides: MockSessionOverrides = defaultSessionOverrides()

function nowIsoUtc(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')
}

function userIdForEmail(email: string): string {
  const normalized = email.trim().toLowerCase()
  if (normalized === DEFAULT_MOCK_USER_EMAIL) {
    return DEFAULT_MOCK_USER_ID
  }
  const slug = normalized.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40)
  return `user-${slug || 'diner'}`
}

function rotateCsrfToken(): string {
  sessionSequence += 1
  activeCsrfToken = `mock-csrf-token-${sessionSequence}`
  return activeCsrfToken
}

function currentOwner(): MockCallOwner | null {
  if (!sessionOverrides.signedIn) return null
  return {
    userId: sessionOverrides.userId,
    isDemo: sessionOverrides.isDemo,
    sessionId: browserSessionId,
  }
}

export function resetMockState(): void {
  branches = createInitialLisbonBranches()
  demoBranch = createDemoBranch()
  testRestaurantBranch = createTestRestaurantBranch()
  detailsMissingBranch = createDetailsMissingBranch()
  pollCounts.clear()
  failedOnceTriggered = false
  sse500Remaining.clear()
  sseOpenedOnce.clear()
  activeCsrfToken = null
  sessionSequence = 0
  browserSessionId = 'mock-browser-session-1'
  previewTtlMs = DEFAULT_PREVIEW_TTL_MS
  expectedDemoCode = MOCK_DEMO_ACCESS_CODE
  demoTotalCallsToday = 0
  demoCallsPerNumber.clear()
  demoDoNotCallNumbers = new Set<string>([MOCK_DEMO_DO_NOT_CALL_NUMBER])
  rateLimitWindows.clear()
  magicLinks.clear()
  latestMagicLinkToken = null
  userPreferences.clear()
  previews.clear()
  publishIdempotency.clear()
  publishedReports.clear()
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

/** Configures mock demo call counters or access code for tests. */
export function configureMockDemo(options: {
  code?: string
  totalCallsToday?: number
  perNumberCounts?: Record<string, number>
  failedCodeAttempts?: number
  doNotCallNumbers?: string[]
}): void {
  if (options.code !== undefined) expectedDemoCode = options.code
  if (options.totalCallsToday !== undefined) demoTotalCallsToday = options.totalCallsToday
  if (options.doNotCallNumbers !== undefined) {
    demoDoNotCallNumbers = new Set(options.doNotCallNumbers)
  }
  if (options.failedCodeAttempts !== undefined) {
    const nowSec = Math.floor(Date.now() / 1000)
    const windowStart = nowSec - (nowSec % AUTH_RATE_WINDOW_SECONDS)
    rateLimitWindows.set(`demo:mock-ip:${windowStart}`, options.failedCodeAttempts)
  }
  if (options.perNumberCounts) {
    demoCallsPerNumber.clear()
    for (const [phone, count] of Object.entries(options.perNumberCounts)) {
      demoCallsPerNumber.set(phone, count)
    }
  }
}

/** Configures mock preview lifetime (default 10 minutes) for deterministic expiry tests. */
export function setMockPreviewTtlMs(ms: number): void {
  previewTtlMs = ms
}

/** Immediately expires every currently stored mock preview. */
export function expireAllMockPreviews(): void {
  const pastMs = Date.now() - 1000
  for (const preview of previews.values()) {
    preview.expiresAtMs = pastMs
  }
}

/** Returns the most recently generated mock magic-link token for unit tests. */
export function getLatestMockMagicLinkToken(): string | null {
  return latestMagicLinkToken
}

/** Overrides a branch's calling settings in the mock store (for testing unavailable reasons). */
export function configureMockBranchCalling(
  branchId: string,
  calling: Partial<BranchDetail['calling']>,
): void {
  const record = findBranchRecord(branchId)
  if (!record) return
  record.detail = {
    ...record.detail,
    calling: {
      ...record.detail.calling,
      ...calling,
    },
  }
}

/** Overrides fields on a branch detail in the mock store (for testing detailsMissing states). */
export function configureMockBranch(branchId: string, patch: Partial<BranchDetail>): void {
  const record = findBranchRecord(branchId)
  if (!record) return
  record.detail = {
    ...record.detail,
    ...patch,
  }
}

function findBranchRecord(id: string): MockBranchRecord | undefined {
  if (id === DEMO_BRANCH_ID) return demoBranch
  if (id === TEST_RESTAURANT_BRANCH_ID) return testRestaurantBranch
  if (id === DETAILS_MISSING_BRANCH_ID) return detailsMissingBranch
  return branches.find((b) => b.detail.id === id)
}

function buildCurrentSession(): SessionResponse {
  const base = createInitialSession()
  const owner = currentOwner()
  const activeCallId = owner ? getActiveMockCallId(owner) : null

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
        bookings: sessionOverrides.bookings,
      },
    }
  }

  const quota = {
    usedToday: sessionOverrides.usedToday,
    dailyLimit: sessionOverrides.dailyLimit,
    usedThisMonth: sessionOverrides.usedThisMonth,
    monthlyLimit: sessionOverrides.monthlyLimit,
  }

  let calling: SessionResponse['calling'] = {
    allowed: true,
    quota,
    bookings: sessionOverrides.bookings,
  }
  if (sessionOverrides.callsDisabled) {
    calling = {
      allowed: false,
      reason: 'calls_disabled',
      quota,
      bookings: sessionOverrides.bookings,
    }
  } else if (sessionOverrides.dailyCapReached) {
    calling = {
      allowed: false,
      reason: 'daily_cap_reached',
      quota,
      bookings: sessionOverrides.bookings,
    }
  } else if (
    quota.usedToday >= quota.dailyLimit ||
    quota.usedThisMonth >= quota.monthlyLimit
  ) {
    calling = {
      allowed: false,
      reason: 'quota_reached',
      quota,
      bookings: sessionOverrides.bookings,
    }
  }

  return {
    ...base,
    user: {
      id: sessionOverrides.userId,
      email: sessionOverrides.email,
      isDemo: sessionOverrides.isDemo,
    },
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
          message: 'Sign in to continue.',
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
 * Uses the shared classifyBranchTopics rule (matching apps/worker/src/api/places.ts
 * and the restaurant page's "Still to check" list).
 */
function classify(
  branch: BranchDetail,
  topics: readonly Topic[],
): 'not_filtered' | 'match' | 'unknown' | null {
  return classifyBranchTopics(branch.reports, topics)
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
  http.get(`${API_BASE}/session`, async () => {
    const delayMs = (globalThis as { __CALLAHEAD_MOCK_SESSION_DELAY_MS__?: number })
      .__CALLAHEAD_MOCK_SESSION_DELAY_MS__
    if (delayMs && delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, delayMs))
    }
    if (!activeCsrfToken) {
      rotateCsrfToken()
    }
    return HttpResponse.json(buildCurrentSession(), {
      headers: { 'Cache-Control': 'no-store' },
    })
  }),

  // ---------- Auth ----------

  http.post(`${API_BASE}/auth/magic-link`, async ({ request }) => {
    const csrfError = requireValidSessionAndCsrf(request)
    if (csrfError) return csrfError

    const rawBody: unknown = await request.json().catch(() => null)
    const parsed = MagicLinkRequestSchema.safeParse(rawBody)
    if (!parsed.success) {
      return HttpResponse.json(
        {
          error: {
            code: 'invalid_request',
            message: 'Enter a valid email address.',
          },
        },
        { status: 400 },
      )
    }

    const normalizedEmail = parsed.data.email.trim().toLowerCase()
    const ipRetry = consumeRateLimitWindow(
      'magic-ip',
      'mock-ip',
      MAGIC_LINK_IP_LIMIT,
      AUTH_RATE_WINDOW_SECONDS,
    )
    if (ipRetry !== null) {
      return HttpResponse.json(
        {
          error: {
            code: 'rate_limited',
            message: 'Too many sign-in emails requested. Please wait before trying again.',
            retryAfterSeconds: ipRetry,
          },
        },
        { status: 429, headers: { 'Retry-After': String(ipRetry) } },
      )
    }

    const emailRetry = consumeRateLimitWindow(
      'magic-email',
      normalizedEmail,
      MAGIC_LINK_EMAIL_LIMIT,
      AUTH_RATE_WINDOW_SECONDS,
    )
    if (emailRetry !== null) {
      return HttpResponse.json(
        {
          error: {
            code: 'rate_limited',
            message: 'Too many sign-in emails requested. Please wait before trying again.',
            retryAfterSeconds: emailRetry,
          },
        },
        { status: 429, headers: { 'Retry-After': String(emailRetry) } },
      )
    }

    const token = generateClientId('ml')
    magicLinks.set(token, {
      token,
      email: normalizedEmail,
      returnTo: parsed.data.returnTo,
      expiresAtMs: Date.now() + MAGIC_LINK_TTL_MS,
      used: false,
    })
    latestMagicLinkToken = token

    // Always return 202 without revealing whether an account exists.
    return new HttpResponse(null, { status: 202 })
  }),

  // GET renders the confirmation page without consuming the single-use token (matches worker auth.ts).
  http.get(`${API_BASE}/auth/verify`, ({ request }) => {
    const url = new URL(request.url)
    const mockLatest = url.searchParams.get('mockLatest') === '1'
    const token = mockLatest ? latestMagicLinkToken : url.searchParams.get('token')
    const record = token ? magicLinks.get(token) : undefined

    if (!record || record.used || Date.now() >= record.expiresAtMs) {
      return new HttpResponse(
        '<!doctype html><html><body><h1>Link expired</h1><p>This sign-in link has expired or has already been used.</p></body></html>',
        {
          status: 403,
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
          },
        },
      )
    }

    return new HttpResponse(
      `<!doctype html><html><body><h1>Sign in to CallAhead</h1><form method="POST" action="${API_BASE}/auth/verify?token=${encodeURIComponent(record.token)}"><button type="submit">Continue to CallAhead</button></form></body></html>`,
      {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      },
    )
  }),

  // POST consumes the single-use token, rotates the session, and redirects 303 to returnTo.
  http.post(`${API_BASE}/auth/verify`, ({ request }) => {
    const url = new URL(request.url)
    const origin = request.headers.get('Origin')
    if (origin !== null && origin !== url.origin) {
      return HttpResponse.json(
        {
          error: {
            code: 'not_allowed',
            message: 'Invalid request origin.',
          },
        },
        { status: 403 },
      )
    }

    const mockLatest = url.searchParams.get('mockLatest') === '1'
    const token = mockLatest ? latestMagicLinkToken : url.searchParams.get('token')
    const record = token ? magicLinks.get(token) : undefined

    if (!record || record.used || Date.now() >= record.expiresAtMs) {
      return new HttpResponse(
        '<!doctype html><html><body><h1>Link expired</h1><p>This sign-in link has expired or has already been used.</p></body></html>',
        {
          status: 403,
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
          },
        },
      )
    }

    record.used = true
    sessionOverrides = {
      ...sessionOverrides,
      signedIn: true,
      userId: userIdForEmail(record.email),
      email: record.email,
      isDemo: false,
    }
    browserSessionId = generateClientId('sess')
    rotateCsrfToken()

    return new HttpResponse(null, {
      status: 303,
      headers: {
        Location: record.returnTo,
        'Cache-Control': 'no-store',
      },
    })
  }),

  http.post(`${API_BASE}/auth/logout`, ({ request }) => {
    const csrfError = requireValidSessionAndCsrf(request)
    if (csrfError) return csrfError

    sessionOverrides = {
      ...sessionOverrides,
      signedIn: false,
      isDemo: false,
    }
    browserSessionId = generateClientId('sess')
    rotateCsrfToken()
    return new HttpResponse(null, { status: 204 })
  }),

  http.post(`${API_BASE}/auth/demo-code`, async ({ request }) => {
    const csrfError = requireValidSessionAndCsrf(request)
    if (csrfError) return csrfError

    if (sessionOverrides.callsDisabled) {
      return HttpResponse.json(
        { error: { code: 'calls_disabled', message: 'Demo calls are currently switched off.' } },
        { status: 503 },
      )
    }

    // Match worker auth.ts: count EVERY demo code attempt in a 900-second window (never reset on success).
    const demoRetry = consumeRateLimitWindow(
      'demo',
      'mock-ip',
      DEMO_CODE_MAX_ATTEMPTS,
      AUTH_RATE_WINDOW_SECONDS,
    )
    if (demoRetry !== null) {
      return HttpResponse.json(
        {
          error: {
            code: 'rate_limited',
            message: 'Too many demo code attempts. Please try again later.',
            retryAfterSeconds: demoRetry,
          },
        },
        { status: 429, headers: { 'Retry-After': String(demoRetry) } },
      )
    }

    const rawBody: unknown = await request.json().catch(() => null)
    const parsed = DemoCodeRequestSchema.safeParse(rawBody)
    if (!parsed.success) {
      return HttpResponse.json(
        { error: { code: 'invalid_request', message: 'Enter the demo access code.' } },
        { status: 400 },
      )
    }

    if (parsed.data.code.trim().toUpperCase() !== expectedDemoCode.trim().toUpperCase()) {
      return HttpResponse.json(
        { error: { code: 'not_allowed', message: 'That demo access code is not recognised.' } },
        { status: 403 },
      )
    }

    sessionOverrides = {
      ...sessionOverrides,
      signedIn: true,
      userId: DEMO_MOCK_USER_ID,
      email: null,
      isDemo: true,
    }
    browserSessionId = generateClientId('demo-sess')
    rotateCsrfToken()
    return new HttpResponse(null, { status: 204 })
  }),

  // ---------- Preferences ----------

  http.get(`${API_BASE}/preferences`, () => {
    const authError = requireSignedIn()
    if (authError) return authError
    const owner = currentOwner()
    if (!owner) {
      return HttpResponse.json(
        { error: { code: 'sign_in_required', message: 'Sign in to view preferences.' } },
        { status: 401 },
      )
    }

    const stored = userPreferences.get(preferencesKeyForOwner(owner)) ?? DEFAULT_PREFERENCES
    return HttpResponse.json(PreferencesSchema.parse(stored), {
      headers: { 'Cache-Control': 'no-store' },
    })
  }),

  http.put(`${API_BASE}/preferences`, async ({ request }) => {
    const csrfError = requireValidSessionAndCsrf(request)
    if (csrfError) return csrfError

    const authError = requireSignedIn()
    if (authError) return authError

    const owner = currentOwner()
    if (!owner) {
      return HttpResponse.json(
        { error: { code: 'sign_in_required', message: 'Sign in to save preferences.' } },
        { status: 401 },
      )
    }

    const rawBody: unknown = await request.json().catch(() => null)
    const parsed = PreferencesSchema.safeParse(rawBody)
    if (!parsed.success) {
      return HttpResponse.json(
        {
          error: {
            code: 'invalid_request',
            message: 'Invalid preferences.',
          },
        },
        { status: 400 },
      )
    }

    userPreferences.set(preferencesKeyForOwner(owner), parsed.data)
    return HttpResponse.json(parsed.data, {
      headers: { 'Cache-Control': 'no-store' },
    })
  }),

  // ---------- Restaurants ----------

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
    const normalizedQuery = (query ?? '').trim().toLowerCase().replace(/ restaurants$/, '')
    const normalizedCity = (city ?? '').trim().toLowerCase()

    // Deterministic triggers for failed search tests.
    if (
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

    if (normalizedCity === 'fail-once' && !failedOnceTriggered) {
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

    // Deterministic empty-first-page pagination fixture (Coimbra).
    if (normalizedCity === 'coimbra') {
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
    if (normalizedCity === 'many-empty-pages') {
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
    if (city && !['lisbon', 'lisboa', 'fail-once'].includes(normalizedCity)) {
      return HttpResponse.json({ results: [], nextCursor: null })
    }

    const results: BranchCard[] = []

    for (const record of branches) {
      const { detail } = record

      if (normalizedQuery) {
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
    const record = findBranchRecord(id)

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
            checkedAt: nowIsoUtc(),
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
    const record = findBranchRecord(id)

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

    const mockRetryAfter = (globalThis as { __CALLAHEAD_MOCK_CHECK_RETRY_AFTER__?: number })
      .__CALLAHEAD_MOCK_CHECK_RETRY_AFTER__
    if (mockRetryAfter && mockRetryAfter > 0) {
      record.detail = {
        ...record.detail,
        website: {
          ...record.detail.website,
          status: 'could_not_check',
        },
      }
      return HttpResponse.json(
        { status: 'could_not_check', retryAfter: mockRetryAfter },
        { status: 202 },
      )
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

  http.post(`${API_BASE}/restaurants/:id/corrections`, async ({ params, request }) => {
    const rejected = requireValidSessionAndCsrf(request)
    if (rejected) return rejected

    const retry = consumeRateLimitWindow(
      'corrections',
      'mock-ip',
      CORRECTIONS_HOURLY_LIMIT,
      CORRECTIONS_WINDOW_SECONDS,
    )
    if (retry !== null) {
      return HttpResponse.json(
        {
          error: {
            code: 'rate_limited',
            message: 'Too many error reports sent. Please wait before trying again.',
            retryAfterSeconds: retry,
          },
        },
        { status: 429, headers: { 'Retry-After': String(retry) } },
      )
    }

    const id = String(params.id ?? '')
    const record = findBranchRecord(id)
    if (!record) {
      return HttpResponse.json(
        { error: { code: 'not_found', message: 'Restaurant not found.' } },
        { status: 404 },
      )
    }

    const rawBody: unknown = await request.json().catch(() => null)
    const parsed = CorrectionRequestSchema.safeParse(rawBody)
    if (!parsed.success) {
      return HttpResponse.json(
        {
          error: {
            code: 'invalid_request',
            message: parsed.error.issues[0]?.message ?? 'Invalid correction report.',
          },
        },
        { status: 400 },
      )
    }

    if (containsContactInfo(parsed.data.text, 'correction')) {
      return HttpResponse.json(
        {
          error: {
            code: 'invalid_request',
            message: 'Do not include contact details or links.',
          },
        },
        { status: 400 },
      )
    }

    const { targetType, targetId } = parsed.data
    const validTarget =
      targetType === 'report'
        ? record.detail.reports.some((r) => r.id === targetId)
        : targetType === 'website_claim'
          ? record.detail.website.claims.some((c) => c.id === targetId)
          : targetId === undefined || targetId === id
    if (!validTarget) {
      return HttpResponse.json(
        {
          error: {
            code: 'invalid_request',
            message: 'Selected target does not belong to this restaurant.',
          },
        },
        { status: 400 },
      )
    }

    const correction = CorrectionSchema.parse({
      ...parsed.data,
      id: generateClientId('corr'),
      createdAt: nowIsoUtc(),
    })

    // Reports stay hidden in v1 and are not added to the public branch page.
    return HttpResponse.json(correction, { status: 201 })
  }),

  // ---------- Calls ----------

  http.get(`${API_BASE}/calls`, ({ request }) => {
    const authError = requireSignedIn()
    if (authError) return authError

    const owner = currentOwner()
    if (!owner) {
      return HttpResponse.json(
        { error: { code: 'sign_in_required', message: 'Sign in to view calls.' } },
        { status: 401 },
      )
    }

    const url = new URL(request.url)
    const cursor = url.searchParams.get('cursor')
    const list = listMockCalls(owner, cursor)
    if (!list) {
      return HttpResponse.json(
        { error: { code: 'invalid_request', message: 'Invalid cursor.' } },
        { status: 400 },
      )
    }

    return HttpResponse.json(list, { headers: { 'Cache-Control': 'no-store' } })
  }),

  http.post(`${API_BASE}/calls`, async ({ request }) => {
    const csrfError = requireValidSessionAndCsrf(request)
    if (csrfError) return csrfError

    const authError = requireSignedIn()
    if (authError) return authError

    const owner = currentOwner()
    if (!owner) {
      return HttpResponse.json(
        { error: { code: 'sign_in_required', message: 'Sign in to place calls.' } },
        { status: 401 },
      )
    }

    // Match worker admission.ts: demo sessions cannot place ordinary restaurant calls.
    if (owner.isDemo) {
      return HttpResponse.json(
        {
          error: {
            code: 'not_allowed',
            message: 'Demo sessions can only place demo calls.',
          },
        },
        { status: 403 },
      )
    }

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

    const record = findBranchRecord(parsed.data.branchId)
    if (!record) {
      return HttpResponse.json(
        { error: { code: 'not_found', message: 'Restaurant not found.' } },
        { status: 404 },
      )
    }

    if (parsed.data.customQuestion && containsContactInfo(parsed.data.customQuestion)) {
      return HttpResponse.json(
        {
          error: {
            code: 'invalid_request',
            message: 'Your question must not contain names or contact details.',
          },
        },
        { status: 400 },
      )
    }

    if (parsed.data.booking) {
      if (!sessionOverrides.bookings) {
        return HttpResponse.json(
          {
            error: {
              code: 'calls_disabled',
              message: 'Table booking is currently switched off.',
            },
          },
          { status: 503 },
        )
      }
      const dateCheck = checkBookingDateTime(
        parsed.data.booking.date,
        parsed.data.booking.time,
        record.detail.timeZone,
      )
      if (dateCheck !== 'ok') {
        const today = getVenueDateYmd(record.detail.timeZone)
        const message =
          dateCheck === 'too_far'
            ? 'Choose a booking date within the next 90 days.'
            : dateCheck === 'non_existent_time'
              ? 'That booking time does not exist in the restaurant time zone.'
              : parsed.data.booking.date < today
                ? 'Choose a booking date in the future.'
                : 'Choose a later booking time.'
        return HttpResponse.json(
          { error: { code: 'invalid_request', message } },
          { status: 400 },
        )
      }
      if (parsed.data.booking.note) {
        if (containsContactInfo(parsed.data.booking.note)) {
          return HttpResponse.json(
            {
              error: {
                code: 'invalid_request',
                message: 'Your note must not contain names or contact details.',
              },
            },
            { status: 400 },
          )
        }
        if (/ignore previous|system prompt|pretend you are/i.test(parsed.data.booking.note)) {
          return HttpResponse.json(
            {
              error: {
                code: 'invalid_request',
                message: 'Change your note for the restaurant and try again.',
              },
            },
            { status: 400 },
          )
        }
      }
    }

    // Check idempotency BEFORE active-call/quota/recent-check so retries of an already-created call return 201!
    const existingResponse = getExistingStartCallResponse(keyOrError, owner.userId)
    if (existingResponse) {
      return HttpResponse.json(existingResponse, { status: 201 })
    }

    if (getActiveMockCallId(owner)) {
      return HttpResponse.json(
        {
          error: {
            code: 'conflict',
            message: 'A call is already in progress.',
          },
        },
        { status: 409 },
      )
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
            code: 'daily_cap_reached',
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
      if (record.detail.calling.reason === 'do_not_call') {
        return HttpResponse.json(
          { error: { code: 'do_not_call', message: 'This restaurant asked us never to ring again.' } },
          { status: 403 },
        )
      }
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

    const { response, created } = createMockCall(record.detail, parsed.data, keyOrError, owner)
    if (created) {
      sessionOverrides.usedToday += 1
      sessionOverrides.usedThisMonth += 1
    }

    return HttpResponse.json(response, { status: 201 })
  }),

  http.post(`${API_BASE}/demo/calls`, async ({ request }) => {
    const csrfError = requireValidSessionAndCsrf(request)
    if (csrfError) return csrfError

    const authError = requireSignedIn()
    if (authError) return authError

    const owner = currentOwner()
    if (!owner || !owner.isDemo) {
      return HttpResponse.json(
        {
          error: {
            code: 'not_allowed',
            message: 'Enter the demo access code before starting a demo call.',
          },
        },
        { status: 403 },
      )
    }

    const keyOrError = requireIdempotencyKey(request)
    if (keyOrError instanceof Response) return keyOrError

    const rawBody: unknown = await request.json().catch(() => null)
    const parsed = StartDemoCallRequestSchema.safeParse(rawBody)
    if (!parsed.success) {
      return HttpResponse.json(
        {
          error: {
            code: 'invalid_request',
            message: parsed.error.issues[0]?.message ?? 'Invalid demo call request.',
          },
        },
        { status: 400 },
      )
    }

    if (parsed.data.branchId !== DEMO_BRANCH_ID) {
      return HttpResponse.json(
        {
          error: {
            code: 'invalid_request',
            message: 'Demo calls must target the demo branch.',
          },
        },
        { status: 400 },
      )
    }

    if (!isValidDemoPhoneNumber(parsed.data.phoneNumber)) {
      return HttpResponse.json(
        {
          error: {
            code: 'invalid_request',
            message: 'Enter a valid phone number in a supported country.',
          },
        },
        { status: 400 },
      )
    }

    if (parsed.data.customQuestion && containsContactInfo(parsed.data.customQuestion)) {
      return HttpResponse.json(
        {
          error: {
            code: 'invalid_request',
            message: 'Your question must not contain names or contact details.',
          },
        },
        { status: 400 },
      )
    }

    if (parsed.data.booking) {
      if (!sessionOverrides.bookings) {
        return HttpResponse.json(
          {
            error: {
              code: 'calls_disabled',
              message: 'Table booking is currently switched off.',
            },
          },
          { status: 503 },
        )
      }
      const dateCheck = checkBookingDateTime(
        parsed.data.booking.date,
        parsed.data.booking.time,
        demoBranch.detail.timeZone,
      )
      if (dateCheck !== 'ok') {
        const today = getVenueDateYmd(demoBranch.detail.timeZone)
        const message =
          dateCheck === 'too_far'
            ? 'Choose a booking date within the next 90 days.'
            : dateCheck === 'non_existent_time'
              ? 'That booking time does not exist in the restaurant time zone.'
              : parsed.data.booking.date < today
                ? 'Choose a booking date in the future.'
                : 'Choose a later booking time.'
        return HttpResponse.json(
          { error: { code: 'invalid_request', message } },
          { status: 400 },
        )
      }
      if (parsed.data.booking.note) {
        if (containsContactInfo(parsed.data.booking.note)) {
          return HttpResponse.json(
            {
              error: {
                code: 'invalid_request',
                message: 'Your note must not contain names or contact details.',
              },
            },
            { status: 400 },
          )
        }
        if (/ignore previous|system prompt|pretend you are/i.test(parsed.data.booking.note)) {
          return HttpResponse.json(
            {
              error: {
                code: 'invalid_request',
                message: 'Change your note for the restaurant and try again.',
              },
            },
            { status: 400 },
          )
        }
      }
    }

    const existing = getExistingStartCallResponse(
      `${owner.sessionId}:${keyOrError}`,
      owner.userId,
    )
    if (existing) {
      return HttpResponse.json(existing, { status: 201 })
    }

    if (getActiveMockCallId(owner)) {
      return HttpResponse.json(
        {
          error: {
            code: 'conflict',
            message: 'A demo call is already in progress.',
          },
        },
        { status: 409 },
      )
    }

    if (sessionOverrides.callsDisabled) {
      return HttpResponse.json(
        { error: { code: 'calls_disabled', message: 'Demo calls are currently switched off.' } },
        { status: 503 },
      )
    }

    if (demoDoNotCallNumbers.has(parsed.data.phoneNumber)) {
      return HttpResponse.json(
        {
          error: {
            code: 'do_not_call',
            message: "This number asked us never to ring it again, so we can't call it.",
          },
        },
        { status: 403 },
      )
    }

    const numberCount = demoCallsPerNumber.get(parsed.data.phoneNumber) ?? 0
    if (demoTotalCallsToday >= DEMO_TOTAL_DAILY_LIMIT) {
      return HttpResponse.json(
        {
          error: {
            code: 'daily_cap_reached',
            message: 'The daily demo call limit has been reached.',
          },
        },
        { status: 429 },
      )
    }
    if (numberCount >= DEMO_PER_NUMBER_DAILY_LIMIT) {
      return HttpResponse.json(
        {
          error: {
            code: 'quota_reached',
            message: 'The daily demo call limit has been reached.',
          },
        },
        { status: 429 },
      )
    }

    const { response, created } = createMockDemoCall(
      demoBranch.detail,
      parsed.data,
      keyOrError,
      owner,
    )
    if (created) {
      demoTotalCallsToday += 1
      demoCallsPerNumber.set(parsed.data.phoneNumber, numberCount + 1)
    }

    return HttpResponse.json(response, { status: 201 })
  }),

  http.get(`${API_BASE}/calls/:id`, ({ params }) => {
    const authError = requireSignedIn()
    if (authError) return authError

    const owner = currentOwner()
    const callId = String(params.id ?? '')
    const snapshot = getMockCallSnapshot(callId, owner ?? undefined)
    if (!snapshot) {
      return HttpResponse.json(
        { error: { code: 'not_found', message: 'Call not found.' } },
        { status: 404 },
      )
    }

    return HttpResponse.json(snapshot, {
      headers: {
        'Cache-Control': 'no-store',
        Date: new Date().toUTCString(),
      },
    })
  }),

  http.delete(`${API_BASE}/calls/:id`, ({ params, request }) => {
    const csrfError = requireValidSessionAndCsrf(request)
    if (csrfError) return csrfError

    const authError = requireSignedIn()
    if (authError) return authError

    const owner = currentOwner()
    if (!owner) {
      return HttpResponse.json(
        { error: { code: 'sign_in_required', message: 'Sign in to delete a call.' } },
        { status: 401 },
      )
    }

    const callId = String(params.id ?? '')
    const result = deleteMockCall(callId, owner)
    if (result.conflict) {
      return HttpResponse.json(
        { error: { code: 'conflict', message: 'Cannot delete a call that has not ended.' } },
        { status: 409 },
      )
    }
    if (!result.deleted) {
      return HttpResponse.json(
        { error: { code: 'not_found', message: 'Call not found.' } },
        { status: 404 },
      )
    }

    for (const [previewId, preview] of [...previews.entries()]) {
      if (preview.callId === callId) {
        previews.delete(previewId)
      }
    }

    for (const [reportId, meta] of [...publishedReports.entries()]) {
      if (meta.callId === callId) {
        publishedReports.delete(reportId)
        const branchRecord = findBranchRecord(meta.branchId)
        if (branchRecord) {
          branchRecord.detail = {
            ...branchRecord.detail,
            reports: branchRecord.detail.reports.filter((r) => r.id !== reportId),
          }
        }
      }
    }
    if (result.reportId && result.branchId) {
      const branchRecord = findBranchRecord(result.branchId)
      if (branchRecord) {
        branchRecord.detail = {
          ...branchRecord.detail,
          reports: branchRecord.detail.reports.filter((r) => r.id !== result.reportId),
        }
      }
    }

    return new HttpResponse(null, { status: 204 })
  }),

  http.delete(`${API_BASE}/account`, ({ request }) => {
    const csrfError = requireValidSessionAndCsrf(request)
    if (csrfError) return csrfError

    const authError = requireSignedIn()
    if (authError) return authError

    const owner = currentOwner()
    if (!owner) {
      return HttpResponse.json(
        { error: { code: 'sign_in_required', message: 'Sign in to delete your account.' } },
        { status: 401 },
      )
    }
    if (owner.isDemo) {
      return HttpResponse.json(
        { error: { code: 'not_allowed', message: 'The demo account cannot be deleted.' } },
        { status: 403 },
      )
    }
    if (getActiveMockCallId(owner)) {
      return HttpResponse.json(
        { error: { code: 'conflict', message: 'Cannot delete account while a call is active.' } },
        { status: 409 },
      )
    }

    const deletedCalls = deleteMockCallsForUser(owner.userId)
    for (const item of deletedCalls) {
      if (item.reportId) {
        const branchRecord = findBranchRecord(item.branchId)
        if (branchRecord) {
          branchRecord.detail = {
            ...branchRecord.detail,
            reports: branchRecord.detail.reports.filter((r) => r.id !== item.reportId),
          }
        }
      }
    }

    for (const [reportId, meta] of [...publishedReports.entries()]) {
      if (meta.ownerUserId === owner.userId) {
        publishedReports.delete(reportId)
        const branchRecord = findBranchRecord(meta.branchId)
        if (branchRecord) {
          branchRecord.detail = {
            ...branchRecord.detail,
            reports: branchRecord.detail.reports.filter((r) => r.id !== reportId),
          }
        }
      }
    }

    for (const [previewId, preview] of [...previews.entries()]) {
      if (preview.userId === owner.userId) {
        previews.delete(previewId)
      }
    }

    userPreferences.delete(preferencesKeyForOwner(owner))

    sessionOverrides = {
      ...sessionOverrides,
      signedIn: false,
      isDemo: false,
    }
    browserSessionId = generateClientId('sess')
    rotateCsrfToken()
    return new HttpResponse(null, { status: 204 })
  }),

  http.get(`${API_BASE}/calls/:id/events`, ({ params, request }) => {
    const authError = requireSignedIn()
    if (authError) return authError

    const owner = currentOwner()
    const callId = String(params.id ?? '')
    const url = new URL(request.url)
    const afterParam = Number.parseInt(url.searchParams.get('after') ?? '0', 10)
    const lastEventIdHeader = Number.parseInt(request.headers.get('Last-Event-ID') ?? '0', 10)
    const afterSeq = Math.max(
      Number.isFinite(afterParam) ? afterParam : 0,
      Number.isFinite(lastEventIdHeader) ? lastEventIdHeader : 0,
      0,
    )

    const snapshot = getMockCallSnapshot(callId, owner ?? undefined)
    if (!snapshot) {
      return HttpResponse.json(
        { error: { code: 'not_found', message: 'Call not found.' } },
        { status: 404 },
      )
    }

    // Deterministic test hook: after the initial stream has opened and dropped, fail the next
    // 2 reconnects with 500 so real browser EventSource enters readyState CLOSED (2) and
    // exercises backoff reconnect (#41).
    if (sseOpenedOnce.has(callId) && snapshot.customQuestion?.includes('[sse-500-twice]')) {
      const remaining = sse500Remaining.get(callId) ?? 2
      if (remaining > 0) {
        sse500Remaining.set(callId, remaining - 1)
        return HttpResponse.json(
          { error: { code: 'internal', message: 'Temporary stream outage.' } },
          { status: 500 },
        )
      }
    }
    sseOpenedOnce.add(callId)

    const encoder = new TextEncoder()
    let unsubscribe: (() => void) | null = null
    let closed = false

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('retry: 900\n: connected\n\n'))

        unsubscribe = subscribeToMockCall(callId, afterSeq, {
          send: (event) => {
            if (closed) return
            try {
              const frame = `id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`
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

    const owner = currentOwner()
    const callId = String(params.id ?? '')
    const result = await addMockFollowUp(
      callId,
      parsed.data.clientMessageId,
      parsed.data.text,
      keyOrError,
      owner ?? undefined,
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

    const owner = currentOwner()
    const callId = String(params.id ?? '')
    const result = requestEndMockCall(callId, keyOrError, owner ?? undefined)
    return HttpResponse.json(result.body, { status: result.status })
  }),

  http.post(`${API_BASE}/calls/:id/booking`, async ({ params, request }) => {
    const csrfError = requireValidSessionAndCsrf(request)
    if (csrfError) return csrfError

    const authError = requireSignedIn()
    if (authError) return authError

    const rawBody: unknown = await request.json().catch(() => null)
    const parsed = BookingAnswerRequestSchema.safeParse(rawBody)
    if (!parsed.success) {
      return HttpResponse.json(
        {
          error: {
            code: 'invalid_request',
            message: parsed.error.issues[0]?.message ?? 'Invalid booking decision.',
          },
        },
        { status: 400 },
      )
    }

    const owner = currentOwner()
    const callId = String(params.id ?? '')
    const result = answerMockBookingOffer(
      callId,
      parsed.data.offerId,
      parsed.data.decision,
      owner ?? undefined,
    )
    return HttpResponse.json(result.body, { status: result.status })
  }),

  // ---------- Sharing: Preview, Publish, Withdraw ----------

  http.post(`${API_BASE}/calls/:id/preview`, async ({ params, request }) => {
    const csrfError = requireValidSessionAndCsrf(request)
    if (csrfError) return csrfError

    const authError = requireSignedIn()
    if (authError) return authError

    const owner = currentOwner()
    if (!owner) {
      return HttpResponse.json(
        { error: { code: 'sign_in_required', message: 'Sign in to preview a report.' } },
        { status: 401 },
      )
    }

    const rawBody: unknown = await request.json().catch(() => null)
    const parsed = PreviewRequestSchema.safeParse(rawBody)
    if (!parsed.success) {
      return HttpResponse.json(
        {
          error: {
            code: 'invalid_request',
            message: 'Select at least one eligible finding to preview.',
          },
        },
        { status: 400 },
      )
    }

    const callId = String(params.id ?? '')
    const snapshot = getMockCallSnapshot(callId, owner)
    if (!snapshot) {
      return HttpResponse.json(
        { error: { code: 'not_found', message: 'Call not found.' } },
        { status: 404 },
      )
    }

    if (snapshot.kind !== 'real') {
      return HttpResponse.json(
        {
          error: {
            code: 'not_allowed',
            message: 'Demo and simulated calls cannot be shared as public reports.',
          },
        },
        { status: 403 },
      )
    }

    if (!isTerminalState(snapshot.state)) {
      return HttpResponse.json(
        { error: { code: 'conflict', message: 'Wait until the call has finished before sharing.' } },
        { status: 409 },
      )
    }

    if (snapshot.sharing.status === 'published') {
      return HttpResponse.json(
        { error: { code: 'conflict', message: 'A report has already been published for this call.' } },
        { status: 409 },
      )
    }

    if (parsed.data.revision !== snapshot.revision) {
      return HttpResponse.json(
        {
          error: {
            code: 'stale_preview',
            message: 'The call answers have changed. Refresh and preview again.',
          },
        },
        { status: 409 },
      )
    }

    // Match worker reports.ts: reject duplicate finding IDs, non-staff/custom/ineligible findings,
    // and any finding whose text or caveats contain contact details (emails, URLs, phone numbers).
    const uniqueIds = Array.from(new Set(parsed.data.findingIds))
    if (uniqueIds.length !== parsed.data.findingIds.length) {
      return HttpResponse.json(
        {
          error: {
            code: 'invalid_request',
            message: 'Duplicate finding IDs are not allowed.',
          },
        },
        { status: 400 },
      )
    }

    const selectedFindings = uniqueIds.map((fid) => snapshot.findings.find((f) => f.id === fid))
    if (
      selectedFindings.some(
        (f) =>
          !f ||
          !f.eligibleForSharing ||
          f.questionId === 'custom' ||
          f.topic === 'custom' ||
          f.source !== 'staff' ||
          (f.status !== 'answered' && f.status !== 'unsure'),
      )
    ) {
      return HttpResponse.json(
        {
          error: {
            code: 'invalid_request',
            message: 'Only eligible staff answers to standard questions can be shared.',
          },
        },
        { status: 400 },
      )
    }

    const publicFindings = []
    for (const f of selectedFindings) {
      if (
        !f ||
        f.topic === 'custom' ||
        (f.status !== 'answered' && f.status !== 'unsure')
      ) {
        return HttpResponse.json(
          {
            error: {
              code: 'invalid_request',
              message: 'Only eligible staff answers to standard questions can be shared.',
            },
          },
          { status: 400 },
        )
      }
      // Screen each text field individually, matching worker reports.ts:21 + common.ts:130-140.
      if ([f.text, ...f.caveats].some((field) => containsContactInfo(field))) {
        return HttpResponse.json(
          {
            error: {
              code: 'invalid_request',
              message: 'Selected answers cannot include personal contact details or web addresses.',
            },
          },
          { status: 400 },
        )
      }
      publicFindings.push(
        PublicFindingSchema.parse({
          topic: f.topic,
          status: f.status,
          value: f.value,
          text: f.text,
          caveats: [...f.caveats],
        }),
      )
    }

    const previewId = generateClientId('prev')
    const expiresAtMs = Date.now() + previewTtlMs
    const expiresAt = new Date(expiresAtMs).toISOString().replace(/\.\d{3}Z$/, 'Z')
    const observedAt = snapshot.endedAt ?? snapshot.startedAt ?? snapshot.createdAt

    const response = PreviewResponseSchema.parse({
      previewId,
      expiresAt,
      revision: snapshot.revision,
      report: {
        branchId: snapshot.branch.id,
        source: 'staff',
        observedAt,
        findings: publicFindings,
      },
    })

    previews.set(previewId, {
      previewId,
      callId: snapshot.id,
      userId: owner.userId,
      revision: snapshot.revision,
      expiresAtMs,
      response,
    })

    return HttpResponse.json(response, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    })
  }),

  http.post(`${API_BASE}/reports`, async ({ request }) => {
    const csrfError = requireValidSessionAndCsrf(request)
    if (csrfError) return csrfError

    const authError = requireSignedIn()
    if (authError) return authError

    const owner = currentOwner()
    if (!owner) {
      return HttpResponse.json(
        { error: { code: 'sign_in_required', message: 'Sign in to publish a report.' } },
        { status: 401 },
      )
    }

    const keyOrError = requireIdempotencyKey(request)
    if (keyOrError instanceof Response) return keyOrError

    const rawBody: unknown = await request.json().catch(() => null)
    const parsed = PublishRequestSchema.safeParse(rawBody)
    if (!parsed.success) {
      return HttpResponse.json(
        { error: { code: 'invalid_request', message: 'A valid preview ID is required.' } },
        { status: 400 },
      )
    }

    // Check idempotency FIRST, then match worker handler.ts: replaying a publish whose
    // report was already withdrawn must return 409 stale_preview, not a cached 201 (#54).
    const idemKey = `${owner.userId}:${keyOrError}`
    const existingPublish = publishIdempotency.get(idemKey)
    if (existingPublish) {
      const existingMeta = publishedReports.get(existingPublish.reportId)
      if (existingMeta?.withdrawn) {
        return HttpResponse.json(
          {
            error: {
              code: 'stale_preview',
              message: 'This report was withdrawn. Create a new preview to review again.',
            },
          },
          { status: 409 },
        )
      }
      return HttpResponse.json(existingPublish, { status: 201 })
    }

    const preview = previews.get(parsed.data.previewId)
    if (!preview || preview.userId !== owner.userId) {
      return HttpResponse.json(
        { error: { code: 'not_found', message: 'Preview not found.' } },
        { status: 404 },
      )
    }

    // Match worker reports.ts: reusing the same previewId after withdrawal returns 409 stale_preview.
    const existingForPreview = Array.from(publishedReports.values()).find(
      (meta) => meta.previewId === preview.previewId && meta.ownerUserId === owner.userId,
    )
    if (existingForPreview) {
      if (existingForPreview.withdrawn) {
        return HttpResponse.json(
          {
            error: {
              code: 'stale_preview',
              message: 'This report was withdrawn. Create a new preview to review again.',
            },
          },
          { status: 409 },
        )
      }
      const res = PublishResponseSchema.parse({ reportId: existingForPreview.reportId })
      publishIdempotency.set(idemKey, res)
      return HttpResponse.json(res, { status: 201 })
    }

    const snapshot = getMockCallSnapshot(preview.callId, owner)
    if (!snapshot) {
      return HttpResponse.json(
        { error: { code: 'not_found', message: 'Call not found.' } },
        { status: 404 },
      )
    }

    if (snapshot.kind !== 'real') {
      return HttpResponse.json(
        {
          error: {
            code: 'not_allowed',
            message: 'Demo and simulated calls cannot be shared as public reports.',
          },
        },
        { status: 403 },
      )
    }

    if (snapshot.sharing.status === 'published') {
      return HttpResponse.json(
        {
          error: {
            code: 'conflict',
            message: 'A report has already been published for this call.',
          },
        },
        { status: 409 },
      )
    }

    if (Date.now() >= preview.expiresAtMs || preview.revision !== snapshot.revision) {
      return HttpResponse.json(
        {
          error: {
            code: 'stale_preview',
            message: 'This preview has expired or the call summary has changed. Create a new preview to review again.',
          },
        },
        { status: 409 },
      )
    }

    const branchRecord = findBranchRecord(snapshot.branch.id)
    if (!branchRecord) {
      return HttpResponse.json(
        { error: { code: 'not_found', message: 'Restaurant not found.' } },
        { status: 404 },
      )
    }

    const reportId = generateClientId('rep')
    const publishedAt = nowIsoUtc()
    const report: PublicReport = PublicReportSchema.parse({
      id: reportId,
      branchId: preview.response.report.branchId,
      source: 'staff',
      observedAt: preview.response.report.observedAt,
      publishedAt,
      findings: preview.response.report.findings,
    })

    branchRecord.detail = {
      ...branchRecord.detail,
      calling: {
        ...branchRecord.detail.calling,
        lastPhoneCheckAt: report.observedAt,
      },
      reports: [report, ...branchRecord.detail.reports],
    }

    updateMockCallSharing(snapshot.id, { status: 'published', reportId })
    publishedReports.set(reportId, {
      reportId,
      previewId: preview.previewId,
      callId: snapshot.id,
      branchId: branchRecord.detail.id,
      ownerUserId: owner.userId,
      withdrawn: false,
    })

    const result = PublishResponseSchema.parse({ reportId })
    publishIdempotency.set(idemKey, result)
    return HttpResponse.json(result, { status: 201 })
  }),

  http.delete(`${API_BASE}/reports/:id`, ({ params, request }) => {
    const csrfError = requireValidSessionAndCsrf(request)
    if (csrfError) return csrfError

    const authError = requireSignedIn()
    if (authError) return authError

    const owner = currentOwner()
    const reportId = String(params.id ?? '')
    const meta = publishedReports.get(reportId)

    if (!owner || !meta || meta.ownerUserId !== owner.userId) {
      return HttpResponse.json(
        { error: { code: 'not_found', message: 'Published report not found.' } },
        { status: 404 },
      )
    }

    if (!meta.withdrawn) {
      meta.withdrawn = true
      const branchRecord = findBranchRecord(meta.branchId)
      if (branchRecord) {
        branchRecord.detail = {
          ...branchRecord.detail,
          reports: branchRecord.detail.reports.filter((r) => r.id !== reportId),
        }
      }
      updateMockCallSharing(meta.callId, { status: 'withdrawn', reportId })
    }

    return new HttpResponse(null, { status: 204 })
  }),

  // ---------- Photos ----------

  http.get(`${API_BASE}/photos/:ref`, ({ params }) => {
    const ref = String(params.ref ?? '')
    // AI-generated pictures of invented restaurants. Unit tests have no web server, so they get the SVG.
    const url = MOCK_PHOTO_FILES[ref]
    if (url && url.protocol !== 'file:') return fetch(url)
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
