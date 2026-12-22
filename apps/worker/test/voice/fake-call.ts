// Runs a real CallSession with an in-memory disk and a pretend Twilio connection.
import type { CallEvent } from '@callahead/contract'
import type { Env } from '../../src/env'
import type { CallPlan } from '../../src/voice/agent'
import { CallSession } from '../../src/voice/call-session'

export type Sent = { type: string; token?: string; last?: boolean; interruptible?: boolean; digits?: string }

export const testPlan: CallPlan = {
  spokenLang: 'en-GB',
  readingLang: 'en-GB',
  questionIds: ['peanuts', 'step_free_route'],
  introduceAs: 'cannot_phone',
}

export function fakeCall(overrides: Partial<Env> = {}, plan: CallPlan = testPlan) {
  const disk = new Map<string, unknown>()
  const sent: Sent[] = []
  let alarmAt: number | undefined
  let ready: Promise<unknown> = Promise.resolve()
  /** Each phone attempt has its own connection. By default, messages come from the one that is going on now. */
  const sockets = new Map<number, WebSocket>()
  const socketOf = (attempt = (disk.get('call') as { attempt: number } | undefined)?.attempt ?? 0): WebSocket => {
    const known = sockets.get(attempt)
    if (known) return known
    // A second connection of the same attempt has half a number more.
    let attachment: unknown = { attempt: Math.floor(attempt) }
    const socket = {
      send: (text: string) => void sent.push(JSON.parse(text) as Sent),
      close: () => undefined,
      serializeAttachment: (value: unknown) => void (attachment = structuredClone(value)),
      deserializeAttachment: () => structuredClone(attachment),
    } as unknown as WebSocket
    sockets.set(attempt, socket)
    return socket
  }
  const database = {
    optedOut: false,
    works: true,
    prepare: () => database,
    bind: () => database,
    batch: async () => [],
    first: async () => {
      if (!database.works) throw new Error('D1 is down')
      return { do_not_call: database.optedOut ? 1 : 0 }
    },
  }
  const ctx = {
    storage: {
      get: async (key: string) => structuredClone(disk.get(key)),
      put: async (key: string, value: unknown) => void disk.set(key, structuredClone(value)),
      delete: async (key: string) => disk.delete(key),
      setAlarm: async (at: number) => void (alarmAt = at),
      deleteAlarm: async () => void (alarmAt = undefined),
      deleteAll: async () => disk.clear(),
      list: async ({ prefix }: { prefix: string }) =>
        new Map([...disk].filter(([key]) => key.startsWith(prefix)).sort(([a], [b]) => a.localeCompare(b))),
    },
    blockConcurrencyWhile: (work: () => Promise<unknown>) => (ready = work()),
    getWebSockets: () => [...sockets.values()],
    waitUntil: () => undefined,
  } as unknown as DurableObjectState
  const env = {
    APP_HOST: 'callahead.test',
    TWILIO_ACCOUNT_SID: 'AC1',
    TWILIO_AUTH_TOKEN: 'token',
    TWILIO_FROM_NUMBER: '+1',
    REAL_CALLS_ENABLED: 'true',
    DEMO_CALLS_ENABLED: 'true',
    DEV_CALL_NUMBER: '+447700900123',
    DB: database,
    ANTHROPIC_API_KEY: 'test',
    CALL_MODEL: 'claude-haiku-5-5',
    BOOKING_MODEL: 'claude-sonnet-5-5',
    OFFLINE_MODEL: 'claude-sonnet-5-5',
    MAX_CALL_SECONDS: '300',
    CAPTION_RETENTION_DAYS: '30',
    ...overrides,
  } as Env
  const open = () => new CallSession(ctx, env)
  let session = open()

  const ask = async (action: string, body?: unknown) => {
    await ready
    return session.fetch(
      new Request(`https://call/${action}`, body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    )
  }
  /** A message from Twilio. Resolves when the session has finished dealing with it. */
  const relay = (message: object, attempt?: number) =>
    session.webSocketMessage(socketOf(attempt), JSON.stringify(message))

  return {
    sent,
    env,
    database,
    ask,
    relay,
    disk,
    alarmAt: () => alarmAt,
    start: (more: object = {}) =>
      ask('start', { callId: 'c1', kind: 'real', to: '+447700900123', timeZone: 'Europe/Lisbon', plan, ...more }),
    status: (status: string, sequence: number, callSid?: string) => ask('status', { status, sequence, callSid }),
    staffSay: (voicePrompt: string, last = true, lang?: string) => relay({ type: 'prompt', voicePrompt, lang, last }),
    followUp: (text: string, clientMessageId = 'm1') => ask('messages', { text, clientMessageId }),
    hangUp: (code = 1000, attempt?: number) => session.webSocketClose(socketOf(attempt), code),
    /** The next message comes from another connection of the same attempt. */
    newConnection: () => void sockets.clear(),
    /** Twilio tells us when our own voice starts and stops. */
    voice: (value: 'on' | 'off') => relay({ type: 'info', name: 'agentSpeaking', value }),
    alarm: () => session.alarm(),
    /** Loses everything in memory, as when Cloudflare moves or restarts the session. */
    restart: async () => {
      session = open()
      await ready
    },
    state: async () =>
      (await (await ask('state')).json()) as {
        state: string
        twilioStatus: string
        outcome?: string
        summaryText?: string
        findings: { id: string; topic: string; status: string; value: string; text: string; caveats: string[]; eligibleForSharing: boolean }[]
        followUps: { label: string; status: string }[]
        timeline: { at: number; event: string; text?: string }[]
      },
    events: () => [...disk].filter(([key]) => key.startsWith('event:')).map(([, event]) => event as CallEvent),
    /** Everything the agent has said, as Twilio would speak it. */
    spoken: () => sent.map(({ token }) => token ?? '').join(''),
  }
}
