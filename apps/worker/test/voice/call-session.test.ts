import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CallEventSchema } from '@callahead/contract'
import { RESULT_WORDS } from '../../src/voice/phrases'
import { UNSURE_SILENCE_MS } from '../../src/voice/twilio'
import { fakeCall, testPlan } from './fake-call'

// ---------- A pretend Claude and Twilio ----------

type Speech = string | { pieces: string[]; endCall?: string; never?: true }
/** What the speaking Claude says next, in order. */
let speeches: Speech[]
/** What the note-taker and the final check return. */
let notes: object[]
let review: object | 'fail'
/** What Claude thinks of a typed question. */
let screen: object | 'fail'
let screened: string[]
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
  screen = { personal: false, suitable: true }
  screened = []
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
    if (JSON.stringify(request.system).includes('A customer typed a question')) {
      screened.push(JSON.stringify(request.messages))
      if (screen === 'fail') return Response.json({}, { status: 400 })
      return Response.json(message([{ type: 'text', text: JSON.stringify(screen) }], 'end_turn'))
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
  await call.voice('on')
  await call.voice('off')
  speeches.push(...next)
  return call
}
const lastRequest = () => JSON.stringify(requests.at(-1)?.messages)

// ---------- Tests ----------

describe('deleting a call (#12)', () => {
  it('forgets everything, also the call log, once the call has ended', async () => {
    const call = await connected()
    expect((await call.ask('erase', {})).status).toBe(409)
    expect(call.disk.size).toBeGreaterThan(0)
    await call.status('completed', 9)
    await call.hangUp()
    for (let i = 0; i < 4; i++) await call.alarm()
    expect((await call.ask('erase', {})).status).toBe(204)
    expect(call.disk.size).toBe(0)
    expect(call.alarmAt()).toBeUndefined()
    expect((await call.ask('snapshot')).status).toBe(404)
    // Safe to repeat.
    expect((await call.ask('erase', {})).status).toBe(404)
  })
})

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

  it('lets the user follow and end a call when Twilio never answered our request', async () => {
    const call = fakeCall()
    twilio = async () => {
      await call.status('ringing', 1)
      throw new Error('connection lost')
    }
    expect((await call.start()).status).toBe(201)
    expect((await call.state()).state).toBe('ringing')
    // The connection brings the ID that the lost reply would have had.
    await call.relay({ type: 'setup', callSid: 'CA9' })
    twilio = () => Response.json({ sid: 'CA9' })
    await call.ask('end', {})
    expect(twilioCalls.at(-1)?.url).toContain('/Calls/CA9.json')
  })

  it('can end a call that is ringing when only the status updates know its ID', async () => {
    const call = fakeCall()
    twilio = () => Promise.reject(new Error('connection lost'))
    await call.start()
    await call.status('ringing', 1, 'CA9')
    twilio = () => Response.json({ sid: 'CA9' })
    await call.ask('end', {})
    expect(twilioCalls.at(-1)?.url).toContain('/Calls/CA9.json')
  })

  it('ends the call as soon as its ID is known, if the user has already pressed end', async () => {
    const call = fakeCall()
    twilio = () => Promise.reject(new Error('connection lost'))
    await call.start()
    await call.ask('end', {})
    twilio = () => Response.json({ sid: 'CA9' })
    await call.status('ringing', 1, 'CA9')
    expect(twilioCalls.at(-1)?.url).toContain('/Calls/CA9.json')
  })

  it('does not ring anyone if the question is not fit to ask', async () => {
    screen = { personal: true, suitable: true }
    const call = fakeCall({}, { ...testPlan, customQuestion: 'Can Jane Smith of 14 High Street use the door?' })
    expect((await call.start()).status).toBe(400)
    expect(twilioCalls).toHaveLength(0)
    expect(call.disk.size).toBe(0)
  })

  it('marks a call as failed if Twilio never mentions it', async () => {
    const call = fakeCall()
    twilio = () => Promise.reject(new Error('connection lost'))
    await call.start()
    await call.alarm()
    expect(await call.state()).toMatchObject({ state: 'failed', findings: [] })
  })

  it('cleans up a call whose end was never reported, but leaves a live one alone', async () => {
    const call = await connected()
    await call.status('in-progress', 2)
    await call.alarm()
    expect((await call.state()).state).toBe('connected')
    vi.useFakeTimers({ now: Date.now() + 9 * 60_000 })
    await call.alarm()
    expect((await call.state()).state).toBe('summarising')
    await call.alarm()
    expect((await call.state()).state).toBe('failed')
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
    await call.start({ kind: 'test' }) // rung only once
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

  describe('when staff talk over the introduction', () => {
    const introducing = async (...next: Speech[]) => {
      vi.useFakeTimers()
      const call = fakeCall()
      await call.start()
      await call.relay({ type: 'setup', callSid: 'CA1' })
      await vi.advanceTimersByTimeAsync(3_100)
      speeches.push(...next)
      await call.voice('on')
      await call.staffSay('Hello?')
      return call
    }

    it('finishes it, and answers once, with everything they said', async () => {
      const call = await introducing('Do any dishes contain peanuts?')
      expect(requests).toHaveLength(0)
      await call.voice('off')
      await call.staffSay('Yes, go ahead.')
      await vi.advanceTimersByTimeAsync(10_000)
      expect(requests).toHaveLength(1)
      expect(lastRequest()).toMatch(/Hello\?.*Yes, go ahead\./)
      expect(call.spoken().match(/automated assistant/g)).toHaveLength(1)
    })

    it.each([
      ['says nothing more', true],
      ['says nothing more, and Twilio does not tell us that our voice stopped', false],
    ])('answers by itself if staff %s', async (_, told) => {
      const call = await introducing('May I ask you some questions?')
      if (told) await call.voice('off')
      await vi.advanceTimersByTimeAsync(told ? 3_900 : 15_000)
      expect(requests).toHaveLength(0) // "Hello?" is not an answer to our question
      await vi.advanceTimersByTimeAsync(told ? 200 : 5_000)
      expect(requests).toHaveLength(1)
      expect(lastRequest()).toContain('repeat none of it')
      expect(call.spoken()).toContain('May I ask you some questions?')
    })

    it('answers sooner when they said more than hello', async () => {
      const call = await introducing('It is about peanuts.')
      await call.staffSay('What is this about?')
      await call.voice('off')
      await vi.advanceTimersByTimeAsync(1_600)
      expect(requests).toHaveLength(1)
    })

    it('waits for the rest of a sentence that Twilio still holds back', async () => {
      const call = await introducing('Do any dishes contain peanuts?')
      await call.staffSay('What is this about?')
      await call.voice('off')
      await vi.advanceTimersByTimeAsync(1_000)
      await call.staffSay('Sure, go on, what', false)
      // Twilio gives us the rest at the latest now.
      await vi.advanceTimersByTimeAsync(UNSURE_SILENCE_MS)
      expect(requests).toHaveLength(0)
      await call.staffSay('Sure, go on, what is it?')
      await vi.advanceTimersByTimeAsync(5_000)
      expect(requests).toHaveLength(1)
      expect(lastRequest()).toMatch(/What is this about\?.*Sure, go on, what is it\?/)
    })

    it('waits while they are still speaking', async () => {
      const call = await introducing('Thank you.')
      await call.voice('off')
      await call.relay({ type: 'info', name: 'clientSpeaking', value: 'on' })
      await vi.advanceTimersByTimeAsync(5_000)
      expect(requests).toHaveLength(0)
    })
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
    expect(lastRequest()).toContain('Ask it in this turn, in British English: [F1]')
    expect(call.spoken()).toContain('Thank you. Do you use a separate fryer?')
    expect(call.spoken()).not.toContain('F1')
    // Claude has written it, but nobody has heard it yet.
    expect((await call.state()).followUps[0]?.status).toBe('accepted')
    await call.voice('on')
    await call.voice('off')
    expect((await call.state()).followUps[0]?.status).toBe('spoken')
  })

  it('asks a typed question again if staff cut it off', async () => {
    const call = await connected('Thank you. [F1] Do you use a separate fryer?', '[F1] Do you use a separate fryer?')
    await call.followUp('Do you use a separate fryer?')
    await call.staffSay('Only the satay.')
    await call.relay({ type: 'interrupt', utteranceUntilInterrupt: 'Thank you. Do' })
    await call.staffSay('Sorry, what?')
    expect(lastRequest()).toContain('Ask it in this turn, in British English: [F1]')
    await call.staffSay('No.')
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

  it.each([
    ['a name', { personal: true, suitable: true }, 'personal'],
    ['an insult', { personal: false, suitable: false }, 'unsuitable'],
    ['something we could not check', 'fail' as const, 'not_checked'],
  ])('never passes on %s, and says why', async (_, result, reason) => {
    const call = await connected('Next question?')
    screen = result
    expect(await (await call.followUp('Some words')).json()).toMatchObject({ status: 'failed', reason })
    expect(call.events().filter(({ type }) => type === 'message').at(-1)).toMatchObject({ status: 'failed', reason })
    expect((await call.state()).followUps[0]).toMatchObject({ status: 'failed', reason })
    await call.staffSay('Yes.')
    expect(lastRequest()).not.toContain('Some words')
  })

  it('checks a question once when it is sent twice at the same moment', async () => {
    const call = await connected()
    const replies = await Promise.all([call.followUp('Is there parking?'), call.followUp('Is there parking?')])
    const [first, second] = await Promise.all(replies.map((reply) => reply.json()))
    expect(first).toEqual(second)
    expect(screened).toHaveLength(1)
    expect((await call.state()).followUps).toHaveLength(1)
  })

  it('does not count a question as asked when staff heard only the words before it', async () => {
    const call = await connected({ pieces: ['Thank you very much. [F1] Steps? ', 'Please say.'] })
    await call.followUp('Steps?')
    await call.staffSay('Yes.')
    await call.relay({ type: 'interrupt', utteranceUntilInterrupt: 'Thank you very much. S' })
    expect((await call.state()).followUps[0]?.status).toBe('accepted')
  })

  it('does not count half a question as asked when we were stopped while sending it', async () => {
    const call = await connected({ pieces: ['[F1] Is there', ' a', ' ramp?'], never: true }, 'Pardon?')
    await call.followUp('Is there a ramp?')
    const first = call.staffSay('Yes.')
    await vi.waitFor(() => expect(call.spoken()).toContain('Is there a'))
    await call.staffSay('Wait.')
    await first
    expect((await call.state()).followUps[0]?.status).toBe('accepted')
  })

  it.each([
    ['has not started', [], 'accepted'],
    ['has started', ['on'] as const, 'spoken'],
  ])('when both speeches start alike and the new one %s, the question is %s', async (_, voice, status) => {
    const call = await connected('Thank you. [F1] Is there a ramp?', 'Thank you. Is there a step?')
    await call.followUp('Is there a ramp?')
    await call.staffSay('Yes.')
    await call.staffSay('Wait.')
    for (const value of voice) await call.voice(value)
    await call.relay({ type: 'interrupt', utteranceUntilInterrupt: 'Thank you.' })
    expect((await call.state()).followUps[0]?.status).toBe(status)
  })

  it('corrects the right speech when an interruption is reported late', async () => {
    const call = await connected('Right. [F1] Do you use a separate fryer?', 'Is there a step-free route?', 'Sorry.')
    await call.followUp('Do you use a separate fryer?')
    await call.staffSay('Yes.')
    await call.staffSay('Hold on.') // cuts off F1, but Twilio has not said so yet
    expect((await call.state()).followUps[0]?.status).toBe('spoken')
    await call.relay({ type: 'interrupt', utteranceUntilInterrupt: 'Right. Do you' })
    expect((await call.state()).followUps[0]?.status).toBe('accepted')
    await call.staffSay('Go on.')
    expect(lastRequest()).toContain('Right. Do you...')
    expect(lastRequest()).toContain('Is there a step-free route?') // the newer words are untouched
  })

  it('blanks the new question, not the one staff heard, when they speak before hearing the new one', async () => {
    // From a real call: staff answered in two sentences, and the second came just before our next question.
    const call = await connected('Which dishes contain peanuts?', 'Thank you. Can any be made without?', 'Is the fryer shared?')
    await call.staffSay('Go ahead.')
    await call.voice('on')
    await call.voice('off')
    await call.staffSay('The satay does.')
    await call.relay({ type: 'interrupt', utteranceUntilInterrupt: '' })
    await call.staffSay('It can be made without the sauce.')
    expect(lastRequest()).toContain('Which dishes contain peanuts?')
    expect(lastRequest()).not.toContain('Can any be made without?')
    // The newest caption with the same ID replaces the older one.
    const shown = new Map(call.events().flatMap((e) => (e.type === 'caption' ? [[e.utteranceId, e.original]] : [])))
    expect([...shown.values()]).toContain('Which dishes contain peanuts?')
    expect([...shown.values()]).not.toContain('Thank you. Can any be made without?')
    expect([...shown.values()]).toContain('')
  })

  it('ends the words staff heard with three dots, never four', async () => {
    const call = await connected('Thank you. Is there a step?', 'Sorry.')
    await call.staffSay('Yes.')
    await call.voice('on')
    await call.relay({ type: 'interrupt', utteranceUntilInterrupt: 'Thank you.' })
    await call.staffSay('Wait.')
    expect(lastRequest()).toContain('Thank you...')
    expect(lastRequest()).not.toContain('Thank you....')
  })

  it('keeps only words that were really sent when staff speak while Claude is writing', async () => {
    const call = await connected({ pieces: ['Is there ', 'a step-free ', 'route?'], never: true }, 'Pardon?')
    const first = call.staffSay('Yes.')
    await vi.waitFor(() => expect(call.spoken()).toContain('a step-free '))
    await call.staffSay('Wait a moment.')
    await first
    expect(call.spoken()).not.toContain('route?')
    expect(lastRequest()).toContain('a step-free ')
    expect(lastRequest()).not.toContain('route?')
    expect(JSON.stringify(call.events())).not.toContain('route?')
  })

  it('records nothing if staff speak before any of the reply was sent', async () => {
    const call = await connected({ pieces: ['Unsent words.'], never: true }, 'Pardon?')
    const first = call.staffSay('Yes.')
    await vi.waitFor(() => expect(requests).toHaveLength(1))
    await call.staffSay('Wait a moment.')
    await first
    expect(lastRequest()).not.toContain('Unsent')
    expect(JSON.stringify(call.events())).not.toContain('Unsent')
  })

  it('still replies if the interruption is reported after what staff said', async () => {
    const call = await connected('Do any dishes contain peanuts?', { pieces: ['Thank ', 'you.'] })
    await call.staffSay('Go on.')
    const reply = call.staffSay('The satay does.')
    await call.relay({ type: 'interrupt', utteranceUntilInterrupt: 'Do any dishes' })
    await reply
    expect(call.spoken()).toMatch(/Thank you\.$/)
  })

  it('asks if anyone is there when it stays quiet, then says goodbye', async () => {
    vi.useFakeTimers()
    const call = await connected('Do any dishes contain peanuts?')
    await call.staffSay('Let me ask the kitchen.')
    await vi.advanceTimersByTimeAsync(29_000)
    expect(call.spoken()).not.toContain('still there')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(call.spoken()).toContain('still there')
    await vi.advanceTimersByTimeAsync(80_000)
    expect(call.sent.at(-1)?.type).toBe('text')
    await vi.advanceTimersByTimeAsync(40_000)
    expect(call.sent.at(-1)?.type).toBe('end')
    expect((await call.state()).outcome).toBe('staff_ended')
  })

  it('is not fooled by its own voice when nobody answers', async () => {
    vi.useFakeTimers()
    const call = await connected('Do any dishes contain peanuts?')
    await call.staffSay('Yes.')
    await vi.advanceTimersByTimeAsync(31_000)
    await call.voice('on')
    await call.voice('off')
    await vi.advanceTimersByTimeAsync(80_000)
    expect(call.spoken().match(/still there/g)).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(40_000)
    expect(call.sent.at(-1)?.type).toBe('end')
  })

  it('introduces itself even if a noise was mistaken for speech', async () => {
    vi.useFakeTimers()
    const call = fakeCall()
    await call.start()
    await call.relay({ type: 'setup', callSid: 'CA1' })
    await call.relay({ type: 'info', name: 'clientSpeaking', value: 'on' })
    await vi.advanceTimersByTimeAsync(31_000)
    expect(call.spoken()).toContain('automated assistant')
  })

  it('apologises and ends when Twilio reports a fault', async () => {
    const call = await connected()
    await call.relay({ type: 'error', description: 'x' })
    expect(call.spoken()).toContain('technical problem')
    expect((await call.state()).outcome).toBe('failed')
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

  it('answers staff after a restart in the middle of a reply', async () => {
    const call = await connected({ pieces: ['Lost ', 'words'], never: true }, 'Do any dishes contain peanuts?')
    void call.staffSay('Yes, ask me.')
    await vi.waitFor(() => expect(requests).toHaveLength(1))
    await call.restart()
    await vi.waitFor(() => expect(call.spoken()).toContain('Do any dishes contain peanuts?'))
    expect(lastRequest()).toContain('Yes, ask me.')
  })

  it('remembers after a restart which typed question it was asking', async () => {
    const call = await connected('[F1] Do you use a separate fryer?', 'Thank you.')
    await call.followUp('Do you use a separate fryer?')
    await call.staffSay('Yes.')
    await call.restart()
    await call.staffSay('No, just the one.')
    expect((await call.state()).followUps[0]?.status).toBe('spoken')
  })

  it('hangs up after a restart in the middle of its goodbye', async () => {
    vi.useFakeTimers()
    const call = await connected({ pieces: ['Goodbye.'], endCall: 'completed' })
    await call.staffSay('That is right.')
    await call.restart()
    await vi.advanceTimersByTimeAsync(7_000)
    expect(call.sent.at(-1)?.type).toBe('end')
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
    key: 'peanuts', status: 'answered', value: 'partial', text: 'Staff said the satay has peanuts.', caveats: [], staff_quote: 'Only the satay has peanuts.', personal: false, ...changes,
  })
  async function afterCall(reviewed: object | 'fail', said = 'Only the satay has peanuts.', noted: object[] = [answer({})]) {
    const call = await connected('Thank you.')
    notes = [{ answers: noted }]
    review = reviewed
    await call.staffSay(said)
    await call.hangUp()
    return call
  }

  it.each([
    ['the check after the call fails', { answers: [], summary: 'Fine.' }],
    ['staff never said the quote', { answers: [answer({ staff_quote: 'All dishes are fine.' })], summary: 'Fine.' }],
    ['the check hears no answer', { answers: [answer({ status: 'no_answer', value: 'unknown' })], summary: 'Fine.' }],
    ['the check is not sure', { answers: [answer({ status: 'unsure', value: 'unknown', text: 'Not sure.' })], summary: 'Fine.' }],
  ])('keeps the limit of a partial answer when %s (#35)', async (_, reviewed) => {
    const call = await afterCall(reviewed)
    await call.alarm()
    const [finding] = (await call.state()).findings
    expect(finding?.value).toBe('unknown')
    expect(finding?.caveats).toEqual(['Staff said the satay has peanuts.'])
  })

  it('shows notes during the call, then the checked answers and the summary', async () => {
    const notAsked = answer({ key: 'step_free_route', status: 'not_asked', value: 'unknown', staff_quote: '' })
    const call = await afterCall({ answers: [answer({}), notAsked], summary: 'The satay has peanuts.' })
    const draft = await call.state()
    expect(draft.state).toBe('summarising')
    expect(draft.findings).toMatchObject([{ topic: 'peanuts', value: 'partial', eligibleForSharing: false }])
    expect(call.events().filter(({ type }) => type === 'finding')).toHaveLength(1)
    await call.alarm()
    const end = await call.state()
    expect(end.findings[0]?.id).toBe(draft.findings[0]?.id) // replaced on the page, not shown twice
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
    ['part of a sentence', { staff_quote: 'the satay has peanuts', value: 'yes' }],
  ])('does not believe %s', async (_, change) => {
    const call = await afterCall({ answers: [answer(change)], summary: 'x' })
    await call.alarm()
    const end = await call.state()
    expect(end.findings[0]).toMatchObject({ status: 'unsure', value: 'unknown', eligibleForSharing: false })
    expect(end.summaryText).not.toBe('x') // it was written from the answer we did not believe
  })

  it('does not let a quote leave out the word "not"', async () => {
    const quote = { staff_quote: 'have a separate fryer', value: 'yes', text: 'Staff use a separate fryer.' }
    const call = await afterCall({ answers: [answer(quote)], summary: 'x' }, 'We do not have a separate fryer.')
    await call.alarm()
    expect((await call.state()).findings[0]).toMatchObject({ status: 'unsure', value: 'unknown' })
  })

  it.each([
    ['yes', [], 'unsure', 'unknown'], // no second opinion
    ['yes', [{ value: 'no' }], 'unsure', 'unknown'], // the opposite
    ['yes', [{ value: 'partial' }], 'answered', 'partial'], // the less favourable one wins
    ['yes', [{ value: 'yes' }], 'answered', 'yes'],
    ['no', [], 'answered', 'no'], // bad news needs no second opinion
    ['no', [{ value: 'yes' }], 'answered', 'no'],
  ])('when the check says %s and the notes say %j, the answer is %s, %s', async (value, noted, status, final) => {
    const call = await afterCall({ answers: [answer({ value })], summary: 'x' }, undefined, noted.map(answer))
    await call.alarm()
    expect((await call.state()).findings[0]).toMatchObject({ status, value: final })
  })

  it('drops the words of good news that the notes do not support', async () => {
    const good = answer({ value: 'yes', text: 'Staff confirmed a separate fryer.', staff_quote: 'Yes.' })
    const bad = answer({ value: 'no', text: 'Staff said the fryer is shared.', caveats: ['Shared fryer.'] })
    const call = await afterCall({ answers: [good], summary: 'x' }, 'Yes. But the fryer is shared.', [bad])
    await call.alarm()
    const [finding] = (await call.state()).findings
    expect(finding).toMatchObject({ status: 'unsure', caveats: ['Staff said the fryer is shared.', 'Shared fryer.'], eligibleForSharing: false })
    expect(JSON.stringify(finding)).not.toContain('confirmed a separate')
  })

  it.each([
    ['lost it', [], 'A summary of all.'],
    ['says it in other words', ['Frying oil is used for everything.'], 'A summary of all.'],
  ])('a warning from the call never disappears: the check %s', async (_, caveats, summary) => {
    const warning = 'The frying oil is shared.'
    const notAsked = answer({ key: 'step_free_route', status: 'not_asked', value: 'unknown', staff_quote: '' })
    const reviewed = { answers: [answer({ caveats }), notAsked], summary }
    const call = await afterCall(reviewed, undefined, [answer({ caveats: [warning] })])
    await call.alarm()
    const end = await call.state()
    expect(end.findings[0]).toMatchObject({ value: 'partial', caveats: [...caveats, warning] })
    // The model's own summary may have lost it too.
    expect(end.summaryText).toBe(`${summary} ${RESULT_WORDS['en-GB'].readWarnings}`)
  })

  it.each([
    ['cannot be matched with what staff said', { staff_quote: 'Yes, the fryer.' }],
    ['says that it was not asked', { status: 'not_asked', value: 'unknown', staff_quote: '' }],
    ['says that staff did not answer', { status: 'no_answer', value: 'unknown', staff_quote: '' }],
  ])('a danger noted during the call is still shown when the check %s', async (_, changes) => {
    const danger = answer({ value: 'no', text: 'Staff said the fryer is shared.', caveats: ['Not sure about utensils.'] })
    const call = await afterCall({ answers: [answer(changes)], summary: 'x' }, undefined, [danger])
    await call.alarm()
    expect((await call.state()).findings[0]).toMatchObject({
      value: 'unknown', caveats: ['Staff said the fryer is shared.', 'Not sure about utensils.'], eligibleForSharing: false,
    })
  })

  it.each([
    ['says the opposite', { value: 'yes' }],
    ['is unsure', { status: 'unsure', value: 'unknown' }],
  ])('a danger noted during the call is still shown when the check %s', async (_, changes) => {
    const danger = answer({ value: 'no', text: 'Staff said the fryer is shared.', caveats: [] })
    const call = await afterCall({ answers: [answer({ ...changes, caveats: [] })], summary: 'x' }, undefined, [danger])
    await call.alarm()
    const [finding] = (await call.state()).findings
    expect(finding).toMatchObject({ status: 'unsure', value: 'unknown' })
    expect(finding?.caveats).toContain('Staff said the fryer is shared.')
  })

  it.each([
    ['there is no note', []],
    ['the note says no', [answer({ value: 'no', text: 'The fryer is shared.' })]],
  ])('keeps a warning that only the check found when %s', async (_, noted) => {
    const partly = answer({ text: 'Only the salad is fine.', caveats: ['The frying oil is shared with fish.'] })
    const call = await afterCall({ answers: [partly], summary: 'x' }, undefined, noted)
    await call.alarm()
    const [finding] = (await call.state()).findings
    expect(finding).toMatchObject({ status: 'unsure', value: 'unknown', eligibleForSharing: false })
    expect(finding?.caveats).toContain('The frying oil is shared with fish.')
    expect(JSON.stringify(finding)).not.toContain('Only the salad')
  })

  it('shows a warning once when both agree on its words', async () => {
    const reviewed = { answers: [answer({ caveats: ['the frying oil is shared'] })], summary: 'x' }
    const call = await afterCall(reviewed, undefined, [answer({ caveats: ['The frying oil is shared.'] })])
    await call.alarm()
    expect((await call.state()).findings[0]).toMatchObject({ caveats: ['the frying oil is shared'], eligibleForSharing: true })
  })

  it('uses the words of the less favourable answer, and does not share it', async () => {
    const partly = answer({ value: 'partial', text: 'Staff said only the rice has none.', caveats: ['Only the rice.'] })
    const call = await afterCall({ answers: [answer({ value: 'yes', text: 'All fine.' })], summary: 'x' }, undefined, [partly])
    await call.alarm()
    expect((await call.state()).findings[0]).toMatchObject({
      value: 'partial', text: 'Staff said only the rice has none.', caveats: ['Only the rice.'], eligibleForSharing: false,
    })
  })

  it.each([
    ['unsure', 'not_asked'], // "ask the kitchen about the rest" is not an answer
    ['answered', 'unsure'], // the two disagree, so we say that we do not know
  ])('when the notes say %s and the check says it was not asked, it is %s', async (noted, status) => {
    const reviewed = { answers: [answer({ status: 'not_asked', value: 'unknown', staff_quote: '' })], summary: 'x' }
    const call = await afterCall(reviewed, undefined, [answer({ status: noted })])
    await call.alarm()
    expect((await call.state()).findings[0]).toMatchObject({ status, value: 'unknown' })
  })

  it('does not fall back on old good news when a correction is unclear', async () => {
    const call = await connected('Thank you.', 'Thank you.')
    const yes = answer({ value: 'yes', staff_quote: 'Yes, it is separate.' })
    notes = [{ answers: [yes] }, { answers: [yes, answer({ value: 'no' })] }]
    review = { answers: [yes], summary: 'x' }
    await call.staffSay('Yes, it is separate.')
    await call.staffSay('Sorry, no, it is shared.')
    await call.hangUp()
    await call.alarm()
    expect((await call.state()).findings[0]).toMatchObject({ status: 'unsure', value: 'unknown', eligibleForSharing: false })
  })

  it('ignores notes that contradict each other', async () => {
    const call = await afterCall({ answers: [answer({ value: 'yes' })], summary: 'x' }, undefined, [answer({ value: 'no' }), answer({ value: 'yes' })])
    expect((await call.state()).findings).toMatchObject([{ status: 'unsure', value: 'unknown' }])
    await call.alarm()
    expect((await call.state()).findings[0]).toMatchObject({ status: 'unsure', value: 'unknown' })
  })

  it('does not start talking again when a fault is reported after the end', async () => {
    const call = await connected()
    await call.status('completed', 5)
    const sent = call.sent.length
    await call.relay({ type: 'error', description: 'x' })
    await call.relay({ type: 'info', name: 'clientSpeaking', value: 'off' })
    expect(call.sent).toHaveLength(sent)
    expect((await call.state()).state).toBe('summarising')
    await call.alarm()
    expect((await call.state()).state).toBe('complete')
  })

  it('does not choose between two checked answers to the same question', async () => {
    const call = await afterCall({ answers: [answer({ value: 'no' }), answer({})], summary: 'x' })
    await call.alarm()
    expect((await call.state()).findings[0]).toMatchObject({ status: 'unsure', value: 'unknown' })
  })

  it('never shows an answer to a typed question that was not asked', async () => {
    const call = await connected('Thank you.')
    await call.followUp('Is the satay made with peanuts?')
    notes = [{ answers: [answer({ key: 'F1' })] }]
    await call.staffSay('Only the satay has peanuts.')
    await call.hangUp()
    await call.alarm()
    expect((await call.state()).findings.map(({ topic }) => topic)).toEqual(['peanuts', 'step_free_route'])
  })

  it('hears last words that arrive after the end of the call, but none after the check', async () => {
    const call = await connected()
    await call.status('completed', 5)
    await call.staffSay('Sorry, the satay is off the menu.')
    expect(requests).toHaveLength(0) // we do not answer
    await call.alarm()
    const count = call.events().length
    expect(JSON.stringify(call.events())).toContain('off the menu')
    await call.staffSay('Too late.')
    expect(call.events()).toHaveLength(count)
    expect((await call.state()).state).toBe('complete')
  })

  it('keeps the answers, and says the call failed, when the connection breaks', async () => {
    const call = await connected('Thank you.')
    notes = [{ answers: [answer({})] }]
    review = { answers: [answer({})], summary: 'x' }
    await call.staffSay('Only the satay has peanuts.')
    await call.hangUp(1006)
    await call.alarm()
    expect(await call.state()).toMatchObject({ state: 'failed', findings: [{ status: 'answered', value: 'partial' }, {}] })
  })

  it('never keeps a yes or no that staff were unsure about', async () => {
    const call = await afterCall({ answers: [answer({ status: 'unsure', value: 'yes' })], summary: 'x' })
    await call.alarm()
    expect((await call.state()).findings[0]).toMatchObject({ status: 'unsure', value: 'unknown' })
  })

  it.each([
    ['a phone number', { caveats: ['Ring 020 7946 0000'] }],
    ['a name, found by the check', { caveats: ['Ask for Sam'], personal: true }],
  ])('does not share an answer that contains %s', async (_, change) => {
    const call = await afterCall({ answers: [answer(change)], summary: 'x' })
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
    const saved = call.events().map(({ seq }) => seq)
    const missed = saved.filter((seq) => seq > (first[1] ?? 0))
    // Live, the browser also gets interim captions. Nothing that was saved may be missing.
    const rest = await read(resumed, missed.length)
    expect(rest).toEqual([...new Set(rest)].sort((a, b) => a - b))
    const again = await read(await call.ask(`events?after=${first[1]}`), missed.length)
    expect(again).toEqual(missed)
  })

  it('closes the stream after the last event', async () => {
    const call = fakeCall()
    await call.start({ kind: 'test' })
    const live = (await call.ask('events')).text()
    await call.status('busy', 2)
    expect(await live).toMatch(/"state":"busy"[^\n]*\n\n$/)
    expect(await (await call.ask('events')).text()).toContain('"state":"busy"')
  })

  it('drops a browser that stops reading, instead of filling the memory', async () => {
    const call = await connected()
    const stuck = await call.ask('events')
    for (let i = 0; i < 600; i++) await call.staffSay(`word ${i}`, false)
    await expect(stuck.text()).rejects.toBeDefined()
    expect((await call.state()).state).toBe('connected')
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
