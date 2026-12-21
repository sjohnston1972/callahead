import { createHmac } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Env } from '../../src/env'
import { handleVoice } from '../../src/voice/handler'
import { parseRelayMessage } from '../../src/voice/relay-messages'
import { createCall, isFromTwilio, relayTwiml } from '../../src/voice/twilio'

const TOKEN = 'test-token'
// A second, independent version of Twilio's signing, to check ours against.
const sign = (url: string, fields: Record<string, string> = {}) =>
  createHmac('sha1', TOKEN)
    .update(url + Object.keys(fields).sort().map((k) => k + fields[k]).join(''))
    .digest('base64')

/** The real tables, in memory, behind the part of D1 that the test page uses. */
function database() {
  const sql = new DatabaseSync(':memory:')
  for (const file of readdirSync('migrations').sort()) sql.exec(readFileSync(`migrations/${file}`, 'utf8'))
  const prepare = (query: string) => ({
    bind: (...values: string[]) => ({
      run: () => sql.prepare(query).run(...values),
      all: async () => ({ results: sql.prepare(query).all(...values) }),
      first: async () => sql.prepare(query).get(...values) ?? null,
    }),
  })
  const batch = async (statements: { run: () => unknown }[]) => statements.map((statement) => statement.run())
  return { sql, DB: { prepare, batch } as unknown as D1Database }
}

const reached: string[] = []
const sentToSession: string[] = []
const env = {
  APP_HOST: 'callahead.test',
  TWILIO_AUTH_TOKEN: TOKEN,
  TWILIO_ACCOUNT_SID: 'AC1',
  TWILIO_FROM_NUMBER: '+441632960000',
  MAX_CALL_SECONDS: '300',
  CAPTION_RETENTION_DAYS: '30',
  DB: database().DB,
  DEV_TOOLS_ENABLED: 'false',
  DEV_CALL_NUMBER: '+447700900123',
  CALL_SESSION: {
    idFromName: (name: string) => name,
    get: (id: string) => ({
      fetch: async (url: string, init?: RequestInit) => {
        reached.push(`${id} ${new URL(url).pathname}`)
        sentToSession.push(String(init?.body))
        return new Response('session')
      },
    }),
  },
} as unknown as Env
const ctx = {} as ExecutionContext

afterEach(() => {
  reached.length = 0
  vi.unstubAllGlobals()
})

describe('Twilio signature', () => {
  const url = 'https://callahead.test/twilio/status/c1'
  const fields = { To: '+1', CallSid: 'CA1', CallStatus: 'ringing' }

  it('accepts a correct signature and rejects everything else', async () => {
    expect(await isFromTwilio(TOKEN, sign(url, fields), url, fields)).toBe(true)
    expect(await isFromTwilio(TOKEN, sign(url, fields), url, { ...fields, CallStatus: 'completed' })).toBe(false)
    expect(await isFromTwilio(TOKEN, sign(url, fields), `${url}2`, fields)).toBe(false)
    expect(await isFromTwilio(TOKEN, null, url, fields)).toBe(false)
    expect(await isFromTwilio(TOKEN, 'not base64!', url, fields)).toBe(false)
    expect(await isFromTwilio('', sign(url, fields), url, fields)).toBe(false)
  })
})

