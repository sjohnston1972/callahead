import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CallEventSchema } from '@callahead/contract'
import { fakeCall } from './fake-call'

// ---------- A pretend Claude and Twilio ----------

type Speech = string | { pieces: string[]; endCall?: string; never?: true }
/** What the speaking Claude says next, in order. */
let speeches: Speech[]
/** What the note-taker and the final check return. */
let notes: object[]
let review: object | 'fail'
let requests: { system: string; messages: { role: string; content: unknown }[] }[]
let twilio: (url: string, body: URLSearchParams) => Response | Promise<Response>
let twilioCalls: { url: string; body: URLSearchParams }[]

const message = (content: object[], stop_reason: string) => ({
  id: 'msg', type: 'message', role: 'assistant', model: 'm', content, stop_reason, stop_sequence: null,
  usage: { input_tokens: 1, output_tokens: 1 },
})

function stream(speech: Speech, signal: AbortSignal | null | undefined): Response {
  const { pieces, endCall, never } = typeof speech === 'string' ? { pieces: [speech], endCall: undefined, never: undefined } : speech
  const events: object[] = [
    { type: 'message_start', message: { ...message([], 'x'), stop_reason: null } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    ...pieces.map((text) => ({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })),
    { type: 'content_block_stop', index: 0 },
  ]
  if (endCall) {
    events.push(
      { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 't1', name: 'end_call', input: {} } },
      { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ outcome: endCall }) } },
      { type: 'content_block_stop', index: 1 },
    )
  }
  if (!never) {
    events.push(
      { type: 'message_delta', delta: { stop_reason: endCall ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } },
      { type: 'message_stop' },
    )
  }
  const bytes = events.map((e) => `event: ${(e as { type: string }).type}\ndata: ${JSON.stringify(e)}\n\n`).join('')
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      if (bytes) controller.enqueue(new TextEncoder().encode(bytes))
      // "never" is a Claude that has stopped writing half way.
      if (never) signal?.addEventListener('abort', () => controller.error(new DOMException('aborted', 'AbortError')))
      else controller.close()
    },
  })
  return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })
}

beforeEach(() => {
  speeches = []
  notes = []
  review = { answers: [], summary: 'A summary.' }
  requests = []
  twilioCalls = []
  twilio = () => Response.json({ sid: 'CA1' })
  vi.stubGlobal('fetch', async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input)
    if (url.includes('api.twilio.com')) {
      const body = new URLSearchParams(String(init.body))
      twilioCalls.push({ url, body })
      return twilio(url, body)
    }
    const request = JSON.parse(String(init.body)) as { stream?: boolean; model: string; system: unknown; messages: never }
    if (request.stream) {
      requests.push(structuredClone(request) as never)
      const next = speeches.shift()
      return next === undefined ? Response.json({ error: { message: 'secret words' } }, { status: 400 }) : stream(next, init.signal)
    }
    const isReview = request.model.includes('sonnet')
    if (isReview && review === 'fail') return Response.json({}, { status: 400 })
    const answer = isReview ? review : (notes.shift() ?? { answers: [] })
    return Response.json(message([{ type: 'text', text: JSON.stringify(answer) }], 'end_turn'))
  })
})
const toConsole = vi.spyOn(console, 'error').mockImplementation(() => undefined)
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  toConsole.mockClear()
})

/** A call where staff have heard the introduction and agreed. */
async function connected(...next: Speech[]) {
  const call = fakeCall()
  await call.start()
  await call.relay({ type: 'setup', callSid: 'CA1' })
  await call.staffSay('Hello, Casa Lima.')
  speeches.push(...next)
  return call
}
const lastRequest = () => JSON.stringify(requests.at(-1)?.messages)

// ---------- Tests ----------

