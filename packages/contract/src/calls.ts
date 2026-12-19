// Starting a call, following it live, the summary, and sharing.
import { z } from 'zod'
import {
  CursorSchema,
  HttpsUrlSchema,
  IdSchema,
  LanguageSchema,
  LanguageTagSchema,
  PhoneNumberSchema,
  TimeZoneSchema,
  UtcTimeSchema,
} from './common'
import {
  FindingStatusSchema,
  FindingValueSchema,
  PublicReportSchema,
  VALUE_STATUS_ERROR,
  valueMatchesStatus,
} from './restaurants'
import { QuestionIdSchema, TopicSchema } from './topics'

// ---------- State ----------

export const CallStateSchema = z.enum([
  'queued',
  'ringing',
  'connected',
  'ending',
  'summarising',
  'complete',
  'busy',
  'no_answer',
  'declined',
  'failed',
  'cancelled',
])
export type CallState = z.infer<typeof CallStateSchema>

/** Once a call reaches one of these, nothing more will happen on it. */
export const TERMINAL_CALL_STATES: readonly CallState[] = [
  'complete',
  'busy',
  'no_answer',
  'declined',
  'failed',
  'cancelled',
]
export function isTerminalState(state: CallState): boolean {
  return TERMINAL_CALL_STATES.includes(state)
}

/** Labels: real has none, demo is "Demo call to your phone", simulated is "Simulated call". */
export const CallKindSchema = z.enum(['real', 'demo', 'simulated'])
export type CallKind = z.infer<typeof CallKindSchema>

// ---------- Findings ----------

export const FindingSchema = z
  .object({
    id: IdSchema,
    questionId: QuestionIdSchema,
    /** Same as questionId: 'custom' for the user's own question. */
    topic: QuestionIdSchema,
    status: FindingStatusSchema,
    value: FindingValueSchema,
    text: z.string(),
    caveats: z.array(z.string()),
    source: z.enum(['website', 'staff', 'community', 'google']),
    observedAt: UtcTimeSchema,
    sourceUrl: HttpsUrlSchema.optional(),
    eligibleForSharing: z.boolean(),
  })
  .refine(valueMatchesStatus, VALUE_STATUS_ERROR)
  .refine(
    (f) => !f.eligibleForSharing || (f.questionId !== 'custom' && f.source === 'staff'),
    'Only staff answers to standard questions can be shared',
  )
export type Finding = z.infer<typeof FindingSchema>

// ---------- Captions and follow-ups ----------

export const TranslationStatusSchema = z.enum([
  'not_needed', // already in the reading language
  'pending', // the same utteranceId will be sent again with the translation
  'ok',
  'uncertain', // show with a label
  'failed', // show the original with a warning
])
export type TranslationStatus = z.infer<typeof TranslationStatusSchema>

export const CaptionSchema = z.object({
  /** A later caption with the same utteranceId replaces the earlier one. */
  utteranceId: IdSchema,
  final: z.boolean(),
  speaker: z.enum(['staff', 'assistant']),
  original: z.string(),
  originalLang: LanguageTagSchema,
  translated: z.string().optional(),
  translationStatus: TranslationStatusSchema,
})
export type Caption = z.infer<typeof CaptionSchema>

export const FOLLOW_UP_MAX_LENGTH = 300

export const FollowUpStatusSchema = z.enum(['accepted', 'spoken', 'failed'])
export type FollowUpStatus = z.infer<typeof FollowUpStatusSchema>

export const FollowUpRequestSchema = z.object({
  clientMessageId: IdSchema,
  text: z.string().trim().min(1).max(FOLLOW_UP_MAX_LENGTH),
})
export type FollowUpRequest = z.infer<typeof FollowUpRequestSchema>

export const FollowUpResponseSchema = z.object({ messageId: IdSchema, status: FollowUpStatusSchema })
export type FollowUpResponse = z.infer<typeof FollowUpResponseSchema>

export const FollowUpSchema = z.object({
  messageId: IdSchema,
  clientMessageId: IdSchema,
  /** null once deleted under the 30 day retention rule. */
  text: z.string().nullable(),
  status: FollowUpStatusSchema,
})
export type FollowUp = z.infer<typeof FollowUpSchema>

// ---------- Live events: GET /calls/:id/events ----------

const eventBase = { callId: IdSchema, seq: z.number().int().positive(), at: UtcTimeSchema }

export const CallEventSchema = z.discriminatedUnion('type', [
  z.object({
    ...eventBase,
    type: z.literal('state'),
    state: CallStateSchema,
    statusDetail: z.string().optional(),
    scheduledFor: UtcTimeSchema.optional(),
  }),
  z.object({ ...eventBase, type: z.literal('caption'), ...CaptionSchema.shape }),
  z.object({
    ...eventBase,
    type: z.literal('message'),
    messageId: IdSchema,
    status: FollowUpStatusSchema,
  }),
  z.object({ ...eventBase, type: z.literal('finding'), finding: FindingSchema }),
])
export type CallEvent = z.infer<typeof CallEventSchema>

