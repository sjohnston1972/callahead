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
let reportGate: Promise<void> = Promise.resolve()
vi.mock('../../src/api/call-store', async (original) => ({
  ...(await original<typeof import('../../src/api/call-store')>()),
  recordCall: async (_env: unknown, report: CallReport) => {
    await reportGate
    reports.push(structuredClone(report))
  },
}))

// ---------- A pretend Claude and Twilio ----------

type Turn = { text?: string; tool?: string; input?: object; also?: { tool: string; input: object } }
let turns: Turn[]
let answered: { who: string; digits: string } | 'fail'
let whoIsIt: (heard: string) => Promise<typeof answered>
let noteGate: Promise<void>
let translation: (line: string) => Promise<object | 'fail'>
let notes: object[]
let systems: string[]
let lastMessages: string
let calls: number

const bytes = (events: { type: string }[]) =>
  events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('')

function speak({ text, tool, input = {}, also }: Turn): Response {
  const tools = [...(tool ? [{ tool, input }] : []), ...(also ? [also] : [])]
  const blocks = [
    ...(text ? [{ start: { type: 'text', text: '' }, delta: { type: 'text_delta', text } }] : []),
    ...tools.map(({ tool: name, input: given }) => (
      { start: { type: 'tool_use', id: `t${Math.random()}`, name, input: {} }, delta: { type: 'input_json_delta', partial_json: JSON.stringify(given) } }
    )),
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
  // At night nothing rings, so these tests always run at noon.
  vi.useFakeTimers({ now: new Date().setUTCHours(12, 0, 0, 0), toFake: ['Date'] })
  turns = []
  notes = []
  systems = []
  reports.length = 0
  reportGate = Promise.resolve()
  calls = 0
  answered = { who: 'person', digits: '' }
  whoIsIt = async () => answered
  noteGate = Promise.resolve()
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
    if (system.includes('Decide who or what is talking')) {
      const result = await whoIsIt((JSON.parse(request.messages[0]?.content ?? '{}') as { heard: string }).heard)
      return result === 'fail' ? Response.json({}, { status: 400 }) : answer(result)
    }
    if (system.includes('You translate a phone call')) {
      const result = await translation((JSON.parse(request.messages[0]?.content ?? '{}') as { line: string }).line)
      return result === 'fail' ? Response.json({}, { status: 400 }) : answer(result)
    }
    if (system.includes('A customer typed a question')) return answer({ personal: false, suitable: true })
    if (system.includes('You take notes')) {
      const note = notes.shift() ?? { answers: [] }
      await noteGate
      return answer(note)
    }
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

  it('never goes silent right after it has changed language', async () => {
    const call = await connected(portuguese, {}, { tool: 'switch_language', input: { language: 'en-GB' } }, { tool: 'hold' }, { text: 'Are there peanuts?' })
    await call.staffSay('Sorry, do you speak English?')
    expect(call.spoken()).toContain('Are there peanuts?')
    expect(call.events().at(-1)).not.toMatchObject({ statusDetail: 'On hold' })
  })

  it('believes Twilio about the language that staff spoke', async () => {
    const call = await connected({ ...portuguese, readingLang: 'pt-PT' }, {}, { text: 'Há amendoins?' })
    await call.staffSay('Do you speak English?', true, 'en-US')
    await vi.waitFor(() => expect(captions(call).some(({ original, translationStatus }) => original === 'Do you speak English?' && translationStatus === 'ok')).toBe(true))
    expect(captions(call).find(({ original }) => original === 'Do you speak English?')).toMatchObject({ originalLang: 'en-US' })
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
    notes = [{ answers: [{ key: 'peanuts', status: 'answered', value: 'yes', text: 'No peanuts.', caveats: [], staff_quote: '' }] }]
    let release: () => void = () => undefined
    noteGate = new Promise((resolve) => (release = resolve))
    const said = call.staffSay('Please leave a message after the tone.')
    await vi.waitFor(async () => expect((await call.state()).outcome).toBe('voicemail'))
    await call.hangUp()
    expect((await call.state()).state).toBe('queued')
    release()
    await said
    expect(notes).toEqual([]) // it was asked for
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

  const menu = 'For reservations press one.'
  const answerPhone = async () => {
    const call = fakeCall()
    await call.start()
    await call.relay({ type: 'setup', callSid: 'CA1' })
    return call
  }

  it.each([
    'We are closed right now.',
    'Thank you for calling our lovely restaurant, nobody can come to the phone at this moment.',
  ])('stays silent when the check of who is speaking fails: %s', async (words) => {
    vi.useFakeTimers()
    answered = 'fail'
    const call = await answerPhone()
    await call.staffSay(words)
    await vi.advanceTimersByTimeAsync(59_000)
    expect(call.sent).toEqual([])
    await vi.advanceTimersByTimeAsync(2_000)
    expect((await call.state()).outcome).toBe('voicemail')
    expect(call.spoken()).toBe('')
  })

  it('says nothing to a machine that has not spoken yet, or while it finds out who is speaking', async () => {
    vi.useFakeTimers()
    const call = await answerPhone()
    await call.ask('amd', { answeredBy: 'machine_start', callSid: 'CA1' })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(call.sent).toEqual([])

    let release: () => void = () => undefined
    whoIsIt = async () => {
      await new Promise<void>((resolve) => (release = resolve))
      return { who: 'person', digits: '' }
    }
    const said = call.staffSay('Hello, Casa Lima.')
    await call.relay({ type: 'info', name: 'clientSpeaking', value: 'off' })
    await vi.advanceTimersByTimeAsync(3_500)
    expect(call.sent).toEqual([])
    release()
    await said
    expect(call.spoken()).toContain('automated assistant')
  })

  it('presses one key for a menu that arrives in two parts', async () => {
    const heard: string[] = []
    const release: (() => void)[] = []
    whoIsIt = async (text) => {
      heard.push(text)
      await new Promise<void>((resolve) => release.push(resolve))
      return { who: 'menu', digits: String(heard.length) }
    }
    const call = await answerPhone()
    const first = call.staffSay(menu)
    const second = call.staffSay('For opening hours press two.')
    await vi.waitFor(() => expect(release).toHaveLength(2))
    release.forEach((go) => go())
    await Promise.all([first, second])
    expect(call.sent).toEqual([{ type: 'sendDigits', digits: '2' }])
    expect(heard[1]).toBe(`${menu} For opening hours press two.`)
  })

  it('does not hang up on the person who answers after a menu', async () => {
    vi.useFakeTimers()
    answered = { who: 'menu', digits: '1' }
    const call = await answerPhone()
    await call.staffSay(menu)
    await vi.advanceTimersByTimeAsync(1_000)
    answered = { who: 'person', digits: '' }
    await call.staffSay('Casa Lima, good afternoon.')
    await call.voice('on')
    await vi.advanceTimersByTimeAsync(15_000)
    await call.voice('off')
    turns.push({ text: 'Are there peanuts?' })
    await call.staffSay('Go on.')
    await vi.advanceTimersByTimeAsync(61_000)
    expect((await call.state()).state).toBe('connected')
  })

  it('finishes its introduction when Twilio wrongly thinks that a machine answered', async () => {
    vi.useFakeTimers()
    const call = await answerPhone()
    await call.staffSay('Casa Lima.')
    await call.voice('on')
    await call.ask('amd', { answeredBy: 'machine_start', callSid: 'CA1' })
    await vi.advanceTimersByTimeAsync(18_000)
    expect((await call.state()).state).toBe('connected')
    await call.voice('off')
    await vi.advanceTimersByTimeAsync(11_000)
    expect((await call.state()).outcome).toBe('voicemail')
  })

  // Steven's test on 19 Dec 2026: the menu paused after its welcome, and got our introduction.
  it('stays silent after only a welcome, and then presses the key', async () => {
    answered = { who: 'recording', digits: '' }
    const call = await answerPhone()
    await call.staffSay('Welcome to Casa Lima.')
    expect(call.sent).toEqual([])
    answered = { who: 'menu', digits: '1' }
    await call.staffSay('For reservations, press 1.')
    expect(call.sent).toEqual([{ type: 'sendDigits', digits: '1' }])
  })

  // Found by the robot on 19 Dec 2026: the machine paused after its first sentence.
  it.each(['You have reached Casa Lima.', "You've reached Casa Lima.", 'Thank you for calling Casa Lima.', 'Ligou para o Casa Lima.', 'Ha llamado a Casa Lima.', 'Vous êtes bien chez Casa Lima.'])(
    'does not introduce itself to the first words of a machine: %s',
    async (words) => {
      answered = { who: 'recording', digits: '' }
      const call = await answerPhone()
      await call.staffSay(words)
      expect(call.sent).toEqual([])
      answered = { who: 'voicemail', digits: '' }
      await call.staffSay('Please leave a message after the tone.')
      expect((await call.state()).outcome).toBe('voicemail')
      expect(call.spoken()).toBe('')
    },
  )

  it('stops its introduction when it turns out to be talking to a menu, and starts again for the person', async () => {
    const call = await answerPhone()
    await call.staffSay('Casa Lima.')
    await call.voice('on')
    const before = call.sent.length
    expect(call.sent[0]).toMatchObject({ preemptible: true })
    answered = { who: 'menu', digits: '1' }
    await call.staffSay('For reservations, press 1.')
    // The empty text cuts off our own voice.
    expect(call.sent.slice(before)).toEqual([expect.objectContaining({ type: 'text', token: ' ', last: true }), { type: 'sendDigits', digits: '1' }])
    await call.voice('off')
    expect(systems).toHaveLength(0)
    answered = { who: 'person', digits: '' }
    await call.staffSay('Hello, reservations.')
    expect(call.spoken().match(/automated assistant/g)).toHaveLength(2)
  })

  it('recognises a menu that goes on after the introduction', async () => {
    const call = await connected()
    answered = { who: 'menu', digits: '1' }
    await call.staffSay('For reservations, press 1.')
    expect(call.sent.at(-1)).toEqual({ type: 'sendDigits', digits: '1' })
    expect(systems).toHaveLength(0)
  })

  it('leaves at once when it turns out to be talking to voicemail', async () => {
    const call = await connected(testPlan, {}, { text: 'Are there peanuts?' })
    answered = { who: 'voicemail', digits: '' }
    await call.staffSay('Please leave a message after the tone.')
    expect((await call.state()).outcome).toBe('voicemail')
    expect(systems).toHaveLength(0) // it was asked nothing
  })

  it('asks a recording nothing, and starts again for the person after it', async () => {
    const call = await connected(testPlan, {}, { text: 'Are there peanuts?' })
    answered = { who: 'recording', digits: '' }
    await call.staffSay('This call may be recorded.')
    expect(systems).toHaveLength(0)
    answered = { who: 'person', digits: '' }
    await call.staffSay('Hello, reservations.')
    expect(call.spoken().match(/automated assistant/g)).toHaveLength(2)
  })

  it('answers staff when the check fails after our introduction', async () => {
    const call = await connected(testPlan, {}, { text: 'Are there peanuts?' })
    answered = 'fail'
    await call.staffSay('We are nearly closed, but go on.')
    expect(call.spoken()).toContain('Are there peanuts?')
  })

  it('loses nothing when a second sentence comes during the check, even if its own check is faster', async () => {
    vi.useFakeTimers()
    const release: (() => void)[] = []
    whoIsIt = async () => {
      await new Promise<void>((resolve) => release.push(resolve))
      return { who: 'person', digits: '' }
    }
    const call = await connected(testPlan, {}, { text: 'Thank you.' })
    const first = call.staffSay('All our options contain peanuts.')
    // The pause after the first sentence is no reason to answer before we know who is speaking.
    await call.relay({ type: 'info', name: 'clientSpeaking', value: 'off' })
    await vi.advanceTimersByTimeAsync(2_500)
    expect(systems).toHaveLength(0)
    const second = call.staffSay('Yes.')
    await vi.waitFor(() => expect(release).toHaveLength(2))
    release[1]?.()
    await second
    expect(lastMessages).toContain('All our options contain peanuts.')
    expect(lastMessages.match(/Yes\./g)).toHaveLength(1)
    release[0]?.()
    await first
    await vi.advanceTimersByTimeAsync(5_000)
    expect(systems).toHaveLength(1)
  })

  it.each([
    ['is a recording', { who: 'recording', digits: '' } as const],
    ['fails', 'fail' as const],
  ])('introduces itself when only a welcome is followed by silence, and the check %s', async (_, result) => {
    vi.useFakeTimers()
    answered = result
    const call = await answerPhone()
    await call.staffSay('Welcome to Casa Lima.')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(call.sent).toEqual([])
    await vi.advanceTimersByTimeAsync(2_000)
    expect(call.spoken()).toContain('automated assistant')
    // And if it was a menu after all, we still notice.
    answered = { who: 'menu', digits: '1' }
    await call.staffSay('For reservations, press 1.')
    expect(call.sent.at(-1)).toEqual({ type: 'sendDigits', digits: '1' })
  })

  it('presses the key for a second menu that comes quickly, unless somebody speaks first', async () => {
    vi.useFakeTimers()
    const start = async () => {
      calls = 0 // each of them is CA1
      const call = await answerPhone()
      answered = { who: 'menu', digits: '1' }
      await call.staffSay('For English, press 1.')
      await vi.advanceTimersByTimeAsync(1_500)
      answered = { who: 'menu', digits: '2' }
      await call.staffSay('For reception, press 2.')
      expect(call.sent).toHaveLength(1)
      return call
    }
    const quiet = await start()
    await vi.advanceTimersByTimeAsync(3_000)
    expect(quiet.sent).toEqual([{ type: 'sendDigits', digits: '1' }, { type: 'sendDigits', digits: '2' }])

    const spoken = await start()
    answered = { who: 'person', digits: '' }
    await spoken.staffSay('Hello?')
    await vi.advanceTimersByTimeAsync(3_000)
    expect(JSON.stringify(spoken.sent)).not.toContain('"digits":"2"')
  })

  it('never takes a person for a menu once they have answered', async () => {
    const call = await connected(testPlan, {}, { text: 'Are there peanuts?' }, { text: 'Thank you.' })
    await call.staffSay('Yes, go on.')
    answered = { who: 'menu', digits: '1' }
    await call.staffSay('You can press the bell for the side door, that is an option.')
    expect(JSON.stringify(call.sent)).not.toContain('sendDigits')
  })

  it('remembers which key it pressed when the same menu goes on', async () => {
    const heard: string[] = []
    whoIsIt = async (text) => {
      heard.push(text)
      return { who: 'menu', digits: heard.length === 1 ? '1' : '2' } // the second one is a mistake by the model
    }
    const call = await answerPhone()
    await call.staffSay(menu)
    await call.staffSay('For opening hours, press two.')
    expect(heard[1]).toBe(`${menu} (We pressed 1.) For opening hours, press two.`)
    expect(call.sent).toHaveLength(1)
  })

  it('presses nothing for a recording that is not a menu', async () => {
    answered = { who: 'recording', digits: '1' }
    const call = await answerPhone()
    await call.staffSay('This call may be recorded.')
    expect(call.sent).toEqual([])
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
  it('waits for two minutes in all, asks once before that, and then says goodbye', async () => {
    vi.useFakeTimers()
    const call = await connected(testPlan, {}, { text: 'Of course.', tool: 'hold' })
    await call.staffSay('One moment, I will ask the kitchen.')
    expect(call.events().filter(({ type }) => type === 'state').at(-1)).toMatchObject({ state: 'connected', statusDetail: 'On hold' })
    await vi.advanceTimersByTimeAsync(95_000)
    expect(call.spoken()).not.toContain('still there')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(call.spoken()).toContain('still there')
    expect((await call.state()).state).toBe('connected')
    await call.relay({ type: 'info', name: 'clientSpeaking', value: 'off' }) // a noise in the kitchen
    await vi.advanceTimersByTimeAsync(16_000)
    expect(await call.state()).toMatchObject({ state: 'ending', outcome: 'staff_ended' })
    expect(call.spoken().match(/still there/g)).toHaveLength(1)
    expect(call.spoken()).toContain(PHRASES['en-GB'].goodbye)
  })

  it('is not kept on the line by noises', async () => {
    vi.useFakeTimers()
    const noise = { type: 'info', name: 'clientSpeaking', value: 'off' }
    const noisy = await connected(testPlan, {}, { text: 'Of course.', tool: 'hold' })
    await noisy.staffSay('One moment.')
    await vi.advanceTimersByTimeAsync(118_000)
    for (let i = 0; i < 4; i++) {
      await noisy.relay(noise)
      await vi.advanceTimersByTimeAsync(1_000)
    }
    expect((await noisy.state()).outcome).toBe('staff_ended')
  })

  it('does not hang up on somebody who comes back just before the end', async () => {
    vi.useFakeTimers()
    const back = await connected(testPlan, {}, { text: 'Of course.', tool: 'hold' }, { text: 'Thank you. Is there a step?' })
    await back.staffSay('One moment.')
    await vi.advanceTimersByTimeAsync(110_000)
    await back.staffSay('Yes, there are peanuts.')
    await vi.advanceTimersByTimeAsync(25_000)
    expect((await back.state()).state).toBe('connected')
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
    notes = [{ answers: [{ key: 'peanuts', status: 'answered', value: 'no', text: 'In the dessert.', caveats: [], staff_quote: '' }] }]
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

  const callback = { tool: 'schedule_callback', input: tomorrow }
  const ended = (outcome: string) => ({ tool: 'end_call', input: { outcome } })

  it.each([
    ['ring, then end', { ...callback, also: ended('staff_ended') }],
    ['end, then ring', { ...ended('staff_ended'), also: callback }],
  ])('keeps its promise when Claude also ends the call: %s', async (_, turn) => {
    const call = await connected(testPlan, {}, { text: 'Goodbye.', ...turn })
    await call.staffSay('Ring tomorrow after four.')
    expect((await call.state()).timeline.filter(({ event }) => event.startsWith('tool'))).toHaveLength(2)
    await call.hangUp()
    expect((await call.state()).state).toBe('queued')
  })

  it.each([
    ['ring, then never', { ...callback, also: ended('do_not_call') }],
    ['never, then ring', { ...ended('do_not_call'), also: callback }],
  ])('"never ring again" always wins: %s', async (_, turn) => {
    const call = await connected(testPlan, {}, { text: 'Goodbye.', ...turn })
    await call.staffSay('Never ring again.')
    expect((await call.state()).timeline.filter(({ event }) => event.startsWith('tool'))).toHaveLength(2)
    await call.hangUp()
    expect(stored(call).ringAt).toBeUndefined()
    await call.alarm()
    expect((await call.state()).state).toBe('declined')
    expect(reports.at(-1)).toMatchObject({ doNotCall: true })
    expect(calls).toBe(1)
  })

  it('does not ring again when the user pressed End after the promise', async () => {
    const call = await connected(testPlan, {}, { text: 'Goodbye.', ...callback })
    await call.staffSay('Ring tomorrow after four.')
    await call.ask('end', {})
    await call.hangUp()
    expect((await call.state()).state).toBe('summarising')
    expect(stored(call).ringAt).toBeUndefined()
  })

  it('asks again when the agreed time is in the night', async () => {
    const call = await connected(testPlan, {}, { tool: 'schedule_callback', input: { time: '04:00', days_from_today: 1 } }, { text: 'Do you mean four in the afternoon?' })
    await call.staffSay('Ring tomorrow at four.')
    expect(lastMessages).toContain('Nobody is there at that time')
    expect((await call.state()).state).toBe('connected')
  })

  it.each(['2026-12-22T02:00:00Z', '2026-12-21T23:04:00Z'])('does not ring in the night because an alarm came late: %s', async (now) => {
    const call = fakeCall()
    vi.useFakeTimers({ now: Date.parse('2026-12-21T12:00:00Z'), toFake: ['Date'] })
    await call.start({ scheduledFor: '2026-12-21T22:59:00.000Z' })
    vi.setSystemTime(Date.parse(now))
    await call.alarm()
    expect(calls).toBe(0)
    expect(stored(call).ringAt).toBe(Date.parse('2026-12-22T10:30:00Z'))
    expect(call.alarmAt()).toBe(Date.parse('2026-12-22T10:30:00Z'))
  })

  it('keeps a late evening time that staff chose, even if the alarm is a little late', async () => {
    const call = fakeCall()
    vi.useFakeTimers({ now: Date.parse('2026-12-21T12:00:00Z'), toFake: ['Date'] })
    await call.start({ scheduledFor: '2026-12-21T22:00:00.000Z' })
    vi.setSystemTime(Date.parse('2026-12-21T22:11:00Z'))
    await call.alarm()
    expect(calls).toBe(1)
  })

  it.each(['real', 'demo'])('does not ring a number that has opted out since, or when we cannot check that (%s call)', async (kind) => {
    for (const change of [{ optedOut: true }, { works: false }]) {
      const call = fakeCall({ REAL_CALLS_ENABLED: 'true' })
      await call.start({ kind, scheduledFor: new Date(Date.now() + 60_000).toISOString() })
      Object.assign(call.database, change)
      await nextAlarm(call)
      expect((await call.state()).state).toBe('failed')
    }
    expect(calls).toBe(0)
  })

  it('rings once when the same call is started twice at the same moment', async () => {
    const call = fakeCall({}, { ...testPlan, customQuestion: 'Is there a garden?' })
    const replies = await Promise.all([call.start(), call.start()])
    expect(replies.map(({ status }) => status).sort()).toEqual([201, 409])
    expect(calls).toBe(1)
  })

  it('ignores the connection of an earlier attempt', async () => {
    const call = fakeCall()
    await call.start()
    await call.status('no-answer', 2, 'CA1')
    await nextAlarm(call)
    await call.status('ringing', 1, 'CA2')
    // The first attempt connects late. We only know that from its ID, and it may also close without one.
    await call.relay({ type: 'prompt', voicePrompt: 'Old words.', last: true })
    await call.relay({ type: 'setup', callSid: 'CA1' })
    await call.hangUp(1006)
    expect((await call.state()).state).toBe('ringing')
    call.newConnection()
    await call.relay({ type: 'setup', callSid: 'CA2' })
    await call.relay({ type: 'prompt', voicePrompt: 'Old words.', last: true }, 1)
    await call.hangUp(1006, 1)
    expect((await call.state()).state).toBe('connected')
    expect(stored(call).transcript).toEqual([])
  })

  it('uses one connection for each attempt', async () => {
    const call = await connected()
    await call.relay({ type: 'setup', callSid: 'CA1' }, 1.5)
    await call.relay({ type: 'prompt', voicePrompt: 'From the second one.', last: true }, 1.5)
    await call.hangUp(1006, 1.5)
    expect((await call.state()).state).toBe('connected')
    expect(JSON.stringify(stored(call).transcript)).not.toContain('second one')
    turns.push({ text: 'Are there peanuts?' })
    await call.staffSay('Go on.')
    expect(call.spoken()).toContain('Are there peanuts?')
  })

  it('keeps the alarm of a call that was cancelled while the waiting time was being reported', async () => {
    let release: () => void = () => undefined
    reportGate = new Promise((resolve) => (release = resolve))
    const call = fakeCall()
    const scheduledFor = new Date(Date.now() + 5 * 24 * 3_600_000).toISOString()
    const starting = call.start({ scheduledFor })
    await vi.waitFor(() => expect(stored(call)?.ringAt).toBeDefined())
    const ending = call.ask('end', {})
    release()
    await Promise.all([starting, ending])
    expect((await call.state()).state).toBe('cancelled')
    expect(call.alarmAt()).toBeLessThan(Date.now() + 60_000)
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
    await call.start({ to: '+351211234567', scheduledFor: new Date(Date.now() + 60_000).toISOString() })
    call.env.REAL_CALLS_ENABLED = 'false'
    await nextAlarm(call)
    expect(calls).toBe(0)
    expect((await call.state()).state).toBe('failed')
  })

  it('does not ring an old developer number after the setting has changed', async () => {
    const call = fakeCall()
    await call.start({ kind: 'test', scheduledFor: new Date(Date.now() + 60_000).toISOString() })
    call.env.DEV_CALL_NUMBER = '+447700900124'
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
