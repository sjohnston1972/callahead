// Milestone V3: other languages, translation, machines, hold, ringing again, and "do not call".
import { CallEventSchema, type Caption } from '@callahead/contract'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CallReport } from '../../src/call-port'
import type { CallPlan } from '../../src/voice/agent'
import { PHRASES, RESULT_WORDS } from '../../src/voice/phrases'
import { atGoodHour, atLocalClock, localTime } from '../../src/voice/times'
import { HINTS } from '../../src/voice/twilio'
import { mayBeRecording } from '../../src/voice/who-answered'
import { fakeCall, testPlan } from './fake-call'

const reports: CallReport[] = []
vi.mock('../../src/api/call-store', () => ({
  recordCall: async (_env: unknown, report: CallReport) => void reports.push(structuredClone(report)),
}))

// ---------- A pretend Claude and Twilio ----------

type Turn = { text?: string; tool?: string; input?: object }
let turns: Turn[]
let answered: { who: string; digits: string }
let translation: (line: string) => Promise<object | 'fail'>
let notes: object[]
let systems: string[]
let lastMessages: string
let calls: number

const bytes = (events: { type: string }[]) =>
  events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('')

function speak({ text, tool, input = {} }: Turn): Response {
  const blocks = [
    ...(text ? [{ start: { type: 'text', text: '' }, delta: { type: 'text_delta', text } }] : []),
    ...(tool
      ? [{ start: { type: 'tool_use', id: `t${Math.random()}`, name: tool, input: {} }, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) } }]
      : []),
  ]
  const usage = { input_tokens: 1, output_tokens: 1 }
  const message = { id: 'm', type: 'message', role: 'assistant', model: 'm', content: [], stop_reason: null, stop_sequence: null, usage }
  const events = [
    { type: 'message_start', message },
    ...blocks.flatMap(({ start, delta }, index) => [
      { type: 'content_block_start', index, content_block: start },
      { type: 'content_block_delta', index, delta },
      { type: 'content_block_stop', index },
    ]),
    { type: 'message_delta', delta: { stop_reason: tool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ]
  return new Response(bytes(events), { headers: { 'Content-Type': 'text/event-stream' } })
}

const answer = (value: object) =>
  Response.json({
    id: 'm', type: 'message', role: 'assistant', model: 'm', stop_reason: 'end_turn', stop_sequence: null,
    content: [{ type: 'text', text: JSON.stringify(value) }], usage: { input_tokens: 1, output_tokens: 1 },
  })

beforeEach(() => {
  turns = []
  notes = []
  systems = []
  reports.length = 0
  calls = 0
  answered = { who: 'person', digits: '' }
  translation = async (line) => ({ translation: `EN ${line}`, uncertain: false })
  vi.stubGlobal('fetch', async (input: string | URL | Request, init: RequestInit = {}) => {
    if (String(input).includes('api.twilio.com')) {
      if (String(input).endsWith('/Calls.json')) calls += 1
      return Response.json({ sid: `CA${calls}` })
    }
    const request = JSON.parse(String(init.body)) as { stream?: boolean; system: unknown; messages: { content: string }[]; model: string }
    const system = JSON.stringify(request.system)
    if (request.stream) {
      systems.push(system)
      lastMessages = JSON.stringify(request.messages)
      const turn = turns.shift()
      return turn ? speak(turn) : Response.json({}, { status: 400 })
    }
    if (system.includes('Decide who or what is talking')) return answer(answered)
    if (system.includes('You translate a phone call')) {
      const result = await translation((JSON.parse(request.messages[0]?.content ?? '{}') as { line: string }).line)
      return result === 'fail' ? Response.json({}, { status: 400 }) : answer(result)
    }
    if (system.includes('You take notes')) return answer(notes.shift() ?? { answers: [] })
    return answer({ answers: [], summary: 'A summary.' })
  })
})
vi.spyOn(console, 'error').mockImplementation(() => undefined)
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const portuguese: CallPlan = { ...testPlan, spokenLang: 'pt-PT', introduceAs: 'language_barrier' }

async function connected(plan: CallPlan = testPlan, more: object = {}, ...next: Turn[]) {
  const call = fakeCall({}, plan)
  await call.start(more)
  await call.relay({ type: 'setup', callSid: 'CA1' })
  await call.staffSay('Casa Lima.')
  await call.voice('on')
  await call.voice('off')
  turns.push(...next)
  return call
}
type Call = ReturnType<typeof fakeCall>
const captions = (call: Call) => call.events().filter((event) => event.type === 'caption') as unknown as Caption[]
const stored = (call: Call) => call.disk.get('call') as { ringAt?: number; to?: string; speaking: string; attempt: number; findings: object; transcript: object[] }
const states = (call: Call) => call.events().flatMap((event) => (event.type === 'state' ? [event.state] : []))
/** Lets the clock reach the time of the next alarm, and runs it. */
async function nextAlarm(call: Call) {
  vi.useFakeTimers({ now: call.alarmAt() ?? 0, toFake: ['Date'] })
  await call.alarm()
}

// ---------- Tests ----------

describe('languages', () => {
  it('introduces itself in the language of the call, and always says that it is a machine and that the call becomes text', () => {
    for (const { introduction, who } of Object.values(PHRASES)) {
      for (const person of Object.values(who)) {
        expect(introduction(person)).toMatch(/autom[aá]ti|automated/)
        expect(introduction(person)).toMatch(/text/)
      }
    }
  })

  it('hints never push an unclear answer towards good news', () => {
    for (const hints of Object.values(HINTS)) expect(hints).not.toMatch(/free|safe|yes|separate|\bsem\b|\bsin\b|\bsans\b/i)
  })

  it('sends each caption at once, and again with its translation', async () => {
    const call = await connected(portuguese, {}, { text: 'Há amendoins nos pratos?' })
    await call.staffSay('Pode dizer.')
    await vi.waitFor(() => expect(captions(call).filter(({ translationStatus }) => translationStatus === 'ok')).toHaveLength(4))
    const mine = captions(call).filter(({ original }) => original === 'Pode dizer.')
    expect(mine).toMatchObject([
      { translationStatus: 'pending', originalLang: 'pt-PT' },
      { translationStatus: 'ok', translated: 'EN Pode dizer.', utteranceId: mine[0]?.utteranceId },
    ])
    expect(systems[0]).toContain('European Portuguese')
    for (const event of call.events()) CallEventSchema.parse(event)
  })

  it('translates nothing when the customer reads the language of the call', async () => {
    const call = await connected(testPlan, {}, { text: 'Are there peanuts?' })
    await call.staffSay('Go on.')
    expect(captions(call).every(({ translationStatus }) => translationStatus === 'not_needed')).toBe(true)
  })

  it('keeps the original words when a translation fails, and marks a doubtful one', async () => {
    translation = async (line) => (line === 'Casa Lima.' ? 'fail' : { translation: 'Hmm', uncertain: true })
    const call = await connected(portuguese)
    await vi.waitFor(() => expect(captions(call).map(({ translationStatus }) => translationStatus)).toContain('uncertain'))
    expect(captions(call).find(({ translationStatus }) => translationStatus === 'failed')).toMatchObject({ original: 'Casa Lima.' })
  })

  it('never shows a translation of words that staff did not hear', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => (release = resolve))
    translation = async (line) => {
      if (line.startsWith('Há amendoins nos')) await gate
      return { translation: `EN ${line}`, uncertain: false }
    }
    const call = await connected(portuguese, {}, { text: 'Há amendoins nos pratos da casa?' })
    await call.staffSay('Pode dizer.')
    await call.voice('on')
    await call.relay({ type: 'interrupt', utteranceUntilInterrupt: 'Há amend' })
    release()
    await vi.waitFor(() => expect(captions(call).at(-1)?.translated).toBe('EN Há amend...'))
    expect(captions(call).some(({ translated }) => translated?.includes('pratos'))).toBe(false)
  })

  it('changes language when staff ask, and speaks only after the change', async () => {
    const call = await connected(portuguese, {}, { tool: 'switch_language', input: { language: 'en-GB' } }, { text: 'Are there peanuts?' })
    const before = call.sent.length
    await call.staffSay('Sorry, do you speak English?')
    expect(call.sent.slice(before)).toMatchObject([
      { type: 'language', ttsLanguage: 'en-GB', transcriptionLanguage: 'en-GB' },
      { type: 'text', token: 'Are there peanuts?', lang: 'en-GB', last: true },
    ])
    expect(systems.at(-1)).toContain('British English')
    expect(captions(call).at(-1)).toMatchObject({ originalLang: 'en-GB', translationStatus: 'not_needed' })
  })

  it('writes fixed results in the language of the customer', async () => {
    const call = await connected({ ...testPlan, readingLang: 'fr-FR' })
    await call.hangUp()
    await call.alarm()
    expect((await call.state()).findings[0]?.text).toBe(RESULT_WORDS['fr-FR'].unconfirmed)
  })
})

