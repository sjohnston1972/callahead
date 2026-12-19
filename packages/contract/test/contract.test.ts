import { describe, expect, it } from 'vitest'
import {
  CallEventSchema,
  FindingSchema,
  HttpsUrlSchema,
  LocalPathSchema,
  PublicReportSchema,
  SearchRequestSchema,
  StartCallRequestSchema,
  StartDemoCallRequestSchema,
  TOPICS,
  TopicSchema,
} from '../src/index'

const at = '2026-12-19T15:00:00Z'
const finding = {
  id: 'f1',
  questionId: 'step_free_route',
  topic: 'step_free_route',
  status: 'answered',
  value: 'yes',
  text: 'Step-free from the street.',
  caveats: [],
  source: 'staff',
  observedAt: at,
  eligibleForSharing: true,
}

describe('safety rules', () => {
  it('never lets an unanswered question carry a yes or no', () => {
    expect(FindingSchema.safeParse(finding).success).toBe(true)
    for (const status of ['unsure', 'not_asked', 'no_answer']) {
      expect(FindingSchema.safeParse({ ...finding, status, value: 'no' }).success).toBe(false)
      expect(FindingSchema.safeParse({ ...finding, status, value: 'unknown' }).success).toBe(true)
    }
  })

  it('never lets custom questions or Google data be shared', () => {
    expect(FindingSchema.safeParse({ ...finding, questionId: 'custom', topic: 'custom' }).success).toBe(false)
    expect(FindingSchema.safeParse({ ...finding, source: 'google' }).success).toBe(false)
  })

  it('rejects a public report that contains a private field', () => {
    const { topic, status, value, text, caveats } = finding
    const publicFinding = { topic, status, value, text, caveats }
    const report = {
      id: 'r1',
      branchId: 'b1',
      source: 'staff',
      observedAt: at,
      publishedAt: at,
      findings: [publicFinding],
    }
    expect(PublicReportSchema.safeParse(report).success).toBe(true)
    expect(PublicReportSchema.safeParse({ ...report, userId: 'u1' }).success).toBe(false)
    const leaky = { ...publicFinding, originalText: 'Sim' }
    expect(PublicReportSchema.safeParse({ ...report, findings: [leaky] }).success).toBe(false)
  })

  it('always asks about cross-contact for coeliac', () => {
    expect(TOPICS.gluten_coeliac.question).toMatch(/separately.*utensils/)
  })
})

describe('input validation', () => {
  it('only accepts https links', () => {
    expect(HttpsUrlSchema.safeParse('https://example.com/a.pdf').success).toBe(true)
    expect(HttpsUrlSchema.safeParse('http://example.com').success).toBe(false)
    expect(HttpsUrlSchema.safeParse('javascript:alert(1)').success).toBe(false)
  })

  it('only returns users to paths inside the app', () => {
    expect(LocalPathSchema.safeParse('/restaurants/b1/ask?x=1').success).toBe(true)
    for (const bad of ['//evil.com', '/\\evil.com', 'https://evil.com', '']) {
      expect(LocalPathSchema.safeParse(bad).success).toBe(false)
    }
  })

  it('needs at least one question, with no repeats', () => {
    const call = { branchId: 'b1', spokenLang: 'pt-PT', readingLang: 'en-GB' }
    expect(StartCallRequestSchema.safeParse({ ...call, questionIds: ['peanuts'] }).success).toBe(true)
    expect(StartCallRequestSchema.safeParse({ ...call, questionIds: [] }).success).toBe(false)
    expect(StartCallRequestSchema.safeParse({ ...call, questionIds: [], customQuestion: 'Hi?' }).success).toBe(true)
    expect(StartCallRequestSchema.safeParse({ ...call, questionIds: ['milk', 'milk'] }).success).toBe(false)
  })

  it('never starts a demo call without consent', () => {
    const demo = {
      branchId: 'demo',
      readingLang: 'en-GB',
      questionIds: ['peanuts'],
      answerLang: 'en-GB',
      phoneNumber: '+447700900123',
      consent: true,
    }
    expect(StartDemoCallRequestSchema.safeParse(demo).success).toBe(true)
    expect(StartDemoCallRequestSchema.safeParse({ ...demo, consent: false }).success).toBe(false)
    expect(StartDemoCallRequestSchema.safeParse({ ...demo, phoneNumber: '07700900123' }).success).toBe(false)
  })

  it('searches by city or coordinates, not both or neither', () => {
    const coordinates = { latitude: 38.7, longitude: -9.1 }
    expect(SearchRequestSchema.safeParse({ city: 'Lisbon' }).success).toBe(true)
    expect(SearchRequestSchema.safeParse({ coordinates }).success).toBe(true)
    expect(SearchRequestSchema.safeParse({ city: 'Lisbon', coordinates }).success).toBe(false)
    expect(SearchRequestSchema.safeParse({ query: 'Casa' }).success).toBe(false)
  })
})

describe('shape', () => {
  it('describes every topic', () => {
    expect(Object.keys(TOPICS).sort()).toEqual([...TopicSchema.options].sort())
  })

  it('accepts each kind of live event', () => {
    const base = { callId: 'c1', seq: 1, at }
    const events = [
      { ...base, type: 'state', state: 'queued', statusDetail: 'Dialling' },
      {
        ...base,
        type: 'caption',
        utteranceId: 'u1',
        final: true,
        speaker: 'staff',
        original: 'Boa tarde',
        originalLang: 'pt-PT',
        translationStatus: 'pending',
      },
      { ...base, type: 'message', messageId: 'm1', status: 'spoken' },
      { ...base, type: 'finding', finding },
    ]
    for (const event of events) expect(CallEventSchema.safeParse(event).success).toBe(true)
    expect(CallEventSchema.safeParse({ ...base, type: 'audio' }).success).toBe(false)
  })
})