describe('routes', () => {
  const post = (path: string, fields: Record<string, string>, signature: string) =>
    handleVoice(
      new Request(`http://localhost${path}`, {
        method: 'POST',
        body: new URLSearchParams(fields),
        headers: { 'X-Twilio-Signature': signature },
      }),
      env,
      ctx,
    )

  it('passes signed webhooks to the right call and blocks unsigned ones', async () => {
    const fields = { CallSid: 'CA1', CallStatus: 'ringing' }
    const good = sign('https://callahead.test/twilio/status/c1', fields)
    expect((await post('/twilio/status/c1', fields, good)).status).toBe(200)
    expect(reached).toEqual(['c1 /status'])
    expect(sentToSession.at(-1)).toContain(`"callSid":"${fields.CallSid}"`)
    expect((await post('/twilio/status/c2', fields, good)).status).toBe(403)
    expect((await post('/twilio/voice/c1', fields, 'bad')).status).toBe(403)
    expect(reached).toHaveLength(1)
  })

  it('blocks an unsigned WebSocket', async () => {
    const request = (signature?: string) =>
      handleVoice(
        new Request('http://localhost/twilio/relay/c1', {
          headers: { Upgrade: 'websocket', ...(signature ? { 'X-Twilio-Signature': signature } : {}) },
        }),
        env,
        ctx,
      )
    expect((await request()).status).toBe(403)
    expect(reached).toEqual([])
    await request(sign('wss://callahead.test/twilio/relay/c1'))
    expect(reached).toEqual(['c1 /relay'])
  })

  it('hides the developer routes unless switched on with the right key', async () => {
    const call = (overrides: Partial<Env>, key = 'k') =>
      handleVoice(
        new Request('http://localhost/dev/calls', {
          method: 'POST',
          headers: { Authorization: `Bearer ${key}` },
          body: JSON.stringify({ spokenLang: 'en-GB', readingLang: 'en-GB', questionIds: ['peanuts'], to: '+15550000000' }),
        }),
        { ...env, ...overrides },
        ctx,
      )
    expect((await call({ DEV_TOOLS_KEY: 'k' })).status).toBe(404)
    expect((await call({ DEV_TOOLS_ENABLED: 'true' })).status).toBe(404)
    expect((await call({ DEV_TOOLS_ENABLED: 'true', DEV_TOOLS_KEY: '' }, '')).status).toBe(404)
    expect((await call({ DEV_TOOLS_ENABLED: 'true', DEV_TOOLS_KEY: 'other' })).status).toBe(404)
    expect(reached).toEqual([])
    expect((await call({ DEV_TOOLS_ENABLED: 'true', DEV_TOOLS_KEY: 'k' })).status).toBe(200)
    expect(reached).toHaveLength(1)
    // The number always comes from our settings, whatever the request says.
    expect(sentToSession.at(-1)).toContain('+447700900123')
    expect(sentToSession.at(-1)).not.toContain('+15550000000')
  })

  it('refuses a question that contains contact details', async () => {
    const plan = { spokenLang: 'en-GB', readingLang: 'en-GB', questionIds: [], customQuestion: 'Can you ring me on 07700 900123?' }
    const before = sentToSession.length
    const response = await handleVoice(
      new Request('http://localhost/dev/calls', { method: 'POST', headers: { Authorization: 'Bearer k' }, body: JSON.stringify(plan) }),
      { ...env, DEV_TOOLS_ENABLED: 'true', DEV_TOOLS_KEY: 'k' },
      ctx,
    )
    expect(response.status).toBe(400)
    expect(sentToSession).toHaveLength(before)
  })

  it('lists every call for the call log, newest first, and only with the key', async () => {
    const { sql, DB } = database()
    const ask = (path: string, init: RequestInit = {}, key = 'k') =>
      handleVoice(
        new Request(`http://localhost${path}`, { ...init, headers: { Authorization: `Bearer ${key}` } }),
        { ...env, DB, DEV_TOOLS_ENABLED: 'true', DEV_TOOLS_KEY: 'k', DEV_ROBOT_APP: 'AP1' },
        ctx,
      )
    const body = JSON.stringify({ spokenLang: 'en-GB', readingLang: 'en-GB', questionIds: ['peanuts'] })
    const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString()
    sql.exec(`INSERT INTO test_calls VALUES('old', 'phone', '${daysAgo(31)}');
      INSERT INTO users(id) VALUES('u');
      INSERT INTO calls(id, user_id, venue_id, state, is_demo, created_at) VALUES('judge', 'u', 'casa-lima-demo', 'complete', 1, '${daysAgo(2)}')`)
    await ask('/dev/calls', { method: 'POST', body })
    await new Promise((resolve) => setTimeout(resolve, 5))
    await ask('/dev/calls?robot=menu', { method: 'POST', body })

    expect((await ask('/dev/calls', {}, 'wrong')).status).toBe(404)
    const { calls } = (await (await ask('/dev/calls')).json()) as { calls: { who: string; state: string }[] }
    expect(calls.map(({ who }) => who)).toEqual(['robot menu', 'phone', 'demo'])
    expect(calls[0]?.state).toBe('no log') // the stand-in session has none
    expect(sql.prepare("SELECT count(*) AS n FROM test_calls WHERE id = 'old'").get()).toEqual({ n: 0 })
  })

  it('keeps the call log with the key alone, and nothing else', async () => {
    const { sql, DB } = database()
    sql.exec(`INSERT INTO test_calls VALUES('c1', 'phone', '${new Date().toISOString()}');
      INSERT INTO users(id) VALUES('u');
      INSERT INTO calls(id, user_id, venue_id, state, is_demo, created_at) VALUES('private', 'u', 'casa-lima-demo', 'complete', 0, '${new Date().toISOString()}')`)
    const ask = (path: string, init: RequestInit = {}, overrides: Partial<Env> = {}) =>
      handleVoice(new Request(`http://localhost${path}`, { ...init, headers: { Authorization: 'Bearer k' } }), { ...env, DB, DEV_TOOLS_KEY: 'k', ...overrides }, ctx)
    expect((await ask('/dev/calls')).status).toBe(200)
    expect((await ask('/dev/calls/private')).status).toBe(404) // another user's call
    expect((await ask('/dev/calls/c1')).status).toBe(200)
    expect(reached.at(-1)).toBe('c1 /state')
    const before = reached.length
    for (const [path, method] of [['/dev/calls', 'POST'], ['/dev/calls/c1/end', 'POST'], ['/dev/calls/c1/messages', 'POST'], ['/dev/calls/c1/events', 'GET']] as const) {
      expect((await ask(path, { method, body: method === 'POST' ? '{}' : undefined })).status).toBe(404)
    }
    expect(reached.length).toBe(before)
    expect((await ask('/dev/calls', {}, { DEV_TOOLS_KEY: '' })).status).toBe(404)
    const page = await ask('/dev/call-log')
    expect(page.status).toBe(200)
    const html = await page.text()
    expect(html).toContain('call log')
    expect(html).toContain('.tabs[hidden] { display: none }')
    expect((await ask('/dev/call-test')).status).toBe(404)
  })

  it('serves the test page only when developer tools are on, with scripts locked to our own', async () => {
    const page = (overrides: Partial<Env>) =>
      handleVoice(new Request('http://localhost/dev/call-test'), { ...env, ...overrides }, ctx)
    expect((await page({ DEV_TOOLS_KEY: 'k' })).status).toBe(404)
    const response = await page({ DEV_TOOLS_ENABLED: 'true', DEV_TOOLS_KEY: 'k' })
    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Security-Policy')).toContain("script-src 'nonce-")
    expect(await response.text()).not.toContain('+447700900123')
  })
})