describe('machines', () => {
  const voicemail = 'You have reached Casa Lima. We cannot take your call right now, so please leave a message after the tone.'

  it('lets only a long greeting wait for a second look', () => {
    expect(mayBeRecording('Casa Lima, boa tarde, em que posso ajudar?', false)).toBe(false)
    expect(mayBeRecording(voicemail, false)).toBe(true)
    expect(mayBeRecording('Prima um.', false)).toBe(true)
    expect(mayBeRecording('Deixe a sua mensagem.', false)).toBe(true)
    expect(mayBeRecording('Olá', true)).toBe(true)
  })

  it('leaves no message, keeps nothing a recording said, and rings again half an hour later', async () => {
    answered = { who: 'voicemail', digits: '' }
    const call = fakeCall()
    await call.start()
    await call.relay({ type: 'setup', callSid: 'CA1' })
    await call.staffSay(voicemail)
    expect(call.sent.filter(({ type }) => type === 'text')).toEqual([])
    await call.hangUp()
    expect(stored(call)).toMatchObject({ transcript: [], findings: {} })
    const wait = (stored(call).ringAt ?? 0) - Date.now()
    expect(wait).toBeGreaterThan(29 * 60_000)
    expect((await call.state()).state).toBe('queued')
  })

  it('does not count a note about a recording that arrives late', async () => {
    const call = await connected(testPlan, {}, { tool: 'end_call', input: { outcome: 'voicemail' } })
    notes = [{ answers: [{ key: 'peanuts', status: 'answered', value: 'yes', text: 'No peanuts.', caveats: [] }] }]
    const said = call.staffSay('Please leave a message after the tone.')
    await vi.waitFor(async () => expect((await call.state()).outcome).toBe('voicemail'))
    await call.hangUp()
    await said
    expect(stored(call).findings).toEqual({})
  })

  it('gives up after three attempts', async () => {
    const call = fakeCall()
    await call.start()
    await call.status('no-answer', 2, 'CA1')
    await nextAlarm(call)
    await call.status('busy', 2, 'CA2')
    expect((await call.state()).state).toBe('queued')
    await nextAlarm(call)
    await call.status('no-answer', 2, 'CA3')
    expect((await call.state()).state).toBe('no_answer')
    expect(calls).toBe(3)
    expect(stored(call).to).toBeUndefined()
    await vi.waitFor(() => expect(reports.at(-1)).toMatchObject({ state: 'no_answer', attempt: 3 }))
  })

  it.each(['demo', 'test'])('rings a %s phone only once', async (kind) => {
    const call = fakeCall()
    await call.start({ kind })
    await call.status('no-answer', 2, 'CA1')
    expect((await call.state()).state).toBe('no_answer')
  })

  it('presses a key in a phone menu, and introduces itself only to a person', async () => {
    answered = { who: 'menu', digits: '1' }
    const call = fakeCall()
    await call.start()
    await call.relay({ type: 'setup', callSid: 'CA1' })
    await call.staffSay('Welcome to Casa Lima. For reservations press one. For our opening hours press two. To hear this again press nine.')
    expect(call.sent).toEqual([{ type: 'sendDigits', digits: '1' }])
    expect(call.events().at(-1)).toMatchObject({ statusDetail: 'Navigating phone menu' })
    answered = { who: 'person', digits: '' }
    await call.staffSay('Good afternoon.')
    expect(call.spoken()).toContain('automated assistant')
  })

  it('does not hang up on a person only because Twilio thinks it is a machine', async () => {
    const call = await connected(testPlan, {}, { text: 'Are there peanuts?' })
    await call.ask('amd', { answeredBy: 'machine_start', callSid: 'CA1' })
    await call.staffSay('Yes, go ahead.')
    expect((await call.state()).state).toBe('connected')
    expect(call.spoken()).toContain('Are there peanuts?')
  })

  it('hangs up when a machine answered and nobody speaks after our introduction', async () => {
    vi.useFakeTimers()
    const call = await connected()
    await call.ask('amd', { answeredBy: 'machine_start', callSid: 'CA1' })
    await vi.advanceTimersByTimeAsync(11_000)
    expect((await call.state()).outcome).toBe('voicemail')
    expect(call.spoken()).not.toContain('still there')
  })
})

