import { TOPICS, type Topic, type TopicGroup } from '@callahead/contract'

const NINETY_DAYS_MS = 90 * 24 * 60 * 60 * 1000

export function isOlderThan90Days(isoDate: string, nowMs: number = Date.now()): boolean {
  const parsed = Date.parse(isoDate)
  if (Number.isNaN(parsed)) return false
  return nowMs - parsed > NINETY_DAYS_MS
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
