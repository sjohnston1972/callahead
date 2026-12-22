// Small building blocks used by every other file in the contract.
import { z } from 'zod'

/** Opaque ID. Callers must not read meaning into it. */
export const IdSchema = z.string().min(1).max(128)

/** UTC time, for example 2026-12-19T15:00:00Z. */
export const UtcTimeSchema = z.iso.datetime()

/** IANA time zone name, for example Europe/Lisbon. */
export const TimeZoneSchema = z.string().min(1).max(64)

/** Links shown to users must be HTTPS. This also blocks javascript: links. */
export const HttpsUrlSchema = z.url({ protocol: /^https$/ })

/** v1 languages. Add one only if ConversationRelay can both hear and speak it. */
export const LanguageSchema = z.enum(['pt-PT', 'es-ES', 'fr-FR', 'en-GB'])
export type Language = z.infer<typeof LanguageSchema>

/** Any language tag. Staff may answer in a language we do not support. */
export const LanguageTagSchema = z.string().regex(/^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/)

/** Phone number in international format, for example +351211234567. */
export const PhoneNumberSchema = z.string().regex(/^\+[1-9]\d{7,14}$/)

/** Google's page tokens are about 850 characters and may grow, and we encrypt them, which adds a third. */
export const CursorSchema = z.string().min(1).max(8192)

export const ErrorCodeSchema = z.enum([
  'invalid_request', // 400
  'sign_in_required', // 401
  'not_allowed', // 403
  'do_not_call', // 403, this number asked us never to ring it again
  'not_found', // 404
  'conflict', // 409: refresh the resource. When starting a call: this diner, or this restaurant, is already on the phone
  'stale_preview', // 409: make a new preview
  'recent_check_exists', // 409: repeat with confirmRecentCheck
  'quota_reached', // 429, this diner's own limit
  'restaurant_limit', // 429, this restaurant has had its calls for today
  'daily_cap_reached', // 429, all calls of the whole site for today are used
  'question_limit', // 429, no more typed questions in this call. Waiting does not help
  'rate_limited', // 429, with a Retry-After header
  'calls_disabled', // 503
  'internal', // 500
])
export type ErrorCode = z.infer<typeof ErrorCodeSchema>

/** Every non-2xx response from /api/v1 has this body. */
export const ErrorResponseSchema = z.object({
  error: z.object({
    code: ErrorCodeSchema,
    message: z.string(),
    retryAfterSeconds: z.number().int().nonnegative().optional(),
  }),
})
export type ErrorResponse = z.infer<typeof ErrorResponseSchema>

/** Required on call, follow-up, hang-up and publish requests. */
export const IDEMPOTENCY_HEADER = 'Idempotency-Key'
/** Required on every write. The value comes from GET /session. */
export const CSRF_HEADER = 'X-CSRF-Token'
export const API_BASE = '/api/v1'
