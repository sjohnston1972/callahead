import {
  API_BASE,
  SearchRequestSchema,
  type BranchCard,
  type BranchDetail,
  type Topic,
} from '@callahead/contract'
import { http, HttpResponse } from 'msw'
import {
  createInitialLisbonBranches,
  createInitialSession,
  type MockBranchRecord,
} from './fixtures/lisbon'
import { renderMockPhotoSvg } from './photos'

let branches: MockBranchRecord[] = createInitialLisbonBranches()
const pollCounts = new Map<string, number>()
let failedOnceTriggered = false

export function resetMockState(): void {
  branches = createInitialLisbonBranches()
  pollCounts.clear()
  failedOnceTriggered = false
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
 * Evaluates a branch against selected topics using staff reports only.
 * SPEC 12.4: yes matches, unknown/partial go in the separate 'unknown' group, no is excluded.
 * Google listing never satisfies a filter. Conflicting reports are treated as unknown.
 */
function evaluateTopics(
  branch: BranchDetail,
  topics: readonly Topic[],
): 'not_filtered' | 'match' | 'unknown' | 'exclude' {
  if (topics.length === 0) return 'not_filtered'

  let allMatch = true

  for (const topic of topics) {
    const findings = branch.reports.flatMap((report) =>
      report.findings.filter((f) => f.topic === topic),
    )

    if (findings.length === 0) {
      allMatch = false
      continue
    }

    const distinctValues = new Set(findings.map((f) => f.value))

    // Conflicting reports for a topic cannot be treated as a match or exclusion; keep in unknown.
    if (distinctValues.size > 1) {
      allMatch = false
      continue
    }

    const onlyValue = findings[0]?.value
    if (onlyValue === 'no') {
      return 'exclude'
    }
    if (onlyValue !== 'yes') {
      allMatch = false
    }
  }

  return allMatch ? 'match' : 'unknown'
}

export const handlers = [
  http.get(`${API_BASE}/session`, () => {
    return HttpResponse.json(createInitialSession())
  }),

  http.post(`${API_BASE}/restaurants/search`, async ({ request }) => {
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

    const { query, city, coordinates, topics } = parsed.data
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

      const filterOutcome = evaluateTopics(detail, topics)
      if (filterOutcome === 'exclude') {
        continue
      }

      const card: BranchCard = {
        id: detail.id,
        name: detail.name,
        neighbourhood: detail.neighbourhood,
        cuisine: detail.cuisine,
        photo: detail.photo,
        websiteStatus: detail.website.status,
        filterResult: filterOutcome,
        ...(coordinates
          ? { distanceMetres: haversineMetres(coordinates, record.coordinates) }
          : {}),
      }

      results.push(card)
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

  http.post(`${API_BASE}/restaurants/:id/checks`, ({ params }) => {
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
