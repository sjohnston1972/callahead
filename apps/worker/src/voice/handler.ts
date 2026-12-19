// Track V starts here: Twilio webhooks and the ConversationRelay WebSocket.
import type { Env } from '../env'

export async function handleVoice(_request: Request, _env: Env, _ctx: ExecutionContext): Promise<Response> {
  return new Response('Not found', { status: 404 })
}
