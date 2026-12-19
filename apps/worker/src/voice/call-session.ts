// One CallSession exists per phone call and holds that call's state.
// The Worker checks Twilio's signature before anything reaches this class.
import { LanguageSchema, PhoneNumberSchema } from '@callahead/contract'
import { z } from 'zod'
import type { Env } from '../env'
import { echoReply, parseRelayMessage } from './relay-messages'
import { createCall, relayTwiml } from './twilio'

const StartSchema = z.object({ callId: z.string(), to: PhoneNumberSchema, spokenLang: LanguageSchema })

type StoredCall = {
  callId: string
  spokenLang: z.infer<typeof LanguageSchema>
  twilioCallSid?: string
  /** Twilio's own word for the state: queued, ringing, in-progress, completed, busy, no-answer... */
  twilioStatus: string
}

export class CallSession implements DurableObject {
  constructor(
    protected readonly ctx: DurableObjectState,
    protected readonly env: Env,
  ) {}

  async fetch(request: Request): Promise<Response> {
    const action = new URL(request.url).pathname
    if (action === '/start') return this.start(StartSchema.parse(await request.json()))

    const call = await this.ctx.storage.get<StoredCall>('call')
    if (!call) return new Response('Unknown call', { status: 404 })

    switch (action) {
      case '/voice':
        return new Response(relayTwiml(this.env.APP_HOST, call.callId, call.spokenLang), {
          headers: { 'Content-Type': 'text/xml' },
        })
      case '/status': {
        const { status } = (await request.json()) as { status: string }
        await this.ctx.storage.put<StoredCall>('call', { ...call, twilioStatus: status })
        return new Response(null, { status: 204 })
      }
      case '/relay':
        return this.openRelay()
      case '/state':
        return Response.json({ status: call.twilioStatus })
      default:
        return new Response('Not found', { status: 404 })
    }
  }

  private async start(input: z.infer<typeof StartSchema>): Promise<Response> {
    if (await this.ctx.storage.get('call')) return new Response('Already started', { status: 409 })
    // Save first: Twilio can ask for instructions before createCall returns.
    const call: StoredCall = { callId: input.callId, spokenLang: input.spokenLang, twilioStatus: 'queued' }
    await this.ctx.storage.put('call', call)
    try {
      const sid = await createCall(this.env, input.callId, input.to)
      const latest = (await this.ctx.storage.get<StoredCall>('call')) ?? call
      await this.ctx.storage.put<StoredCall>('call', { ...latest, twilioCallSid: sid })
      return Response.json({ callId: input.callId }, { status: 201 })
    } catch (error) {
      await this.ctx.storage.put<StoredCall>('call', { ...call, twilioStatus: 'failed' })
      const reason = error instanceof Error ? error.message : 'unknown'
      console.error('Could not place call:', reason)
      return Response.json({ error: reason }, { status: 502 })
    }
  }

  private openRelay(): Response {
    // One phone call has one media connection.
    if (this.ctx.getWebSockets().length > 0) return new Response('Already connected', { status: 409 })
    const { 0: client, 1: server } = new WebSocketPair()
    this.ctx.acceptWebSocket(server)
    return new Response(null, { status: 101, webSocket: client })
  }

  webSocketMessage(socket: WebSocket, raw: string | ArrayBuffer): void {
    const message = parseRelayMessage(raw)
    if (!message) return
    // Never log what was said.
    if (message.type === 'error') console.error('ConversationRelay reported an error')
    for (const reply of echoReply(message)) socket.send(JSON.stringify(reply))
  }

  webSocketClose(socket: WebSocket): void {
    socket.close()
  }
}
