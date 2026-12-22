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
/** `open`: Claude is still writing. The text comes twice, because the last piece waits until we know if more follows. */
type Turn = { text?: string; tools?: Tool[]; thinking?: string; open?: boolean }
type Request = { stream?: boolean; system: unknown; messages: unknown[]; model: string }

let turns: Turn[]
let requests: Request[]
let lastTalk: string
let lastTurn: Turn | undefined
/** How often an early answer was thrown away. */
let askedAgain: number
/** Only where the notes change something. Anywhere else, asking twice is a mistake. */
let mayAskAgain: boolean
/** Everything sent to any model. */
let sentToClaude: string[]
let notes: () => Promise<object>
let noteIsFit: boolean
let bookingCheck: object | 'fail'
let checks: string[]
let review: object
let twilioCalls: URLSearchParams[]

function speak({ text, tools = [], thinking, open }: Turn): Response {
  const blocks = [
    ...(thinking ? [{ start: { type: 'thinking', thinking: '', signature: '' }, delta: { type: 'thinking_delta', thinking } }] : []),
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
  const body = (open ? [...events.slice(0, 3), ...events.slice(2, 3)] : events).map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('')
  if (open) {
    const stream = new ReadableStream({ start: (controller) => controller.enqueue(new TextEncoder().encode(body)) })
    return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } })
  }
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
/** Staff agree, and say all of it themselves. */
const WHOLE = 'Yes, that is booked. The 15th of January, 8 pm, for 2 people.'
const NUMBER = '+447700900456'
const request = { date: '2027-01-15', time: '20:00', partySize: 2, note: 'A quiet corner, please.', firstName: FIRST, lastName: LAST, phoneNumber: NUMBER }
const SECRET = /quillfeather|zoë|900456|900 ?456|4 5 6/i

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2027-01-10T12:00:00Z'), toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  turns = []
  requests = []
  lastTalk = ''
  lastTurn = undefined
  askedAgain = 0
  mayAskAgain = false
  sentToClaude = []
  reports.length = 0
  notes = async () => ALL_YES
  noteIsFit = true
  bookingCheck = { agreed: 'agreed', staff_quote: 'Yes, that is booked.', note_acknowledged: true, read_back: true }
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
      // While we book, Claude starts before the notes are ready. If they change something, it is asked again with the
      // same talk and another note from us. Then only the second answer counts, so it gets the same turn.
      const talk = JSON.stringify(body.messages.slice(0, -1))
      if (talk === lastTalk) {
        requests.pop()
        askedAgain += 1
      } else {
        lastTalk = talk
        lastTurn = turns.shift()
      }
      requests.push(body)
      return lastTurn ? speak(lastTurn) : Response.json({}, { status: 400 })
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
  if (!mayAskAgain) expect(askedAgain).toBe(0)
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
    mayAskAgain = true // not a real one: here the session from before the restart goes on too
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
  it('asks for the table once, and does not ask again when staff say "just a moment"', async () => {
    const { call } = await booked()
    expect(lastNote()).toContain('Ask staff for exactly that table')
    turns.push({ text: 'Of course.', tools: [{ tool: 'hold' }] })
    await call.staffSay('Just a moment please')
    expect(lastNote()).toContain('You have already asked staff for this table')
    expect(lastNote()).not.toContain('Ask staff for exactly that table')
  })

  it('reads the booking back once, and then only needs a yes', async () => {
    const { call } = await booked()
    turns.push({ text: 'So Friday the 15th at 8 pm, two people, [NAME]. Is that right?' })
    await call.staffSay('Yes, that works.')
    expect(lastNote()).toContain('say the day, the time, the number of people and [NAME] yourself')
    turns.push(AGREED)
    await call.staffSay('Yes, that is right.')
    expect(lastNote()).toContain('you have already read the booking back')
    expect(lastNote()).not.toContain('say the day, the time')
    expect(lastNote()).toContain('in this turn')
  })

  it('does not read it back when staff have just said all of it themselves', async () => {
    const { call } = await booked()
    turns.push(AGREED)
    await call.staffSay(WHOLE)
    expect(lastNote()).toContain('do not read it back')
    expect(lastNote()).not.toContain('and ask if that is right')
    bookingCheck = { agreed: 'agreed', staff_quote: 'Yes, that is booked.', note_acknowledged: true, read_back: false }
    await over(call)
    expect(await booking(call)).toMatchObject({ status: 'confirmed' })
  })

  it.each([
    ['another day', 'Yes, that is booked. The 16th of January, 8 pm, for 2 people.'],
    ['no number of people', 'Yes, that is booked. The 15th of January, 8 pm.'],
    ['only a question', 'The 15th of January, 8 pm, for 2 people?'],
  ])('still reads it back when staff said %s', async (_, words) => {
    const { call } = await booked()
    turns.push({ text: 'So the 15th at 8 pm, for 2, [NAME]. Is that right?' })
    await call.staffSay(words)
    expect(lastNote()).toContain('and ask if that is right')
    expect(lastNote()).not.toContain('do not read it back')
  })

  /** Staff could only do nine, and the diner has said yes to that. */
  async function changed(yes: Turn) {
    const { call } = await booked()
    turns.push({ text: 'One moment, I will ask.', tools: [{ tool: 'propose_change', input: { time: '21:00' } }] })
    await call.staffSay('Only at 9 pm.')
    const { offer } = await until(call, 'offered')
    turns.push(yes)
    const count = requests.length
    await tap(call, offer?.id ?? '')
    await turnsDone(count + 1)
    return call
  }

  it('says a changed table only once: telling staff "yes" is the read-back', async () => {
    const call = await changed({ text: 'The customer says yes. The 15th at 9 pm, for 2, [NAME]. Is that booked?' })
    expect(lastNote()).toContain('This is also the read-back')
    turns.push(AGREED)
    await call.staffSay('Yeah, that is fine.')
    expect(lastNote()).toContain('you have already read the booking back')
    expect(lastNote()).toContain('two ticks')
    bookingCheck = { agreed: 'agreed', staff_quote: 'Yeah, that is fine.', note_acknowledged: true, read_back: false }
    expect((await call.state()).outcome).toBe('completed')
    await over(call)
    expect(await booking(call)).toMatchObject({ status: 'confirmed', time: '21:00' })
  })

  it('still reads a changed table back when the "yes" left something out', async () => {
    const call = await changed({ text: 'The customer says yes to 9 pm, for [NAME].' })
    turns.push({ text: 'So the 15th at 9 pm, for 2, [NAME]. Is that right?' })
    await call.staffSay('Yeah, that is fine.')
    expect(lastNote()).not.toContain('you have already read the booking back')
    expect(lastNote()).toContain('and ask if that is right')
  })

  it('needs the number of people in the read-back (#31)', async () => {
    const { call } = await booked()
    turns.push({ text: 'So Friday the 15th at 8 pm, [NAME]. Is that right?' })
    await call.staffSay('Yes, that works.')
    turns.push({ text: 'And that is for two people.' })
    await call.staffSay('Yes, that is right.')
    expect(lastNote()).not.toContain('you have already read the booking back')
  })

  it('does not take a repeated name for the read-back', async () => {
    const { call } = await booked()
    turns.push({ text: "It's [NAME]." })
    await call.staffSay('Sorry, what was the name again?')
    turns.push({ text: 'So Friday the 15th at 8 pm, two people, [NAME]. Is that right?' })
    await call.staffSay('Yes, got it.')
    expect(lastNote()).not.toContain('you have already read the booking back')
    expect(lastNote()).toContain('say the day, the time, the number of people and [NAME] yourself')
    // Staff interrupt before the time, so they have not heard the read-back.
    await call.voice('on')
    await call.relay({ type: 'interrupt', utteranceUntilInterrupt: 'So Friday' })
    turns.push({ text: 'Of course.' })
    await call.staffSay('Sorry, one second.')
    expect(lastNote()).not.toContain('you have already read the booking back')
  })

  it('counts only a read-back that staff heard with its day and time', async () => {
    const { call } = await booked()
    turns.push({ text: 'The 8 pm one under [NAME].' })
    await call.staffSay('Which one do you mean?')
    turns.push({ text: 'Under [NAME] at 8 pm, on Friday the 15th, for two. Is that right?' })
    await call.staffSay('Yes, got it.')
    expect(lastNote()).not.toContain('you have already read the booking back')
    await call.voice('on')
    await call.relay({ type: 'interrupt', utteranceUntilInterrupt: `Under ${FIRST} ${LAST} at 8 pm` })
    turns.push({ text: 'Of course.' })
    await call.staffSay('And the phone number?')
    expect(lastNote()).not.toContain('you have already read the booking back')
  })

  it('finds a wrong time also when a typed question is waiting', async () => {
    const { call } = await booked()
    turns.push({ text: 'Then 9 pm for [NAME], please.' })
    await call.staffSay('Hm, let me see.')
    await call.followUp('Is the table near the toilet?')
    turns.push({ text: 'Thank you.', tools: [{ tool: 'finish_booking', input: { result: 'agreed' } }] }, { text: 'One moment.' })
    await call.staffSay('Yes, fine.')
    expect(JSON.stringify(requests.at(-1)?.messages)).toContain('You asked staff for 9 pm')
    expect((await booking(call)).status).toBe('booking')
  })

  it('puts staff\'s offer before a question typed at the same moment', async () => {
    const { call } = await booked()
    await call.followUp('Is the table near the toilet?')
    turns.push({ text: 'One moment.', tools: [{ tool: 'propose_change', input: { time: '21:00' } }] })
    await call.staffSay('Only at 9 pm.')
    expect(lastNote()).toContain('comes after their decision')
    expect(await until(call, 'offered')).toMatchObject({ time: '21:00' })
  })

  it('tells the agent about a warning and another time from the same breath', async () => {
    mayAskAgain = true
    const { call } = await booked()
    notes = async () => ({ answers: [noted('peanuts', { caveats: ['We share the fryer.'], staff_quote: 'we share the fryer' })] })
    turns.push({ text: 'One moment.', tools: [{ tool: 'propose_change', input: { time: '21:00', condition: 'shared fryer' } }] })
    await call.staffSay('We can only do 9 pm, and we share the fryer.')
    expect(lastNote()).toContain('We share the fryer.')
    expect(lastNote()).toContain('9 pm')
    expect(await until(call, 'offered')).toMatchObject({ time: '21:00', condition: 'shared fryer' })
  })

  it('asks a question that is typed while booking, before it finishes', async () => {
    const { call } = await booked()
    expect((await call.followUp('Is the table near the toilet?')).status).toBeLessThan(300)
    turns.push({ text: '[F1] Is the table near the toilet?' })
    await call.staffSay('Yes, that works.')
    expect(lastNote()).toContain('Is the table near the toilet?')
    expect(lastNote()).toContain('Do not finish the booking before they have answered it')
  })

  it('does not finish while a typed question has not been asked', async () => {
    const { call } = await booked()
    await call.followUp('Is the table near the toilet?')
    turns.push({ text: 'Thank you.', tools: [{ tool: 'finish_booking', input: { result: 'agreed' } }] }, { text: '[F1] Is the table near the toilet?' })
    await call.staffSay('Yes, that works.')
    expect(JSON.stringify(requests.at(-1)?.messages)).toContain('Ask staff that first')
    expect((await booking(call)).status).toBe('booking')
  })

  it('does not finish while a second typed question has not been asked (#31)', async () => {
    const { call } = await booked()
    await call.followUp('Is the table near the toilet?')
    const finish = { text: 'Thank you.', tools: [{ tool: 'finish_booking', input: { result: 'agreed' } }] }
    turns.push(finish, { text: '[F1] Is the table near the toilet?' })
    await call.staffSay('Yes, that works.')
    await vi.waitFor(() => expect(call.spoken()).toContain('Is the table near the toilet?'))
    await call.voice('on')
    await call.voice('off')
    await call.followUp('Is there a high chair?', 'm2')
    turns.push(finish, { text: '[F2] Is there a high chair?' })
    const refusals = () => JSON.stringify(requests.at(-1)?.messages).split('Ask staff that first').length - 1
    const before = refusals()
    await call.staffSay('The toilet is close, yes.')
    expect(refusals()).toBe(before + 1)
    expect((await booking(call)).status).toBe('booking')
  })

  it('changes to the more careful model at the yes, and keeps none of its thinking', async () => {
    const { call, offerId } = await offered()
    expect(requests.at(-1)?.model).toBe('claude-haiku-5-5')
    turns.push({ ...ASK, thinking: 'A private thought.' })
    await tap(call, offerId)
    await turnsDone(2)
    expect(requests.at(-1)).toMatchObject({ model: 'claude-sonnet-5-5', thinking: { type: 'adaptive' } })
    await vi.waitFor(() => expect(call.spoken()).toContain(LAST))
    turns.push({ text: 'Of course.', tools: [{ tool: 'hold' }] })
    await call.staffSay('Two ticks.')
    expect(requests.at(-1)?.model).toBe('claude-sonnet-5-5')
    expect(JSON.stringify(requests.at(-1)?.messages)).not.toContain('private thought')
    expect(call.spoken()).not.toContain('private thought')
  })

  it('asks again when staff cut the request off before the name', async () => {
    const { call } = await booked()
    await call.voice('on')
    await call.relay({ type: 'interrupt', utteranceUntilInterrupt: 'They say yes' })
    turns.push({ text: 'Of course.' })
    await call.staffSay('Just a moment please')
    expect(lastNote()).toContain('Ask staff for exactly that table')
    expect(lastNote()).not.toContain('You have already asked')
  })

  it('treats the message as something to pass on, not as a question', async () => {
    const { call } = await booked()
    expect(lastNote()).toContain('It is not a question')
    turns.push({ text: 'Of course.', tools: [{ tool: 'hold' }] })
    await call.staffSay('Just a moment please')
    expect(lastNote()).toContain('A quiet corner, please.')
  })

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
    mayAskAgain = true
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
    mayAskAgain = true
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

