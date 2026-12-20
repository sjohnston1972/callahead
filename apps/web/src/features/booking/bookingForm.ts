import {
  BookingRequestSchema,
  DemoBookingRequestSchema,
  PersonNameSchema,
  PhoneNumberSchema,
  TOPICS,
  type BookingRequest,
  type DemoBookingRequest,
  type Topic,
} from '@callahead/contract'
import { buildE164PhoneNumber } from '../../lib/demoPhone'

export const BOOKING_NOTE_MAX = 200
export const BOOKING_MAX_DAYS_AHEAD = 90
export const BOOKING_MIN_PARTY_SIZE = 1
export const BOOKING_MAX_PARTY_SIZE = 12
export const DEMO_BOOKING_FIXED_NAME = 'Alex Morgan'
export const DEMO_BOOKING_FIXED_PHONE = '+44 7700 900123'

export interface BookingFormDraft {
  enabled: boolean
  date: string
  time: string
  partySize: number
  firstName: string
  lastName: string
  countryDialCode: string
  localPhone: string
  note: string
  noteEdited: boolean
}

export type BookingFieldKey =
  | 'date'
  | 'time'
  | 'partySize'
  | 'firstName'
  | 'lastName'
  | 'phoneNumber'
  | 'note'

export type BookingFieldErrors = Partial<Record<BookingFieldKey, string>>

export type BookingDateTimeCheck =
  | 'ok'
  | 'invalid_date'
  | 'invalid_time'
  | 'non_existent_time'
  | 'in_past'
  | 'too_far'

/** Returns YYYY-MM-DD for the given UTC instant in the restaurant's IANA time zone. */
export function getVenueDateYmd(timeZone: string, nowMs: number = Date.now()): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(nowMs))
  const year = parts.find((p) => p.type === 'year')?.value ?? '1970'
  const month = parts.find((p) => p.type === 'month')?.value ?? '01'
  const day = parts.find((p) => p.type === 'day')?.value ?? '01'
  return `${year}-${month}-${day}`
}

/** Returns { date: 'YYYY-MM-DD', time: 'HH:MM' } in the restaurant's IANA time zone. */
export function getVenueDateTimeParts(
  timeZone: string,
  nowMs: number = Date.now(),
): { date: string; time: string } {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(nowMs))
  const year = parts.find((p) => p.type === 'year')?.value ?? '1970'
  const month = parts.find((p) => p.type === 'month')?.value ?? '01'
  const day = parts.find((p) => p.type === 'day')?.value ?? '01'
  const rawHour = parts.find((p) => p.type === 'hour')?.value ?? '00'
  const hour = rawHour === '24' ? '00' : rawHour
  const minute = parts.find((p) => p.type === 'minute')?.value ?? '00'
  return { date: `${year}-${month}-${day}`, time: `${hour}:${minute}` }
}

/** Pure calendar day addition on a YYYY-MM-DD string (independent of device time zone). */
export function addCalendarDaysYmd(ymd: string, days: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd)
  if (!match) return ymd
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const utc = new Date(Date.UTC(year, month - 1, day + days))
  const y = String(utc.getUTCFullYear()).padStart(4, '0')
  const m = String(utc.getUTCMonth() + 1).padStart(2, '0')
  const d = String(utc.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/** Returns earliest (today) and latest (+90 days) dates in the restaurant's local time zone. */
export function getBookingDateBounds(
  timeZone: string,
  nowMs: number = Date.now(),
): { minDate: string; maxDate: string } {
  const minDate = getVenueDateYmd(timeZone, nowMs)
  return {
    minDate,
    maxDate: addCalendarDaysYmd(minDate, BOOKING_MAX_DAYS_AHEAD),
  }
}

/**
 * Formats a restaurant-local YYYY-MM-DD date in plain English words ("Friday 15 January"),
 * using pure UTC calendar math so the device's time zone never shifts the day.
 */
export function formatBookingDateInWords(ymd: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd)
  if (!match) return ymd
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = new Date(Date.UTC(year, month - 1, day, 12, 0, 0))
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return ymd
  }
  const parts = new Intl.DateTimeFormat('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  }).formatToParts(date)
  const weekday = parts.find((p) => p.type === 'weekday')?.value ?? ''
  const dayNum = parts.find((p) => p.type === 'day')?.value ?? ''
  const monthName = parts.find((p) => p.type === 'month')?.value ?? ''
  return `${weekday} ${dayNum} ${monthName}`.trim()
}

