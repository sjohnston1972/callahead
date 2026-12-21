// Everything that speaks Twilio's own formats: signatures, TwiML and the REST API.
import type { Language } from '@callahead/contract'
import type { Env } from '../env'

const encoder = new TextEncoder()

/**
 * Checks that a request really came from Twilio. Twilio signs the full address
 * plus the form fields (sorted by name) with our auth token.
 */
export async function isFromTwilio(
  authToken: string,
  signature: string | null,
  url: string,
  fields: Record<string, string> = {},
): Promise<boolean> {
  if (!authToken || !signature) return false
  let signatureBytes: Uint8Array<ArrayBuffer>
  try {
    signatureBytes = Uint8Array.from(atob(signature), (c) => c.charCodeAt(0))
  } catch {
    return false
  }
  const signed = Object.keys(fields)
    .sort()
    .reduce((text, name) => text + name + fields[name], url)
  const key = await crypto.subtle.importKey('raw', encoder.encode(authToken), { name: 'HMAC', hash: 'SHA-1' }, false, [
    'verify',
  ])
  // verify() compares in constant time, so timing gives nothing away.
  return crypto.subtle.verify('HMAC', key, signatureBytes, encoder.encode(signed))
}

const escapeXml = (text: string) =>
  text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

/** The voice used for each language. ElevenLabs has no default voice for pt-PT, so Google speaks it. */
const VOICES: Record<Language, { provider: string; voice: string }> = {
  'pt-PT': { provider: 'Google', voice: 'pt-PT-Wavenet-E' },
  'es-ES': { provider: 'Google', voice: 'es-ES-Chirp3-HD-Aoede' },
  'fr-FR': { provider: 'Google', voice: 'fr-FR-Chirp3-HD-Aoede' },
  'en-GB': { provider: 'Google', voice: 'en-GB-Chirp3-HD-Aoede' },
}

/**
 * Words that staff are likely to use, to help the speech recognition. Only neutral words: a hint such as
 * "gluten free" or "step-free" could turn an unclear answer into good news.
 */
export const HINTS: Record<Language, string> = {
  'en-GB': 'allergen menu,allergens menu,allergens,peanuts,tree nuts,sesame,gluten,coeliac,cross-contamination,fryer,utensils,wheelchair,ramp,steps',
  'pt-PT': 'ementa de alergénios,lista de alergénios,alergénios,amendoins,frutos de casca rija,sésamo,glúten,celíaco,contaminação cruzada,fritadeira,utensílios,cadeira de rodas,rampa,degraus,casa de banho',
  'es-ES': 'carta de alérgenos,alérgenos,cacahuetes,frutos secos,sésamo,gluten,celíaco,contaminación cruzada,freidora,utensilios,silla de ruedas,rampa,escalones,aseo',
  'fr-FR': 'menu des allergènes,allergènes,cacahuètes,arachides,fruits à coque,sésame,gluten,cœliaque,contamination croisée,friteuse,ustensiles,fauteuil roulant,rampe,marches,toilettes',
}

/** Twilio also judges by the words and the tone if somebody has finished. After that, this much silence is enough. */
const TURN_SILENCE_MS = 300
/** If Twilio is not sure, it gives us the words after this much silence anyway. Shorter than AFTER_INTRO_MS, or we would speak first. */
export const UNSURE_SILENCE_MS = 1_200

/**
 * Tells Twilio to connect the answered call to our ConversationRelay WebSocket.
 * Deepgram listens for one language. Its "multi" setting wrote Portuguese down as English nonsense (19 Dec 2026).
 */