describe('thinking while the notes are being written', () => {
  /** Staff speak, and the notes about it are not ready yet. */
  async function waiting(...more: Turn[]) {
    const { call } = await booked()
    let ready: (value: object) => void = () => undefined
    notes = () => new Promise((resolve) => (ready = resolve))
    const before = { requests: requests.length, spoken: call.spoken().length }
    turns.push(...more)
    const done = call.staffSay('Yes, that is fine.')
    await vi.waitFor(() => expect(requests.length).toBe(before.requests + 1))
    await vi.advanceTimersByTimeAsync(500)
    return { call, done, ready: (value: object) => ready(value), heard: () => call.spoken().slice(before.spoken) }
  }

  it('starts at once, says nothing before the notes are ready, and is asked only once if they change nothing', async () => {
    const { done, ready, heard } = await waiting({ text: 'Friday at 8 pm for 2 people, under [NAME]. Is that right?' })
    expect(heard()).toBe('')
    ready(ALL_YES)
    await done
    expect(heard()).toContain('Is that right?')
    expect(askedAgain).toBe(0)
  })

  it('throws the early answer away, with what it wanted to do, if the notes change something', async () => {
    mayAskAgain = true
    const { call, done, ready, heard } = await waiting({ text: 'EARLY.', tools: [{ tool: 'finish_booking', input: { result: 'agreed' } }] })
    lastTurn = { text: 'The customer must think about it.' }
    ready({ answers: [noted('peanuts', { value: 'no', text: 'In everything.', staff_quote: 'Yes, that is fine.' })] })
    await done
    expect(askedAgain).toBe(1)
    expect(lastNote()).toContain('staff have just changed an earlier answer')
    expect(heard()).toContain('must think about it')
    expect(heard()).not.toContain('EARLY')
    expect((await call.state()).timeline.some(({ event }) => event.includes('finish_booking'))).toBe(false)
  })

  it('says nothing of it when staff go on speaking', async () => {
    const { call, ready, heard } = await waiting({ text: 'EARLY.' }, { text: 'Of course.' })
    notes = async () => ALL_YES
    const more = call.staffSay('Oh, wait, one more thing.')
    ready(ALL_YES)
    await more
    expect(heard()).not.toContain('EARLY')
    expect(heard()).toContain('Of course.')
  })
})

