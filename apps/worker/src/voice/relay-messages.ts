// The messages ConversationRelay sends us, and the ones we send back.
import { z } from 'zod'

export const RelayMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('setup'), callSid: z.string() }),
  z.object({
    type: z.literal('prompt'), // something the person said, as text
    voicePrompt: z.string(),
    lang: z.string().optional(),
    last: z.boolean().default(true),
  }),
  z.object({ type: z.literal('interrupt'), utteranceUntilInterrupt: z.string().default('') }),
  z.object({ type: z.literal('dtmf'), digit: z.string() }),
  z.object({ type: z.literal('error'), description: z.string().default('') }),
])
export type RelayMessage = z.infer<typeof RelayMessageSchema>

export type RelayReply = { type: 'text'; token: string; last: boolean; lang?: string } | { type: 'end' }

/** Returns null for anything that is not valid. Twilio may add new message types. */
export function parseRelayMessage(raw: string | ArrayBuffer): RelayMessage | null {
  if (typeof raw !== 'string') return null
  try {
    const result = RelayMessageSchema.safeParse(JSON.parse(raw))
    return result.success ? result.data : null
  } catch {
    return null
  }
}

/** Milestone V1: repeat whatever was said. Saying "goodbye" ends the call. V2 replaces this with Claude. */
export function echoReply(message: RelayMessage): RelayReply[] {
  if (message.type !== 'prompt' || !message.last || !message.voicePrompt.trim()) return []
  if (/^\W*(goodbye|good bye|bye bye|adeus)\W*$/i.test(message.voicePrompt)) return [{ type: 'end' }]
  const portuguese = message.lang?.toLowerCase().startsWith('pt')
  return [
    {
      type: 'text',
      token: `${portuguese ? 'Você disse' : 'You said'}: ${message.voicePrompt}`,
      last: true,
      lang: portuguese ? 'pt-PT' : 'en-GB',
    },
  ]
}
