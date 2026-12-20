// Booking a table in the same call: the offer, the diner's tap, the talk after it, the check, and what is deleted.
import { BookingSchema, CallEventSchema, CallSnapshotSchema, type Booking } from '@callahead/contract'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CallReport } from '../../src/call-port'
import { callInstructions } from '../../src/voice/agent'
import { fakeCall, testPlan } from './fake-call'

const reports: CallReport[] = []
vi.mock('../../src/api/call-store', async (original) => ({
  ...(await original<typeof import('../../src/api/call-store')>()),
  recordCall: async (_env: unknown, report: CallReport) => void reports.push(structuredClone(report)),
}))

// ---------- A pretend Claude and Twilio ----------

type Tool = { tool: string; input?: object }
type Turn = { text?: string; tools?: Tool[] }
type Request = { stream?: boolean; system: unknown; messages: unknown[]; model: string }

let turns: Turn[]
let requests: Request[]
/** Everything sent to any model. */
let sentToClaude: string[]
let notes: () => Promise<object>
let noteIsFit: boolean
let bookingCheck: object | 'fail'
let checks: string[]
let review: object
let twilioCalls: URLSearchParams[]

function speak({ text, tools = [] }: Turn): Response {
  const blocks = [
    ...(text ? [{ start: { type: 'text', text: '' }, delta: { type: 'text_delta', text } }] : []),
    ...tools.map(({ tool, input = {} }) => ({
      start: { type: 'tool_use', id: `t${Math.random()}`, name: tool, input: {} },
      delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) },
    })),
  ]
  const usage = { input_tokens: 1, output_tokens: 1 }
  const events = [
    { type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'm', content: [], stop_reason: null, stop_sequence: null, usage } },
    ...blocks.flatMap(({ start, delta }, index) => [
      { type: 'content_block_start', index, content_block: start },
      { type: 'content_block_delta', index, delta },
      { type: 'content_block_stop', index },
    ]),
    { type: 'message_delta', delta: { stop_reason: tools.length ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ]
  const body = events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('')
  return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })
}

const answer = (value: object) =>
  Response.json({
    id: 'm', type: 'message', role: 'assistant', model: 'm', stop_reason: 'end_turn', stop_sequence: null,
    content: [{ type: 'text', text: JSON.stringify(value) }], usage: { input_tokens: 1, output_tokens: 1 },
  })

const noted = (key: string, change: object = {}) => ({
  key, status: 'answered', value: 'yes', text: `Yes to ${key}.`, caveats: [], staff_quote: 'Yes, no problem.', personal: false, ...change,
})
const ALL_YES = { answers: [noted('peanuts'), noted('step_free_route')] }