describe('a head start, before Twilio is sure that staff have finished', () => {
  const noteRequests = () => sentToClaude.filter((body) => body.includes('You take notes')).length
  const starts = async (call: Call) => (await call.state()).timeline.map(({ event }) => event).filter((event) => event.startsWith('head start'))
  const kept = (call: Call) => {
    const { history, transcript, findings, openNotes, followUps } = call.disk.get('call') as Record<string, unknown>
    return JSON.stringify([history, transcript, findings, openNotes, followUps])
  }
  /** Staff have answered once, so this is an ordinary conversation. They now say these words, and may go on. */
  async function saying(words: string, early: Turn | null = { text: 'EARLY.' }) {
    const call = await connected()
    turns.push({ text: 'And the entrance?' })
    await call.staffSay('No peanuts.')
    turns.push(early as Turn) // null: Claude refuses
    const before = { requests: requests.length, notes: noteRequests(), spoken: call.spoken().length, kept: kept(call) }
    await call.staffSay(words, false)
    await vi.advanceTimersByTimeAsync(130)
    return { call, before, heard: () => call.spoken().slice(before.spoken) }
  }

  it.each(['Yes, no problem.', 'yes, no problem'])('thinks and takes notes once, and says nothing before they have finished: %s', async (final) => {
    const { call, before, heard } = await saying('Yes, no problem')
    await vi.waitFor(() => expect(requests).toHaveLength(before.requests + 1))
    expect(noteRequests()).toBe(before.notes + 1)
    expect(heard()).toBe('')
    expect(kept(call)).toBe(before.kept)
    await vi.advanceTimersByTimeAsync(500)
    await call.staffSay(final)
    expect(heard()).toBe('EARLY.')
    expect(requests).toHaveLength(before.requests + 1)
    expect(noteRequests()).toBe(before.notes + 1)
    expect(await starts(call)).toMatchObject([expect.stringMatching(/^head start: \d+ ms$/)])
    // What we keep is what Twilio said in the end.
    expect(kept(call)).toContain(JSON.stringify(final))
  })

  it.each(['Yes, no problem, but the sauce has peanuts.', 'Yes, no problem?', 'No problem.'])('throws it away when they end with other words: %s', async (final) => {
    const { call, before, heard } = await saying('Yes, no problem', { text: 'EARLY.', tools: [{ tool: 'end_call', input: { outcome: 'completed' } }] })
    await vi.waitFor(() => expect(requests).toHaveLength(before.requests + 1))
    turns.push({ text: 'Thank you.' })
    await call.staffSay(final)
    expect(heard()).toBe('Thank you.')
    expect(JSON.stringify(requests.at(-1)?.messages)).toContain(final)
    expect(noteRequests()).toBe(before.notes + 2)
    expect((await call.state()).outcome).toBeUndefined()
    expect(await starts(call)).toEqual([`head start: not used, other ${final.endsWith('problem?') ? 'punctuation' : 'words'}`])
  })

  // A comma can turn the meaning around. The notes and the reply must rest on what Twilio said in the end.
  it.each([
    ['não tem amendoim', 'Não, tem amendoim.'],
    ['no tiene cacahuetes', 'No, tiene cacahuetes.'],
    ['no we have nuts in everything', 'No. We have nuts in everything.'],
    ['non il y en a', 'Non, il y en a.'],
  ])('is not used when only a comma or full stop inside differs: %s', async (partial, final) => {
    const { call, before, heard } = await saying(partial)
    await vi.waitFor(() => expect(requests).toHaveLength(before.requests + 1))
    turns.push({ text: 'Thank you.' })
    await call.staffSay(final)
    expect(heard()).toBe('Thank you.')
    expect(noteRequests()).toBe(before.notes + 2)
    expect(sentToClaude.filter((body) => body.includes('You take notes')).at(-1)).toContain(final)
    expect(await starts(call)).toEqual(['head start: not used, other punctuation'])
  })

  it('stops the notes too when it is thrown away, but not those that count', async () => {
    const signals: AbortSignal[] = []
    const pass = globalThis.fetch
    vi.stubGlobal('fetch', (input: string, init: RequestInit = {}) => {
      if (String(init.body).includes('You take notes') && init.signal) signals.push(init.signal)
      return pass(input, init)
    })
    const call = await connected()
    turns.push({ text: 'And the entrance?' })
    await call.staffSay('No peanuts.')
    signals.length = 0
    notes = () => new Promise((resolve) => setTimeout(() => resolve(ALL_YES), 1_000))
    turns.push({ text: 'EARLY.' }, { text: 'Thank you.' })
    await call.staffSay('Yes, but', false)
    await vi.advanceTimersByTimeAsync(200)
    await vi.waitFor(() => expect(signals).toHaveLength(1))
    await call.staffSay('Yes, but only the terrace', false)
    await vi.waitFor(() => expect(signals[0]?.aborted).toBe(true))
    await vi.advanceTimersByTimeAsync(200)
    await vi.waitFor(() => expect(signals).toHaveLength(2))
    const done = call.staffSay('Yes, but only the terrace.')
    await vi.advanceTimersByTimeAsync(1_500)
    await done
    expect(signals).toHaveLength(2)
    expect(signals[1]?.aborted).toBe(false)
  })

  it('stops when the last words turn out to be nothing', async () => {
    const { call, before, heard } = await saying('Yes, no problem')
    await vi.waitFor(() => expect(requests).toHaveLength(before.requests + 1))
    await call.staffSay('')
    turns.push({ text: 'Thank you.' })
    await call.staffSay('Yes, no problem.')
    expect(heard()).toBe('Thank you.')
  })

  it('waits for a short silence, and begins only twelve times in one sentence', async () => {
    const call = await connected()
    turns.push({ text: 'And the entrance?' })
    await call.staffSay('No peanuts.')
    const before = requests.length
    let words = 'Well'
    for (let i = 0; i < 5; i++) {
      await call.staffSay((words += ' so'), false)
      await vi.advanceTimersByTimeAsync(60)
    }
    expect(requests).toHaveLength(before)
    turns.push(...Array.from({ length: 14 }, () => ({ text: 'EARLY.' })))
    for (let i = 0; i < 14; i++) {
      await call.staffSay((words += ' and'), false)
      await vi.advanceTimersByTimeAsync(200)
    }
    expect(requests).toHaveLength(before + 12)
    await call.staffSay(`${words}.`)
    expect(await starts(call)).toEqual(['head start: none running at the end, after 12'])
  })

  it('is not used when the diner typed a question in the meantime', async () => {
    const { call, before, heard } = await saying('Yes, no problem')
    await vi.waitFor(() => expect(requests).toHaveLength(before.requests + 1))
    await call.followUp('Is there parking?')
    turns.push({ text: '[F1] Is there parking?' })
    await call.staffSay('Yes, no problem.')
    expect(heard()).toContain('Is there parking?')
    expect(heard()).not.toContain('EARLY')
  })

  it('asks again when it failed', async () => {
    const { call, before, heard } = await saying('Yes, no problem', null)
    await vi.waitFor(() => expect(requests.length).toBeGreaterThan(before.requests))
    await vi.advanceTimersByTimeAsync(100)
    turns.push({ text: 'Thank you.' })
    await call.staffSay('Yes, no problem.')
    expect(heard()).toBe('Thank you.')
    expect((await call.state()).outcome).toBeUndefined()
  })

  it('begins only eight times while booking, because that model costs more', async () => {
    const { call } = await booked()
    const before = requests.length
    turns.push(...Array.from({ length: 10 }, () => ({ text: 'EARLY.' })))
    let words = 'Well'
    for (let i = 0; i < 10; i++) {
      await call.staffSay((words += ' and'), false)
      await vi.advanceTimersByTimeAsync(200)
    }
    expect(requests).toHaveLength(before + 8)
  })

  it('also begins when staff come back from "one moment"', async () => {
    const call = await connected()
    turns.push({ text: 'Of course.', tools: [{ tool: 'hold' }] })
    await call.staffSay('One moment, I will ask the kitchen.')
    turns.push({ text: 'EARLY.' })
    const before = { requests: requests.length, spoken: call.spoken().length }
    await call.staffSay('No, no peanuts', false)
    await vi.advanceTimersByTimeAsync(130)
    await vi.waitFor(() => expect(requests).toHaveLength(before.requests + 1))
    expect(call.spoken().slice(before.spoken)).toBe('')
    await call.staffSay('No, no peanuts.')
    expect(requests).toHaveLength(before.requests + 1)
    expect(call.spoken().slice(before.spoken)).toBe('EARLY.')
  })

  it('does not begin while the diner decides', async () => {
    const { call } = await offered()
    const before = requests.length
    await call.staffSay('Are you still', false)
    await vi.advanceTimersByTimeAsync(300)
    expect(requests).toHaveLength(before)
  })

  it('works while booking, and still obeys a note that changes something', async () => {
    const { call } = await booked()
    notes = async () => ({ answers: [noted('peanuts', { value: 'no', text: 'In everything.', staff_quote: 'Oh, there are peanuts in everything.' })] })
    turns.push({ text: 'EARLY.', tools: [{ tool: 'finish_booking', input: { result: 'agreed' } }] })
    const before = { requests: requests.length, spoken: call.spoken().length }
    await call.staffSay('Oh, there are peanuts in everything', false)
    await vi.advanceTimersByTimeAsync(130)
    await vi.waitFor(() => expect(requests).toHaveLength(before.requests + 1))
    turns.push({ text: 'The customer must think about it.' })
    await call.staffSay('Oh, there are peanuts in everything.')
    expect(lastNote()).toContain('staff have just changed an earlier answer')
    expect(call.spoken().slice(before.spoken)).toContain('must think about it')
    expect(call.spoken().slice(before.spoken)).not.toContain('EARLY')
  })

  it.each(['And the number is 0770 09', 'So that is 7 7 0 0', 'For Zoë Quill', 'Quillf', 'It is Zo', 'For Zoe Quill'])('never shows a model half a name or number: %s', async (words) => {
    const { call } = await booked()
    const before = sentToClaude.length
    await call.staffSay(words, false)
    await vi.advanceTimersByTimeAsync(500)
    expect(sentToClaude).toHaveLength(before)
  })

  it.each(['Yes, at 20:00 on the 15th', 'Under [NAME], yes', 'For Zoë Quillfeather', 'For Zoe Quillféather', 'ZOE'])('does begin after: %s', async (words) => {
    const { call } = await booked()
    turns.push({ text: 'Thank you.' })
    const before = requests.length
    await call.staffSay(words, false)
    await vi.advanceTimersByTimeAsync(130)
    await vi.waitFor(() => expect(requests).toHaveLength(before + 1))
    expect(sentToClaude.join()).not.toMatch(SECRET)
    expect(sentToClaude.join()).not.toMatch(/\bzoe\b|quillf/i)
  })

  it('is over when the call is', async () => {
    const call = await connected()
    turns.push({ text: 'And the entrance?' })
    await call.staffSay('No peanuts.')
    const before = requests.length
    await call.staffSay('Yes, no', false)
    await call.hangUp()
    await vi.advanceTimersByTimeAsync(500)
    expect(requests).toHaveLength(before)
  })
})

