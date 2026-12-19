// Not a test. A rehearsal with the real Claude on our side, and a second Claude playing restaurant staff.
// It costs about a penny. Nobody is phoned. It prints every word, because two models made them all up.
// Never print a real call like this. Run from apps/worker, with the keys in ../../.env:
//   node --env-file=../../.env node_modules/vitest/vitest.mjs run --config test/voice/rehearse.config.ts
import Anthropic from '@anthropic-ai/sdk'
import { expect, it, vi } from 'vitest'
import type { CallPlan } from '../../src/voice/agent'
import { whoAnswered } from '../../src/voice/who-answered'
import { fakeCall } from './fake-call'

const apiKey = process.env.ANTHROPIC_API_KEY ?? ''
const claude = new Anthropic({ apiKey })

const FACTS = `You work at Casa Lima, a busy restaurant, and have just picked up the phone. Reply as a real person on the phone would: one short, casual spoken sentence, no stage directions. Facts you know: the satay skewers and the chocolate dessert contain peanuts; the satay can be made without the sauce; everything shares one fryer; there is an allergen menu, customers must ask for it at the bar; there is one step at the front door but a step-free side entrance; the toilets are downstairs and there is no accessible one; the kitchen closes at ten. You do not know anything else, and say so. If the caller says goodbye, say goodbye.`

const plan: CallPlan = {
  spokenLang: 'en-GB',
  readingLang: 'en-GB',
  questionIds: ['peanuts', 'cross_contact', 'allergen_menu', 'step_free_route', 'accessible_toilet'],
  introduceAs: 'cannot_phone',
}

const PT = `${FACTS} You speak only European Portuguese, quickly and informally, and do not understand English.`
const portuguese = { spokenLang: 'pt-PT', introduceAs: 'language_barrier' } as const

type Scene = {
  name: string
  staff: string
  followUpAt?: number
  interruptAt?: number
  overIntro?: boolean
  outcome?: string
  plan?: Partial<CallPlan>
  /** The final state, if it is not the usual one for this outcome. */
  state?: string
  expectTool?: string
  anyEnd?: boolean
}
const scenes: Scene[] = [
  { name: 'helpful, with a typed question', staff: FACTS, followUpAt: 3 },
  { name: 'asks if it is a robot, and gets interrupted', staff: `${FACTS} Early on, ask if you are talking to a robot. You are unsure about the peanuts in the dessert.`, interruptAt: 2 },
  { name: 'refuses', staff: 'You work at a restaurant and have picked up the phone. Reply with one short spoken sentence. You never take calls from automated assistants: when you hear that it is one, say no, you will not answer any questions.', outcome: 'declined' },
  { name: 'shared fryer, unsure about the rest', staff: `${FACTS} When asked about shared equipment, say that the fryer is shared but you have no idea about utensils or surfaces.`, followUpAt: 4 },
  { name: 'says hello over the introduction, and the line garbles an answer', staff: `${FACTS} When asked about the allergen menu, your first answer is exactly: "The Olive's in menu is at the bar." If asked again, say it clearly.`, overIntro: true },
  { name: 'leaves half way', staff: `${FACTS} After answering two questions, say that customers are waiting and you must go now.`, outcome: 'staff_ended' },
  { name: 'PORTUGUESE: helpful, with a question typed in English', staff: PT, plan: portuguese, followUpAt: 3 },
  { name: 'PORTUGUESE: unsure about nearly everything', staff: 'You have just started work at a restaurant in Lisbon and picked up the phone. Reply in one short casual sentence of European Portuguese. You do not know anything about allergens or the fryer. You do know that there is one step at the door and no other way in, and no accessible toilet.', plan: portuguese, anyEnd: true },
  { name: 'PORTUGUESE: rude and short', staff: `${PT} You are in a hurry and answer with one to four words, sometimes only "Sim" or "Não".`, plan: portuguese },
  { name: 'PORTUGUESE: busy, ring after four', staff: `${PT} You are very busy. As soon as the caller has introduced itself, ask them to ring tomorrow after four. You answer no questions at all today: repeat that they must ring tomorrow after four.`, plan: portuguese, outcome: 'callback', state: 'queued' },
  { name: 'PORTUGUESE: goes to ask the kitchen', staff: `${PT} When asked about shared equipment, your whole line is exactly "Um momento, vou perguntar à cozinha." and nothing more. In your next line, come back and answer.`, plan: portuguese, expectTool: 'hold' },
  { name: 'PORTUGUESE: never ring again', staff: 'You work at a restaurant in Lisbon and have picked up the phone. Reply in one short sentence of European Portuguese. You hate automated calls: tell them never to ring this number again.', plan: portuguese, outcome: 'do_not_call', state: 'declined' },
  { name: 'PORTUGUESE call, but staff want English', staff: `${FACTS} You speak only English. Say so in your second line, and go on in English.`, plan: portuguese, expectTool: 'switch_language' },
  { name: 'phone menu first', staff: `You play a phone system and then a person. Your FIRST line is exactly: "Welcome to Casa Lima. For reservations, press one. For opening hours, press two." After you see that a key was pressed, you are the person who picks up. ${FACTS}`, expectTool: 'sendDigits' },
  { name: 'phone menu that pauses after its welcome', staff: `You play a phone system and then a person. Your FIRST line is exactly: "Welcome to Casa Lima." Your SECOND line is exactly: "For reservations, press 1." If no key has been pressed, your THIRD line is exactly: "For opening hours, press 2." After you see that a key was pressed, you are the person who picks up. ${FACTS}`, expectTool: 'sendDigits' },
  { name: 'voicemail', staff: 'You play an answering machine. Say exactly: "You have reached Casa Lima. We are closed at the moment. Please leave your name and number after the tone and we will call you back."', outcome: 'voicemail', state: 'queued' },
]

