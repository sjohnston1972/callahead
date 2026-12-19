import type { BranchDetail, PublicFinding, PublicReport, Topic } from '@callahead/contract'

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

export function getStillUnansweredTopics(branch: BranchDetail): Topic[] {
  const covered = new Set<Topic>()
  for (const claim of branch.website.claims) {
    covered.add(claim.topic)
  }
  for (const report of branch.reports) {
    for (const finding of report.findings) {
      if (finding.status === 'answered') {
        covered.add(finding.topic)
      }
    }
  }
  return CORE_UNANSWERED_TOPICS.filter((topic) => !covered.has(topic))
}

/**
 * Increasing poll delay (ms) while a website check is running: 1s, 2s, 4s, capped at 8s.
 */
export function nextCheckPollDelayMs(attempt: number): number {
  return Math.min(8000, 1000 * 2 ** attempt)
}
