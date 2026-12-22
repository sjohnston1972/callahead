// The phone-in demo: somebody rings our number and plays the restaurant.
import { createHmac } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Env } from '../../src/env'
import { handleVoice } from '../../src/voice/handler'
import { PHONE_IN } from '../../src/voice/phrases'
import { fakeCall, testPlan } from './fake-call'

const admit = vi.hoisted(() => ({ admitCaller: vi.fn() }))
vi.mock('../../src/api/phone-in', () => admit)

type Turn = { text: string; end?: string }
let turns: Turn[]
let systems: string[]
let review: object | 'fail' | 'slow'
let twilioCalls: { url: string; body: string }[]
/** What Twilio answers when we change a call. */
let twilioStatus: number
let twilioCode: number | undefined

const message = (content: object[], stop_reason: string) => ({
  id: 'm', type: 'message', role: 'assistant', model: 'm', content, stop_reason, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 },
})
function speak({ text, end }: Turn): Response {
  const events: object[] = [
    { type: 'message_start', message: { ...message([], 'x'), stop_reason: null } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
    { type: 'content_block_stop', index: 0 },
    ...(end
      ? [
          { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 't', name: 'end_call', input: {} } },
          { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ outcome: end }) } },
          { type: 'content_block_stop', index: 1 },
        ]
      : []),
    { type: 'message_delta', delta: { stop_reason: end ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ]
  return new Response(events.map((e) => `event: ${(e as { type: string }).type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), {
    headers: { 'Content-Type': 'text/event-stream' },
  })
}

const PEANUTS = 'Yes, the satay has peanuts.'
const STEPS = 'No steps at all.'
const answer = (key: string, value: string, text: string, staff_quote: string, caveats: string[] = []) => ({ key, status: 'answered', value, text, staff_quote, caveats, personal: false })
const clear = [answer('peanuts', 'no', 'The satay contains peanuts.', PEANUTS), answer('step_free_route', 'yes', 'There are no steps.', STEPS)]

/** What the notes during the call say. */
let noted: object[]

beforeEach(() => {
  vi.useFakeTimers()
  noted = clear
  turns = []
  systems = []
  twilioCalls = []
  twilioStatus = 200
  twilioCode = undefined
  review = { answers: clear, summary: 'The satay contains peanuts, and there are no steps.' }
  vi.stubGlobal('fetch', async (input: string | URL | Request, init: RequestInit = {}) => {
    if (String(input).includes('api.twilio.com')) {
      twilioCalls.push({ url: String(input), body: String(init.body) })
      return Response.json({ sid: 'CA2', code: twilioCode }, { status: twilioStatus })
    }
    const request = JSON.parse(String(init.body)) as { stream?: boolean; model: string; system: unknown }
    if (request.stream) {
      systems.push(JSON.stringify(request.system))
      return speak(turns.shift() ?? { text: 'And the next question?' })
    }
    const isReview = request.model.includes('sonnet')
    if (isReview && review === 'fail') return Response.json({}, { status: 400 })
    if (isReview && review === 'slow') await new Promise((resolve) => setTimeout(resolve, 40_000))
    const body = isReview ? (typeof review === 'string' ? { answers: clear, summary: 'Late.' } : review) : { answers: noted }
    return Response.json(message([{ type: 'text', text: JSON.stringify(body) }], 'end_turn'))
  })
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)

/** Somebody has rung us, and Twilio has connected them. */
async function ringsUs(plan = testPlan) {
  const call = fakeCall({}, plan)
  const twiml = await (await call.ask('phone-in', { callId: 'c1', callSid: 'CA1', timeZone: 'Europe/Lisbon', plan })).text()
  await call.relay({ type: 'setup', callSid: 'CA1' })
  return { call, twiml }
}
/** They have heard the explanation, and the pretend call begins. */
async function playing() {
  const { call } = await ringsUs()
  await call.voice('on')
  await call.voice('off')
  await call.staffSay('Hello, Casa Lima.')
  await call.voice('on')
  await call.voice('off')
  return call
}
/** Until our goodbye. */
async function played(end = 'completed') {
  const call = await playing()
  turns.push({ text: 'Are there steps?' }, { text: 'Thank you. Goodbye.', end })
  await call.staffSay(PEANUTS)
  await call.staffSay(STEPS)
  return call
}

describe('the pretend call', () => {
  it('explains the demo first, then introduces itself as in every call', async () => {
    const { call, twiml } = await ringsUs()
    expect(twiml).toContain('wss://callahead.test/twilio/relay/c1')
    expect(call.sent).toMatchObject([{ token: PHONE_IN.welcome, interruptible: false }])
    expect(call.sent[0]).not.toHaveProperty('preemptible') // our next words must not cut it off
    await call.voice('on')
    await call.staffSay('Hello? Who is this?')
    expect(call.sent).toHaveLength(1)
    await call.voice('off')
    await call.staffSay('Hello, Casa Lima.')
    expect(call.sent.at(-1)?.token).toContain("I'm an automated assistant calling for")
  })

  it('begins by itself when the caller says nothing', async () => {
    const { call } = await ringsUs()
    await call.voice('on')
    await wait(25_000)
    expect(call.sent).toHaveLength(1)
    await call.voice('off')
    await wait(5_000)
    expect(call.sent).toHaveLength(1)
    await wait(1_500)
    expect(call.sent.at(-1)?.token).toContain("I'm an automated assistant")
  })

  it('also begins when Twilio never says that our voice has stopped', async () => {
    const { call } = await ringsUs()
    await wait(60_000)
    expect(call.sent.at(-1)?.token).toContain("I'm an automated assistant")
  })

  it('never takes the caller for a recording', async () => {
    const { call } = await ringsUs()
    await call.voice('on')
    await call.voice('off')
    await call.staffSay('Thank you for calling Casa Lima, your call is important to us, how can I help you today?')
    expect(call.sent.at(-1)?.token).toContain("I'm an automated assistant")
  })

  it('tells the agent that this is a demo, only in a phone-in call', async () => {
    const call = await playing()
    await call.staffSay('Go ahead.')
    expect(systems.at(-1)).toContain('This is a demo')
    const normal = fakeCall()
    await normal.start()
    await normal.relay({ type: 'setup', callSid: 'CA2' })
    await normal.staffSay('Hello.')
    await normal.voice('on')
    await normal.voice('off')
    await normal.staffSay('Go ahead.')
    expect(systems.at(-1)).not.toContain('This is a demo')
  })

  it('answers Twilio the same way when it asks twice', async () => {
    const { call, twiml } = await ringsUs()
    const again = await call.ask('phone-in', { callId: 'c1', callSid: 'CA1', timeZone: 'Europe/Lisbon', plan: testPlan })
    expect(await again.text()).toBe(twiml)
    expect((await call.state()).state).toBe('connected')
  })

  it('ends at the limit, although Twilio has none for such calls', async () => {
    const call = await playing()
    await call.staffSay(PEANUTS)
    for (let i = 0; i < 12; i++) {
      await wait(25_000)
      await call.relay({ type: 'info', name: 'clientSpeaking', value: 'off' })
    }
    await wait(10_000)
    expect(call.spoken()).toContain('Goodbye')
    await wait(120_000)
    expect(call.sent.at(-1)?.type).toBe('end')
  })

  it('never rings anybody, also when staff ask for it', async () => {
    const call = await played('do_not_call')
    await wait(60_000)
    expect(call.sent.at(-1)?.type).toBe('end')
    await call.hangUp()
    await call.alarm()
    expect((await call.state()).state).toBe('declined')
    expect(twilioCalls.map(({ url }) => url).join()).not.toContain('/Calls.json')
  })

  it('starts with the restaurant, not with what was said during the welcome', async () => {
    const { call } = await ringsUs()
    await call.voice('on')
    await call.staffSay('Is this thing on?')
    await call.restart() // the welcome is still going on
    await wait(5_000)
    expect(call.sent).toHaveLength(1)
    await call.voice('on')
    await call.voice('off')
    await call.staffSay('Hello, Casa Lima.')
    expect(JSON.stringify(call.disk.get('call'))).not.toContain('Is this thing on')
  })

  it('asks Twilio for a limit, and hangs up itself until Twilio confirms it', async () => {
    const call = await playing()
    expect(twilioCalls).toMatchObject([{ url: expect.stringContaining('/Calls/CA1.json'), body: 'TimeLimit=510' }])
    await wait(481_000)
    // Twilio is down, our login is refused, or it did not understand us: the call may still go on.
    for (const [status, code] of [[503, undefined], [401, 20003], [400, 20001], [404, undefined]] as const) {
      twilioStatus = status
      twilioCode = code
      await call.alarm()
      expect(['connected', 'ending']).toContain((await call.state()).state)
      expect((call.alarmAt() ?? 0) - Date.now()).toBe(30_000)
      expect(call.sent.at(-1)?.type).toBe('end')
    }
    twilioStatus = 400
    twilioCode = 21220 // it has ended
    await call.alarm()
    expect((await call.state()).state).toBe('summarising')
  })

  it('gives up on a call that never connects', async () => {
    const call = fakeCall()
    await call.ask('phone-in', { callId: 'c1', callSid: 'CA1', timeZone: 'Europe/Lisbon', plan: testPlan })
    await wait(61_000)
    await call.alarm()
    expect((await call.state()).state).toBe('failed')
  })
})

describe('what the customer sees, read aloud', () => {
  it('is the checked result, and then the call ends', async () => {
    const call = await played()
    await wait(100)
    const told = call.spoken()
    expect(told).toContain('Thank you. Goodbye.')
    expect(told.indexOf(PHONE_IN.checking)).toBeGreaterThan(told.indexOf('Thank you. Goodbye.'))
    expect(told).toContain(`${PHONE_IN.results} The satay contains peanuts, and there are no steps. ${PHONE_IN.end}`)
    // The end of the first speech must not cut off the second.
    await call.voice('on')
    await call.voice('off')
    await wait(1_000)
    await call.voice('on')
    await wait(30_000)
    expect(call.sent.some(({ type }) => type === 'end')).toBe(false)
    await call.voice('off')
    await wait(1_600)
    expect(call.sent.at(-1)?.type).toBe('end')
    await call.hangUp()
    await call.alarm()
    expect(await call.state()).toMatchObject({ state: 'complete', summaryText: 'The satay contains peanuts, and there are no steps.' })
  })

  it('names every answer that is not certain', async () => {
    review = { answers: [clear[0], answer('step_free_route', 'yes', 'There are no steps.', 'words that nobody said')], summary: 'All is fine.' }
    const call = await played()
    await wait(100)
    expect(call.spoken()).toContain('The satay contains peanuts. Not confirmed: ')
    expect(call.spoken()).toContain('Not confirmed: Step-free route')
    expect(call.spoken()).not.toContain('All is fine')
    expect(call.spoken()).not.toContain('There are no steps')
  })

  it('reads the warnings too when the summary may have lost one', async () => {
    const call = await playing()
    turns.push({ text: 'Are there steps?' }, { text: 'Thank you. Goodbye.', end: 'completed' })
    review = { answers: [answer('peanuts', 'partial', 'Some dishes contain peanuts.', PEANUTS, ['Ask about the sauce']), clear[1]], summary: 'Short.' }
    await call.staffSay(PEANUTS)
    await call.staffSay(STEPS)
    await wait(100)
    // The note said "no" and the check says "partial", so the answer is not certain. Its warning still counts.
    expect(call.spoken()).toContain('Ask about the sauce.')
    expect(call.spoken()).toContain('Not confirmed: Peanuts.')
    expect(call.spoken()).not.toContain('Short.')
  })

  it.each(['slow', 'fail'] as const)('says so when the check is too %s', async (how) => {
    review = how
    const call = await played()
    await wait(26_000)
    expect(call.spoken()).toContain(`${PHONE_IN.slow} ${PHONE_IN.end}`)
    await wait(90_000)
    expect(call.sent.at(-1)?.type).toBe('end')
  })

  it('says how many warnings the screen also shows', async () => {
    review = { answers: [answer('peanuts', 'no', 'The satay contains peanuts.', PEANUTS, ['The fryer is shared.']), clear[1]], summary: 'Only the satay has peanuts.' }
    const call = await played()
    await wait(100)
    expect(call.spoken()).toContain('Only the satay has peanuts. The screen also shows one warning from staff with these answers.')
  })

  it('reads out a warning that the summary had lost (#36)', async () => {
    noted = [answer('peanuts', 'no', 'The satay contains peanuts.', PEANUTS, ['The fryer is shared.']), clear[1] as object]
    review = { answers: [answer('peanuts', 'no', 'The satay contains peanuts.', PEANUTS), clear[1]], summary: 'Only the satay has peanuts.' }
    const call = await played()
    await wait(100)
    expect(call.spoken()).toContain('The fryer is shared.')
    expect(call.spoken()).not.toContain('Only the satay has peanuts.')
  })

  it('names what staff were unsure about', async () => {
    review = { answers: [clear[0], { ...answer('step_free_route', 'unknown', 'Staff were not sure.', STEPS), status: 'unsure' }], summary: 'The satay has peanuts. Staff were not sure about steps.' }
    const call = await played()
    await wait(100)
    expect(call.spoken()).toContain('Staff were not sure about steps. Not confirmed: Step-free route')
  })

  it('names an answer that only says "unknown"', async () => {
    review = { answers: [clear[0], answer('step_free_route', 'unknown', 'Staff talked about the door.', STEPS)], summary: 'The satay has peanuts.' }
    const call = await played()
    await wait(100)
    expect(call.spoken()).toContain('Not confirmed: Step-free route')
  })

  it('is also read when the caller falls silent after some answers', async () => {
    const call = await playing()
    await call.staffSay(PEANUTS)
    await wait(125_000)
    expect(call.spoken()).toContain(PHONE_IN.checking)
    await wait(1_000)
    expect(call.spoken()).toContain(PHONE_IN.end)
  })

  it('ignores what the caller says during it', async () => {
    const call = await played()
    const lines = () => (call.disk.get('call') as { transcript: unknown[] }).transcript.length
    const before = lines()
    await call.staffSay('Actually, there are ten steps.')
    await wait(100)
    expect(lines()).toBe(before)
    expect(call.spoken()).toContain(PHONE_IN.end)
  })

  it('ends soon after the result when "one moment" and the result are one speech', async () => {
    const call = await played()
    await call.voice('on') // "one moment" begins, and the result follows without a pause
    await wait(100)
    const result = call.sent.at(-1)?.token ?? ''
    expect(result).toContain(PHONE_IN.end)
    await wait(result.length * 60) // read at a normal speed
    expect(call.sent.some(({ type }) => type === 'end')).toBe(false)
    await call.voice('off')
    await wait(2_000)
    expect(call.sent.at(-1)?.type).toBe('end')
  })

  it('does not end early when the end of "one moment" arrives late', async () => {
    const call = await played()
    await wait(100)
    await call.voice('on')
    await call.voice('off')
    await wait(5_000) // a long pause before the result begins
    expect(call.sent.some(({ type }) => type === 'end')).toBe(false)
  })

  it('goes on after a restart during the check, without a second "one moment"', async () => {
    review = 'slow'
    const call = await played()
    review = { answers: clear, summary: 'After the restart.' }
    const saved = structuredClone(call.disk)
    await call.restart()
    await wait(100)
    expect(saved.size).toBeGreaterThan(0)
    expect(call.spoken()).toContain('After the restart.')
    expect(call.spoken().split(PHONE_IN.checking)).toHaveLength(2)
  })

  it('is heard to the end after a restart while it is being read', async () => {
    const call = await played()
    await wait(100)
    const sent = call.sent.length
    await call.restart()
    await wait(10_000)
    expect(call.sent.slice(sent)).toEqual([])
    await wait(60_000)
    expect(call.sent.at(-1)?.type).toBe('end')
  })

  it('is not read to somebody who has hung up, and the call is still finished once', async () => {
    review = 'slow'
    const call = await played()
    await call.hangUp()
    expect((await call.state()).state).toBe('summarising')
    const done = call.alarm()
    await wait(41_000)
    await done
    expect((await call.state()).state).toBe('complete')
    expect(call.spoken()).not.toContain(PHONE_IN.results)
    expect(call.events().filter(({ type }) => type === 'finding').length).toBeLessThanOrEqual(6)
  })

  it('is not part of the captions', async () => {
    const call = await played()
    await wait(100)
    const captions = JSON.stringify(call.events().filter(({ type }) => type === 'caption'))
    for (const words of [PHONE_IN.welcome, PHONE_IN.checking, PHONE_IN.end]) expect(captions).not.toContain(words.slice(0, 30))
  })

  it('is left out when the caller refuses to play', async () => {
    const call = await playing()
    turns.push({ text: 'That is fine. Goodbye.', end: 'declined' })
    await call.staffSay('No, I do not talk to robots.')
    await wait(60_000)
    expect(call.spoken()).not.toContain(PHONE_IN.checking)
    expect(call.sent.at(-1)?.type).toBe('end')
  })
})

describe('when Twilio asks what to do with a caller', () => {
  const session = vi.fn<(url: string, init: RequestInit) => Promise<Response>>()
  const env = {
    APP_HOST: 'callahead.test', TWILIO_AUTH_TOKEN: 'token', PHONE_IN_ENABLED: 'true',
    CALL_SESSION: { idFromName: (name: string) => name, get: () => ({ fetch: session }) },
  } as unknown as Env
  const ring = (more: Partial<Env> = {}, signed = true, fields: Record<string, string> = { From: '+12025550123', CallSid: 'CA1' }) => {
    const url = 'https://callahead.test/twilio/inbound'
    const text = Object.keys(fields).sort().reduce((all, name) => all + name + fields[name], url)
    const signature = signed ? createHmac('sha1', 'token').update(text).digest('base64') : 'bm8='
    return handleVoice(
      new Request(url, { method: 'POST', headers: { 'X-Twilio-Signature': signature }, body: new URLSearchParams(fields) }),
      { ...env, ...more }, {} as ExecutionContext,
    )
  }
  beforeEach(() => {
    vi.useRealTimers()
    session.mockReset().mockImplementation(async () => new Response('<Response>connect</Response>'))
    admit.admitCaller.mockReset().mockResolvedValue('c1')
  })

  it('connects them, and the call never learns their number', async () => {
    expect(await (await ring()).text()).toContain('connect')
    expect(JSON.stringify(session.mock.calls)).not.toContain('2025550123')
  })
  it('refuses a request that does not come from Twilio', async () => {
    expect((await ring({}, false)).status).toBe(403)
    expect(admit.admitCaller).not.toHaveBeenCalled()
  })
  it('refuses a request without a call', async () => {
    expect((await ring({}, true, { From: '+12025550123' })).status).toBe(400)
  })
  it('says politely that the limit has been reached', async () => {
    admit.admitCaller.mockResolvedValue(null)
    const twiml = await (await ring()).text()
    expect(twiml).toContain('reached its limit for today')
    expect(twiml).toContain('<Hangup/>')
    expect(session).not.toHaveBeenCalled()
  })
  it('says that the demo is closed', async () => {
    expect(await (await ring({ PHONE_IN_ENABLED: 'false' })).text()).toContain('closed')
    expect(admit.admitCaller).not.toHaveBeenCalled()
  })
  it('apologises when something breaks, and logs no number', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    session.mockResolvedValue(new Response('no', { status: 500 }))
    expect(await (await ring()).text()).toContain('technical problem')
    admit.admitCaller.mockRejectedValue(new Error('+12025550123'))
    expect(await (await ring()).text()).toContain('technical problem')
    expect(JSON.stringify(log.mock.calls)).not.toContain('2025550123')
  })
})