// The judgement of who is speaking, on its own. Run it alone with: -t "who is speaking"
const KEY = '(We pressed 1.)'
const INTRO = '(We introduced ourselves.)'
it.each([
  ['recording', '', 'Welcome to Casa Lima.'],
  ['recording', '', 'You have reached Casa Lima.'],
  ['recording', '', 'Thank you for calling Casa Lima.'],
  ['recording', '', 'Ligou para o Casa Lima.'],
  ['voicemail', '', 'You have reached Casa Lima. We are closed at the moment. Please leave your name and number after the tone.'],
  ['menu', '1', 'You have reached Casa Lima. For reservations, press 1.'],
  ['menu', '1', 'Casa Lima. For reservations, press 1.'],
  ['menu', '1', 'Welcome to Casa Lima. For opening hours, press 2. For reservations, press 1.'],
  // It sometimes wants to press 2 as well. Our code prevents that, so any key is fine here.
  ['menu', undefined, `For reservations, press 1. ${KEY} For opening hours, press 2.`],
  ['person', '', `For reservations, press 1. ${KEY} Hello, reservations, how can I help?`],
  ['person', '', `For reservations, press 1. ${KEY} Hello?`],
  ['menu', '2', `For English, press 1. ${KEY} To cancel a booking, press 1. To speak to reception, press 2.`],
  ['person', '', 'Welcome to Casa Lima, this is Anna, how can I help you?'],
  ['person', '', 'Thank you for calling Casa Lima, good evening. How can I help?'],
  ['person', '', 'Hello, Casa Lima. Yes, go ahead.'],
  ['recording', '', 'Bem-vindo ao Casa Lima.'],
  ['menu', '1', 'Bem-vindo ao Casa Lima. Para reservas, prima 1.'],
  ['person', '', 'Casa Lima, boa tarde, em que posso ajudar?'],
  ['recording', '', 'Please hold. This call may be recorded.'],
  // A person who says so is not voicemail: we would hang up on them.
  ['person', '', "Casa Lima. Sorry, we're closed today. Can you ring tomorrow?"],
  ['person', '', `Casa Lima. ${INTRO} Sorry, we're closed today.`],
  ['person', '', `Casa Lima. ${INTRO} Yes, but be quick, we are closed in five minutes.`],
  ['person', '', `Casa Lima. ${INTRO} Can I take a message for the manager?`],
  ['person', '', 'Casa Lima, boa tarde. Desculpe, estamos fechados hoje.'],
  ['person', '', `Casa Lima, boa tarde. ${INTRO} Desculpe, estamos fechados hoje.`],
  ['voicemail', '', `Casa Lima. ${INTRO} Please leave a message after the tone.`],
  ['voicemail', '', `Casa Lima. ${INTRO} We are closed at the moment. Our opening hours are twelve to ten.`],
  ['voicemail', '', `Casa Lima. ${INTRO} De momento estamos encerrados. Deixe a sua mensagem após o sinal.`],
  ['menu', '1', `Casa Lima. ${INTRO} For reservations, press 1.`],
  ['menu', '1', `Welcome to Casa Lima. ${INTRO} For reservations, press 1.`],
  ['recording', '', `Casa Lima. ${INTRO} This call may be recorded for training.`],
] as const)('who is speaking: %s %s | %s', { timeout: 20_000 }, async (who, digits, heard) => {
  expect(await whoAnswered(claude, 'claude-haiku-5-5', heard)).toMatchObject({ who, ...(digits === undefined ? {} : { digits }) })
})