const FIRST = 'Zoë'
const LAST = 'Quillfeather'
const NUMBER = '+447700900456'
const request = { date: '2027-01-15', time: '20:00', partySize: 2, note: 'A quiet corner, please.', firstName: FIRST, lastName: LAST, phoneNumber: NUMBER }
const SECRET = /quillfeather|zoë|900456|900 ?456|4 5 6/i

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2027-01-10T12:00:00Z'), toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  turns = []
  requests = []
  sentToClaude = []
  reports.length = 0
  notes = async () => ALL_YES
  noteIsFit = true
  bookingCheck = { agreed: 'agreed', staff_quote: 'Yes, that is booked.', note_acknowledged: true }
  checks = []
  review = { ...ALL_YES, summary: 'All good.' }
  twilioCalls = []
  vi.stubGlobal('fetch', async (input: string | URL | globalThis.Request, init: RequestInit = {}) => {
    if (String(input).includes('api.twilio.com')) {
      twilioCalls.push(new URLSearchParams(String(init.body)))
      return Response.json({ sid: 'CA1' })
    }
    const body = JSON.parse(String(init.body)) as Request
    sentToClaude.push(String(init.body))
    const system = JSON.stringify(body.system)
    if (body.stream) {
      requests.push(body)
      const turn = turns.shift()
      return turn ? speak(turn) : Response.json({}, { status: 400 })
    }
    if (system.includes('A customer typed a note')) return answer({ personal: false, suitable: noteIsFit })
    if (system.includes('A customer typed a question')) return answer({ personal: false, suitable: true })
    if (system.includes('tried to book a table')) {
      checks.push(JSON.stringify(body.messages))
      return bookingCheck === 'fail' ? Response.json({}, { status: 400 }) : answer(bookingCheck)
    }
    return answer(body.model.includes('sonnet') ? review : await notes())
  })
})
const toConsole = vi.spyOn(console, 'error').mockImplementation(() => undefined)
afterEach(() => {
  expect(JSON.stringify(toConsole.mock.calls)).not.toMatch(SECRET)
  toConsole.mockClear()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

// ---------- Steps that most tests share ----------

const HOLD: Turn = { text: 'They may want a table. One moment, please.', tools: [{ tool: 'ask_customer' }] }
const ASK: Turn = { text: 'They say yes. A table for [NAME], please?' }

type Call = ReturnType<typeof fakeCall>
/** Staff have heard the introduction and answered. */
async function connected({ watching = true, ...more }: { watching?: boolean; booking?: object; timeZone?: string } = {}) {
  const call = fakeCall()
  await call.start({ booking: request, ...more })
  if (watching) await call.ask('events')
  await call.relay({ type: 'setup', callSid: 'CA1' })
  await call.staffSay('Hello, Casa Lima.')
  await call.voice('on')
  await call.voice('off')
  return call
}
const booking = async (call: Call): Promise<Booking> =>
  BookingSchema.parse(((await (await call.ask('state')).json()) as { booking: unknown }).booking)
const until = async (call: Call, status: Booking['status']): Promise<Booking> => {
  await vi.waitFor(async () => expect((await booking(call)).status).toBe(status), { timeout: 8_000 })
  return booking(call)
}
/** The diner sees the offer. */
async function offered(more: Parameters<typeof connected>[0] = {}) {
  const call = await connected(more)
  turns.push(HOLD)
  await call.staffSay('Yes, no problem.')
  const { offer } = await until(call, 'offered')
  return { call, offerId: offer?.id ?? '' }
}
const tap = (call: Call, offerId: string, decision: 'book' | 'decline' = 'book') => call.ask('booking', { offerId, decision })
const turnsDone = (count: number) => vi.waitFor(() => expect(requests).toHaveLength(count))
/** The diner has tapped, and the agent has asked for the table. */
async function booked() {
  const { call, offerId } = await offered()
  turns.push(ASK)
  expect((await tap(call, offerId)).status).toBe(200)
  await turnsDone(2)
  await vi.waitFor(() => expect(call.spoken()).toContain(LAST))
  return { call, offerId }
}
const lastNote = () => JSON.stringify(requests.at(-1)?.messages.at(-1))
/** The phone call is over, and the check has run. */
async function over(call: Call) {
  await call.status('completed', 9)
  await call.hangUp()
  for (let i = 0; i < 4; i++) await call.alarm()
}
const AGREED: Turn = { text: 'Thank you. Goodbye.', tools: [{ tool: 'finish_booking', input: { result: 'agreed' } }, { tool: 'end_call', input: { outcome: 'completed' } }] }

// ---------- Tests ----------

describe('the offer', () => {
  it('tells the model nothing about the table before the tap', async () => {
    const { call } = await offered()
    turns.push({ text: 'One more moment, please.' })
    await call.staffSay('For how many, and when?')
    expect(sentToClaude.filter((body) => body.includes('"stream":true')).length).toBe(2)
    for (const body of sentToClaude.filter((text) => !text.includes('A customer typed a note'))) {
      expect(body).not.toMatch(SECRET)
      expect(body).not.toMatch(/2027-01-15|15 January|20:00|quiet corner/)
    }
  })

  it('is a popup when every answer is a yes without warnings', async () => {
    const { call } = await offered()
    expect((await booking(call)).offer).toMatchObject({ kind: 'all_met', concerns: [], change: false })
  })

  it('is a button with the concerns otherwise', async () => {
    notes = async () => ({ answers: [noted('peanuts', { caveats: ['They share one fryer.'] }), noted('step_free_route')] })
    const { call } = await offered()
    expect((await booking(call)).offer).toMatchObject({ kind: 'not_all_met', concerns: [{ questionId: 'peanuts', text: 'They share one fryer.' }] })
  })

  it('counts no yes when the notes are not ready in five seconds', async () => {
    const call = await connected()
    turns.push({ text: 'Anything else?' })
    await call.staffSay('Yes, no problem.')
    turns.push(HOLD)
    notes = () => new Promise(() => undefined)
    void call.staffSay('But the sauce has some.')
    await vi.waitFor(() => expect(call.spoken()).toContain('One moment'))
    expect((await booking(call)).status).toBe('requested')
    await vi.advanceTimersByTimeAsync(5_000)
    expect((await until(call, 'offered')).offer?.concerns).toHaveLength(2)
  })

  it('counts no yes when an earlier note failed', async () => {
    const call = await connected()
    turns.push({ text: 'And the entrance?' })
    notes = async () => ({ wrong: true })
    await call.staffSay('No peanuts, except in the sauce.')
    notes = async () => ALL_YES
    turns.push(HOLD)
    await call.staffSay('Yes, no problem.')
    expect((await until(call, 'offered')).offer).toMatchObject({ kind: 'not_all_met' })
  })

  it('does not appear when nobody is watching', async () => {
    const call = await connected({ watching: false })
    turns.push(HOLD, { text: 'Thank you. Goodbye.', tools: [{ tool: 'end_call', input: { outcome: 'completed' } }] })
    await call.staffSay('Yes, no problem.')
    expect(JSON.stringify(requests[0]?.messages.at(-1))).toContain('cannot book now')
    await over(call)
    expect(await booking(call)).toMatchObject({ status: 'not_booked', reason: 'not_watching' })
  })

  it('does not appear when the time has passed at the restaurant', async () => {
    const call = await connected({ booking: { ...request, date: '2027-01-10', time: '12:30' }, timeZone: 'Europe/Madrid' })
    turns.push(HOLD, { text: 'Goodbye.', tools: [{ tool: 'end_call', input: { outcome: 'completed' } }] })
    await call.staffSay('Yes, no problem.')
    await over(call)
    expect(await booking(call)).toMatchObject({ status: 'not_booked', reason: 'time_passed' })
  })

  it('must be made before a normal goodbye', async () => {
    const call = await connected()
    turns.push({ text: 'Thank you.', tools: [{ tool: 'end_call', input: { outcome: 'completed' } }] }, HOLD)
    await call.staffSay('Yes, no problem.')
    await until(call, 'offered')
  })

  it('lasts 30 seconds, then the agent says goodbye', async () => {
    const { call, offerId } = await offered()
    turns.push({ text: 'No table today. Goodbye.', tools: [{ tool: 'end_call', input: { outcome: 'completed' } }] })
    await vi.advanceTimersByTimeAsync(31_000)
    await turnsDone(2)
    expect(lastNote()).toContain('there will be no booking')
    expect(await booking(call)).toMatchObject({ status: 'not_booked', reason: 'no_answer' })
    expect((await tap(call, offerId)).status).toBe(409)
  })

  it('also ends after a restart', async () => {
    const { call } = await offered()
    await call.restart()
    turns.push({ text: 'Goodbye.', tools: [{ tool: 'end_call', input: { outcome: 'completed' } }] })
    await vi.advanceTimersByTimeAsync(31_000)
    expect(await booking(call)).toMatchObject({ status: 'not_booked', reason: 'no_answer' })
  })

  it('stays open while staff speak', async () => {
    const { call, offerId } = await offered()
    turns.push({ text: 'One more moment.', tools: [{ tool: 'end_call', input: { outcome: 'completed' } }] }, { text: 'Please stay.' })
    await call.staffSay('Are you there?')
    expect(lastNote()).toContain('they are deciding now')
    expect((await booking(call)).offer?.id).toBe(offerId)
  })

  it('does not wait for staff when the agent also says that it is on hold', async () => {
    const call = await connected()
    turns.push({ ...HOLD, tools: [{ tool: 'ask_customer' }, { tool: 'hold' }] })
    await call.staffSay('Yes, no problem.')
    const { offer } = await until(call, 'offered')
    turns.push(ASK)
    await tap(call, offer?.id ?? '')
    await turnsDone(2)
  })

  it('does not ask "are you still there?"', async () => {
    const { call } = await offered()
    const before = call.spoken()
    await vi.advanceTimersByTimeAsync(25_000)
    expect(call.spoken()).toBe(before)
  })
})

describe('the tap', () => {
  it('takes one answer only', async () => {
    const { call, offerId } = await booked()
    expect((await tap(call, offerId)).status).toBe(200)
    expect((await tap(call, offerId, 'decline')).status).toBe(409)
    expect((await tap(call, 'another-offer')).status).toBe(409)
    expect((await call.ask('booking', { offerId })).status).toBe(400)
    await vi.advanceTimersByTimeAsync(100)
    expect(requests).toHaveLength(2)
    expect((await booking(call)).status).toBe('booking')
  })

  it('says no politely', async () => {
    const { call, offerId } = await offered()
    turns.push({ text: 'Not today. Goodbye.', tools: [{ tool: 'end_call', input: { outcome: 'completed' } }] })
    expect((await tap(call, offerId, 'decline')).status).toBe(200)
    await turnsDone(2)
    await over(call)
    expect(await booking(call)).toMatchObject({ status: 'not_booked', reason: 'declined' })
    expect(checks).toEqual([])
    expect(JSON.stringify([...call.disk])).not.toMatch(SECRET)
  })

  it('gives the model the table, but never the name or number, which only Twilio gets', async () => {
    const { call } = await booked()
    expect(lastNote()).toContain('Friday 15 January 2027, 20:00, 2 people')
    expect(lastNote()).toContain('A quiet corner, please.')
    expect(call.spoken()).toContain(`A table for ${FIRST} ${LAST}, please?`)
    turns.push({ text: 'Yes, two people.' })
    await call.staffSay(`${FIRST} ${LAST}, for two?`)
    expect(sentToClaude.join()).not.toMatch(SECRET)
    const captions = call.events().filter(({ type }) => type === 'caption')
    expect(JSON.stringify(captions)).toContain('[your name]')
    expect(JSON.stringify(captions)).not.toMatch(SECRET)
    expect(JSON.stringify((await call.state()).timeline)).not.toMatch(SECRET)
  })

  it('is forgotten when staff ask us to ring later', async () => {
    const { call } = await booked()
    turns.push({ text: 'Of course. Goodbye.', tools: [{ tool: 'schedule_callback', input: { time: '15:00', days_from_today: 1 } }] })
    await call.staffSay('Please ring tomorrow at three.')
    await over(call)
    expect(await booking(call)).toEqual({ status: 'requested', date: '2027-01-15', time: '20:00', partySize: 2 })
  })

  it('answers 404 in a call without a booking', async () => {
    const call = await connected({ booking: undefined })
    expect((await tap(call, 'x')).status).toBe(404)
  })
})

describe('after the tap', () => {
  it('never accepts a change alone', async () => {
    const { call, offerId } = await booked()
    turns.push(
      { text: 'One moment, I will ask.', tools: [{ tool: 'propose_change', input: { time: '21:00', condition: 'only high tables' } }, { tool: 'finish_booking', input: { result: 'agreed' } }] },
      { text: 'Please hold.' },
    )
    await call.staffSay('Only at nine, at a high table.')
    const changed = await until(call, 'offered')
    expect(changed).toMatchObject({ time: '21:00', condition: 'only high tables', offer: { change: true } })
    expect(changed.offer?.id).not.toBe(offerId)
    expect((await tap(call, offerId, 'decline')).status).toBe(409)
    turns.push({ text: 'Nine is fine.' })
    expect((await tap(call, changed.offer?.id ?? '')).status).toBe(200)
    await vi.waitFor(() => expect(lastNote()).toContain('21:00, 2 people, condition: \\"only high tables\\"'))
  })

  it('ends after a third change', async () => {
    const { call } = await booked()
    for (const time of ['21:00', '21:30']) {
      turns.push({ text: 'One moment.', tools: [{ tool: 'propose_change', input: { time } }] })
      await call.staffSay(`Only at ${time}.`)
      const { offer } = await until(call, 'offered')
      turns.push({ text: 'Yes, that is fine.' })
      const done = requests.length
      await tap(call, offer?.id ?? '')
      await turnsDone(done + 1)
    }
    turns.push({ text: 'One moment.', tools: [{ tool: 'propose_change', input: { time: '22:00' } }] }, { text: 'They will ring you. Goodbye.', tools: [{ tool: 'end_call', input: { outcome: 'completed' } }] })
    await call.staffSay('Only at ten.')
    expect(await booking(call)).toMatchObject({ status: 'not_booked', reason: 'too_many_changes' })
  })

  it.each([[{ date: '2026-01-01' }], [{ date: '2028-01-01' }], [{ time: '25:00' }], [{}]])('refuses a change that makes no sense: %j', async (input) => {
    const { call } = await booked()
    turns.push({ text: 'One moment.', tools: [{ tool: 'propose_change', input }] }, { text: 'Which time, please?' })
    await call.staffSay('Another time.')
    expect((await booking(call)).status).toBe('booking')
    expect(call.spoken()).toContain('Which time, please?')
  })

  it('cannot book before the tap', async () => {
    const call = await connected()
    turns.push({ text: 'Booked!', tools: [{ tool: 'finish_booking', input: { result: 'agreed' } }, { tool: 'propose_change', input: { time: '21:00' } }] }, { text: 'Sorry.' })
    await call.staffSay('Yes, no problem.')
    expect((await booking(call)).status).toBe('requested')
  })

  it('tells the agent in the same turn, and does not let it judge that alone', async () => {
    const { call } = await booked()
    turns.push({ text: 'They must think about it.', tools: [{ tool: 'finish_booking', input: { result: 'answer_taken_back' } }] }, { text: 'Thank you, that is booked.' })
    await call.staffSay('Yes, that is booked.')
    expect((await booking(call)).status).toBe('booking')
    notes = async () => ({ answers: [noted('peanuts', { value: 'no', text: 'In everything.', staff_quote: 'In everything.' })] })
    turns.push({ text: 'They must think about it.', tools: [{ tool: 'finish_booking', input: { result: 'answer_taken_back' } }] }, { text: 'Goodbye.' })
    await call.staffSay('Oh, sorry, we do have peanuts in everything.')
    expect(await booking(call)).toMatchObject({ status: 'not_booked', reason: 'answer_taken_back' })
  })

  it('tells the agent to stop when an answer gets worse', async () => {
    const { call } = await booked()
    notes = async () => ({ answers: [noted('peanuts', { value: 'no', text: 'Peanuts are in everything.', staff_quote: 'We do have peanuts in everything.' })] })
    turns.push({ text: 'I see.' }, { text: 'They must think about it.' })
    await call.staffSay('Oh, sorry, we do have peanuts in everything.')
    await vi.advanceTimersByTimeAsync(10)
    await call.staffSay('So, shall I book it?')
    expect(lastNote()).toContain('staff have just changed an earlier answer')
  })

  it('cannot give up before staff have answered', async () => {
    const { call, offerId } = await offered()
    turns.push({ text: 'I cannot do that. Goodbye.', tools: [{ tool: 'finish_booking', input: { result: 'full' } }, { tool: 'end_call', input: { outcome: 'completed' } }] }, ASK)
    await tap(call, offerId)
    await turnsDone(3)
    await vi.waitFor(() => expect(call.spoken()).toContain(LAST))
    expect((await booking(call)).status).toBe('booking')
    expect((await call.state()).outcome).toBeUndefined()
  })

  it('cannot end the call without saying how the booking went', async () => {
    const { call } = await booked()
    turns.push({ text: 'Thank you. Goodbye.', tools: [{ tool: 'end_call', input: { outcome: 'completed' } }] }, AGREED)
    await call.staffSay('Yes, that is booked.')
    expect(JSON.stringify(requests.at(-1)?.messages)).toContain('First call finish_booking')
  })
})

describe('time', () => {
  it('asks Twilio for two more minutes only with a booking', async () => {
    await fakeCall().start()
    await fakeCall().start({ booking: request })
    expect(twilioCalls.map((body) => body.get('TimeLimit'))).toEqual(['300', '420'])
  })

  it('uses them only after the tap', async () => {
    const call = await connected()
    for (let seconds = 0; seconds < 290; seconds += 10) {
      await call.staffSay('', false)
      await vi.advanceTimersByTimeAsync(10_000)
    }
    expect((await call.state()).outcome).toBeUndefined()
    await vi.advanceTimersByTimeAsync(11_000)
    expect((await call.state()).outcome).toBe('staff_ended')
  })
})

it('refuses a note that is not fit to say, and rings nobody', async () => {
  noteIsFit = false
  const call = fakeCall()
  expect((await call.start({ booking: request })).status).toBe(422)
  expect(twilioCalls).toEqual([])
})

describe('the instructions', () => {
  it('are the same as ever without a booking', () => {
    const text = callInstructions(testPlan, 'en-GB')
    expect(text).toContain('- Never book, order, agree to anything, argue, or give medical advice.')
    expect(text).toContain('- Never give a name or contact details for the customer. If asked, say that you do not have them.')
    expect(text).not.toContain('ask_customer')
  })
  it('allow a booking only after the customer has said yes', () => {
    const text = callInstructions(testPlan, 'en-GB', false, [], true)
    expect(text).toContain('When the note says that the customer has said YES')
    expect(text).toContain('Never order, argue, or give medical advice.')
  })
})

describe('after the call', () => {
  async function finished(words = 'Yes, that is booked.') {
    const { call } = await booked()
    turns.push(AGREED)
    await call.staffSay(words)
    await over(call)
    return call
  }

  it('confirms what staff really said', async () => {
    const call = await finished()
    expect(await booking(call)).toEqual({ status: 'confirmed', date: '2027-01-15', time: '20:00', partySize: 2, noteConfirmed: true })
    expect(checks[0]).toContain('Friday 15 January 2027, 20:00, 2 people')
  })

  it('does not confirm without a real quote', async () => {
    bookingCheck = { agreed: 'agreed', staff_quote: 'We never said this.', note_acknowledged: true }
    expect((await booking(await finished())).status).toBe('unconfirmed')
  })

  it('never says "booked" when the check fails', async () => {
    bookingCheck = 'fail'
    expect((await booking(await finished())).status).toBe('unconfirmed')
  })

  it('warns when an answer is worse after the check', async () => {
    review = { answers: [noted('peanuts', { value: 'no', text: 'In everything.', staff_quote: 'In everything.' }), noted('step_free_route')], summary: 'Careful.' }
    expect(await booking(await finished())).toMatchObject({ lateWarning: true })
  })

  it('says that it is checking, then gives the result before the last state', async () => {
    const call = await finished()
    const events = call.events().map((event) => CallEventSchema.parse(event))
    const statuses = events.flatMap((event) => (event.type === 'booking' ? [event.booking.status] : []))
    expect([...new Set(statuses)]).toEqual(['offered', 'booking', 'checking', 'confirmed'].flatMap((status) => (status === 'offered' ? ['requested', status] : [status])))
    expect(events.at(-1)).toMatchObject({ type: 'state', state: 'complete' })
    expect(reports.at(-1)?.result?.booking).toMatchObject({ status: 'confirmed' })
  })

  it('deletes the booking part, the name and the number', async () => {
    const call = await finished(`Yes, ${FIRST} Quill Feather, that is booked.`)
    const stored = JSON.stringify([...call.disk])
    expect(stored).not.toMatch(SECRET)
    expect(stored).not.toMatch(/Quill Feather|quiet corner/)
    expect(stored).toContain('Yes, no problem.')
    expect(JSON.stringify(reports.at(-1))).not.toMatch(SECRET)
    const { timeline } = await call.state()
    expect(timeline.some(({ event }) => event.startsWith('tool finish_booking'))).toBe(true)
  })

  it.each(['busy', 'no-answer', 'failed', 'canceled'])('deletes the name when the phone call was never answered: %s', async (status) => {
    const call = fakeCall()
    await call.start({ booking: request, kind: 'test' })
    expect(JSON.stringify([...call.disk])).toMatch(SECRET)
    await call.status(status, 2)
    expect(JSON.stringify([...call.disk])).not.toMatch(SECRET)
    expect(await booking(call)).toMatchObject({ status: 'not_booked', reason: 'not_offered' })
  })

  it('is over when the user ends the call during the offer', async () => {
    const { call } = await offered()
    await call.ask('end', {})
    await over(call)
    expect(await booking(call)).toMatchObject({ status: 'not_booked', reason: 'call_ended' })
  })

  it('checks with staff\'s words when the line drops after the tap', async () => {
    bookingCheck = { agreed: 'not_agreed', staff_quote: '', note_acknowledged: false }
    const { call } = await booked()
    await over(call)
    expect(checks).toHaveLength(1)
    expect(await booking(call)).toMatchObject({ status: 'not_booked', reason: 'call_ended' })
  })
})

describe('what the review by Codex found', () => {
  it('takes the offer away when staff take an answer back while it is open', async () => {
    const { call, offerId } = await offered()
    notes = async () => ({ answers: [noted('peanuts', { value: 'no', text: 'In everything.', staff_quote: 'In everything.' })] })
    turns.push({ text: 'One more moment.' })
    await call.staffSay('Sorry, we do have peanuts in everything.')
    const now = await until(call, 'offered')
    expect(now.offer?.id).not.toBe(offerId)
    expect(now.offer).toMatchObject({ kind: 'not_all_met', concerns: [{ questionId: 'peanuts', text: 'In everything.' }] })
    expect((await tap(call, offerId)).status).toBe(409)
  })

  it('compares with what the diner saw, not with what we knew at the tap', async () => {
    const { call, offerId } = await offered()
    let late: (value: object) => void = () => undefined
    notes = () => new Promise((resolve) => (late = resolve))
    turns.push({ text: 'One more moment.' }, ASK)
    void call.staffSay('Sorry, we do have peanuts in everything.')
    await turnsDone(2)
    expect((await tap(call, offerId)).status).toBe(200)
    late({ answers: [noted('peanuts', { value: 'no', text: 'In everything.', staff_quote: 'In everything.' })] })
    await turnsDone(3)
    await vi.advanceTimersByTimeAsync(100)
    notes = async () => ({ answers: [] })
    turns.push({ text: 'They must think about it.' })
    await call.staffSay('So, shall I book it?')
    expect(lastNote()).toContain('staff have just changed an earlier answer')
  })

  it('does not confirm with a "yes" from before the tap', async () => {
    bookingCheck = { agreed: 'agreed', staff_quote: 'Yes, no problem.', note_acknowledged: false }
    const { call } = await booked()
    turns.push(AGREED)
    await call.staffSay('One moment.')
    await over(call)
    expect((await booking(call)).status).toBe('unconfirmed')
  })

  it('trusts no old answer after a restart that lost a note', async () => {
    const call = await connected()
    turns.push({ text: 'Anything else?' }, HOLD)
    await call.staffSay('Yes, no problem.')
    notes = () => new Promise(() => undefined)
    void call.staffSay('Sorry, the sauce has peanuts.')
    await vi.waitFor(() => expect(call.spoken()).toContain('One moment'))
    await vi.advanceTimersByTimeAsync(100)
    await call.restart()
    expect((await until(call, 'offered')).offer?.kind).toBe('not_all_met')
  })

  it('works with the shortest phone number', async () => {
    const call = await connected({ booking: { ...request, phoneNumber: '+29012345' } })
    turns.push(HOLD)
    await call.staffSay('Yes, no problem.')
    const { offer } = await until(call, 'offered')
    turns.push({ text: 'The number is [PHONE].' })
    await tap(call, offer?.id ?? '')
    await vi.waitFor(() => expect(call.spoken()).toContain('plus 2 9 0, 1 2 3, 4 5'))
  })

  it('never keeps half a name when staff interrupt, also with other punctuation', async () => {
    const { call } = await booked()
    await call.voice('on')
    await call.relay({ type: 'interrupt', utteranceUntilInterrupt: 'They say yes a table for zoë quill' })
    turns.push({ text: 'Sorry.' })
    await call.staffSay('Wait.')
    const everything = sentToClaude.join() + JSON.stringify(call.events()) + JSON.stringify((await call.state()).timeline)
    expect(everything).not.toMatch(/zoë|quill/i)
    expect(lastNote()).toContain('They say yes. A table for')
  })

  it('keeps a good check of the answers when the check of the booking fails', async () => {
    bookingCheck = 'fail'
    const { call } = await booked()
    turns.push(AGREED)
    await call.staffSay('Yes, that is booked.')
    await call.status('completed', 9)
    await call.hangUp()
    await call.alarm()
    review = { answers: [], summary: 'Broken.' }
    for (let i = 0; i < 4; i++) await call.alarm()
    expect((await call.state()).summaryText).toBe('All good.')
  })

  it('does not check again after the booking part is deleted', async () => {
    const { call } = await booked()
    turns.push(AGREED)
    await call.staffSay('Yes, that is booked.')
    await over(call)
    const stored = call.disk.get('call') as { state: string }
    call.disk.set('call', { ...stored, state: 'summarising' }) // as after a restart just before the last step
    await call.restart()
    review = { answers: [], summary: 'Broken.' }
    await call.alarm()
    expect(await call.state()).toMatchObject({ state: 'complete', summaryText: 'All good.' })
    expect((await booking(call)).status).toBe('confirmed')
  })

  it('shows what the diner had said yes to beside a change', async () => {
    const { call } = await booked()
    turns.push({ text: 'One moment.', tools: [{ tool: 'propose_change', input: { time: '21:00' } }] })
    await call.staffSay('Only at nine.')
    const { offer } = await until(call, 'offered')
    expect(offer?.previous).toEqual({ date: '2027-01-15', time: '20:00', partySize: 2 })
    const before = call.events().flatMap((event) => (event.type === 'booking' && !event.booking.offer ? [event.booking.time] : []))
    expect(new Set(before)).toEqual(new Set(['20:00']))
  })

  it('makes no offer that could run past the limit', async () => {
    const call = await connected()
    for (let seconds = 0; seconds < 270; seconds += 10) {
      await call.staffSay('', false)
      await vi.advanceTimersByTimeAsync(10_000)
    }
    turns.push(HOLD, { text: 'Thank you. Goodbye.', tools: [{ tool: 'end_call', input: { outcome: 'completed' } }] })
    await call.staffSay('Yes, no problem.')
    expect((await booking(call)).status).toBe('requested')
    expect((await call.state()).outcome).toBe('completed')
  })

  it('asks a question that was typed during the offer first, and then offers again', async () => {
    const { call, offerId } = await offered()
    turns.push({ text: 'One more thing. [F1] Is there parking?' })
    await call.followUp('Is there parking?')
    await turnsDone(2)
    expect((await tap(call, offerId)).status).toBe(409)
    expect((await booking(call)).status).toBe('requested')
    turns.push(HOLD)
    await call.staffSay('Yes, behind the house.')
    const { offer } = await until(call, 'offered')
    expect(offer?.concerns.map(({ questionId }) => questionId)).toEqual(['custom'])
  })
})

describe('what the second review found', () => {
  it('asks the diner about a warning that staff give while we book', async () => {
    const { call } = await booked()
    notes = async () => ({ answers: [noted('peanuts', { caveats: ['We share the fryer.'], staff_quote: 'But we share the fryer.' })] })
    turns.push({ text: 'Thank you.', tools: [{ tool: 'finish_booking', input: { result: 'agreed' } }] }, { text: 'One moment.', tools: [{ tool: 'propose_change', input: { condition: 'shared fryer' } }] })
    await call.staffSay('That is booked. But we share the fryer.')
    expect(JSON.stringify(requests[2]?.messages.at(-1))).toContain('We share the fryer.')
    const now = await until(call, 'offered')
    expect(now.offer).toMatchObject({ kind: 'not_all_met', change: true, concerns: [{ text: 'We share the fryer.' }] })
    turns.push({ text: 'They say yes. For [NAME], please.' })
    await tap(call, now.offer?.id ?? '')
    await turnsDone(5)
    expect(lastNote()).toContain('No earlier answer has become worse')
  })

  it('ignores a second opinion about an old answer', async () => {
    const { call } = await booked()
    notes = async () => ({ answers: [noted('peanuts', { value: 'partial', caveats: ['They did not promise it.'], staff_quote: 'Yes, no problem.' })] })
    turns.push({ text: 'Thank you.' })
    await call.staffSay('Yes, that is booked.')
    expect(lastNote()).toContain('No earlier answer has become worse')
    notes = async () => ({ answers: [noted('peanuts', { value: 'partial', staff_quote: 'But the cake has peanuts.' })] })
    turns.push({ text: 'Oh.' })
    await call.staffSay('But the cake has peanuts.')
    expect(lastNote()).toContain('staff have just changed an earlier answer')
  })

  it('does not let the agent say "no table" before it has thought of what staff offered', async () => {
    const { call } = await booked()
    const full = { text: 'They need a table, not stools.', tools: [{ tool: 'finish_booking', input: { result: 'full' } }] }
    turns.push(full, { text: 'One moment, I will ask.', tools: [{ tool: 'propose_change', input: { condition: 'high stools' } }] })
    await call.staffSay('Only high stools at the bar.')
    expect((await until(call, 'offered')).offer?.change).toBe(true)
  })

  it('cannot book a time that the diner has not said yes to', async () => {
    const { call } = await booked()
    turns.push({ text: 'Yes please, at 20:30, for [NAME].' })
    await call.staffSay('We are full at 20:00, but 20:30 is free.')
    expect(lastNote()).toContain('Staff have just said \\"20:30\\"')
    turns.push(AGREED, { text: 'One moment, I must ask.', tools: [{ tool: 'propose_change', input: { time: '20:30' } }] })
    await call.staffSay('That is booked.')
    expect((await until(call, 'offered')).offer).toMatchObject({ change: true, previous: { time: '20:00' } })
  })

  it('accepts "no table" when staff offered nothing', async () => {
    const { call } = await booked()
    const full = { text: 'Thank you.', tools: [{ tool: 'finish_booking', input: { result: 'full' } }] }
    turns.push(full, full, { text: 'Goodbye.' })
    await call.staffSay('We are full all week.')
    expect(await booking(call)).toMatchObject({ status: 'not_booked', reason: 'full' })
  })

  it('takes a note again that makes no sense', async () => {
    const { call } = await booked()
    let muddled = true
    notes = async () => {
      const value = muddled ? 'unknown' : 'yes'
      muddled = false
      return { answers: [noted('peanuts', { value })] }
    }
    turns.push({ text: 'Thank you.' })
    await call.staffSay('Yes, that is booked.')
    expect(lastNote()).toContain('No earlier answer has become worse')
  })

  it('does not confirm with a "yes" from before staff have heard the name', async () => {
    bookingCheck = { agreed: 'agreed', staff_quote: 'Yes, one moment.', note_acknowledged: false }
    const { call, offerId } = await offered()
    turns.push({ text: 'Thank you for waiting.' })
    await tap(call, offerId)
    await turnsDone(2)
    turns.push(ASK)
    await call.staffSay('Yes, one moment.')
    turns.push({ text: 'Goodbye.', tools: [{ tool: 'finish_booking', input: { result: 'agreed' } }, { tool: 'end_call', input: { outcome: 'completed' } }] })
    await call.staffSay('Hm.')
    await over(call)
    expect((await booking(call)).status).toBe('unconfirmed')
  })

  it('asks again about the change after a question that was typed in between', async () => {
    const { call } = await booked()
    turns.push({ text: 'One moment.', tools: [{ tool: 'propose_change', input: { time: '21:00' } }] })
    await call.staffSay('Only at nine.')
    await until(call, 'offered')
    turns.push({ text: 'One more thing. [F1] Is there parking?' })
    await call.followUp('Is there parking?')
    await turnsDone(4)
    expect(await booking(call)).toMatchObject({ status: 'booking', time: '20:00' })
    expect(lastNote()).toContain('21:00')
    turns.push({ text: 'Booked.', tools: [{ tool: 'finish_booking', input: { result: 'agreed' } }] }, HOLD)
    await call.staffSay('Yes, behind the house.')
    expect((await until(call, 'offered')).offer).toMatchObject({ change: true, previous: { time: '20:00' } })
    expect((await booking(call)).time).toBe('21:00')
  })

  it('never keeps spoken digits of the number when staff interrupt', async () => {
    const { call } = await booked()
    turns.push({ text: 'The number is [PHONE].' }, { text: 'Sorry?' })
    await call.staffSay('Your number?')
    await call.voice('on')
    await call.staffSay('Wait.')
    await call.relay({ type: 'interrupt', utteranceUntilInterrupt: 'The number is plus four four seven' })
    turns.push({ text: 'Yes?' })
    await call.staffSay('Go on.')
    expect(sentToClaude.join() + JSON.stringify(call.events())).not.toContain('four four')
  })
})

it('fits the snapshot of the contract', () => {
  expect(CallSnapshotSchema.shape.booking).toBeDefined()
})
