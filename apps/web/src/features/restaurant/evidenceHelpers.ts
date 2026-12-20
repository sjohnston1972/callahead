import type {
  BranchDetail,
  PublicFinding,
  PublicReport,
  Topic,
  WebsiteEvidence,
} from '@callahead/contract'
import { isOlderThan90Days } from '../../lib/format'

export interface DatedFinding {
  reportId: string
  observedAt: string
  finding: PublicFinding
}

export interface ConflictingTopicGroup {
  topic: Topic
  entries: DatedFinding[]
}

export interface GroupedStaffEvidence {
  conflicts: ConflictingTopicGroup[]
  regularReports: Array<{
    report: PublicReport
    findings: PublicFinding[]
  }>
}

export interface UnansweredTopicItem {
  topic: Topic
  mentionedOnWebsite: boolean
}

export const WEBSITE_CHECK_POLL_TIMEOUT_MS = 45_000
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000

/**
 * Separates topics whose published staff findings disagree in `value` so they
 * can be presented side by side under "Reports differ".
 */
export function groupStaffEvidence(reports: readonly PublicReport[]): GroupedStaffEvidence {
  const byTopic = new Map<Topic, DatedFinding[]>()

  for (const report of reports) {
    for (const finding of report.findings) {
      const list = byTopic.get(finding.topic) ?? []
      list.push({
        reportId: report.id,
        observedAt: report.observedAt,
        finding,
      })
      byTopic.set(finding.topic, list)
    }
  }

  const conflictingTopics = new Set<Topic>()
  const conflicts: ConflictingTopicGroup[] = []

  for (const [topic, entries] of byTopic.entries()) {
    const distinctValues = new Set(entries.map((entry) => entry.finding.value))
    if (entries.length > 1 && distinctValues.size > 1) {
      conflictingTopics.add(topic)
      conflicts.push({
        topic,
        entries: [...entries].sort((a, b) => Date.parse(b.observedAt) - Date.parse(a.observedAt)),
      })
    }
  }

  const regularReports = [...reports]
    .sort((a, b) => Date.parse(b.observedAt) - Date.parse(a.observedAt))
    .map((report) => ({
      report,
      findings: report.findings.filter((f) => !conflictingTopics.has(f.topic)),
    }))
    .filter((entry) => entry.findings.length > 0)

  return { conflicts, regularReports }
}

const CORE_UNANSWERED_TOPICS: readonly Topic[] = [
  'peanuts',
  'cross_contact',
  'allergen_menu',
  'step_free_route',
  'accessible_toilet',
]

export type TopicCheckOutcome = 'match' | 'confirmed_no' | 'needs_checking'

/**
 * Single rule shared by Explore search filtering and the restaurant page ("Still to check"):
 * - 'confirmed_no': there are recent (<= 90 days) staff answers and all of them say no.
 * - 'match': there are recent staff answers, none of them has a warning/caveat or non-yes value,
 *   and no report (even an older one) says no.
 * - 'needs_checking': anything else (missing, old, unsure, partial, conflicting, yes with a warning,
 *   or an old report that says no).
 */
export function evaluateTopicEvidence(
  reports: readonly PublicReport[],
  topic: Topic,
  nowMs: number = Date.now(),
): TopicCheckOutcome {
  const relevant: Array<{ finding: PublicFinding; recent: boolean }> = []
  for (const report of reports) {
    const recent =
      Number.isFinite(Date.parse(report.observedAt)) && !isOlderThan90Days(report.observedAt, nowMs)
    for (const finding of report.findings) {
      if (finding.topic === topic) {
        relevant.push({ finding, recent })
      }
    }
  }

  const recent = relevant.filter((entry) => entry.recent)
  if (recent.length > 0 && recent.every((entry) => entry.finding.value === 'no')) {
    return 'confirmed_no'
  }
  if (
    recent.length === 0 ||
    relevant.some((entry) => entry.finding.value === 'no') ||
    recent.some(
      (entry) =>
        entry.finding.status !== 'answered' ||
        entry.finding.value !== 'yes' ||
        entry.finding.caveats.length > 0,
    )
  ) {
    return 'needs_checking'
  }
  return 'match'
}

/**
 * Matches SPEC section 12.4 and apps/worker/src/api/places.ts classify() using evaluateTopicEvidence.
 */
export function classifyBranchTopics(
  reports: readonly PublicReport[],
  topics: readonly Topic[],
  nowMs: number = Date.now(),
): 'not_filtered' | 'match' | 'unknown' | null {
  if (!topics.length) return 'not_filtered'
  let match = true
  for (const topic of new Set(topics)) {
    const outcome = evaluateTopicEvidence(reports, topic, nowMs)
    if (outcome === 'confirmed_no') return null
    if (outcome === 'needs_checking') match = false
  }
  return match ? 'match' : 'unknown'
}

/**
 * Lists every topic (the diner's selected topics plus the standard five) that still needs checking
 * under the same rule used by Explore search's "Needs checking" group.
 * Website claims and Google listing flags never mark a topic as checked.
 */
export function getStillUnansweredTopics(
  branch: BranchDetail,
  selectedTopics: readonly Topic[] = [],
  nowMs: number = Date.now(),
): UnansweredTopicItem[] {
  const candidateTopics: Topic[] = []
  for (const topic of selectedTopics) {
    if (!candidateTopics.includes(topic)) {
      candidateTopics.push(topic)
    }
  }
  for (const topic of CORE_UNANSWERED_TOPICS) {
    if (!candidateTopics.includes(topic)) {
      candidateTopics.push(topic)
    }
  }

  const websiteTopics = new Set<Topic>(branch.website.claims.map((claim) => claim.topic))

  const toCheck: UnansweredTopicItem[] = []
  for (const topic of candidateTopics) {
    if (evaluateTopicEvidence(branch.reports, topic, nowMs) === 'needs_checking') {
      toCheck.push({
        topic,
        mentionedOnWebsite: websiteTopics.has(topic),
      })
    }
  }

  return toCheck
}

/**
 * SPEC section 8: a website check starts automatically when a branch page opens
 * with no check in the last 30 days, except when status is no_website (or already checking).
 */
export function needsAutomaticWebsiteCheck(
  website: WebsiteEvidence,
  websiteUrl: string | null,
  nowMs: number = Date.now(),
): boolean {
  if (!websiteUrl || website.status === 'no_website' || website.status === 'checking') {
    return false
  }
  if (website.status === 'not_checked' || !website.checkedAt) {
    return true
  }
  const checkedMs = Date.parse(website.checkedAt)
  if (Number.isNaN(checkedMs)) {
    return true
  }
  return nowMs - checkedMs > THIRTY_DAYS_MS
}

/**
 * Increasing poll delay (ms) while a website check is running: 1s, 2s, 4s, capped at 8s.
 */
export function nextCheckPollDelayMs(attempt: number): number {
  return Math.min(8000, 1000 * 2 ** attempt)
}
