// Session, sign-in and preferences.
import { z } from 'zod'
import { IdSchema, LanguageSchema } from './common'
import { TopicSchema } from './topics'

/** GET /session. Works for guests too. */
export const SessionResponseSchema = z.object({
  user: z.object({ id: IdSchema, email: z.email().nullable(), isDemo: z.boolean() }).nullable(),
  csrfToken: z.string().min(1),
  activeCallId: IdSchema.nullable(),
  /** Any spoken language can be paired with any reading language in these lists. */
  languages: z.object({ spoken: z.array(LanguageSchema), reading: z.array(LanguageSchema) }),
  calling: z.object({
    allowed: z.boolean(),
    reason: z.enum(['sign_in_required', 'quota_reached', 'daily_cap_reached', 'calls_disabled']).optional(),
    /** Booking a table in the call is switched on. Missing means no. */
    bookings: z.boolean().optional(),
    /** Used for "Uses 1 of your 3 calls today". null for guests. */
    quota: z
      .object({
        usedToday: z.number().int().nonnegative(),
        dailyLimit: z.number().int().nonnegative(),
        usedThisMonth: z.number().int().nonnegative(),
        monthlyLimit: z.number().int().nonnegative(),
      })
      .nullable(),
  }),
})
export type SessionResponse = z.infer<typeof SessionResponseSchema>

/** A path inside this app. Rejects //evil.com and /\evil.com, which browsers treat as other sites. */
export const LocalPathSchema = z
  .string()
  .max(500)
  .regex(/^\/(?![/\\])[^\\\s]*$/)

/** POST /auth/magic-link. Always returns 202, so it never reveals who has an account. */
export const MagicLinkRequestSchema = z.object({
  email: z.email().max(254),
  returnTo: LocalPathSchema.default('/'),
})
export type MagicLinkRequest = z.input<typeof MagicLinkRequestSchema>

/** POST /auth/demo-code */
export const DemoCodeRequestSchema = z.object({ code: z.string().trim().min(1).max(64) })
export type DemoCodeRequest = z.infer<typeof DemoCodeRequestSchema>

/** GET and PUT /preferences */
export const PreferencesSchema = z.object({
  needs: z.array(TopicSchema),
  spokenLang: LanguageSchema.nullable(),
  readingLang: LanguageSchema,
  textSize: z.enum(['standard', 'large', 'extra_large']),
  contrast: z.enum(['standard', 'high']),
})
export type Preferences = z.infer<typeof PreferencesSchema>
