// One CallSession exists per phone call and holds that call's state.
// The Worker checks Twilio's signature before anything reaches this class.
import { LanguageSchema, PhoneNumberSchema } from '@callahead/contract'
import { z } from 'zod'
import type { Env } from '../env'
import { describe, echoReply, parseRelayMessage, spokenText } from './relay-messages'
import { createCall, relayTwiml } from './twilio'

const StartSchema = z.object({ callId: z.string(), to: PhoneNumberSchema, spokenLang: LanguageSchema })

type StoredCall = {
  callId: string
  spokenLang: z.infer<typeof LanguageSchema>
  twilioCallSid?: string
  /** Twilio's own word for the state: queued, ringing, in-progress, completed, busy, no-answer... */
  twilioStatus: string
  /** Twilio numbers its status updates, because they can arrive out of order. */
  statusSequence: number
}

type LogLine = { at: number; event: string; text?: string }

const StatusSchema = z.object({ status: z.string(), sequence: z.number().int().nonnegative() })

export class CallSession implements DurableObject {
  private lineNumber = 0

  constructor(
    protected readonly ctx: DurableObjectState,
    protected readonly env: Env,
  ) {}

  async fetch(request: Request): Promise<Response> {
    const action = new URL(request.url).pathname
    if (action === '/start') return this.start(StartSchema.parse(await request.json()))
    if (action === '/status') return this.updateStatus(StatusSchema.parse(await request.json()))

    const call = await this.ctx.storage.get<StoredCall>('call')
    if (!call) return new Response('Unknown call', { status: 404 })

    switch (action) {
      case '/voice':
        return new Response(relayTwiml(this.env.APP_HOST, call.callId, call.spokenLang), {
          headers: { 'Content-Type': 'text/xml' },
        })
      case '/relay':
        return this.openRelay()
      case '/state':
        return Response.json({ status: call.twilioStatus, timeline: await this.timeline() })
      default:
        return new Response('Not found', { status: 404 })
    }
  }

  /**
   * Changes part of the saved call. The read and write have nothing else between
   * them, so two updates at the same moment cannot undo each other.
   */
  private async update(change: (call: StoredCall) => Partial<StoredCall>): Promise<boolean> {
    const call = await this.ctx.storage.get<StoredCall>('call')
    if (!call) return false
    await this.ctx.storage.put<StoredCall>('call', { ...call, ...change(call) })
    return true
  }

  private async updateStatus({ status, sequence }: z.infer<typeof StatusSchema>): Promise<Response> {
    const known = await this.update((call) =>
      sequence > call.statusSequence ? { twilioStatus: status, statusSequence: sequence } : {},
    )
    return known ? new Response(null, { status: 204 }) : new Response('Unknown call', { status: 404 })
  }

  private async start(input: z.infer<typeof StartSchema>): Promise<Response> {
    if (await this.ctx.storage.get('call')) return new Response('Already started', { status: 409 })
    // Save first: Twilio can ask for instructions before createCall returns.
    await this.ctx.storage.put<StoredCall>('call', {
      callId: input.callId,
      spokenLang: input.spokenLang,
      twilioStatus: 'queued',
      statusSequence: -1,
    })
    const days = Number(this.env.CAPTION_RETENTION_DAYS)
    await this.ctx.storage.setAlarm(Date.now() + days * 24 * 60 * 60 * 1000)
    try {
      const sid = await createCall(this.env, input.callId, input.to)
      await this.update(() => ({ twilioCallSid: sid }))
      return Response.json({ callId: input.callId }, { status: 201 })
    } catch (error) {
      // If Twilio has already sent an update, the call did start and only the reply was lost.
      await this.update((call) => (call.statusSequence < 0 ? { twilioStatus: 'failed' } : {}))
      const reason = error instanceof Error ? error.message : 'unknown'
      console.error('Could not place call:', reason)
      return Response.json({ error: reason }, { status: 502 })
    }
  }

  /** Runs when the retention time is up: deletes everything about this call. */
  async alarm(): Promise<void> {
    await this.ctx.storage.deleteAll()
  }

  private openRelay(): Response {
    // One phone call has one media connection.
    if (this.ctx.getWebSockets().length > 0) return new Response('Already connected', { status: 409 })
    const { 0: client, 1: server } = new WebSocketPair()
    this.ctx.acceptWebSocket(server)
    this.note('connected')
    return new Response(null, { status: 101, webSocket: client })
  }

  /**
   * Adds a line to this call's own log. `text` is what was said. It is kept here
   * and nowhere else, so that alarm() can delete it.
   */
  private note(event: string, text?: string): void {
    // Time first, then a counter, so lines from the same millisecond stay in order.
    const key = `log:${Date.now()}:${String(this.lineNumber++).padStart(6, '0')}`
    void this.ctx.storage.put(key, { at: Date.now(), event, text })
  }

  private async timeline(): Promise<LogLine[]> {
    const lines = await this.ctx.storage.list<LogLine>({ prefix: 'log:' })
    return [...lines.values()]
  }

  webSocketMessage(socket: WebSocket, raw: string | ArrayBuffer): void {
    const message = parseRelayMessage(raw)
    if (!message) return this.note('message not understood')
    this.note(describe(message), spokenText(message))
    for (const reply of echoReply(message)) {
      socket.send(JSON.stringify(reply))
      if (reply.type === 'text') this.note(`sent ${reply.token.length} characters, lang=${reply.lang}`, reply.token)
      else this.note('sent end')
    }
  }

  webSocketClose(socket: WebSocket, code: number): void {
    this.note(`connection closed, code ${code}`)
    socket.close()
  }
}
