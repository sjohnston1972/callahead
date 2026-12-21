// Search, branch pages, website evidence, published reports and corrections.
import { z } from 'zod'
import {
  CursorSchema,
  HttpsUrlSchema,
  IdSchema,
  LanguageSchema,
  LanguageTagSchema,
  TimeZoneSchema,
  UtcTimeSchema,
} from './common'
import { TopicSchema } from './topics'

// ---------- Findings ----------

export const FindingStatusSchema = z.enum(['answered', 'unsure', 'not_asked', 'no_answer'])
export type FindingStatus = z.infer<typeof FindingStatusSchema>

/** 'yes' means the diner's need is met. See TOPICS[topic].yesMeans. */
export const FindingValueSchema = z.enum(['yes', 'no', 'partial', 'unknown'])
export type FindingValue = z.infer<typeof FindingValueSchema>

/**
 * Safety rule: only an actual answer may carry yes, no or partial.
 * Anything staff were unsure about, or were not asked, is 'unknown'.
 */
export function valueMatchesStatus(f: { status: FindingStatus; value: FindingValue }): boolean {
  return f.status === 'answered' || f.value === 'unknown'
}
export const VALUE_STATUS_ERROR = "value must be 'unknown' unless status is 'answered'"

// ---------- Website evidence ----------

/** not_checked and checking are app states; the other five are results. partly_checked: something was read, not everything, and no guide was found. */
export const WebsiteStatusSchema = z.enum([
  'not_checked',
  'checking',
  'guide_found',
  'no_guide_found',
  'partly_checked',
  'could_not_check',
  'no_website',
])
export type WebsiteStatus = z.infer<typeof WebsiteStatusSchema>

export const WebsiteClaimSchema = z.object({
  id: IdSchema,
  topic: TopicSchema,
  text: z.string(),
  sourceUrl: HttpsUrlSchema,
  pdfPage: z.number().int().positive().optional(),
  /** Exact words found on the website. */
  snippet: z.string(),
  /** Language of the snippet, so screen readers pronounce it properly. Missing if unknown. */
  snippetLang: LanguageTagSchema.optional(),
})
export type WebsiteClaim = z.infer<typeof WebsiteClaimSchema>

export const WebsiteEvidenceSchema = z.object({
  status: WebsiteStatusSchema,
  checkedAt: UtcTimeSchema.nullable(),
  claims: z.array(WebsiteClaimSchema),
  /** Plain text of PDFs, offered as an accessible alternative. */
  pdfTexts: z.array(
    z.object({
      sourceUrl: HttpsUrlSchema,
      lang: LanguageTagSchema.optional(),
      pages: z.array(z.object({ page: z.number().int().positive(), text: z.string() })),
    }),
  ),
})
export type WebsiteEvidence = z.infer<typeof WebsiteEvidenceSchema>

/** Google's own flags. null means Google does not say. Never treated as an answer. */
export const GoogleListingSchema = z.object({
  wheelchairEntrance: z.boolean().nullable(),
  wheelchairToilet: z.boolean().nullable(),
  wheelchairSeating: z.boolean().nullable(),
})
export type GoogleListing = z.infer<typeof GoogleListingSchema>

// ---------- Published reports (public) ----------

/**
 * strictObject rejects unknown fields, so adding a private field
 * (question text, captions, user ID) by mistake fails instead of leaking.
 */
export const PublicFindingSchema = z
  .strictObject({
    topic: TopicSchema,
    status: z.enum(['answered', 'unsure']),
    value: FindingValueSchema,
    text: z.string(),
    caveats: z.array(z.string()),
  })
  .refine(valueMatchesStatus, VALUE_STATUS_ERROR)
export type PublicFinding = z.infer<typeof PublicFindingSchema>

export const PublicReportSchema = z.strictObject({
  id: IdSchema,
  branchId: IdSchema,
  source: z.literal('staff'),
  observedAt: UtcTimeSchema,
  publishedAt: UtcTimeSchema,
  findings: z.array(PublicFindingSchema).min(1),
})
export type PublicReport = z.infer<typeof PublicReportSchema>

// ---------- Corrections ----------

export const CorrectionRequestSchema = z.object({
  targetType: z.enum(['website_claim', 'report', 'google_listing', 'branch']),
  targetId: IdSchema.optional(),
  topic: TopicSchema.optional(),
  text: z.string().trim().min(1).max(500),
})
export type CorrectionRequest = z.infer<typeof CorrectionRequestSchema>