describe('placing a call', () => {
  it('ignores status updates that arrive late', async () => {
    const call = fakeCall()
    await call.start()
    await call.status('ringing', 1)
    await call.status('completed', 3)
    await call.status('in-progress', 2)
    expect((await call.state()).twilioStatus).toBe('completed')
  })

  it('keeps both the Twilio ID and a status that arrives while the call is being placed', async () => {
    const call = fakeCall()
    twilio = async () => {
      await call.status('ringing', 1)
      return Response.json({ sid: 'CA1' })
    }
    await call.start()
    expect(call.disk.get('call')).toMatchObject({ twilioCallSid: 'CA1', state: 'ringing' })
  })

  it('does not report failure if the call started but the reply was lost', async () => {
    const call = fakeCall()
    twilio = async () => {
      await call.status('ringing', 1)
      throw new Error('connection lost')
    }
    expect((await call.start()).status).toBe(502)
    expect((await call.state()).state).toBe('ringing')
  })

  it('reports failure when Twilio refuses, and places a call only once', async () => {
    twilio = () => Response.json({ code: 21215 }, { status: 400 })
    const call = fakeCall()
    expect((await call.start()).status).toBe(502)
    expect((await call.state()).state).toBe('failed')
    expect((await call.start()).status).toBe(409)
    expect(twilioCalls).toHaveLength(1)
  })

  it.each([
    ['busy', 'busy'],
    ['no-answer', 'no_answer'],
    ['failed', 'failed'],
  ])('a call that is %s never claims anything about the restaurant', async (twilioWord, state) => {
    const call = fakeCall()
    await call.start()
    await call.status(twilioWord, 2)
    expect(await call.state()).toMatchObject({ state, findings: [] })
  })
})