export function relayTwiml(host: string, callId: string, spokenLang: Language): string {
  const id = encodeURIComponent(callId)
  // All of them, so that the call can change to any other language.
  const languages = Object.entries(VOICES)
    .map(([code, { provider, voice }]) => {
      return `<Language code="${code}" ttsProvider="${provider}" voice="${voice}" transcriptionProvider="Deepgram" />`
    })
    .join('')
  return (
    `<?xml version="1.0" encoding="UTF-8"?><Response>` +
    `<Connect action="${escapeXml(`https://${host}/twilio/connect-ended/${id}`)}">` +
    `<ConversationRelay url="${escapeXml(`wss://${host}/twilio/relay/${id}`)}"` +
    ` transcriptionLanguage="${spokenLang}" transcriptionProvider="Deepgram" ttsLanguage="${spokenLang}"` +
    ` interruptible="speech" ignoreBackchannel="true" reportInputDuringAgentSpeech="speech"` +
    // Without this, every sentence counts as finished at once, and we begin to talk while staff are still thinking.
    ` turnDetection="true" turnMinSilence="${TURN_SILENCE_MS}" speechTimeout="${UNSURE_SILENCE_MS}" partialPrompts="true" dtmfDetection="true" events="speaker-events" hints="${HINTS[spokenLang]}">${languages}</ConversationRelay>` +
    `</Connect></Response>`
  )
}

/** Says something and hangs up, without a conversation. */
export function sayTwiml(text: string): string {
  const { provider, voice } = VOICES['en-GB']
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Say voice="${provider}.${voice}" language="en-GB">${escapeXml(text)}</Say><Hangup/></Response>`
}

/** Twilio answered, and said no. With any other error, the request may still have worked. */
export class TwilioRefusal extends Error {}

async function twilioPost(env: Env, path: string, fields: [string, string][], timeout?: number): Promise<unknown> {
  const response = await fetch(
    `https://api.twilio.com/2010-04-01/Accounts/${env.TWILIO_ACCOUNT_SID}${path}`,
    {
      method: 'POST',
      headers: { Authorization: `Basic ${btoa(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`)}` },
      body: new URLSearchParams(fields),
      ...(timeout ? { signal: AbortSignal.timeout(timeout) } : {}),
    },
  )
  const body = (await response.json().catch(() => ({}))) as { code?: number }
  // Report only Twilio's error number. Its message can contain the phone number.
  const problem = `Twilio error ${response.status}/${body.code ?? 'unknown'}`
  if (response.status >= 400 && response.status < 500) throw new TwilioRefusal(problem)
  if (!response.ok) throw new Error(problem)
  return body
}

/** People answer a number from their own country sooner. */
const fromNumber = (env: Env, to: string) => (to.startsWith('+44') && env.TWILIO_UK_FROM_NUMBER) || env.TWILIO_FROM_NUMBER

/** Places the call and returns Twilio's ID for it. */
export async function createCall(env: Env, callId: string, to: string, extraSeconds = 0): Promise<string> {
  const base = `https://${env.APP_HOST}/twilio`
  const id = encodeURIComponent(callId)
  const result = (await twilioPost(env, '/Calls.json', [
    ['To', to],
    ['From', fromNumber(env, to)],
    ['Url', `${base}/voice/${id}`],
    ['StatusCallback', `${base}/status/${id}`],
    ['StatusCallbackEvent', 'initiated'],
    ['StatusCallbackEvent', 'ringing'],
    ['StatusCallbackEvent', 'answered'],
    ['StatusCallbackEvent', 'completed'],
    // Asynchronous, because otherwise nobody would hear us until Twilio has made up its mind.
    ['MachineDetection', 'Enable'],
    ['AsyncAmd', 'true'],
    ['AsyncAmdStatusCallback', `${base}/amd/${id}`],
    // Twilio itself cuts the call off at this length, even if our code has failed.
    ['TimeLimit', String(Number(env.MAX_CALL_SECONDS) + extraSeconds)],
  ])) as { sid: string }
  return result.sid
}

/** Ends a call, whether it is ringing or connected. */
export async function hangUp(env: Env, callSid: string): Promise<void> {
  await twilioPost(env, `/Calls/${encodeURIComponent(callSid)}.json`, [['Status', 'completed']], 10_000)
}

/** Asks Twilio to cut off a call that somebody made to us. Calls that we make have a limit from the start. */
export async function limitCall(env: Env, callSid: string, seconds: number): Promise<void> {
  await twilioPost(env, `/Calls/${encodeURIComponent(callSid)}.json`, [['TimeLimit', String(seconds)]], 10_000)
}