describe('placing a call', () => {
  it('sends Twilio a time limit and all four status events', async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ sid: 'CA9' }))
    vi.stubGlobal('fetch', fetchMock)
    expect(await createCall(env, 'c1', '+447700900123')).toBe('CA9')
    const body = fetchMock.mock.calls[0]?.[1].body as URLSearchParams
    expect(body.get('Url')).toBe('https://callahead.test/twilio/voice/c1')
    expect(body.get('TimeLimit')).toBe('300')
    expect(body.getAll('StatusCallbackEvent')).toHaveLength(4)
  })

  it.each([
    ['+447700900123', '+441410000000', '+441410000000'],
    ['+351912345678', '+441410000000', '+16560000000'],
    [`app:AP${'0'.repeat(32)}`, '+441410000000', '+16560000000'],
    ['+447700900123', undefined, '+16560000000'],
  ])('rings %s with UK number %s from %s', async (to, uk, from) => {
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => Response.json({ sid: 'CA9' }))
    vi.stubGlobal('fetch', fetchMock)
    await createCall({ APP_HOST: 'callahead.test', MAX_CALL_SECONDS: '300', TWILIO_FROM_NUMBER: '+16560000000', TWILIO_UK_FROM_NUMBER: uk } as Env, 'c1', to)
    expect((fetchMock.mock.calls[0]?.[1].body as URLSearchParams).get('From')).toBe(from)
  })

  it('never puts the phone number in an error', async () => {
    vi.stubGlobal('fetch', async () =>
      Response.json({ code: 21211, message: 'Invalid number +447700900123' }, { status: 400 }),
    )
    await expect(createCall(env, 'c1', '+447700900123')).rejects.toThrow('Twilio error 400/21211')
  })
})

describe('conversation', () => {
  it('describes the connection with one voice per language', () => {
    const xml = relayTwiml('callahead.test', 'c1', 'pt-PT')
    expect(xml).toContain('url="wss://callahead.test/twilio/relay/c1"')
    // All four, because staff may ask for another language. We listen for the language of the call.
    expect(xml.match(/<Language /g)).toHaveLength(4)
    expect(xml).toContain('transcriptionLanguage="pt-PT"')
    // Otherwise we begin to talk after every sentence, while staff are still thinking.
    expect(xml).toContain('turnDetection="true" turnMinSilence="300" speechTimeout="1200"')
    const english = relayTwiml('callahead.test', 'c1', 'en-GB')
    // Hints must never push an unclear answer towards good news.
    expect(/ hints="([^"]+)"/.exec(english)?.[1]).not.toMatch(/free|safe|yes|separate/i)
  })

  it('ignores messages it does not understand', () => {
    expect(parseRelayMessage('not json')).toBeNull()
    expect(parseRelayMessage('{"type":"something-new"}')).toBeNull()
    expect(parseRelayMessage('{"type":"setup","callSid":"CA1","extra":1}')).toEqual({ type: 'setup', callSid: 'CA1' })
  })
})
