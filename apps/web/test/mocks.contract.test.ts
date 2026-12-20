import {
  API_BASE,
  BranchDetailSchema,
  CheckStartedSchema,
  CSRF_HEADER,
  SearchResponseSchema,
  SessionResponseSchema,
  WebsiteStatusSchema,
} from '@callahead/contract'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import {
  ApiError,
  getSession,
  searchRestaurants,
  setCsrfToken,
  startWebsiteCheck,
} from '../src/api'
import {
  getStillUnansweredTopics,
  groupStaffEvidence,
  needsAutomaticWebsiteCheck,
} from '../src/features/restaurant/evidenceHelpers'
import { enGB } from '../src/i18n/en-GB'
import { isOlderThan90Days } from '../src/lib/format'
import {
  createInitialLisbonBranches,
  createInitialSession,
} from '../src/mocks/fixtures/lisbon'
import { expireMockSession } from '../src/mocks/handlers'
import { server } from '../src/mocks/server'

function collectStrings(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) return value.flatMap(collectStrings)
  if (value && typeof value === 'object') {
    return Object.values(value).flatMap(collectStrings)
  }
  return []
}

describe('Lisbon mock fixtures and contract validation', () => {
  it('validates session and every Lisbon branch detail against @callahead/contract schemas', () => {
    const session = createInitialSession()
    expect(() => SessionResponseSchema.parse(session)).not.toThrow()

    const branches = createInitialLisbonBranches()
    expect(branches.length).toBeGreaterThanOrEqual(6)

    for (const branch of branches) {
      expect(() => BranchDetailSchema.parse(branch.detail)).not.toThrow()
    }
  })

  it('covers every website status across Lisbon fixtures', () => {
    const branches = createInitialLisbonBranches()
    const statuses = new Set(
      branches.flatMap((b) => [b.detail.website.status, b.resolvedCheck?.status]),
    )

    for (const status of WebsiteStatusSchema.options) {
      expect(statuses.has(status)).toBe(true)
    }
  })

  it('includes Casa Lima allergen PDF with verbatim snippets, accents, no-photo branch, conflicts, and >90-day report', () => {
    const branches = createInitialLisbonBranches()

    const casaLima = branches.find((b) => b.detail.id === 'branch-casa-lima')?.detail
    expect(casaLima?.name).toBe('Casa Lima')
    expect(casaLima?.address).toContain('São Miguel')
    expect(casaLima?.website.status).toBe('guide_found')
    expect(casaLima?.website.claims.some((c) => c.topic === 'peanuts' && c.pdfPage === 2)).toBe(
      true,
    )
    expect(casaLima?.website.pdfTexts.length).toBeGreaterThan(0)
    expect(casaLima?.website.pdfTexts[0]?.lang).toBe('pt-PT')

    // Every PDF claim snippet must appear word for word on its referenced PDF page (Finding 17).
    for (const branch of branches) {
      for (const claim of branch.detail.website.claims) {
        if (claim.pdfPage !== undefined) {
          const pdf = branch.detail.website.pdfTexts.find((p) => p.sourceUrl === claim.sourceUrl)
          expect(pdf).toBeDefined()
          const page = pdf?.pages.find((p) => p.page === claim.pdfPage)
          expect(page).toBeDefined()
          expect(page?.text).toContain(claim.snippet)
        }
      }
    }

    // Correct Portuguese accents across fixtures (Finding 17).
    const allFixtureText = collectStrings(branches).join(' ')
    expect(allFixtureText).toContain('São Miguel')
    expect(allFixtureText).toContain('Cais do Sodré')
    expect(allFixtureText).toContain('amêndoa')
    expect(allFixtureText).toContain('alergénios')
    expect(allFixtureText).toContain('Príncipe')

    // One branch with no photo
    expect(branches.some((b) => b.detail.photo === null)).toBe(true)

    // One branch with conflicting reports
    expect(
      branches.some((b) => groupStaffEvidence(b.detail.reports).conflicts.length > 0),
    ).toBe(true)

    // One branch with a report older than 90 days
    expect(
      branches.some((b) => b.detail.reports.some((r) => isOlderThan90Days(r.observedAt))),
    ).toBe(true)
  })

  it('rejects protected POSTs with 403 not_allowed when session or CSRF token is missing or wrong', async () => {
    // Missing session/token -> 403 not_allowed
    await expect(searchRestaurants({ city: 'Lisbon', topics: [] })).rejects.toMatchObject({
      status: 403,
      code: 'not_allowed',
    })
    await expect(startWebsiteCheck('branch-principe')).rejects.toMatchObject({
      status: 403,
      code: 'not_allowed',
    })

    // Establish a session, then send a wrong CSRF token directly -> 403 not_allowed
    await getSession()
    const badSearchRes = await fetch(`${API_BASE}/restaurants/search`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        [CSRF_HEADER]: 'wrong-token',
      },
      body: JSON.stringify({ city: 'Lisbon', topics: [] }),
    })
    expect(badSearchRes.status).toBe(403)
    const badJson = (await badSearchRes.json()) as { error: { code: string } }
    expect(badJson.error.code).toBe('not_allowed')
  })

  it('validates search and check-started responses once session is established', async () => {
    const session = await getSession()
    expect(session.csrfToken).toBeTruthy()

    const searchRes = await searchRestaurants({ city: 'Lisbon', topics: [] })
    expect(() => SearchResponseSchema.parse(searchRes)).not.toThrow()
    expect(searchRes.results.length).toBe(6)

    const checkRes = await startWebsiteCheck('branch-principe')
    expect(() => CheckStartedSchema.parse(checkRes)).not.toThrow()
    expect(checkRes.status).toBe('checking')
  })

  it('recovers from an expired session by retrying search once, but never replays other writes', async () => {
    const initial = await getSession()
    expireMockSession()

    // Search refreshes /session and retries once automatically.
    const searchRes = await searchRestaurants({ city: 'Lisbon', topics: [] })
    expect(searchRes.results.length).toBe(6)

    // Verify a persistent 403 on search only retries once (2 total POSTs) then throws.
    let persistentSearchCalls = 0
    server.use(
      http.post(`${API_BASE}/restaurants/search`, () => {
        persistentSearchCalls += 1
        return HttpResponse.json(
          { error: { code: 'not_allowed', message: 'Forbidden' } },
          { status: 403 },
        )
      }),
    )
    await expect(searchRestaurants({ city: 'Lisbon', topics: [] })).rejects.toBeInstanceOf(ApiError)
    expect(persistentSearchCalls).toBe(2)

    server.resetHandlers()

    // Expire session again before a write mutation (POST /checks): must NOT replay automatically.
    let checkCalls = 0
    server.use(
      http.post(`${API_BASE}/restaurants/:id/checks`, ({ request }) => {
        checkCalls += 1
        if (request.headers.get(CSRF_HEADER) === initial.csrfToken) {
          return HttpResponse.json(
            { error: { code: 'not_allowed', message: 'Session expired' } },
            { status: 403 },
          )
        }
        return HttpResponse.json({ status: 'checking' }, { status: 202 })
      }),
    )

    setCsrfToken(initial.csrfToken)
    let caught: unknown
    try {
      await startWebsiteCheck('branch-principe')
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(ApiError)
    expect((caught as ApiError).status).toBe(403)
    expect((caught as ApiError).sessionRefreshed).toBe(true)
    expect(checkCalls).toBe(1)

    // Pressing the button again succeeds with the refreshed token.
    const manualRetry = await startWebsiteCheck('branch-principe')
    expect(manualRetry.status).toBe('checking')
    expect(checkCalls).toBe(2)
  })

  it('matches Worker classify() rule: refusal plus unknown needs checking', async () => {
    await getSession()
    // Bistro Chiado has doors_and_steps findings with both 'no' and 'unknown'.
    const searchRes = await searchRestaurants({ city: 'Lisbon', topics: ['doors_and_steps'] })
    expect(searchRes.results.find((r) => r.id === 'branch-chiado')?.filterResult).toBe('unknown')
    const toilets = await searchRestaurants({ city: 'Lisbon', topics: ['accessible_toilet'] })
    expect(toilets.results.find((r) => r.id === 'branch-tejo')?.filterResult).toBe('unknown')
    expect(toilets.results.find((r) => r.id === 'branch-chiado')?.filterResult).toBe('match')
    const peanuts = await searchRestaurants({ city: 'Lisbon', topics: ['peanuts'] })
    expect(peanuts.results.find((r) => r.id === 'branch-oliveira')?.filterResult).toBe('unknown')
    // Other branches without findings on doors_and_steps stay in the 'unknown' group.
    expect(searchRes.results.some((r) => r.id === 'branch-casa-lima' && r.filterResult === 'unknown')).toBe(true)
  })

  it('computes unanswered topics strictly from current non-conflicting yes/no staff reports plus selected needs', () => {
    const branches = createInitialLisbonBranches()
    const casaLima = branches.find((b) => b.detail.id === 'branch-casa-lima')?.detail
    const oliveira = branches.find((b) => b.detail.id === 'branch-oliveira')?.detail
    const tejo = branches.find((b) => b.detail.id === 'branch-tejo')?.detail
    const chiado = branches.find((b) => b.detail.id === 'branch-chiado')?.detail
    if (!casaLima || !oliveira || !tejo || !chiado) {
      throw new Error('Missing expected Lisbon fixture branch')
    }

    // Casa Lima: website claims on peanuts & allergen_menu do NOT count as answered,
    // but are marked as mentionedOnWebsite; selected topic 'sesame' is included.
    const casaUnanswered = getStillUnansweredTopics(casaLima, ['sesame'])
    expect(casaUnanswered.map((u) => u.topic)).toEqual([
      'sesame',
      'peanuts',
      'cross_contact',
      'allergen_menu',
      'step_free_route',
      'accessible_toilet',
    ])
    expect(casaUnanswered.find((u) => u.topic === 'peanuts')?.mentionedOnWebsite).toBe(true)
    expect(casaUnanswered.find((u) => u.topic === 'allergen_menu')?.mentionedOnWebsite).toBe(true)
    expect(casaUnanswered.find((u) => u.topic === 'sesame')?.mentionedOnWebsite).toBe(false)

    // Taberna Oliveira: allergen_menu (yes without caveats) is confirmed; peanuts (yes with caveat) and
    // conflicting step_free_route stay in Still to check, matching search's "Needs checking" rule (#30).
    const oliveiraUnanswered = getStillUnansweredTopics(oliveira)
    expect(oliveiraUnanswered.map((u) => u.topic)).toEqual([
      'peanuts',
      'cross_contact',
      'step_free_route',
      'accessible_toilet',
    ])

    // Marisqueira Tejo: reports are > 90 days old -> all 5 stay unanswered.
    const tejoUnanswered = getStillUnansweredTopics(tejo)
    expect(tejoUnanswered.map((u) => u.topic)).toEqual([
      'peanuts',
      'cross_contact',
      'allergen_menu',
      'step_free_route',
      'accessible_toilet',
    ])

    // Bistro Chiado: accessible_toilet (current yes) is answered; cross_contact (unsure/unknown) stays unanswered.
    const chiadoUnanswered = getStillUnansweredTopics(chiado)
    expect(chiadoUnanswered.map((u) => u.topic)).toEqual([
      'peanuts',
      'cross_contact',
      'allergen_menu',
      'step_free_route',
    ])
  })

  it('determines automatic website checks per SPEC section 8 (30-day rule, never for no_website)', () => {
    const now = Date.parse('2026-12-19T12:00:00Z')
    const base = { claims: [], pdfTexts: [] }

    expect(
      needsAutomaticWebsiteCheck({ ...base, status: 'not_checked', checkedAt: null }, 'https://a.example', now),
    ).toBe(true)
    expect(
      needsAutomaticWebsiteCheck(
        { ...base, status: 'guide_found', checkedAt: '2026-11-01T12:00:00Z' },
        'https://a.example',
        now,
      ),
    ).toBe(true)
    expect(
      needsAutomaticWebsiteCheck(
        { ...base, status: 'guide_found', checkedAt: '2026-12-10T12:00:00Z' },
        'https://a.example',
        now,
      ),
    ).toBe(false)
    expect(
      needsAutomaticWebsiteCheck({ ...base, status: 'no_website', checkedAt: null }, null, now),
    ).toBe(false)
    expect(
      needsAutomaticWebsiteCheck(
        { ...base, status: 'no_website', checkedAt: null },
        'https://a.example',
        now,
      ),
    ).toBe(false)
    expect(
      needsAutomaticWebsiteCheck({ ...base, status: 'checking', checkedAt: null }, 'https://a.example', now),
    ).toBe(false)
  })

  it('contains no em-dashes in user-facing translations or mock fixture strings', () => {
    const uiStrings = collectStrings(enGB)
    for (const text of uiStrings) {
      expect(text).not.toContain('\u2014')
    }

    const fixtureStrings = collectStrings(createInitialLisbonBranches())
    for (const text of fixtureStrings) {
      expect(text).not.toContain('\u2014')
    }
  })
})
