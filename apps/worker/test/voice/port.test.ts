// The connection between the phone call and the API: what the API can read, and what D1 is told.
import { CallSnapshotSchema } from '@callahead/contract'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CallReport } from '../../src/call-port'
import type { Env } from '../../src/env'
import { switchedOn } from '../../src/test-restaurant'
import { startCall } from '../../src/voice/session'
import { fakeCall, testPlan } from './fake-call'

const reports: CallReport[] = []
let databaseWorks = true
vi.mock('../../src/api/call-store', async (original) => ({
  ...(await original<typeof import('../../src/api/call-store')>()),
  recordCall: async (_env: Env, report: CallReport) => {
    if (!databaseWorks) throw new Error('secret words')
    reports.push(structuredClone(report))
  },
}))

const LiveCallSchema = CallSnapshotSchema.pick({
  state: true, lastSeq: true, revision: true, captions: true, findings: true, followUps: true, statusDetail: true,
  startedAt: true, endedAt: true, captionsExpireAt: true, summaryText: true,
}).strict()

const toConsole = vi.spyOn(console, 'error').mockImplementation(() => undefined)
beforeEach(() => {
  reports.length = 0
  databaseWorks = true
  // Twilio accepts the call. Claude is down, so nothing can be confirmed.
  vi.stubGlobal('fetch', async (url: string | URL | Request) =>
    String(url).includes('api.twilio.com') ? Response.json({ sid: 'CA1' }) : Response.json({}, { status: 400 }),
  )
})
afterEach(() => {
  vi.unstubAllGlobals()
  toConsole.mockClear()
})

async function finishedCall() {
  const call = fakeCall()
  await call.start()
  await call.relay({ type: 'setup', callSid: 'CA1' })
  await call.staffSay('Hello, Casa Lima.')
  await call.hangUp()
  for (let attempt = 0; attempt < 3; attempt++) await call.alarm()
  await vi.waitFor(() => expect(reports.length + toConsole.mock.calls.length).toBeGreaterThan(0))
  return call
}
const snapshot = async (call: ReturnType<typeof fakeCall>) => LiveCallSchema.parse(await (await call.ask('snapshot')).json())

it('gives a snapshot that fits the contract, during and after the call', async () => {
  const call = fakeCall()
  await call.start()
  expect(await snapshot(call)).toMatchObject({ state: 'queued', captions: [] })
  const done = await snapshot(await finishedCall())
  expect(done).toMatchObject({ state: 'complete', captions: [{ speaker: 'staff', final: true }, { speaker: 'assistant' }] })
  expect(done.captionsExpireAt && done.endedAt && done.startedAt).toBeTruthy()
})

it('reports each state, and the checked answers only at the end', async () => {
  await finishedCall()
  await vi.waitFor(() => expect(reports.at(-1)?.state).toBe('complete'))
  expect(reports.filter(({ result }) => result)).toHaveLength(1)
  expect(reports.at(-1)?.result?.findings).toHaveLength(testPlan.questionIds.length)
  expect(reports.map(({ lastSeq }) => lastSeq)).toEqual([...reports.map(({ lastSeq }) => lastSeq)].sort((a, b) => a - b))
  // What was said stays in the Durable Object.
  expect(JSON.stringify(reports)).not.toContain('Casa Lima')
})

it('tries again when the database was down at the end of the call', async () => {
  databaseWorks = false
  const call = await finishedCall()
  expect(reports).toHaveLength(0)
  expect(call.alarmAt()).toBeLessThan(Date.now() + 60_000)
  expect(JSON.stringify(toConsole.mock.calls)).not.toContain('secret words')
  databaseWorks = true
  await call.alarm()
  expect(reports.at(-1)).toMatchObject({ state: 'complete', callId: 'c1' })
  expect(call.alarmAt()).toBeGreaterThan(Date.now() + 29 * 24 * 60 * 60 * 1000)
})

it('may always ring our own test phone and the robot, and nobody else, while calls are switched off', () => {
  const env = { REAL_CALLS_ENABLED: 'false', DEV_CALL_NUMBER: '+447700900123', DEV_ROBOT_APP: 'AP1' } as Env
  expect(['+447700900123', 'app:AP1', '+447700900124', 'app:AP2', '', undefined].map((to) => switchedOn(env, 'real', to))).toEqual([true, true, false, false, false, false])
  const bare = { REAL_CALLS_ENABLED: 'false', DEV_CALL_NUMBER: '' } as Env
  expect(['', 'app:', 'app:undefined', undefined].some((to) => switchedOn(bare, 'real', to))).toBe(false)
  // A judge who types our number does not ring us.
  expect(switchedOn(env, 'demo', '+447700900123')).toBe(false)
  const open = { ...env, REAL_CALLS_ENABLED: 'true' } as Env
  expect(['real', 'demo', 'test'].map((kind) => switchedOn(open, kind, '+351211234567'))).toEqual([true, false, false])
  const demo = { ...env, DEMO_CALLS_ENABLED: 'true' } as Env
  expect(['real', 'demo', 'test'].map((kind) => switchedOn(demo, kind, '+351211234567'))).toEqual([false, true, false])
  expect(switchedOn(env, 'test', '+447700900123')).toBe(true)
})

it('never rings anyone while calls are switched off', async () => {
  const env = { REAL_CALLS_ENABLED: 'false' } as Env
  const call = { callId: 'c1', kind: 'real', to: '+447700900123', timeZone: 'Europe/Lisbon', plan: testPlan } as const
  expect(await startCall(env, call)).toEqual({ ok: false, reason: 'calls_disabled' })
})

it('answers 400, so that the API can explain it, when the question holds contact details', async () => {
  const call = fakeCall()
  const plan = { ...testPlan, customQuestion: 'Can you ring me on 07700 900123?' }
  expect((await call.ask('start', { callId: 'c1', kind: 'real', to: '+351210000000', timeZone: 'Europe/Lisbon', plan })).status).toBe(400)
})