/**
 * Formats a short timezone abbreviation (for example "WET", "WEST", "GMT", "BST")
 * evaluated at the booking's own local date and time so summer bookings made in winter
 * show summer timezone letters (and vice versa).
 */
export function formatVenueTimeZoneShort(
  timeZone: string,
  date?: string,
  time?: string,
): string {
  try {
    let instantMs = Date.now()
    if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
      const validTime = time && /^([01]\d|2[0-3]):[0-5]\d$/.test(time) ? time : '12:00'
      const resolved = venueLocalToUtcMs(date, validTime, timeZone)
      if (resolved !== null) {
        instantMs = resolved
      } else {
        const noonFallback = venueLocalToUtcMs(date, '12:00', timeZone)
        instantMs = noonFallback ?? Date.parse(`${date}T12:00:00Z`)
      }
    }
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      timeZoneName: 'short',
    }).formatToParts(new Date(instantMs))
    return parts.find((p) => p.type === 'timeZoneName')?.value ?? timeZone
  } catch {
    return timeZone
  }
}

/**
 * Converts a restaurant-local YYYY-MM-DD and HH:MM to a UTC timestamp (ms).
 * Returns null if the date/time is invalid or does not exist due to a DST spring-forward gap.
 */
export function venueLocalToUtcMs(
  date: string,
  time: string,
  timeZone: string,
): number | null {
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
  const timeMatch = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time)
  if (!dateMatch || !timeMatch) return null

  const year = Number(dateMatch[1])
  const month = Number(dateMatch[2])
  const day = Number(dateMatch[3])
  const hour = Number(timeMatch[1])
  const minute = Number(timeMatch[2])

  const checkDate = new Date(Date.UTC(year, month - 1, day))
  if (
    checkDate.getUTCFullYear() !== year ||
    checkDate.getUTCMonth() !== month - 1 ||
    checkDate.getUTCDate() !== day
  ) {
    return null
  }

  // Iteratively converge on the UTC instant whose wall-clock in `timeZone` matches (date, time).
  const targetAsUtc = Date.UTC(year, month - 1, day, hour, minute, 0)
  let guess = targetAsUtc

  for (let i = 0; i < 4; i += 1) {
    const actual = getVenueDateTimeParts(timeZone, guess)
    if (actual.date === date && actual.time === time) {
      return guess
    }
    const actualDateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(actual.date)
    const actualTimeMatch = /^(\d{2}):(\d{2})$/.exec(actual.time)
    if (!actualDateMatch || !actualTimeMatch) return null
    const actualAsUtc = Date.UTC(
      Number(actualDateMatch[1]),
      Number(actualDateMatch[2]) - 1,
      Number(actualDateMatch[3]),
      Number(actualTimeMatch[1]),
      Number(actualTimeMatch[2]),
      0,
    )
    const diff = targetAsUtc - actualAsUtc
    if (diff === 0) break
    guess += diff
  }

  const finalCheck = getVenueDateTimeParts(timeZone, guess)
  if (finalCheck.date !== date || finalCheck.time !== time) {
    return null
  }
  return guess
}

export function checkBookingDateTime(
  date: string,
  time: string,
  timeZone: string,
  nowMs: number = Date.now(),
): BookingDateTimeCheck {
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
  if (!dateMatch) return 'invalid_date'
  const y = Number(dateMatch[1])
  const m = Number(dateMatch[2])
  const d = Number(dateMatch[3])
  const cal = new Date(Date.UTC(y, m - 1, d))
  if (cal.getUTCFullYear() !== y || cal.getUTCMonth() !== m - 1 || cal.getUTCDate() !== d) {
    return 'invalid_date'
  }

  if (!/^([01]\d|2[0-3]):([0-5]\d)$/.test(time)) {
    return 'invalid_time'
  }

  const { minDate, maxDate } = getBookingDateBounds(timeZone, nowMs)
  if (date < minDate) return 'in_past'
  if (date > maxDate) return 'too_far'

  const utcMs = venueLocalToUtcMs(date, time, timeZone)
  if (utcMs === null) return 'non_existent_time'
  if (utcMs <= nowMs) return 'in_past'

  return 'ok'
}

