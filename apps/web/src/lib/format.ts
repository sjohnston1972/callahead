import { TOPICS, type Language, type Topic, type TopicGroup } from '@callahead/contract'

const FOURTEEN_DAYS_MS = 14 * 24 * 60 * 60 * 1000
const NINETY_DAYS_MS = 90 * 24 * 60 * 60 * 1000

export function isWithin14Days(isoDate: string | null | undefined, nowMs: number = Date.now()): boolean {
  if (!isoDate) return false
  const parsed = Date.parse(isoDate)
  if (Number.isNaN(parsed)) return false
  return nowMs - parsed <= FOURTEEN_DAYS_MS && nowMs - parsed >= 0
}

export function isOlderThan90Days(isoDate: string, nowMs: number = Date.now()): boolean {
  const parsed = Date.parse(isoDate)
  if (Number.isNaN(parsed)) return false
  return nowMs - parsed > NINETY_DAYS_MS
}

export function isInPast(isoDate: string | null | undefined, nowMs: number = Date.now()): boolean {
  if (!isoDate) return false
  const parsed = Date.parse(isoDate)
  if (Number.isNaN(parsed)) return false
  return parsed <= nowMs
}

export function formatLocalTime(isoDate: string, timeZone: string): string {
  const date = new Date(isoDate)
  if (Number.isNaN(date.getTime())) return isoDate
  try {
    return new Intl.DateTimeFormat('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
      timeZone,
      timeZoneName: 'short',
    }).format(date)
  } catch {
    return new Intl.DateTimeFormat('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
    }).format(date)
  }
}

/** "42 seconds", "5 minutes" or "about 12 hours". Nobody can picture 42024 seconds. */
export function formatWait(seconds: number): string {
  const say = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`
  if (seconds < 60) return say(Math.max(1, Math.ceil(seconds)), 'second')
  if (seconds < 3600) return say(Math.ceil(seconds / 60), 'minute')
  return 'about ' + say(Math.ceil(seconds / 3600), 'hour')
}

export function formatElapsedSeconds(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds))
  const minutes = Math.floor(safe / 60)
  const seconds = safe % 60
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

const LANGUAGE_LABELS: Record<Language, string> = {
  'pt-PT': 'Portuguese (Portugal)',
  'es-ES': 'Spanish (Spain)',
  'fr-FR': 'French (France)',
  'en-GB': 'English (UK)',
}

export function formatLanguageName(code: string): string {
  if (code in LANGUAGE_LABELS) {
    return LANGUAGE_LABELS[code as Language]
  }
  try {
    const names = new Intl.DisplayNames(['en-GB'], { type: 'language' })
    return names.of(code) ?? code
  } catch {
    return code
  }
}

export function generateClientId(prefix = 'id'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

export function formatLocalDate(isoDate: string, timeZone: string): string {
  const date = new Date(isoDate)
  if (Number.isNaN(date.getTime())) return isoDate
  try {
    return new Intl.DateTimeFormat('en-GB', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone,
    }).format(date)
  } catch {
    return new Intl.DateTimeFormat('en-GB', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    }).format(date)
  }
}

export function formatLocalDateTime(isoDate: string, timeZone: string): string {
  const date = new Date(isoDate)
  if (Number.isNaN(date.getTime())) return isoDate
  try {
    return new Intl.DateTimeFormat('en-GB', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZone,
      timeZoneName: 'short',
    }).format(date)
  } catch {
    return new Intl.DateTimeFormat('en-GB', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date)
  }
}

export function formatDistance(metres: number): string {
  if (metres < 1000) {
    const rounded = Math.max(10, Math.round(metres / 10) * 10)
    return `${new Intl.NumberFormat('en-GB').format(rounded)} m`
  }
  const km = metres / 1000
  return `${new Intl.NumberFormat('en-GB', { maximumFractionDigits: 1 }).format(km)} km`
}

export const TOPIC_GROUP_ORDER: readonly TopicGroup[] = [
  'nuts',
  'seafood',
  'cereals',
  'other',
  'cross_contact',
  'menu',
  'access',
]

const SEVERE_ALLERGY_GROUPS = new Set<TopicGroup>(['nuts', 'seafood', 'cereals', 'other'])

export function hasSevereAllergyTopic(topics: readonly Topic[]): boolean {
  return topics.some((topic) => SEVERE_ALLERGY_GROUPS.has(TOPICS[topic].group))
}

export function topicsByGroup(): Array<{ group: TopicGroup; topics: Topic[] }> {
  const allTopics = Object.keys(TOPICS) as Topic[]
  return TOPIC_GROUP_ORDER.map((group) => ({
    group,
    topics: allTopics.filter((topic) => TOPICS[topic].group === group),
  })).filter((entry) => entry.topics.length > 0)
}