describe('hold', () => {
  it('waits in silence for two minutes, asks once, and then says goodbye', async () => {
    vi.useFakeTimers()
    const call = await connected(testPlan, {}, { text: 'Of course.', tool: 'hold' })
    await call.staffSay('One moment, I will ask the kitchen.')
    expect(call.events().filter(({ type }) => type === 'state').at(-1)).toMatchObject({ state: 'connected', statusDetail: 'On hold' })
    await vi.advanceTimersByTimeAsync(115_000)
    expect(call.spoken()).not.toContain('still there')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(call.spoken()).toContain('still there')
    await vi.advanceTimersByTimeAsync(20_000)
    expect(await call.state()).toMatchObject({ state: 'ending', outcome: 'staff_ended' })
  })

  it('carries on when staff come back', async () => {
    const call = await connected(testPlan, {}, { text: 'Of course.', tool: 'hold' }, { text: 'Thank you. Is there a step?' })
    await call.staffSay('One moment.')
    await call.staffSay('Hello? Yes, there are peanuts.')
    expect(call.events().filter(({ type }) => type === 'state').at(-1)).toMatchObject({ statusDetail: 'Asking questions' })
    expect(call.spoken()).toContain('Is there a step?')
  })
})

describe('ringing back', () => {
  const inTwoHours = () => localTime(Date.now() + 2 * 3_600_000, 'Europe/Lisbon').split(' ')[1] ?? ''
  const tomorrow = { time: '16:05', days_from_today: 1 }

  it('agrees a time, rings again then, and asks only what is still open', async () => {
    const call = await connected(testPlan, {}, { text: 'Is there a step?' }, { text: 'Of course. Goodbye.', tool: 'schedule_callback', input: tomorrow })
    notes = [{ answers: [{ key: 'peanuts', status: 'answered', value: 'no', text: 'In the dessert.', caveats: [] }] }]
    await call.staffSay('There are peanuts in the dessert.')
    await call.staffSay('We are busy, ring tomorrow after four.')
    await call.followUp('Is there a garden?')
    await call.hangUp()
    const { ringAt = 0 } = stored(call)
    expect(localTime(ringAt, 'Europe/Lisbon')).toContain('16:05')
    expect(call.events().at(-1)).toMatchObject({ state: 'queued', statusDetail: 'Staff asked us to ring back', scheduledFor: new Date(ringAt).toISOString() })
    await vi.waitFor(() => expect(reports.at(-1)).toMatchObject({ state: 'queued', attempt: 1, scheduledFor: new Date(ringAt).toISOString() }))

    // News about the first attempt comes late.
    await call.status('completed', 9, 'CA1')
    expect((await call.state()).state).toBe('queued')
    expect(calls).toBe(1)

    await nextAlarm(call)
    expect(calls).toBe(2)
    await call.relay({ type: 'setup', callSid: 'CA2' })
    await call.staffSay('Casa Lima.')
    await call.voice('on')
    await call.voice('off')
    turns.push({ text: 'Hello again. Is there a step?' })
    await call.staffSay('Yes?')
    expect(systems.at(-1)).toContain('ringing back')
    expect(systems.at(-1)).not.toContain('Which dishes contain peanuts')
    expect(systems.at(-1)).toContain('step-free route')
    await call.hangUp()
    await call.alarm()
    expect((await call.state()).state).toBe('complete')
  })

  it('refuses a time that has passed, and asks again', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-21T17:00:00Z'), toFake: ['Date'] })
    const call = await connected(testPlan, {}, { tool: 'schedule_callback', input: { time: '16:00' } }, { text: 'Sorry, which time suits you?' })
    await call.staffSay('Call after four.')
    expect(lastMessages).toContain('That time has passed')
    expect((await call.state()).state).toBe('connected')
  })

  it('keeps its promise when Claude also ends the call', async () => {
    const call = await connected(testPlan, {}, { tool: 'schedule_callback', input: tomorrow })
    await call.staffSay('Ring tomorrow after four.')
    expect((await call.state()).outcome).toBe('callback')
    turns.push({ text: 'Goodbye.', tool: 'end_call', input: { outcome: 'staff_ended' } })
    await call.staffSay('Bye.')
    await call.hangUp()
    expect((await call.state()).state).toBe('queued')
  })

  it('does not ring a judge again', async () => {
    const call = await connected(testPlan, { kind: 'demo' }, { tool: 'schedule_callback', input: { time: inTwoHours(), days_from_today: 0 } }, { text: 'I cannot ring again. Goodbye.', tool: 'end_call', input: { outcome: 'staff_ended' } })
    await call.staffSay('Ring me later.')
    await call.hangUp()
    expect((await call.state()).state).toBe('summarising')
  })

  it('waits for its scheduled time, and the user can cancel before it', async () => {
    const call = fakeCall()
    const scheduledFor = new Date(Date.now() + 3_600_000).toISOString()
    expect(await (await call.start({ scheduledFor })).json()).toMatchObject({ state: 'queued', scheduledFor })
    expect(calls).toBe(0)
    expect(call.alarmAt()).toBe(Date.parse(scheduledFor))
    await call.ask('end', {})
    expect((await call.state()).state).toBe('cancelled')
    expect(states(call)).toEqual(['queued', 'cancelled'])
    await call.alarm()
    expect(calls).toBe(0)
  })

  it('does not ring if calls were switched off while it was waiting', async () => {
    const env = { REAL_CALLS_ENABLED: 'true' }
    const call = fakeCall(env)
    await call.start({ scheduledFor: new Date(Date.now() + 60_000).toISOString() })
    call.env.REAL_CALLS_ENABLED = 'false'
    await nextAlarm(call)
    expect(calls).toBe(0)
    expect((await call.state()).state).toBe('failed')
  })
})