export const CorrectionSchema = CorrectionRequestSchema.extend({
  id: IdSchema,
  createdAt: UtcTimeSchema,
})
export type Correction = z.infer<typeof CorrectionSchema>

// ---------- Search: POST /restaurants/search ----------

export const SearchRequestSchema = z
  .object({
    query: z.string().trim().max(200).optional(),
    /** all: also cafés, bars, pubs and bakeries. Used for a name, and for "Informal eats". */
    places: z.enum(['restaurants', 'all']).optional(),
    city: z.string().trim().min(1).max(120).optional(),
    coordinates: z
      .object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) })
      .optional(),
    topics: z.array(TopicSchema).default([]),
    cursor: CursorSchema.optional(),
  })
  .refine((r) => Boolean(r.city) !== Boolean(r.coordinates), 'Send either city or coordinates')
export type SearchRequest = z.input<typeof SearchRequestSchema>

export const PhotoSchema = z.object({
  /** Use as /api/v1/photos/:ref */
  ref: z.string().min(1),
  /** Google requires this credit to be shown with the photo. */
  attributions: z.array(z.object({ name: z.string(), url: HttpsUrlSchema.optional() })),
})
export type Photo = z.infer<typeof PhotoSchema>

export const BranchCardSchema = z.object({
  id: IdSchema,
  name: z.string(),
  neighbourhood: z.string().nullable(),
  cuisine: z.string().nullable(),
  photo: PhotoSchema.nullable(),
  websiteStatus: WebsiteStatusSchema,
  /** Present only when the search used coordinates. */
  distanceMetres: z.number().nonnegative().optional(),
  /** Branches whose recent answers to a requested topic are all no are left out by the server. */
  filterResult: z.enum(['not_filtered', 'match', 'unknown']),
})
export type BranchCard = z.infer<typeof BranchCardSchema>

export const SearchResponseSchema = z.object({
  results: z.array(BranchCardSchema),
  nextCursor: CursorSchema.nullable(),
})
export type SearchResponse = z.infer<typeof SearchResponseSchema>

// ---------- Branch page: GET /restaurants/:id ----------

export const BranchDetailSchema = z.object({
  id: IdSchema,
  name: z.string(),
  address: z.string(),
  neighbourhood: z.string().nullable(),
  cuisine: z.string().nullable(),
  photo: PhotoSchema.nullable(),
  websiteUrl: HttpsUrlSchema.nullable(),
  timeZone: TimeZoneSchema,
  defaultSpokenLang: LanguageSchema.nullable(),
  isDemo: z.boolean(),
  /** Google could not be asked right now. Photo, address, phone, website link and listing may be missing: that does not mean there are none. */
  detailsMissing: z.boolean().optional(),
  calling: z.object({
    available: z.boolean(),
    reason: z
      .enum(['no_phone_number', 'do_not_call', 'unsupported_country', 'calls_disabled', 'daily_cap_reached', 'details_unavailable'])
      .optional(),
    /** If within 14 days, the app must ask the user to confirm another call. */
    lastPhoneCheckAt: UtcTimeSchema.nullable(),
  }),
  website: WebsiteEvidenceSchema,
  googleListing: GoogleListingSchema.nullable(),
  reports: z.array(PublicReportSchema),
  corrections: z.array(CorrectionSchema),
})
export type BranchDetail = z.infer<typeof BranchDetailSchema>

/**
 * POST /restaurants/:id/checks returns 202 with this body.
 * retryAfter: no new check was started because the last one ended moments ago;
 * a new one can start after this many seconds.
 */
export const CheckStartedSchema = z.object({
  status: WebsiteStatusSchema,
  retryAfter: z.number().int().positive().optional(),
})
export type CheckStarted = z.infer<typeof CheckStartedSchema>

const NINETY_DAYS_MS = 90 * 24 * 60 * 60 * 1000

/** Older reports may be out of date: they never count as an answer. */
export function isOlderThan90Days(isoDate: string, nowMs: number = Date.now()): boolean {
  const parsed = Date.parse(isoDate)
  if (Number.isNaN(parsed)) return false
  return nowMs - parsed > NINETY_DAYS_MS
}