/** Suggests a valid future default date and time (19:00) in the restaurant's local time zone. */
export function getDefaultBookingDateTime(
  timeZone: string,
  nowMs: number = Date.now(),
): { date: string; time: string } {
  const local = getVenueDateTimeParts(timeZone, nowMs)
  if (local.time < '18:30') {
    return { date: local.date, time: '19:00' }
  }
  return { date: addCalendarDaysYmd(local.date, 1), time: '19:00' }
}

/**
 * Generates neutral, factual wording for the restaurant note from the chosen topics.
 * Never adds medical diagnoses, severity, or food-safety claims.
 */
export function generateDefaultBookingNote(selectedTopics: readonly Topic[]): string {
  if (selectedTopics.length === 0) return ''

  const questionLabels: string[] = []
  let needsStepFree = false
  let needsToilet = false
  let asksDoors = false

  for (const topic of selectedTopics) {
    if (topic === 'step_free_route') {
      needsStepFree = true
    } else if (topic === 'accessible_toilet') {
      needsToilet = true
    } else if (topic === 'doors_and_steps') {
      asksDoors = true
    } else {
      const label = TOPICS[topic].label
        .replace(/\s*\(any\)/i, '')
        .replace(/\s*\([^)]+\)/g, '')
        .trim()
        .toLowerCase()
      if (label && !questionLabels.includes(label)) {
        questionLabels.push(label)
      }
    }
  }

  const sentences: string[] = []
  if (questionLabels.length > 0) {
    const formattedList =
      questionLabels.length === 1
        ? questionLabels[0]
        : `${questionLabels.slice(0, -1).join(', ')} and ${questionLabels[questionLabels.length - 1]}`
    sentences.push(`Questions about ${formattedList}.`)
  }
  if (needsStepFree) {
    sentences.push('Needs a step-free route to the table.')
  }
  if (needsToilet) {
    sentences.push('Needs an accessible toilet.')
  }
  if (asksDoors) {
    sentences.push('Questions about doors and steps.')
  }

  const combined = sentences.join(' ').trim()
  if (combined.length <= BOOKING_NOTE_MAX) return combined
  return `${combined.slice(0, BOOKING_NOTE_MAX - 1).trimEnd()}.`
}

export function createInitialBookingDraft(
  timeZone: string,
  initialTopics: readonly Topic[],
  nowMs: number = Date.now(),
): BookingFormDraft {
  const defaults = getDefaultBookingDateTime(timeZone, nowMs)
  return {
    enabled: false,
    date: defaults.date,
    time: defaults.time,
    partySize: 2,
    firstName: '',
    lastName: '',
    countryDialCode: '+44',
    localPhone: '',
    note: generateDefaultBookingNote(initialTopics),
    noteEdited: false,
  }
}

export interface BookingValidationMessages {
  invalidDate: string
  invalidTime: string
  nonExistentTime: string
  inPast: string
  tooFar: string
  invalidPartySize: string
  invalidFirstName: string
  invalidLastName: string
  invalidPhone: string
  noteTooLong: string
}