// ---------- Start a call: POST /calls ----------

const startCallFields = {
  branchId: IdSchema,
  readingLang: LanguageSchema,
  /** Standard questions only. The user's own question goes in customQuestion. */
  questionIds: z
    .array(TopicSchema)
    .refine((ids) => new Set(ids).size === ids.length, 'Each question can be chosen once'),
  customQuestion: z.string().trim().min(1).max(300).optional(),
  /** How the agent introduces the user. If missing, it just says "a customer". */
  introduceAs: z.enum(['cannot_phone', 'language_barrier']).optional(),
  /** Send true after the user confirms calling a branch checked in the last 14 days. */
  confirmRecentCheck: z.boolean().optional(),
}
const hasQuestion = (r: { questionIds: string[]; customQuestion?: string | undefined }) =>
  r.questionIds.length > 0 || r.customQuestion !== undefined
const NEEDS_QUESTION = 'Choose at least one question'

export const StartCallRequestSchema = z
  .object({ ...startCallFields, spokenLang: LanguageSchema })
  .refine(hasQuestion, NEEDS_QUESTION)
export type StartCallRequest = z.infer<typeof StartCallRequestSchema>

/** POST /demo/calls: the judge's own phone plays the restaurant. */
export const StartDemoCallRequestSchema = z
  .object({
    ...startCallFields,
    phoneNumber: PhoneNumberSchema,
    answerLang: LanguageSchema.extract(['en-GB', 'pt-PT']),
    /** "I agree to receive one automated call to this number" */
    consent: z.literal(true),
  })
  .refine(hasQuestion, NEEDS_QUESTION)
export type StartDemoCallRequest = z.infer<typeof StartDemoCallRequestSchema>

export const StartCallResponseSchema = z.object({
  callId: IdSchema,
  state: CallStateSchema,
  scheduledFor: UtcTimeSchema.optional(),
})
export type StartCallResponse = z.infer<typeof StartCallResponseSchema>

// ---------- Read calls: GET /calls and GET /calls/:id ----------

export const SharingSchema = z.object({
  status: z.enum(['private', 'published', 'withdrawn']),
  reportId: IdSchema.optional(),
})

const callHeader = {
  id: IdSchema,
  kind: CallKindSchema,
  branch: z.object({ id: IdSchema, name: z.string(), address: z.string(), timeZone: TimeZoneSchema }),
  state: CallStateSchema,
  statusDetail: z.string().optional(),
  scheduledFor: UtcTimeSchema.optional(),
  createdAt: UtcTimeSchema,
  startedAt: UtcTimeSchema.optional(),
  endedAt: UtcTimeSchema.optional(),
  sharing: SharingSchema,
}

export const CallListItemSchema = z.object(callHeader)
export type CallListItem = z.infer<typeof CallListItemSchema>

export const CallListResponseSchema = z.object({
  calls: z.array(CallListItemSchema),
  nextCursor: CursorSchema.nullable(),
})
export type CallListResponse = z.infer<typeof CallListResponseSchema>

export const CallSnapshotSchema = z.object({
  ...callHeader,
  spokenLang: LanguageSchema,
  readingLang: LanguageSchema,
  questionIds: z.array(TopicSchema),
  customQuestion: z.string().optional(),
  /** Resume the event stream after this number. */
  lastSeq: z.number().int().nonnegative(),
  /** Goes up when findings change. Previews are tied to it. */
  revision: z.number().int().nonnegative(),
  captions: z.array(CaptionSchema),
  /** Captions are deleted at this time, 30 days after the call ends. */
  captionsExpireAt: UtcTimeSchema.optional(),
  findings: z.array(FindingSchema),
  followUps: z.array(FollowUpSchema),
  summaryText: z.string().optional(),
})
export type CallSnapshot = z.infer<typeof CallSnapshotSchema>

/** POST /calls/:id/end returns 202. The hang-up is confirmed later by a state event. */
export const EndCallResponseSchema = z.object({ state: CallStateSchema })
export type EndCallResponse = z.infer<typeof EndCallResponseSchema>

// ---------- Sharing: POST /calls/:id/preview, then POST /reports ----------

export const PreviewRequestSchema = z.object({
  findingIds: z.array(IdSchema).min(1),
  revision: z.number().int().nonnegative(),
})
export type PreviewRequest = z.infer<typeof PreviewRequestSchema>

export const PreviewResponseSchema = z.object({
  previewId: IdSchema,
  expiresAt: UtcTimeSchema,
  revision: z.number().int().nonnegative(),
  /** Exactly what will become public. The ID and publish time do not exist yet. */
  report: PublicReportSchema.omit({ id: true, publishedAt: true }),
})
export type PreviewResponse = z.infer<typeof PreviewResponseSchema>

export const PublishRequestSchema = z.object({ previewId: IdSchema })
export type PublishRequest = z.infer<typeof PublishRequestSchema>

export const PublishResponseSchema = z.object({ reportId: IdSchema })
export type PublishResponse = z.infer<typeof PublishResponseSchema>
