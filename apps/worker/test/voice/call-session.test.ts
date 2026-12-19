import { afterEach, expect, it, vi } from 'vitest'
import type { Env } from '../../src/env'
import { CallSession } from '../../src/voice/call-session'

function newSession() {
  const saved = new Map<string, unknown>()
  let alarmAt: number | undefined
  const ctx = {
    storage: {
      get: async (key: string) => structuredClone(saved.get(key)),
      setAlarm: async (at: number) => void (alarmAt = at),
      deleteAll: async () => saved.clear(),
      put: async (key: string, value: unknown) => void saved.set(key, structuredClone(value)),
      list: async ({ prefix }: { prefix: string }) => new Map([...saved].filter(([key]) => key.startsWith(prefix))),
    },
    getWebSockets: () => [],
  } as unknown as DurableObjectState
  const env = { APP_HOST: 'callahead.test', MAX_CALL_SECONDS: '300', CAPTION_RETENTION_DAYS: '30', TWILIO_FROM_NUMBER: '+1' } as Env
  const session = new CallSession(ctx, env)
  const send = (action: string, body?: unknown) =>
    session.fetch(new Request(`https://s/${action}`, body ? { method: 'POST', body: JSON.stringify(body) } : {}))
  return {
    session,
    alarmAt: () => alarmAt,
    everythingSaved: () => JSON.stringify([...saved]),
    start: () => send('start', { callId: 'c1', to: '+447700900123', spokenLang: 'en-GB' }),
    status: (status: string, sequence: number) => send('status', { status, sequence }),
    state: async () => ((await (await send('state')).json()) as { status: string }).status,
    saved: () => saved.get('call') as { twilioCallSid?: string; twilioStatus: string },
  }
}
afterEach(() => vi.unstubAllGlobals())
vi.spyOn(console, 'error').mockImplementation(() => undefined)

it('ignores status updates that arrive late', async () => {
  vi.stubGlobal('fetch', async () => Response.json({ sid: 'CA1' }))
  const call = newSession()
  await call.start()
  await call.status('ringing', 1)
  await call.status('completed', 3)
  await call.status('in-progress', 2)
  expect(await call.state()).toBe('completed')
})

it('keeps both the Twilio ID and a status that arrives while the call is being placed', async () => {
  const call = newSession()
  vi.stubGlobal('fetch', async () => {
    await call.status('ringing', 1)
    return Response.json({ sid: 'CA1' })
  })
  await call.start()
  expect(call.saved()).toMatchObject({ twilioCallSid: 'CA1', twilioStatus: 'ringing' })
})

it('does not report failure if the call started but the reply was lost', async () => {
  const call = newSession()
  vi.stubGlobal('fetch', async () => {
    await call.status('ringing', 1)
    throw new Error('connection lost')
  })
  expect((await call.start()).status).toBe(502)
  expect(await call.state()).toBe('ringing')
})

it('reports failure when Twilio refuses the call', async () => {
  vi.stubGlobal('fetch', async () => Response.json({ code: 21215 }, { status: 400 }))
  const call = newSession()
  expect((await call.start()).status).toBe(502)
  expect(await call.state()).toBe('failed')
})

it('places a call only once', async () => {
  const fetchMock = vi.fn(async () => Response.json({ sid: 'CA1' }))
  vi.stubGlobal('fetch', fetchMock)
  const call = newSession()
  await call.start()
  expect((await call.start()).status).toBe(409)
  expect(fetchMock).toHaveBeenCalledTimes(1)
})

it('logs what was said in the call log only, and deletes it after 30 days', async () => {
  const toConsole = ['log', 'info', 'warn', 'error'] as const
  const spies = toConsole.map((name) => vi.spyOn(console, name).mockImplementation(() => undefined))
  vi.stubGlobal('fetch', async () => Response.json({ sid: 'CA1' }))
  const call = newSession()
  await call.start()
  const days = ((call.alarmAt() ?? 0) - Date.now()) / 86_400_000
  expect(days).toBeGreaterThan(29.9)
  expect(days).toBeLessThan(30.1)

  const socket = { send: vi.fn() } as unknown as WebSocket
  const messages = [
    { type: 'prompt', voicePrompt: 'secret words', lang: 'pt', last: true },
    { type: 'interrupt', utteranceUntilInterrupt: 'secret' },
    { type: 'info', name: 'clientSpeaking', value: 'off' },
    { type: 'error', description: 'secret' },
  ]
  for (const message of messages) call.session.webSocketMessage(socket, JSON.stringify(message))
  await Promise.resolve()
  expect(call.everythingSaved()).toContain('secret words')
  expect(call.everythingSaved()).toContain('clientSpeaking off')
  expect(JSON.stringify(spies.flatMap((spy) => spy.mock.calls))).not.toContain('secret')

  await call.session.alarm()
  expect(call.everythingSaved()).toBe('[]')
})