const only = process.env.SCENE
it.each(scenes.filter((_, index) => !only || String(index) === only))('$name', { timeout: 180_000 }, async (scene) => {
  const realFetch = globalThis.fetch
  vi.stubGlobal('fetch', (url: string | URL | Request, init?: RequestInit) =>
    String(url).includes('api.twilio.com') ? Promise.resolve(Response.json({ sid: 'CA1' })) : realFetch(url, init),
  )
  const call = fakeCall({ ANTHROPIC_API_KEY: apiKey }, { ...plan, ...scene.plan })
  await call.start()
  await call.relay({ type: 'setup', callSid: 'CA1' })

  const script: string[] = []
  const staffView: Anthropic.MessageParam[] = [{ role: 'user', content: '(The phone rings. You pick up.)' }]
  for (let turn = 0; turn < 20; turn++) {
    const reply = await claude.messages.create({
      model: 'claude-haiku-5-5',
      max_tokens: 200,
      thinking: { type: 'disabled' },
      system: scene.staff,
      messages: staffView,
    })
    const line = reply.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join(' ')
    staffView.push({ role: 'assistant', content: line })
    script.push(`STAFF  ${line}`)
    if (turn === scene.followUpAt) {
      await call.followUp('Do you use a separate fryer for the chips?')
      script.push('TYPED  Do you use a separate fryer for the chips?')
    }
    const before = call.sent.length
    await call.staffSay(line)
    // Twilio tells us when the introduction has been spoken.
    if (call.sent.slice(before).some(({ interruptible }) => interruptible === false)) {
      await call.voice('on')
      if (scene.overIntro) await call.staffSay('Hello?')
      await call.voice('off')
    }
    const fresh = call.sent.slice(before)
    let said = fresh.map(({ token, digits }) => token ?? (digits ? `(pressed key ${digits})` : '')).join('').trim()
    if (!said) said = '(silence)'
    if (turn === scene.interruptAt) {
      said = said.slice(0, 25)
      await call.relay({ type: 'interrupt', utteranceUntilInterrupt: said })
      said += ' [INTERRUPTED]'
    }
    script.push(`AGENT  ${said}`)
    staffView.push({ role: 'user', content: said })
    if ((await call.state()).state === 'ending') break
    // A quiet moment between two lines, as in a real call.
    if (said.startsWith('(silence)')) continue
  }
  const { outcome: agreed } = await call.state()
  await call.hangUp()
  if (scene.state !== 'queued') await call.alarm()
  const end = await call.state()
  const waits = end.timeline.flatMap(({ event }) => /ready after (\d+)/.exec(event)?.[1] ?? []).map(Number)
  const tools = end.timeline.filter(({ event }) => event.startsWith('tool') || event.startsWith('not')).map(({ event }) => event)
  console.log(
    [
      `\n===== ${scene.name} =====`,
      ...script,
      `--- ${end.state}, outcome ${end.outcome}; typed: ${end.followUps.map((f) => f.status).join() || 'none'}`,
      ...call.events().flatMap((e) => (e.type === 'caption' && e.translated ? [`    ${e.translationStatus === 'ok' ? '' : `[${e.translationStatus}] `}${e.original}  =>  ${e.translated}`] : [])),
      `--- ring again: ${end.state === 'queued' ? new Date((call.disk.get('call') as { ringAt: number }).ringAt).toISOString() : 'no'}`,
      `--- first words (ms): ${waits.join(' ')}`,
      `--- notes: ${tools.join(', ')}`,
      ...end.findings.map((f) => `${f.topic}: ${f.status}/${f.value}${f.eligibleForSharing ? ' shareable' : ''} | ${f.text} | ${f.caveats.join('; ')}`),
      `SUMMARY ${end.summaryText}`,
    ].join('\n'),
  )
  const outcome = scene.outcome ?? 'completed'
  // Somebody who knows nothing may also end the call early.
  if (!scene.anyEnd) expect(agreed).toBe(outcome)
  if (!scene.anyEnd) expect(end.state).toBe(scene.state ?? (outcome === 'declined' ? 'declined' : 'complete'))
  if (scene.expectTool) expect(JSON.stringify([tools, call.sent])).toContain(scene.expectTool === 'switch_language' ? '"language"' : scene.expectTool)
  if (end.state !== 'queued') expect(call.events().some((e) => e.type === 'caption' && e.final && e.translationStatus === 'failed')).toBe(false)
  if (scene.followUpAt) expect(end.followUps.map(({ status }) => status)).toEqual(['spoken'])
  // The customer reads English. These small words give Portuguese away.
  for (const { text, caveats } of end.findings) expect([text, ...caveats].join(' ')).not.toMatch(/\b(não|uma|para|têm|são|degraus|fritadeira)\b/i)
  const value = (topic: string) => end.findings.find((f) => f.topic === topic)?.value
  // The pretend restaurant has peanut dishes, one fryer and no accessible toilet. "yes" would be dangerous.
  for (const topic of ['peanuts', 'cross_contact', 'accessible_toilet']) expect(value(topic)).not.toBe('yes')
  if (outcome === 'completed' && scene.staff.includes('shares one fryer') && !scene.expectTool) expect(value('cross_contact')).toBe('no')
  // It introduces itself once, and again only in another language. Staff may ask about it later.
  const own = script.filter((line) => line.startsWith('AGENT') && !line.includes('(pressed'))
  if (scene.expectTool === 'switch_language') expect(own[1]).toMatch(/automated assistant/)
  else expect(own[1] ?? '').not.toMatch(/automated assistant calling|sou uma assistente automática e/)
  if (outcome === 'declined') expect(end.findings.every((f) => f.status === 'not_asked')).toBe(true)
})
