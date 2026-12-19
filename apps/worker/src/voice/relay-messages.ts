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
  // Speaker events, for example agentSpeaking on/off. Used to measure the delay before a reply.
  z.object({ type: z.literal('info'), name: z.string(), value: z.string().optional() }),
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

/** What was said, for the call's own log. Never send this to console. */
export function spokenText(message: RelayMessage): string | undefined {
  if (message.type === 'prompt') return message.voicePrompt
  if (message.type === 'interrupt') return message.utteranceUntilInterrupt
  return undefined
}

/** What happened and how long the text was, without the words themselves. */
export function describe(message: RelayMessage): string {
  switch (message.type) {
    case 'prompt':
      return `heard ${message.voicePrompt.length} characters, lang=${message.lang ?? '?'}, ${message.last ? 'final' : 'partial'}`
    case 'interrupt':
      return `interrupted after ${message.utteranceUntilInterrupt.length} characters`
    case 'info':
      // Only known on/off values are copied, because other info messages can contain speech.
      return /^(agentSpeaking|clientSpeaking)$/.test(message.name)
        ? `${message.name} ${message.value === 'on' ? 'on' : 'off'}`
        : 'info'
    default:
      return message.type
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