describe('the conversation', () => {
  it('introduces itself as automated first, in words staff cannot cut off', async () => {
    const call = await connected()
    expect(call.sent).toHaveLength(1)
    expect(call.sent[0]).toMatchObject({ type: 'text', last: true, interruptible: false })
    expect(call.spoken()).toMatch(/automated assistant.*turned into text/)
    expect(requests).toHaveLength(0)
  })

  it('speaks first if nobody says hello', async () => {
    vi.useFakeTimers()
    const call = fakeCall()
    await call.start()
    await call.relay({ type: 'setup', callSid: 'CA1' })
    await vi.advanceTimersByTimeAsync(2_900)
    expect(call.sent).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(200)
    expect(call.spoken()).toContain('automated assistant')
  })

  it('streams the reply in pieces and marks only the last one', async () => {
    const call = await connected({ pieces: ['Do any ', 'dishes contain ', 'peanuts?'] })
    await call.staffSay('Yes, go ahead.')
    expect(call.sent.slice(1).map(({ token, last }) => [token, last])).toEqual([
      ['Do any ', false],
      ['dishes contain ', false],
      ['peanuts?', true],
    ])
  })

  it('asks a typed question, hides its label, and then says it was spoken', async () => {
    // The label is split over several pieces, as it can be in real life.
    const call = await connected({ pieces: ['Thank you. [', 'F', '1] Do you use ', 'a separate fryer?'] })
    const { status } = (await (await call.followUp('Do you use a separate fryer?')).json()) as { status: string }
    expect(status).toBe('accepted')
    await call.staffSay('Only the satay.')
    expect(lastRequest()).toContain('Ask it in this turn: [F1]')
    expect(call.spoken()).toContain('Thank you. Do you use a separate fryer?')
    expect(call.spoken()).not.toContain('F1')
    expect((await call.state()).followUps[0]?.status).toBe('spoken')
  })

  it('does not call a typed question spoken if it was not asked', async () => {
    const call = await connected('What is the wine list like?')
    await call.followUp('Do you use a separate fryer?')
    await call.staffSay('Yes.')
    expect((await call.state()).followUps[0]?.status).toBe('accepted')
    await call.hangUp()
    expect((await call.state()).followUps[0]?.status).toBe('failed')
  })

  it('never passes on contact details, and does not repeat a message sent twice', async () => {
    const call = await connected('Next question?')
    for (const text of ['Ring me on 07700 900123', 'mail sam@example.com']) {
      expect(await (await call.followUp(text, text)).json()).toMatchObject({ status: 'failed' })
    }
    await call.followUp('Is there parking?', 'same')
    await call.followUp('Is there parking?', 'same')
    await call.staffSay('Yes.')
    expect(lastRequest()).not.toMatch(/07700|example\.com/)
    expect((await call.state()).followUps).toHaveLength(3)
  })

  it('remembers only what staff heard before they interrupted', async () => {
    const call = await connected('Is there a step-free route, and an accessible toilet?', 'Is there a step-free route?')
    await call.staffSay('Go on.')
    await call.relay({ type: 'interrupt', utteranceUntilInterrupt: 'Is there a' })
    await call.staffSay('Sorry, what?')
    expect(lastRequest()).toContain('Is there a...')
    expect(lastRequest()).not.toContain('accessible toilet')
    const caption = call.events().filter((e) => e.type === 'caption' && e.speaker === 'assistant')[2]
    expect(caption).toMatchObject({ original: 'Is there a...' })
  })

  it('says one moment when Claude is slow, then apologises and hangs up', async () => {
    vi.useFakeTimers()
    const call = await connected({ pieces: [], never: true })
    const reply = call.staffSay('Yes.')
    await vi.advanceTimersByTimeAsync(1_600)
    expect(call.spoken()).toContain('One moment, please.')
    await vi.advanceTimersByTimeAsync(5_000)
    await reply
    expect(call.spoken()).toContain('technical problem')
    expect(call.sent.at(-1)?.type).toBe('text')
    await vi.advanceTimersByTimeAsync(20_000)
    expect(call.sent.at(-1)?.type).toBe('end')
    expect((await call.state()).outcome).toBe('failed')
  })

  it('hangs up only after its goodbye has been heard', async () => {
    vi.useFakeTimers()
    const call = await connected({ pieces: ['Thank you. Goodbye.'], endCall: 'completed' })
    await call.staffSay('Yes, that is right.')
    expect((await call.state()).state).toBe('ending')
    await call.relay({ type: 'info', name: 'agentSpeaking', value: 'on' })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(call.sent.at(-1)?.type).toBe('text')
    await call.relay({ type: 'info', name: 'agentSpeaking', value: 'off' })
    await vi.advanceTimersByTimeAsync(700)
    expect(call.sent.at(-1)?.type).toBe('end')
  })

  it('will not end while a typed question is waiting', async () => {
    const call = await connected({ pieces: ['Goodbye.'], endCall: 'completed' }, '[F1] One more: is there parking?')
    await call.followUp('Is there parking?')
    await call.staffSay('That is right.')
    expect((await call.state()).outcome).toBeUndefined()
    expect(call.spoken()).toContain('is there parking?')
  })

  it('carries on after Cloudflare restarts it in the middle of a call', async () => {
    const call = await connected('Do any dishes contain peanuts?', 'Thank you.')
    await call.staffSay('Yes.')
    await call.restart()
    await call.staffSay('The satay.')
    expect(lastRequest()).toContain('Do any dishes contain peanuts?')
    const numbers = call.events().map(({ seq }) => seq)
    expect(new Set(numbers).size).toBe(numbers.length)
  })

  it('lets the user hang up', async () => {
    const call = await connected()
    expect((await call.ask('end', {})).status).toBe(202)
    expect(twilioCalls.at(-1)?.url).toContain('/Calls/CA1.json')
    expect(twilioCalls.at(-1)?.body.get('Status')).toBe('completed')
    expect((await call.state()).state).toBe('ending')
  })
})