export function validateRealBookingDraft(
  draft: BookingFormDraft,
  timeZone: string,
  messages: BookingValidationMessages,
  nowMs: number = Date.now(),
): { ok: true; booking: BookingRequest } | { ok: false; errors: BookingFieldErrors } {
  const errors: BookingFieldErrors = {}

  const dtStatus = checkBookingDateTime(draft.date, draft.time, timeZone, nowMs)
  if (dtStatus === 'invalid_date') errors.date = messages.invalidDate
  else if (dtStatus === 'too_far') errors.date = messages.tooFar
  else if (dtStatus === 'invalid_time') errors.time = messages.invalidTime
  else if (dtStatus === 'non_existent_time') errors.time = messages.nonExistentTime
  else if (dtStatus === 'in_past') {
    const today = getVenueDateYmd(timeZone, nowMs)
    if (draft.date < today) errors.date = messages.inPast
    else errors.time = messages.inPast
  }

  if (
    !Number.isInteger(draft.partySize) ||
    draft.partySize < BOOKING_MIN_PARTY_SIZE ||
    draft.partySize > BOOKING_MAX_PARTY_SIZE
  ) {
    errors.partySize = messages.invalidPartySize
  }

  const trimmedFirst = draft.firstName.trim()
  if (!PersonNameSchema.safeParse(trimmedFirst).success) {
    errors.firstName = messages.invalidFirstName
  }

  const trimmedLast = draft.lastName.trim()
  if (!PersonNameSchema.safeParse(trimmedLast).success) {
    errors.lastName = messages.invalidLastName
  }

  const e164Phone = buildE164PhoneNumber(draft.countryDialCode, draft.localPhone)
  if (!PhoneNumberSchema.safeParse(e164Phone).success) {
    errors.phoneNumber = messages.invalidPhone
  }

  const trimmedNote = draft.note.trim()
  if (trimmedNote.length > BOOKING_NOTE_MAX) {
    errors.note = messages.noteTooLong
  }

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors }
  }

  const candidate = {
    date: draft.date,
    time: draft.time,
    partySize: draft.partySize,
    firstName: trimmedFirst,
    lastName: trimmedLast,
    phoneNumber: e164Phone,
    ...(trimmedNote.length > 0 ? { note: trimmedNote } : {}),
  }

  const parsed = BookingRequestSchema.safeParse(candidate)
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]
    const field = firstIssue?.path[0]
    if (field === 'firstName') errors.firstName = messages.invalidFirstName
    else if (field === 'lastName') errors.lastName = messages.invalidLastName
    else if (field === 'phoneNumber') errors.phoneNumber = messages.invalidPhone
    else if (field === 'note') errors.note = messages.noteTooLong
    else if (field === 'partySize') errors.partySize = messages.invalidPartySize
    else if (field === 'time') errors.time = messages.invalidTime
    else errors.date = messages.invalidDate
    return { ok: false, errors }
  }

  return { ok: true, booking: parsed.data }
}

export function validateDemoBookingDraft(
  draft: BookingFormDraft,
  timeZone: string,
  messages: BookingValidationMessages,
  nowMs: number = Date.now(),
): { ok: true; booking: DemoBookingRequest } | { ok: false; errors: BookingFieldErrors } {
  const errors: BookingFieldErrors = {}

  const dtStatus = checkBookingDateTime(draft.date, draft.time, timeZone, nowMs)
  if (dtStatus === 'invalid_date') errors.date = messages.invalidDate
  else if (dtStatus === 'too_far') errors.date = messages.tooFar
  else if (dtStatus === 'invalid_time') errors.time = messages.invalidTime
  else if (dtStatus === 'non_existent_time') errors.time = messages.nonExistentTime
  else if (dtStatus === 'in_past') {
    const today = getVenueDateYmd(timeZone, nowMs)
    if (draft.date < today) errors.date = messages.inPast
    else errors.time = messages.inPast
  }

  if (
    !Number.isInteger(draft.partySize) ||
    draft.partySize < BOOKING_MIN_PARTY_SIZE ||
    draft.partySize > BOOKING_MAX_PARTY_SIZE
  ) {
    errors.partySize = messages.invalidPartySize
  }

  const trimmedNote = draft.note.trim()
  if (trimmedNote.length > BOOKING_NOTE_MAX) {
    errors.note = messages.noteTooLong
  }

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors }
  }

  const candidate = {
    date: draft.date,
    time: draft.time,
    partySize: draft.partySize,
    ...(trimmedNote.length > 0 ? { note: trimmedNote } : {}),
  }

  const parsed = DemoBookingRequestSchema.safeParse(candidate)
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path[0]
    if (field === 'note') errors.note = messages.noteTooLong
    else if (field === 'partySize') errors.partySize = messages.invalidPartySize
    else if (field === 'time') errors.time = messages.invalidTime
    else errors.date = messages.invalidDate
    return { ok: false, errors }
  }

  return { ok: true, booking: parsed.data }
}
