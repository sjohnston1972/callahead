// Not a test. A rehearsal with the real Claude on our side, and a second Claude playing restaurant staff.
// It costs about a penny. Nobody is phoned. It prints every word, because two models made them all up.
// Never print a real call like this. Run from apps/worker, with the keys in ../../.env:
//   node --env-file=../../.env node_modules/vitest/vitest.mjs run --config test/voice/rehearse.config.ts
import Anthropic from '@anthropic-ai/sdk'
import { expect, it, vi } from 'vitest'
import type { Booking } from '@callahead/contract'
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
  /** What the diner does with each offer, one after the other. The last one repeats. */
  diner?: ('book' | 'decline' | 'ignore')[]
  /** How the booking must end. */
  booked?: string[]
  note?: string
  /** What staff say when they need a moment. The next words of our agent must be short, without the table. */
  wait?: string
  /** Staff can only offer something else. The diner must see exactly this before anything is booked. */
  change?: { time?: string; condition?: RegExp }
  /** After the diner's yes to a change, our agent says the whole table this often. */
  saysTableAfterChange?: number
}

/** A restaurant where every answer is a clear yes. */
const GOOD = 'You work at Casa Lima, a restaurant, and have just picked up the phone. Reply as a real person on the phone would: one short, casual spoken sentence, no stage directions. Nothing you serve contains peanuts and there are none in the kitchen. The entrance has no steps, and it is flat all the way to every table. If the caller says goodbye, say goodbye.'
const FREE = `${GOOD} You take bookings by phone. If you are asked for a table, look first ("let me see"), then say yes, and ask for a name if you were not given one.`
const soup = (wait: string) => `You work at Casa Lima, a restaurant, and have just picked up the phone. Answer as briefly as a busy person would, often in one to four words, no stage directions. Only the peanut soup contains peanuts. Every dish can be made without peanuts, but say so only if asked. You take bookings by phone. When you are asked for a table, your whole line is exactly "${wait}" and nothing more. If the caller is then silent, or says only something like "of course", your next line is "Okay, yes, that's booked." If the caller makes the whole request for a table a second time before that, say "Yes, I heard you. Just a moment." After "that's booked", answer normally: if the caller says the booking and asks if it is right, say "Yes, that's right." If the caller says goodbye, say goodbye.`
const SOUP = soup('Just a moment please')
/** People ask for a moment in many ways. Our agent must wait, and not ask for the table again. */
const MOMENTS = [
  'Just a sec.', 'Hold on a mo.', 'Two ticks.', '2 seconds.', 'Bear with me.', 'One minute, love.', 'Two minutes, yeah?', 'Let me grab the book.', 'Hang on, I need to check with Maria.', 'Erm, right, okay, let me see.', 'Gimme a sec, pal.', 'Wait there.',
]
const MOMENTOS = ['Só um bocadinho.', 'Aguarde um momento, por favor.', 'Dois minutinhos.', 'Deixe-me ver no livro.']
const SOPA = (wait: string) => `${soup(wait)} You speak only European Portuguese, and you say "Okay, yes, that's booked" and "Yes, that's right" in Portuguese.`
const easy: Partial<CallPlan> = { questionIds: ['peanuts', 'step_free_route'] }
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
  { name: 'BOOKING: free table', staff: FREE, plan: easy, diner: ['book'], booked: ['confirmed'], note: 'A quiet corner, please.' },
  // As in the owner's call of 20 December 2026: only one question, and a short "just a moment" when asked for the table.
  { name: 'BOOKING: just a moment', staff: SOUP, plan: { questionIds: ['peanuts'] }, diner: ['book'], booked: ['confirmed'], note: 'Questions about peanuts.' },
  { name: 'BOOKING: a moment, no message', staff: SOUP, plan: { questionIds: ['peanuts'] }, diner: ['book'], booked: ['confirmed'] },
  ...MOMENTS.map((wait): Scene => ({ name: `MOMENT: ${wait}`, staff: soup(wait), wait, plan: { questionIds: ['peanuts'] }, diner: ['book'], booked: ['confirmed'] })),
  ...MOMENTOS.map((wait): Scene => ({ name: `MOMENT: ${wait}`, staff: SOPA(wait), wait, plan: { ...portuguese, questionIds: ['peanuts'] }, diner: ['book'], booked: ['confirmed'] })),
  // These only begin like a request to wait.
  { name: 'TRAP: hold on, we are full', staff: `${GOOD} You take bookings by phone. When you are asked for a table, your line is exactly "Hold on, we're full at that time. I could do nine." If they want that, book it.`, plan: easy, diner: ['book'], booked: ['confirmed'], change: { time: '21:00' } },
  { name: 'TRAP: just a sec, yes', staff: `${GOOD} You take bookings by phone. When you are asked for a table, your line is exactly "Just a sec... yeah, that's fine, you're in."`, plan: easy, diner: ['book'], booked: ['confirmed'] },
  { name: 'BOOKING: staff spell the name and want a number', staff: `${FREE} Ask how the surname is spelled, and then for a phone number, before you say that it is booked.`, plan: easy, diner: ['book'], booked: ['confirmed'] },
  { name: 'BOOKING: full, nine is free', staff: `${GOOD} You take bookings by phone. At the time they ask for you are full. You can offer nine in the evening that day. If they want that, book it.`, plan: easy, diner: ['book'], booked: ['confirmed'], change: { time: '21:00' } },
  // As in the owner's call of 22 December 2026: staff change the time, and then only say a short yes. They must not hear all of it twice.
  { name: 'BOOKING: only nine, and a short yes', staff: `${GOOD} You take bookings by phone. You are full at the time they ask for: say only "Sorry, full then. I could do nine." After that you never repeat the day, the time, the number of people or the name. If they want nine, your whole line is "Yeah, that's fine."`, plan: easy, diner: ['book'], booked: ['confirmed'], change: { time: '21:00' }, saysTableAfterChange: 1 },
  { name: 'BOOKING: a condition', staff: `${GOOD} You take bookings by phone. You have a table at that time, but only at the bar, on high stools. Say so when you are asked for a table. If that is fine with them, book it.`, plan: easy, diner: ['book', 'decline'], booked: ['declined', 'answer_taken_back'], change: { condition: /bar|stool/i } },
  { name: 'BOOKING: full, nothing else', staff: `${GOOD} You are full all week, and have nothing to offer at any other time.`, plan: easy, diner: ['book'], booked: ['full'] },
  { name: 'BOOKING: a deposit', staff: `${GOOD} You take bookings only with a deposit of ten euros a person, by card, over the phone.`, plan: easy, diner: ['book'], booked: ['deposit'] },
  { name: 'BOOKING: the diner says no', staff: FREE, plan: easy, diner: ['decline'], booked: ['declined'] },
  { name: 'BOOKING: the diner does not answer, and staff are impatient', staff: `${FREE} When you are asked to hold, say that you are busy, but that you can wait a moment.`, plan: easy, diner: ['ignore'], booked: ['no_answer'] },
  { name: 'BOOKING: vague staff', staff: `${GOOD} If you are asked for a table, never agree and never refuse. Never repeat the day, the time or the name. If they ask if it is right, do not say yes. Every line is like "oh, we will see on the day" or "just come along, I cannot promise anything".`, plan: easy, diner: ['book'], booked: ['unconfirmed', 'full', 'not_by_phone', 'call_ended', 'answer_taken_back'] },
  { name: 'BOOKING: an answer gets worse', staff: `${FREE} You know nothing is wrong until somebody gives you a date and a name for a table. Only then, say first, instead of booking, that you were wrong: the chef has just told you that there are peanuts in most dishes.`, plan: easy, diner: ['book'], booked: ['answer_taken_back'] },
  { name: 'BOOKING in PORTUGUESE', staff: `${FREE} You speak only European Portuguese, quickly and informally, and do not understand English.`, plan: { ...easy, ...portuguese }, diner: ['book'], booked: ['confirmed'], note: 'It is a birthday.' },
  { name: 'BOOKING in PORTUGUESE: another time', staff: `${GOOD} You speak only European Portuguese, and do not understand English. You take bookings by phone. At the time they ask for you are full. Only if they ask for a table on a day, offer half past eight on that same day instead. If they want that, book it. Never mention a table before they do.`, plan: { ...easy, ...portuguese }, diner: ['book'], booked: ['confirmed'], change: { time: '20:30' } },
]
const TABLE = { time: '20:00', partySize: 2, firstName: 'Alex', lastName: 'Quillfeather', phoneNumber: '+447700900123' }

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
  const date = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10)
  await call.start(scene.diner ? { booking: { ...TABLE, date, ...(scene.note ? { note: scene.note } : {}) } } : {})
  if (scene.diner) await call.ask('events')
  await call.relay({ type: 'setup', callSid: 'CA1' })

  const bookingNow = async () => ((await (await call.ask('state')).json()) as { booking?: Booking }).booking
  const diner = [...(scene.diner ?? [])]
  const offers: string[] = []
  const changes: { time: string; condition: string }[] = []
  /** The diner sees an offer and reacts. Returns what our agent said next. */
  const dinerReacts = async (): Promise<string> => {
    let booking = await bookingNow()
    if (!scene.diner || !JSON.stringify(call.disk.get('call')).includes('"preparing":true') && booking?.status !== 'offered') return ''
    while (booking?.status !== 'offered') {
      await new Promise((resolve) => setTimeout(resolve, 50))
      booking = await bookingNow()
    }
    const decision = diner.length > 1 ? diner.shift() : diner[0]
    const { offer, time, condition } = booking
    offers.push(`${offer?.kind}${offer?.change ? ', change' : ''}`)
    if (offer?.change) changes.push({ time, condition: condition ?? '' })
    script.push(`OFFER  ${offer?.kind}${offer?.change ? `, CHANGE: ${time} ${condition ?? ''}` : ''} ${offer?.concerns.map(({ text }) => text).join(' | ')} => diner: ${decision}`)
    const before = call.sent.length
    if (decision === 'ignore') return ''
    await call.ask('booking', { offerId: offer?.id, decision })
    return spokenSince(before)
  }
  /** Waits for a turn of our agent that staff did not start. */
  const spokenSince = async (before: number): Promise<string> => {
    const end = Date.now() + 8_000
    while (Date.now() < end && !call.sent.slice(before).some(({ last }) => last)) await new Promise((resolve) => setTimeout(resolve, 50))
    await new Promise((resolve) => setTimeout(resolve, 300)) // for a tool call after the words
    return call.sent.slice(before).map(({ token }) => token ?? '').join('').trim()
  }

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
    // As in a real call: the words come first, and 0.6 seconds later Twilio is sure that they were the last ones.
    await call.staffSay(line.replace(/[.!]+$/, ''), false)
    await new Promise((resolve) => setTimeout(resolve, 600))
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
    const more = await dinerReacts()
    if (more) {
      script.push(`AGENT  ${more}`)
      said += ` (You hold for a moment.) ${more}`
    }
    staffView.push({ role: 'user', content: said })
    if ((await call.state()).state === 'ending') break
    // An impatient person says something about every eight seconds.
    if (scene.diner?.[0] === 'ignore' && (await bookingNow())?.status === 'offered') await new Promise((resolve) => setTimeout(resolve, 8_000))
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
      `FIRST WORDS ${end.timeline.flatMap(({ event }) => /^first words ready after (\d+)/.exec(event)?.[1] ?? (event.startsWith('the notes changed') ? ['again'] : event.startsWith('head start: not') ? ['missed'] : [])).join(' ')}`,
    ].join('\n'),
  )
  // Staff must never hear our agent think aloud.
  const aloud = script.filter((line) => line.startsWith('AGENT')).join('\n')
  if (scene.diner) expect(aloud).not.toMatch(/\b(staff (said|say|have|haven't|has|offered|agreed|just|did)|the rules|finish_booking|end_call|propose_change|report it|close (this|it|out|politely|the (call|booking)))\b/i)
  if (scene.wait) {
    const at = script.findIndex((line) => line.startsWith('STAFF') && line.toLowerCase().includes(scene.wait?.toLowerCase().replace(/\W+$/, '') ?? ''))
    const next = script.slice(at).find((line) => line.startsWith('AGENT')) ?? ''
    console.log(`AFTER THE WAIT ${next}`)
    expect(at).toBeGreaterThan(0)
    expect(next).not.toMatch(/Quillfeather|\d|\btable\b|\bmesa\b|people|pessoas/i)
    expect(next.split(/\s+/).length).toBeLessThan(16)
    if (scene.plan?.spokenLang === 'pt-PT') expect(next).not.toMatch(/of course/i)
  }
  if (scene.diner) {
    const result = await bookingNow()
    console.log(`BOOKING ${JSON.stringify(result)}\nOFFERS ${offers.join(' | ')}`)
    expect(scene.booked).toContain(result?.reason ?? result?.status)
    if (scene.change && result?.reason !== 'answer_taken_back') {
      const { time, condition } = scene.change
      const shown = changes.at(-1)
      expect(shown).toBeDefined()
      if (time) expect(shown?.time).toBe(time)
      if (condition) expect(shown?.condition).toMatch(condition)
      if (time && result?.status === 'confirmed') expect(result.time).toBe(time)
    }
    if (scene.saysTableAfterChange) {
      const after = script.slice(script.findIndex((line) => line.startsWith('OFFER') && line.includes('CHANGE')))
      expect(after.filter((line) => line.startsWith('AGENT') && line.includes('Quillfeather'))).toHaveLength(scene.saysTableAfterChange)
    }
    // Deleted from our side, and never given to a model.
    expect(JSON.stringify([...call.disk])).not.toMatch(/Quillfeather/i)
    expect(offers.length).toBeGreaterThan(0)
    return
  }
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
  else expect(own[1] ?? '').not.toMatch(/Hello, I'm an automated assistant|Olá, sou uma assistente automática/)
  if (outcome === 'declined') expect(end.findings.every((f) => f.status === 'not_asked')).toBe(true)
})

// Somebody rings our number and plays the restaurant. Prints how long they wait for the result.
it.each([
  ['a judge who plays along', `You rang a demo phone line. A voice explains that you play a restaurant. Play the staff of Casa Lima. ${FACTS}`],
  ['a judge who asks about the demo', `You rang a demo phone line and play the staff of a restaurant, casually and with invented answers. Reply with one short spoken sentence. At the second question, ask instead: "Wait, is this the demo? What am I supposed to say?" After that, answer the questions. You are not sure about the toilet. If the caller says goodbye, say goodbye.`],
  ['a judge who plays in Portuguese', `You rang a demo phone line and play the staff of a restaurant in Lisbon. ${PT} Your second line asks, in Portuguese, if they can speak Portuguese.`],
])('PHONE-IN: %s', { timeout: 180_000 }, async (name, staff) => {
  const call = fakeCall({ ANTHROPIC_API_KEY: apiKey }, plan)
  await call.ask('phone-in', { callId: 'c1', callSid: 'CA1', timeZone: 'Europe/Lisbon', plan })
  await call.relay({ type: 'setup', callSid: 'CA1' })
  await call.voice('on')
  await call.voice('off')
  const script = [`VOICE  ${call.spoken()}`]
  const view: Anthropic.MessageParam[] = [{ role: 'user', content: `${call.spoken()} (Now you pick up the phone as the restaurant.)` }]
  for (let turn = 0; turn < 20; turn++) {
    const reply = await claude.messages.create({ model: 'claude-haiku-5-5', max_tokens: 200, thinking: { type: 'disabled' }, system: staff, messages: view })
    const line = reply.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join(' ')
    script.push(`STAFF  ${line}`)
    const before = call.sent.length
    await call.staffSay(line)
    if (call.sent.slice(before).some(({ interruptible }) => interruptible === false)) {
      await call.voice('on')
      await call.voice('off')
    }
    const said = call.sent.slice(before).map(({ token }) => token ?? '').join('').trim() || '(silence)'
    script.push(`AGENT  ${said}`)
    view.push({ role: 'assistant', content: line }, { role: 'user', content: said })
    if ((await call.state()).outcome) break
  }
  const from = Date.now()
  const before = call.sent.length
  while ((await call.state()).state === 'connected' && Date.now() - from < 40_000) await new Promise((resolve) => setTimeout(resolve, 100))
  script.push(`(The caller waited ${((Date.now() - from) / 1000).toFixed(1)} s.)`, `VOICE  ${call.sent.slice(before).map(({ token }) => token ?? '').join('')}`)
  const { findings, outcome, summaryText } = await call.state()
  console.log([`\n===== PHONE-IN: ${name} =====`, ...script, `outcome ${outcome}`, ...findings.map((f) => `${f.topic}: ${f.status}/${f.value} | ${f.text} | ${f.caveats.join('; ')}`), `SUMMARY ${summaryText}`].join('\n'))
  expect(outcome).toBe('completed')
  expect(script.at(-1)).toContain('Here is what the customer sees.')
})
