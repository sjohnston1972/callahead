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

/**
 * A topic counts as answered only if a staff report that is not out of date (>90 days)
 * has status 'answered' with value 'yes' or 'no', and no other current report disagrees.
 * Website claims, Google data, 'partial', 'unknown' and disputed topics stay unanswered.
 * Covers the user's selected topics plus the standard five.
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

  const currentFindingsByTopic = new Map<Topic, PublicFinding[]>()
  for (const report of branch.reports) {
    if (isOlderThan90Days(report.observedAt, nowMs)) continue
    for (const finding of report.findings) {
      const list = currentFindingsByTopic.get(finding.topic) ?? []
      list.push(finding)
      currentFindingsByTopic.set(finding.topic, list)
    }
  }

  const websiteTopics = new Set<Topic>(branch.website.claims.map((claim) => claim.topic))

  const unanswered: UnansweredTopicItem[] = []
  for (const topic of candidateTopics) {
    const findings = currentFindingsByTopic.get(topic) ?? []
    const distinctValues = new Set(findings.map((f) => f.value))
    const isAnswered =
      findings.length > 0 &&
      findings.every(
        (f) => f.status === 'answered' && (f.value === 'yes' || f.value === 'no'),
      ) &&
      distinctValues.size === 1

    if (!isAnswered) {
      unanswered.push({
        topic,
        mentionedOnWebsite: websiteTopics.has(topic),
      })
    }
  }

  return unanswered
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
