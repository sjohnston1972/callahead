import {
  BranchDetailSchema,
  CheckStartedSchema,
  SearchResponseSchema,
  SessionResponseSchema,
  WebsiteStatusSchema,
} from '@callahead/contract'
import { describe, expect, it } from 'vitest'
import { searchRestaurants, startWebsiteCheck } from '../src/api'
import { enGB } from '../src/i18n/en-GB'
import {
  createInitialLisbonBranches,
  createInitialSession,
} from '../src/mocks/fixtures/lisbon'
import { isOlderThan90Days } from '../src/lib/format'
import { groupStaffEvidence } from '../src/features/restaurant/evidenceHelpers'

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

  it('covers all six website statuses across Lisbon fixtures', () => {
    const branches = createInitialLisbonBranches()
    const statuses = new Set(branches.map((b) => b.detail.website.status))

    for (const status of WebsiteStatusSchema.options) {
      expect(statuses.has(status)).toBe(true)
    }
  })

  it('includes Casa Lima allergen PDF, no-photo branch, conflicting reports, and >90-day report', () => {
    const branches = createInitialLisbonBranches()

    const casaLima = branches.find((b) => b.detail.id === 'branch-casa-lima')?.detail
    expect(casaLima?.name).toBe('Casa Lima')
    expect(casaLima?.website.status).toBe('guide_found')
    expect(casaLima?.website.claims.some((c) => c.topic === 'peanuts' && c.pdfPage === 2)).toBe(
      true,
    )
    expect(casaLima?.website.pdfTexts.length).toBeGreaterThan(0)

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

  it('validates search and check-started responses against contract schemas', async () => {
    const searchRes = await searchRestaurants({ city: 'Lisbon', topics: [] })
    expect(() => SearchResponseSchema.parse(searchRes)).not.toThrow()
    expect(searchRes.results.length).toBe(6)

    const checkRes = await startWebsiteCheck('branch-principe')
    expect(() => CheckStartedSchema.parse(checkRes)).not.toThrow()
    expect(checkRes.status).toBe('checking')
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