it('never rings a branch again when staff ask for that', async () => {
  const call = await connected(testPlan, {}, { text: 'I am sorry. Goodbye.', tool: 'end_call', input: { outcome: 'do_not_call' } })
  await call.staffSay('Do not call here again.')
  await vi.waitFor(() => expect(reports.at(-1)).toMatchObject({ doNotCall: true }))
  await call.hangUp()
  await call.alarm()
  expect((await call.state()).state).toBe('declined')
})

describe('clock times at the restaurant', () => {
  const at = (text: string) => Date.parse(text)

  it('finds a local time, also across a change of clocks', () => {
    expect(atLocalClock(at('2026-07-01T10:00:00Z'), 'Europe/Lisbon', '16:05', 0)).toBe(at('2026-07-01T15:05:00Z'))
    // Clocks go forward in the night of 28 March 2027.
    expect(atLocalClock(at('2027-03-27T12:00:00Z'), 'Europe/Madrid', '16:00', 0)).toBe(at('2027-03-27T15:00:00Z'))
    expect(atLocalClock(at('2027-03-27T12:00:00Z'), 'Europe/Madrid', '16:00', 1)).toBe(at('2027-03-28T14:00:00Z'))
    // It is already tomorrow in Tokyo.
    expect(atLocalClock(at('2026-12-19T20:00:00Z'), 'Asia/Tokyo', '12:00', 0)).toBe(at('2026-12-20T03:00:00Z'))
  })

  it('never rings in the night', () => {
    expect(atGoodHour(at('2026-12-19T15:00:00Z'), 'Europe/Lisbon')).toBe(at('2026-12-19T15:00:00Z'))
    expect(atGoodHour(at('2026-12-19T22:10:00Z'), 'Europe/Lisbon')).toBe(at('2026-12-20T10:30:00Z'))
    expect(atGoodHour(at('2026-12-19T03:00:00Z'), 'Europe/Lisbon')).toBe(at('2026-12-19T10:30:00Z'))
  })
})