it('logs how long Twilio waited before it called a sentence finished, without the words', async () => {
  const call = await connected()
  turns.push({ text: 'Thank you.' })
  await call.staffSay('Yes, no', false)
  await vi.advanceTimersByTimeAsync(700)
  await call.staffSay('Yes, no problem.')
  const { timeline } = await call.state()
  expect(timeline.filter(({ event }) => event.startsWith('their last new word'))).toMatchObject([{ event: 'their last new word came 700 ms before that' }])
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
  async function finished(words = WHOLE) {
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
    bookingCheck = { agreed: 'agreed', staff_quote: 'We never said this.', note_acknowledged: true, read_back: true }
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
    bookingCheck = { agreed: 'not_agreed', staff_quote: '', note_acknowledged: false, read_back: true }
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
    mayAskAgain = true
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
    bookingCheck = { agreed: 'agreed', staff_quote: 'Yes, no problem.', note_acknowledged: false, read_back: true }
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
    await call.staffSay(WHOLE)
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
    mayAskAgain = true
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
    mayAskAgain = true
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

  it('gives "deposit" as the reason when staff asked for a card (#27)', async () => {
    const { call } = await booked()
    const deposit = { text: 'Then the customer will ring you. Goodbye.', tools: [{ tool: 'finish_booking', input: { result: 'deposit' } }] }
    turns.push(deposit, { text: 'Goodbye.' })
    await call.staffSay('We need a card number to hold the table.')
    expect(await booking(call)).toMatchObject({ status: 'not_booked', reason: 'deposit' })
  })

  it('still tells staff not to keep the table when the deposit words are unusual (#27)', async () => {
    const { call } = await booked()
    const deposit = { tools: [{ tool: 'finish_booking', input: { result: 'deposit' } }] }
    turns.push(deposit, { text: 'Then there is no booking, please do not keep the table. Goodbye.', tools: [{ tool: 'finish_booking', input: { result: 'deposit' } }] })
    await call.staffSay('We take deposits for groups, can I take your cartao?')
    expect(JSON.stringify(requests.at(-1)?.messages)).toContain('should not keep the table')
    expect(await booking(call)).toMatchObject({ status: 'not_booked', reason: 'deposit' })
  })

  it('counts a card asked for while the diner decides (#27)', async () => {
    const { call, offerId } = await offered()
    turns.push({ text: 'Of course.' })
    await call.staffSay('We would need a card number for that.')
    turns.push(ASK)
    await tap(call, offerId)
    await vi.waitFor(() => expect(call.spoken()).toContain(LAST))
    const deposit = { text: 'Then there is no booking, please do not keep the table. Goodbye.', tools: [{ tool: 'finish_booking', input: { result: 'deposit' } }] }
    turns.push(deposit, { text: 'Goodbye.' })
    await call.staffSay('So, what do you think?')
    expect(await booking(call)).toMatchObject({ status: 'not_booked', reason: 'deposit' })
  })

  it('does not count talk about money before the offer as a deposit request (#27)', async () => {
    const call = await connected()
    turns.push({ text: 'Good to know.' })
    await call.staffSay('You can pay by card, by the way.')
    turns.push(HOLD)
    await call.staffSay('Yes, no problem.')
    const offerId = (await until(call, 'offered')).offer?.id ?? ''
    turns.push(ASK)
    await tap(call, offerId)
    await vi.waitFor(() => expect(call.spoken()).toContain(LAST))
    const deposit = { text: 'Then the customer will ring you. Goodbye.', tools: [{ tool: 'finish_booking', input: { result: 'deposit' } }] }
    turns.push(deposit, deposit, { text: 'Goodbye.' })
    await call.staffSay('Hmm, I am not sure, it is difficult tonight.')
    expect(await booking(call)).toMatchObject({ status: 'not_booked', reason: 'full' })
  })

  it('calls a vague answer no table, not a deposit (#27)', async () => {
    const { call } = await booked()
    const deposit = { text: 'Then the customer will ring you. Goodbye.', tools: [{ tool: 'finish_booking', input: { result: 'deposit' } }] }
    turns.push(deposit, deposit, { text: 'Goodbye.' })
    await call.staffSay('Hmm, I am not sure, it is difficult tonight.')
    expect(await booking(call)).toMatchObject({ status: 'not_booked', reason: 'full' })
  })

  it('says no reasoning aloud after the goodbye', async () => {
    const { call } = await booked()
    const end = { tool: 'end_call', input: { outcome: 'completed' } }
    const full = { tool: 'finish_booking', input: { result: 'full' } }
    turns.push({ text: 'Thank you. Goodbye.', tools: [full, end] }, { text: 'Staff offered nothing, so I will close this.', tools: [full, end] })
    await call.staffSay('We are full all week.')
    expect(call.spoken()).toContain('Thank you. Goodbye.')
    expect(call.spoken()).not.toContain('Staff offered nothing')
    expect(await booking(call)).toMatchObject({ status: 'not_booked', reason: 'full' })
    expect((await call.state()).state).toBe('ending')
    expect(call.sent.filter(({ token }) => token !== undefined).at(-1)?.last).toBe(true)
  })

  it('says only a goodbye when it first said nothing about a full restaurant', async () => {
    const { call } = await booked()
    const tools = [{ tool: 'finish_booking', input: { result: 'full' } }, { tool: 'end_call', input: { outcome: 'completed' } }]
    turns.push({ tools }, { text: 'Staff offered nothing, so I close.', tools })
    await call.staffSay('We are full all week.')
    expect(call.spoken()).not.toContain('Staff offered nothing')
    expect(call.spoken()).toContain('Thank you for your help. Goodbye.')
    expect((await call.state()).state).toBe('ending')
  })

  it.each(['reports first', 'hangs up first'])('also when the agent first wanted to book without a word, and %s', async (order) => {
    mayAskAgain = true
    const inOrder = (tools: Tool[]) => (order === 'hangs up first' ? [...tools].reverse() : tools)
    const { call } = await booked()
    notes = async () => ({ answers: [noted('step_free_route', { value: 'no', text: 'Only high stools.', staff_quote: 'only high stools' })] })
    const end = { tool: 'end_call', input: { outcome: 'completed' } }
    const no = { tool: 'finish_booking', input: { result: 'answer_taken_back' } }
    turns.push(
      { tools: inOrder([{ tool: 'finish_booking', input: { result: 'agreed' } }, end]) },
      { tools: inOrder([no, end]) },
      { text: 'Please do not keep the table. Goodbye.', tools: inOrder([no, end]) },
    )
    await call.staffSay('We have only high stools.')
    expect(call.spoken()).toContain('Please do not keep the table. Goodbye.')
    expect(await booking(call)).toMatchObject({ status: 'not_booked', reason: 'answer_taken_back' })
    expect((await call.state()).state).toBe('ending')
  })

  it('tells staff in words not to keep the table', async () => {
    mayAskAgain = true
    const { call } = await booked()
    notes = async () => ({ answers: [noted('step_free_route', { value: 'no', text: 'Only high stools.', staff_quote: 'only high stools' })] })
    const tools = [{ tool: 'finish_booking', input: { result: 'answer_taken_back' } }, { tool: 'end_call', input: { outcome: 'completed' } }]
    turns.push({ tools }, { text: 'Please do not keep the table. Goodbye.', tools })
    await call.staffSay('We have only high stools.')
    expect(call.spoken()).toContain('Please do not keep the table. Goodbye.')
    expect(await booking(call)).toMatchObject({ status: 'not_booked', reason: 'answer_taken_back' })
  })

  it('still speaks after a goodbye that came too early', async () => {
    const { call } = await booked()
    turns.push(
      { text: 'Thank you. Goodbye.', tools: [{ tool: 'finish_booking', input: { result: 'full' } }, { tool: 'end_call', input: { outcome: 'completed' } }] },
      { text: 'Sorry, one moment, I will ask.', tools: [{ tool: 'propose_change', input: { condition: 'high stools' } }] },
    )
    await call.staffSay('Only high stools at the bar.')
    expect((await until(call, 'offered')).offer?.change).toBe(true)
    expect(call.spoken()).toContain('Sorry, one moment, I will ask.')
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
    bookingCheck = { agreed: 'agreed', staff_quote: 'Yes, one moment.', note_acknowledged: false, read_back: true }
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

describe('warnings that must not get lost (issues 2, 3 and 5)', () => {
  const FAILS = async () => ({ wrong: true })
  const terrace = noted('step_free_route', { value: 'partial', text: 'Only the terrace is step-free.', staff_quote: 'Only the terrace is step-free.' })
  const bar = noted('step_free_route', { value: 'partial', text: 'Only the bar is step-free.', staff_quote: 'Sorry, only the bar is step-free.' })

  it('takes the popup away when the note about new words of staff fails', async () => {
    const { call, offerId } = await offered()
    notes = FAILS
    turns.push({ text: 'One more moment.' })
    await call.staffSay('Sorry, the fryer is not separate.')
    const now = await until(call, 'offered')
    expect(now.offer?.id).not.toBe(offerId)
    expect(now.offer).toMatchObject({ kind: 'not_all_met' })
    expect(now.offer?.concerns).toHaveLength(2)
    expect((await tap(call, offerId)).status).toBe(409)
    // More failures change nothing on the screen, so the diner keeps this offer.
    turns.push({ text: 'One more moment.' })
    await call.staffSay('Are you there?')
    expect((await booking(call)).offer?.id).toBe(now.offer?.id)
  })

  it('also after a restart that lost the note', async () => {
    const { call, offerId } = await offered()
    notes = () => new Promise(() => undefined)
    turns.push({ text: 'One more moment.' })
    void call.staffSay('Sorry, the fryer is not separate.')
    await turnsDone(2)
    await vi.advanceTimersByTimeAsync(100)
    await call.restart()
    await vi.waitFor(async () => expect((await booking(call)).offer).toMatchObject({ kind: 'not_all_met' }))
    expect((await tap(call, offerId)).status).toBe(409)
  })

  it('asks the diner again when the tap came before that note failed', async () => {
    mayAskAgain = true
    const { call, offerId } = await offered()
    let late: (value: object) => void = () => undefined
    notes = () => new Promise((resolve) => (late = resolve))
    turns.push({ text: 'One more moment.' }, ASK)
    void call.staffSay('Sorry, the fryer is not separate.')
    await turnsDone(2)
    expect((await tap(call, offerId)).status).toBe(200)
    notes = FAILS // also the second try
    late({ wrong: true })
    await turnsDone(3)
    await vi.waitFor(() => expect(lastNote()).toContain('we could not check'))
    await vi.advanceTimersByTimeAsync(100)
    notes = async () => ({ answers: [] })
    turns.push(
      { text: 'Thank you.', tools: [{ tool: 'finish_booking', input: { result: 'agreed' } }] },
      { text: 'One moment.', tools: [{ tool: 'propose_change', input: { condition: 'an answer may have changed' } }] },
    )
    await call.staffSay('Yes, that is booked.')
    const now = await until(call, 'offered')
    expect(now.offer).toMatchObject({ kind: 'not_all_met', change: true })
    turns.push(ASK)
    await tap(call, now.offer?.id ?? '')
    await turnsDone(6)
    expect(lastNote()).toContain('No earlier answer has become worse')
  })

  it('waits for every note before it shows a popup, also for words said in between', async () => {
    const call = await connected()
    const waiting: ((value: object) => void)[] = []
    notes = () => new Promise((resolve) => waiting.push(resolve))
    turns.push(HOLD, { text: 'One more moment.' })
    void call.staffSay('Yes, no problem.')
    await vi.waitFor(() => expect(call.spoken()).toContain('One moment'))
    void call.staffSay('Sorry, the fryer is not separate.')
    await turnsDone(2)
    waiting[0]?.(ALL_YES)
    await vi.advanceTimersByTimeAsync(100)
    expect((await booking(call)).offer).toBeUndefined()
    await vi.waitFor(() => expect(waiting).toHaveLength(2))
    waiting[1]?.({ answers: [noted('peanuts', { value: 'no', text: 'One fryer.', staff_quote: 'Sorry, the fryer is not separate.' })] })
    expect((await until(call, 'offered')).offer).toMatchObject({ kind: 'not_all_met', concerns: [{ text: 'One fryer.' }] })
  })

  it('cannot book while a note from before the tap is still being written', async () => {
    mayAskAgain = true
    const { call, offerId } = await offered()
    notes = () => new Promise(() => undefined)
    turns.push({ text: 'One more moment.' }, ASK)
    void call.staffSay('Sorry, the fryer is not separate.')
    await turnsDone(2)
    await tap(call, offerId)
    await vi.advanceTimersByTimeAsync(4_000)
    await turnsDone(3)
    turns.push(
      { text: 'Thank you.', tools: [{ tool: 'finish_booking', input: { result: 'agreed' } }] },
      { text: 'One moment.', tools: [{ tool: 'propose_change', input: { condition: 'an answer may have changed' } }] },
    )
    void call.staffSay('Yes, that is booked.')
    await vi.advanceTimersByTimeAsync(4_000)
    await turnsDone(5)
    await vi.advanceTimersByTimeAsync(5_000)
    expect((await until(call, 'offered')).offer).toMatchObject({ kind: 'not_all_met', change: true })
  })

  it('does not ask again about what the diner has already accepted as not confirmed', async () => {
    const call = await connected()
    turns.push(HOLD, ASK)
    let late: (value: object) => void = () => undefined
    notes = () => new Promise((resolve) => (late = resolve))
    void call.staffSay('Yes, no problem.')
    await vi.waitFor(() => expect(call.spoken()).toContain('One moment'))
    await vi.advanceTimersByTimeAsync(5_000)
    const { offer } = await until(call, 'offered')
    await tap(call, offer?.id ?? '')
    late({ wrong: true })
    await turnsDone(2)
    expect(lastNote()).toContain('No earlier answer has become worse')
  })

  it('does not trust a limit on the screen either when a note fails', async () => {
    notes = async () => ({ answers: [terrace] })
    const { call, offerId } = await offered()
    notes = FAILS
    turns.push({ text: 'One more moment.' })
    await call.staffSay('Sorry, only the bar is step-free.')
    const { offer } = await until(call, 'offered')
    expect(offer?.id).not.toBe(offerId)
    const text = offer?.concerns.find(({ questionId }) => questionId === 'step_free_route')?.text
    expect(text).toContain('Only the terrace is step-free.')
    expect(text).toContain('could not confirm')
  })

  it('lets the agent stop when it heard bad news that we could not note', async () => {
    mayAskAgain = true
    bookingCheck = { agreed: 'not_agreed', staff_quote: '', note_acknowledged: false, read_back: true }
    const { call } = await booked()
    notes = FAILS
    turns.push({ text: 'Then please do not book it. Goodbye.', tools: [{ tool: 'finish_booking', input: { result: 'answer_taken_back' } }, { tool: 'end_call', input: { outcome: 'completed' } }] })
    await call.staffSay('Sorry, we do have peanuts in everything.')
    await over(call)
    expect(await booking(call)).toMatchObject({ status: 'not_booked', reason: 'answer_taken_back' })
  })

  it('tries a failed note once more, so that one bad reply loses nothing', async () => {
    const { call } = await booked()
    let tries = 0
    notes = async () => (++tries === 1 ? { wrong: true } : { answers: [noted('peanuts', { caveats: ['The fryer is shared.'], staff_quote: 'but the fryer is shared' })] })
    mayAskAgain = true
    turns.push({ text: 'One moment, I will ask.' })
    await call.staffSay('Yes, eight is fine, but the fryer is shared.')
    expect(tries).toBe(2)
    expect(lastNote()).toContain('The fryer is shared.')
    expect(lastNote()).toContain('call propose_change')
  })

  it('never says that nothing got worse about words that we could not note (issue 34)', async () => {
    const { call } = await booked()
    notes = FAILS
    mayAskAgain = true
    turns.push(
      { text: 'Thank you.', tools: [{ tool: 'finish_booking', input: { result: 'agreed' } }] },
      { text: 'One moment, I will ask.', tools: [{ tool: 'propose_change', input: { condition: 'the fryer is shared' } }] },
    )
    await call.staffSay('Yes, eight is fine, but the fryer is shared.')
    expect(lastNote()).not.toContain('No earlier answer has become worse')
    expect(lastNote()).toContain('Yes, eight is fine, but the fryer is shared.')
    // The first "agreed" was refused, so the diner decides.
    const now = await until(call, 'offered')
    expect(now.condition).toBe('the fryer is shared')
    expect(now.offer).toMatchObject({ kind: 'not_all_met', change: true })
  })

  it('does not hang up when "agreed" is refused, also when it has tried to hang up before', async () => {
    const { call } = await booked()
    const end = { tool: 'end_call', input: { outcome: 'completed' } }
    turns.push({ text: 'Goodbye.', tools: [end] }, { text: 'I will wait.' })
    await call.staffSay('Let me check the book.')
    notes = FAILS
    mayAskAgain = true
    turns.push(AGREED, { text: 'One moment, I will ask.', tools: [{ tool: 'propose_change', input: { condition: 'the fryer is shared' } }] })
    await call.staffSay('Yes, that is booked, but the fryer is shared.')
    expect((await call.state()).state).toBe('connected')
    expect((await until(call, 'offered')).condition).toBe('the fryer is shared')
  })

  it('hangs up at once when the booking is reported a second time', async () => {
    const { call } = await booked()
    turns.push({ text: 'Thank you.', tools: [{ tool: 'finish_booking', input: { result: 'agreed' } }] })
    await call.staffSay(WHOLE)
    const before = requests.length
    turns.push(AGREED)
    await call.staffSay('Anything else?')
    expect(requests).toHaveLength(before + 1)
    expect((await call.state()).state).toBe('ending')
  })

  it('tells Twilio that the goodbye is over when nothing follows it', async () => {
    const { call } = await booked()
    notes = FAILS
    mayAskAgain = true
    turns.push(AGREED, { ...AGREED, text: '' })
    await call.staffSay(WHOLE)
    expect(call.sent.filter(({ token }) => token !== undefined).at(-1)?.last).toBe(true)
    await over(call)
    expect((await booking(call)).status).toBe('confirmed')
  })

  it('quotes the words of staff, not our own speech that they cut off', async () => {
    const { call } = await booked()
    mayAskAgain = true
    turns.push({ text: 'So that is 8 pm on 15 January for two. ', open: true }, { text: 'One moment.' })
    void call.staffSay('Let me see.')
    await turnsDone(3)
    await vi.advanceTimersByTimeAsync(100)
    notes = FAILS
    await call.staffSay('Yes, but the fryer is shared.')
    expect(lastNote()).toMatch(/missed these words of staff: [^A-Za-z]*Yes, but the fryer is shared/)
  })

  it('says the same while such a note is late', async () => {
    const { call } = await booked()
    notes = () => new Promise(() => undefined)
    mayAskAgain = true
    turns.push({ text: 'One moment.' })
    void call.staffSay('Yes, but the fryer is shared.')
    await vi.advanceTimersByTimeAsync(4_000)
    await vi.waitFor(() => expect(lastNote()).toContain('Yes, but the fryer is shared.'))
    expect(lastNote()).not.toContain('No earlier answer has become worse')
  })

  it('warns afterwards about a limit that was said before the offer but not shown in it', async () => {
    mayAskAgain = true
    notes = async () => ({ answers: [noted('peanuts'), terrace] })
    const call = await connected()
    turns.push({ text: 'Anything else?' }, HOLD, ASK)
    await call.staffSay('Yes, no problem. Only the terrace is step-free.')
    let late: (value: object) => void = () => undefined
    notes = () => new Promise((resolve) => (late = resolve))
    void call.staffSay('Sorry, only the bar is step-free.')
    await vi.waitFor(() => expect(call.spoken()).toContain('One moment'))
    await vi.advanceTimersByTimeAsync(5_000)
    const { offer } = await until(call, 'offered')
    await tap(call, offer?.id ?? '')
    await vi.advanceTimersByTimeAsync(4_000)
    await turnsDone(3)
    // The note about this "yes" is late too, so the first "agreed" is refused once.
    turns.push(AGREED, AGREED)
    void call.staffSay(WHOLE)
    await vi.advanceTimersByTimeAsync(4_000)
    await turnsDone(5)
    notes = async () => ({ answers: [] })
    late({ answers: [bar] })
    review = { answers: [noted('peanuts'), bar], summary: 'Fine.' }
    await over(call)
    expect((await booking(call)).lateWarning).toBe(true)
  })

  it('gives a new offer twenty seconds at least, but no new half minute', async () => {
    const { call } = await offered()
    const first = Date.parse((await booking(call)).offer?.expiresAt ?? '')
    await vi.advanceTimersByTimeAsync(25_000)
    notes = async () => ({ answers: [noted('peanuts', { value: 'no', text: 'In everything.', staff_quote: 'In everything.' })] })
    turns.push({ text: 'One more moment.' })
    await call.staffSay('In everything.')
    await vi.waitFor(async () => expect((await booking(call)).offer?.kind).toBe('not_all_met'))
    const second = Date.parse((await booking(call)).offer?.expiresAt ?? '')
    expect(second - first).toBeGreaterThan(14_000)
    expect(second - first).toBeLessThan(17_000)
  })

  it('tells two typed questions apart', async () => {
    const call = await connected()
    turns.push({ text: 'One more thing. [F1] Is there parking?' })
    await call.followUp('Is there parking?', 'm1')
    notes = async () => ({ answers: [] })
    await call.staffSay('Go on.')
    await turnsDone(1)
    notes = async () => ({ answers: [noted('F1', { value: 'partial', text: 'Only for small cars.' }), ...ALL_YES.answers] })
    turns.push({ text: 'Thank you.' })
    await call.staffSay('Yes, but only for small cars.')
    await turnsDone(2)
    notes = async () => ({ answers: [] })
    turns.push({ text: 'And [F2] is there a lift?' })
    await call.followUp('Is there a lift?', 'm2')
    await call.staffSay('You are welcome.')
    await turnsDone(3)
    turns.push(HOLD)
    await call.staffSay('One second, I will ask.')
    const { offer } = await until(call, 'offered')
    expect(offer?.concerns).toHaveLength(2)
    notes = async () => ({ answers: [noted('F2', { status: 'unsure', value: 'unknown', text: 'They think the lift is broken.', staff_quote: 'I think the lift is broken.' })] })
    turns.push({ text: 'One more moment.' })
    await call.staffSay('I think the lift is broken.')
    const now = await until(call, 'offered')
    expect(now.offer?.id).not.toBe(offer?.id)
    expect(now.offer?.concerns[1]?.text).toContain('They think the lift is broken.')
  })

  it.each(['before', 'after'])('asks the diner when staff turn out to be unsure %s the tap', async (when) => {
    mayAskAgain = true
    notes = async () => ({ answers: [noted('peanuts')] }) // nothing about the entrance yet
    const { call, offerId } = await offered()
    let late: (value: object) => void = () => undefined
    notes = () => new Promise((resolve) => (late = resolve))
    const words = 'I think the lift is broken.'
    const unsure = { answers: [noted('step_free_route', { status: 'unsure', value: 'unknown', text: 'The lift may be broken.', staff_quote: words })] }
    turns.push(...(when === 'before' ? [{ text: 'One more moment.' }, ASK] : [ASK, { text: 'Oh.' }]))
    if (when === 'before') void call.staffSay(words)
    else await tap(call, offerId)
    await turnsDone(2)
    if (when === 'before') await tap(call, offerId)
    else void call.staffSay(words)
    await vi.advanceTimersByTimeAsync(100)
    late(unsure)
    await turnsDone(3)
    notes = async () => ({ answers: [] })
    turns.push(
      { text: 'Thank you.', tools: [{ tool: 'finish_booking', input: { result: 'agreed' } }] },
      { text: 'One moment.', tools: [{ tool: 'propose_change', input: { condition: 'the lift may be broken' } }] },
    )
    await call.staffSay('Yes, that is booked.')
    const { offer } = await until(call, 'offered')
    expect(offer?.concerns).toContainEqual({ questionId: 'step_free_route', text: 'The lift may be broken.' })
  })

  it('says which typed question a new warning is about', async () => {
    mayAskAgain = true
    const call = await connected()
    turns.push({ text: 'One more thing. [F1] Is there parking?' }, HOLD, ASK)
    await call.followUp('Is there parking?', 'm1')
    await call.staffSay('Go on.')
    notes = async () => ({ answers: [noted('F1')] })
    await call.staffSay('Yes, there is.')
    const { offer } = await until(call, 'offered')
    await tap(call, offer?.id ?? '')
    await turnsDone(3)
    notes = async () => ({ answers: [noted('F1', { caveats: ['Only for small cars.'], staff_quote: 'Only for small cars.' })] })
    turns.push({ text: 'One moment.' })
    await call.staffSay('Only for small cars.')
    expect(lastNote()).toMatch(/Is there parking\?.{0,20}Only for small cars/)
  })

  it('still changes an offer near the end of the call', async () => {
    const call = await connected()
    await vi.advanceTimersByTimeAsync(1_000)
    turns.push(HOLD)
    const { offer } = await (async () => {
      await call.staffSay('Yes, no problem.')
      return until(call, 'offered')
    })()
    const limit = Date.parse('2027-01-10T12:05:00Z')
    vi.setSystemTime(limit - 26_000)
    notes = FAILS
    turns.push({ text: 'One more moment.' })
    // The old offer has passed on this clock, so the new one gets twenty seconds.
    await call.staffSay('Sorry, the fryer is not separate.')
    const now = await until(call, 'offered')
    expect(now.offer?.id).not.toBe(offer?.id)
    expect(Date.parse(now.offer?.expiresAt ?? '') - Date.now()).toBeLessThanOrEqual(20_000)
  })

  it('keeps a booking when a note fails after staff have agreed, once the agent has read their words again', async () => {
    mayAskAgain = true
    const { call } = await booked()
    notes = FAILS
    turns.push(AGREED, AGREED)
    await call.staffSay(WHOLE)
    expect(JSON.stringify(requests.at(-1)?.messages)).toContain('Our notes have missed these words of staff')
    await over(call)
    expect((await booking(call)).status).toBe('confirmed')
  })

  it('shows a known warning when the last notes are late', async () => {
    const call = await connected()
    notes = async () => ({ answers: [noted('peanuts'), noted('step_free_route', { caveats: ['The lift is broken.'] })] })
    turns.push({ text: 'Anything else?' })
    await call.staffSay('Yes, no problem. But the lift is broken.')
    turns.push(HOLD)
    notes = () => new Promise(() => undefined)
    void call.staffSay('That is all.')
    await vi.waitFor(() => expect(call.spoken()).toContain('One moment'))
    await vi.advanceTimersByTimeAsync(5_000)
    const { offer } = await until(call, 'offered')
    const lift = offer?.concerns.find(({ questionId }) => questionId === 'step_free_route')?.text
    expect(lift).toContain('could not confirm')
    expect(lift).toContain('The lift is broken.')
  })

  it('makes a new offer when staff change a limit that the diner is looking at', async () => {
    notes = async () => ({ answers: [noted('peanuts'), terrace] })
    const { call, offerId } = await offered()
    notes = async () => ({ answers: [bar] })
    turns.push({ text: 'One more moment.' })
    await call.staffSay('Sorry, only the bar is step-free.')
    const now = await until(call, 'offered')
    expect(now.offer?.id).not.toBe(offerId)
    expect(now.offer?.concerns).toEqual([{ questionId: 'step_free_route', text: 'Only the bar is step-free.' }])
  })

  it('asks the diner when staff change a limit after the tap', async () => {
    mayAskAgain = true
    notes = async () => ({ answers: [noted('peanuts'), terrace] })
    const { call } = await booked()
    notes = async () => ({ answers: [bar] })
    turns.push({ text: 'One moment.' })
    await call.staffSay('Sorry, only the bar is step-free.')
    expect(lastNote()).toContain('Only the bar is step-free.')
    expect(lastNote()).toContain('a warning that the customer has not seen')
  })

  it.each([
    ['warns afterwards when staff changed a limit at the very end', bar, true],
    ['does not warn when the check only uses other words for it', { ...terrace, text: 'There are no steps to the terrace only.' }, undefined],
  ])('%s', async (_, last, lateWarning) => {
    notes = async () => ({ answers: [noted('peanuts'), terrace] })
    const call = await connected()
    turns.push(HOLD)
    await call.staffSay('Yes, no problem. Only the terrace is step-free.')
    const { offer } = await until(call, 'offered')
    turns.push(ASK)
    await tap(call, offer?.id ?? '')
    await turnsDone(2)
    notes = async () => ({ answers: [] })
    turns.push(AGREED)
    await call.staffSay(WHOLE)
    if (lateWarning) await call.staffSay('Sorry, only the bar is step-free.')
    review = { answers: [noted('peanuts'), last], summary: 'Fine.' }
    await over(call)
    const end = await booking(call)
    expect(end.status).toBe('confirmed')
    expect(end.lateWarning).toBe(lateWarning)
  })
})

it('fits the snapshot of the contract', () => {
  expect(CallSnapshotSchema.shape.booking).toBeDefined()
})

describe('the whole table, and only a possible one (issues 37, 38 and 39)', () => {
  it('asks for a read-back once before the booking may be finished', async () => {
    const { call } = await booked()
    const readBack = { text: 'So that is 15 January at 20:00 for 2 people, under [NAME]. Is that right?' }
    turns.push({ text: 'Thank you.', tools: [{ tool: 'finish_booking', input: { result: 'agreed' } }, { tool: 'end_call', input: { outcome: 'completed' } }] }, readBack)
    await call.staffSay('Yes, booked.')
    expect(JSON.stringify(requests.at(-1)?.messages)).toContain('staff have not agreed to all of it together')
    expect((await call.state()).state).toBe('connected')
    turns.push(AGREED)
    await call.staffSay('Yes, that is booked.')
    // The check after the call says no here, so it is our own code that saw the read-back.
    bookingCheck = { agreed: 'agreed', staff_quote: 'Yes, that is booked.', note_acknowledged: true, read_back: false }
    await over(call)
    expect((await booking(call)).status).toBe('confirmed')
  })

  it('waits for staff when it reads the booking back and reports it in one turn', async () => {
    const { call } = await booked()
    const rushed = { ...AGREED, text: 'So that is 15 January at 20:00 for 2 people, under [NAME]. Is that right?' }
    turns.push(AGREED, rushed)
    await call.staffSay('Yes, booked.')
    expect((await call.state()).state).toBe('connected')
    expect(turns).toHaveLength(0)
    expect(call.sent.filter(({ token }) => token !== undefined).at(-1)?.last).toBe(true)
    turns.push(AGREED)
    await call.staffSay("Yes, that is booked. Anything else?")
    expect((await call.state()).state).toBe('ending')
    await over(call)
    expect((await booking(call)).status).toBe('confirmed')
  })

  it('also when the very first report comes with the read-back', async () => {
    const { call } = await booked()
    turns.push({ ...AGREED, text: 'So that is 15 January at 20:00 for 2 people, under [NAME]. Is that right?' })
    await call.staffSay('Yes, booked.')
    expect((await call.state()).state).toBe('connected')
    turns.push(AGREED)
    await call.staffSay('Yes, that is booked.')
    expect((await call.state()).state).toBe('ending')
  })

  it.each([
    ['nothing else was open', 'Yes, that is booked.', 'agreed', 'confirmed'],
    ['they had just given bad news', 'Yes, that is booked. Oh, peanuts are in everything now.', 'agreed', 'unconfirmed'],
    ['they had just named another time', 'Yes, that is booked. Or was it 9 pm?', 'agreed', 'unconfirmed'],
    ['they were full after all', 'Oh no, we are full.', 'not_agreed', 'not_booked'],
  ])('when staff hang up before the second report, and %s', async (_, last, agreed, status) => {
    bookingCheck = { agreed, staff_quote: agreed === 'agreed' ? 'Yes, that is booked.' : '', note_acknowledged: true, read_back: true }
    mayAskAgain = true
    const { call } = await booked()
    turns.push(AGREED, { text: 'So that is 15 January at 20:00 for 2 people, under [NAME]. Is that right?' })
    await call.staffSay('Yes, booked.')
    if (last.includes('peanuts')) notes = async () => ({ answers: [noted('peanuts', { value: 'no', text: 'In everything.', staff_quote: 'peanuts are in everything now' })] })
    turns.push({ text: 'One moment.' })
    await call.staffSay(last)
    await over(call)
    expect((await booking(call)).status).toBe(status)
  })

  it('also when they hang up before the note about their yes is ready', async () => {
    mayAskAgain = true
    const { call } = await booked()
    turns.push(AGREED, { text: 'So that is 15 January at 20:00 for 2 people, under [NAME]. Is that right?' })
    await call.staffSay('Yes, booked.')
    let late: (value: object) => void = () => undefined
    notes = () => new Promise((resolve) => (late = resolve))
    turns.push({ text: 'Thank you.' })
    void call.staffSay('Yes, that is booked.')
    await vi.advanceTimersByTimeAsync(500)
    await call.status('completed', 9)
    await call.hangUp()
    late({ answers: [] })
    await vi.advanceTimersByTimeAsync(100)
    for (let i = 0; i < 4; i++) await call.alarm()
    expect((await booking(call)).status).toBe('confirmed')
  })

  it('does not take a question of staff for a yes', async () => {
    bookingCheck = { agreed: 'agreed', staff_quote: 'Yes, booked.', note_acknowledged: true, read_back: false }
    const { call } = await booked()
    turns.push({ text: 'So that is 15 January at 20:00 for 2 people, under [NAME]. Is that right?' })
    await call.staffSay('Yes, booked.')
    turns.push(AGREED, AGREED)
    await call.staffSay('Sorry, which day did you say?')
    await over(call)
    expect((await booking(call)).status).toBe('unconfirmed')
  })

  it('keeps a condition that the diner turned down for the same table', async () => {
    bookingCheck = { agreed: 'not_agreed', staff_quote: '', note_acknowledged: false, read_back: false }
    const { call } = await booked()
    turns.push({ text: 'One moment.', tools: [{ tool: 'propose_change', input: { condition: 'only bar stools' } }] }, { text: 'Then there is no booking. Goodbye.', tools: [{ tool: 'end_call', input: { outcome: 'completed' } }] })
    await call.staffSay('Only at the bar.')
    const { offer } = await until(call, 'offered')
    await tap(call, offer?.id ?? '', 'decline')
    await over(call)
    expect(await booking(call)).toMatchObject({ status: 'not_booked', reason: 'declined', time: '20:00', condition: 'only bar stools' })
  })

  it.each([[false, 'unconfirmed'], [true, 'confirmed']])('without a read-back that we recognise, the check after the call decides: %s', async (read_back, status) => {
    bookingCheck = { agreed: 'agreed', staff_quote: 'Yes, that is booked.', note_acknowledged: true, read_back }
    const { call } = await booked()
    turns.push(AGREED, AGREED)
    await call.staffSay('Yes, that is booked.')
    await over(call)
    expect((await booking(call)).status).toBe(status)
  })

  it.each(['decline', 'no answer'])('shows the table that the diner wanted, not the one they turned down: %s', async (how) => {
    bookingCheck = { agreed: 'not_agreed', staff_quote: '', note_acknowledged: false, read_back: false }
    const { call } = await booked()
    turns.push({ text: 'One moment.', tools: [{ tool: 'propose_change', input: { time: '21:00', condition: 'only outside' } }] }, { text: 'Then there is no booking. Goodbye.', tools: [{ tool: 'end_call', input: { outcome: 'completed' } }] })
    await call.staffSay('Only at 9 pm, outside.')
    const { offer } = await until(call, 'offered')
    if (how === 'decline') await tap(call, offer?.id ?? '', 'decline')
    else await vi.advanceTimersByTimeAsync(31_000)
    await over(call)
    const end = await booking(call)
    expect(end).toMatchObject({ status: 'not_booked', reason: 'full', time: '20:00', partySize: 2 })
    expect(end.condition).toBeUndefined()
  })

  it('still shows the other table when staff may have kept it', async () => {
    const { call } = await booked()
    turns.push({ text: 'One moment.', tools: [{ tool: 'propose_change', input: { time: '21:00' } }] }, { text: 'Thank you. Goodbye.', tools: [{ tool: 'end_call', input: { outcome: 'completed' } }] })
    await call.staffSay('Only at 9 pm.')
    const { offer } = await until(call, 'offered')
    await tap(call, offer?.id ?? '', 'decline')
    await call.staffSay('Yes, that is booked.')
    await over(call)
    expect(await booking(call)).toMatchObject({ status: 'unconfirmed', time: '21:00' })
  })

  it('ends an offer when the time of the table has come', async () => {
    const call = await connected({ booking: { ...request, date: '2027-01-10', time: '12:01' } })
    vi.setSystemTime(Date.parse('2027-01-10T12:00:45Z'))
    turns.push(HOLD, { text: 'Sorry, there is no booking.' })
    await call.staffSay('Yes, no problem.')
    const { offer } = await until(call, 'offered')
    expect(offer?.expiresAt).toBe('2027-01-10T12:01:00.000Z')
    await vi.advanceTimersByTimeAsync(15_100)
    expect((await tap(call, offer?.id ?? '')).status).toBe(409)
    expect((await booking(call)).status).toBe('not_booked')
  })

  it('makes no offer that nobody has time to read', async () => {
    const call = await connected({ booking: { ...request, date: '2027-01-10', time: '12:01' } })
    vi.setSystemTime(Date.parse('2027-01-10T12:00:57Z'))
    turns.push(HOLD, { text: 'Sorry, there is no booking.' })
    await call.staffSay('Yes, no problem.')
    expect(await until(call, 'not_booked')).toMatchObject({ reason: 'time_passed' })
  })
})