describe('answers', () => {
  const answer = (changes: object) => ({
    key: 'peanuts', status: 'answered', value: 'partial', text: 'Staff said the satay has peanuts.', caveats: [], staff_quote: 'the satay has peanuts', ...changes,
  })
  async function afterCall(reviewed: object | 'fail', said = 'Only the satay has peanuts.') {
    const call = await connected('Thank you.')
    notes = [{ answers: [answer({})] }]
    review = reviewed
    await call.staffSay(said)
    await call.hangUp()
    return call
  }

  it('shows notes during the call, then the checked answers and the summary', async () => {
    const call = await afterCall({ answers: [answer({})], summary: 'The satay has peanuts.' })
    expect((await call.state()).state).toBe('summarising')
    await call.alarm()
    const end = await call.state()
    expect(end).toMatchObject({ state: 'complete', summaryText: 'The satay has peanuts.' })
    expect(end.findings).toMatchObject([
      { topic: 'peanuts', status: 'answered', value: 'partial', eligibleForSharing: true },
      { topic: 'step_free_route', status: 'not_asked', value: 'unknown', eligibleForSharing: false },
    ])
    for (const event of call.events()) expect(CallEventSchema.safeParse(event).error).toBeUndefined()
  })

  it.each([
    ['a quote staff never said', { staff_quote: 'nothing here has peanuts', value: 'yes' }],
    ['an empty quote', { staff_quote: '', value: 'yes' }],
    ['words only we said', { staff_quote: 'May I ask you a few quick questions', value: 'yes' }],
    ['half a word', { staff_quote: 'sata', value: 'yes' }],
  ])('does not believe %s', async (_, change) => {
    const call = await afterCall({ answers: [answer(change)], summary: 'x' })
    await call.alarm()
    expect((await call.state()).findings[0]).toMatchObject({ status: 'unsure', value: 'unknown', eligibleForSharing: false })
  })

  it('never keeps a yes or no that staff were unsure about', async () => {
    const call = await afterCall({ answers: [answer({ status: 'unsure', value: 'yes' })], summary: 'x' })
    await call.alarm()
    expect((await call.state()).findings[0]).toMatchObject({ status: 'unsure', value: 'unknown' })
  })

  it('does not share an answer that contains contact details', async () => {
    const call = await afterCall({ answers: [answer({ caveats: ['Ask Sam on 020 7946 0000'] })], summary: 'x' })
    await call.alarm()
    expect((await call.state()).findings[0]).toMatchObject({ eligibleForSharing: false })
  })

  it('tries a failed check three times, then confirms nothing', async () => {
    const call = await afterCall('fail')
    await call.alarm()
    await call.alarm()
    expect((await call.state()).state).toBe('summarising')
    await call.alarm()
    const end = await call.state()
    expect(end.state).toBe('complete')
    expect(end.findings.map(({ value }) => value)).toEqual(['unknown', 'unknown'])
  })
})

describe('live events', () => {
  async function read(response: Response, count: number): Promise<number[]> {
    const reader = (response.body as ReadableStream<Uint8Array>).getReader()
    const decoder = new TextDecoder()
    let text = ''
    while ((text.match(/^id: /gm)?.length ?? 0) < count) text += decoder.decode((await reader.read()).value)
    return [...text.matchAll(/^id: (\d+)/gm)].map(([, seq]) => Number(seq))
  }

  it('replays what was missed, then continues in order with no gaps or repeats', async () => {
    const call = await connected('Do any dishes contain peanuts?')
    const first = await read(await call.ask('events'), 3)
    expect(first).toEqual([...first].sort((a, b) => a - b))
    const resumed = await call.ask(`events?after=${first[1]}`)
    await call.staffSay('Yes.')
    const rest = await read(resumed, 4)
    expect(rest[0]).toBeGreaterThan(first[1] ?? 0)
    expect(rest).toEqual([...new Set(rest)].sort((a, b) => a - b))
  })
})

describe('privacy', () => {
  it('keeps what was said in the call log only, and deletes all of it after 30 days', async () => {
    const call = await connected() // Claude will fail, and its error message holds secret words
    await call.staffSay('secret words')
    await call.hangUp()
    await call.alarm()
    expect(JSON.stringify((await call.state()).timeline)).toContain('secret words')
    expect(toConsole.mock.calls.length).toBeGreaterThan(0)
    expect(JSON.stringify(toConsole.mock.calls)).not.toContain('secret')

    const days = ((call.alarmAt() ?? 0) - Date.now()) / 86_400_000
    expect(days).toBeGreaterThan(29.9)
    expect(days).toBeLessThan(30.1)
    vi.useFakeTimers({ now: Date.now() + 31 * 86_400_000 })
    await call.alarm()
    expect(call.disk.size).toBe(0)
  })
})
