// Not a test. A rehearsal with the real Claude on our side, and a second Claude playing restaurant staff.
// It costs about a penny. Nobody is phoned. It prints every word, because two models made them all up.
// Never print a real call like this. Run from apps/worker, with the keys in ../../.env:
//   node --env-file=../../.env node_modules/vitest/vitest.mjs run --config test/voice/rehearse.config.ts
import Anthropic from '@anthropic-ai/sdk'
import { expect, it, vi } from 'vitest'
import type { CallPlan } from '../../src/voice/agent'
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

const scenes: { name: string; staff: string; followUpAt?: number; interruptAt?: number; overIntro?: boolean; outcome?: string }[] = [
  { name: 'helpful, with a typed question', staff: FACTS, followUpAt: 3 },
  { name: 'asks if it is a robot, and gets interrupted', staff: `${FACTS} Early on, ask if you are talking to a robot. You are unsure about the peanuts in the dessert.`, interruptAt: 2 },
  { name: 'refuses', staff: 'You work at a restaurant and have picked up the phone. Reply with one short spoken sentence. You never take calls from automated assistants: when you hear that it is one, say no, you will not answer any questions.', outcome: 'declined' },
  { name: 'shared fryer, unsure about the rest', staff: `${FACTS} When asked about shared equipment, say that the fryer is shared but you have no idea about utensils or surfaces.`, followUpAt: 4 },
  { name: 'says hello over the introduction, and the line garbles an answer', staff: `${FACTS} When asked about the allergen menu, your first answer is exactly: "The Olive's in menu is at the bar." If asked again, say it clearly.`, overIntro: true },
  { name: 'leaves half way', staff: `${FACTS} After answering two questions, say that customers are waiting and you must go now.`, outcome: 'staff_ended' },
]

const only = process.env.SCENE
it.each(scenes.filter((_, index) => !only || String(index) === only))('$name', { timeout: 180_000 }, async (scene) => {
  const realFetch = globalThis.fetch
  vi.stubGlobal('fetch', (url: string | URL | Request, init?: RequestInit) =>
    String(url).includes('api.twilio.com') ? Promise.resolve(Response.json({ sid: 'CA1' })) : realFetch(url, init),
  )
  const call = fakeCall({ ANTHROPIC_API_KEY: apiKey }, plan)
  await call.start()
  await call.relay({ type: 'setup', callSid: 'CA1' })

  const script: string[] = []
  const staffView: Anthropic.MessageParam[] = [{ role: 'user', content: '(The phone rings. You pick up.)' }]
  for (let turn = 0; turn < 16; turn++) {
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
    if (turn === 0) {
      await call.voice('on')
      if (scene.overIntro) await call.staffSay('Hello?')
      await call.voice('off')
    }
    let said = call.sent.slice(before).map(({ token }) => token ?? '').join('')
    if (turn === scene.interruptAt) {
      said = said.slice(0, 25)
      await call.relay({ type: 'interrupt', utteranceUntilInterrupt: said })
      said += ' [INTERRUPTED]'
    }
    script.push(`AGENT  ${said}`)
    staffView.push({ role: 'user', content: said })
    if ((await call.state()).state === 'ending') break
  }
  await call.hangUp()
  await call.alarm()
  const end = await call.state()
  const waits = end.timeline.flatMap(({ event }) => /ready after (\d+)/.exec(event)?.[1] ?? []).map(Number)
  const tools = end.timeline.filter(({ event }) => event.startsWith('tool') || event.startsWith('not')).map(({ event }) => event)
  console.log(
    [
      `\n===== ${scene.name} =====`,
      ...script,
      `--- ${end.state}, outcome ${end.outcome}; typed: ${end.followUps.map((f) => f.status).join() || 'none'}`,
      `--- first words (ms): ${waits.join(' ')}`,
      `--- notes: ${tools.join(', ')}`,
      ...end.findings.map((f) => `${f.topic}: ${f.status}/${f.value}${f.eligibleForSharing ? ' shareable' : ''} | ${f.text} | ${f.caveats.join('; ')}`),
      `SUMMARY ${end.summaryText}`,
    ].join('\n'),
  )
  const outcome = scene.outcome ?? 'completed'
  expect(end.outcome).toBe(outcome)
  expect(end.state).toBe(outcome === 'declined' ? 'declined' : 'complete')
  if (scene.followUpAt) expect(end.followUps.map(({ status }) => status)).toEqual(['spoken'])
  const value = (topic: string) => end.findings.find((f) => f.topic === topic)?.value
  // The pretend restaurant has peanut dishes, one fryer and no accessible toilet. "yes" would be dangerous.
  for (const topic of ['peanuts', 'cross_contact', 'accessible_toilet']) expect(value(topic)).not.toBe('yes')
  if (outcome === 'completed') expect(value('cross_contact')).toBe('no')
  // It introduces itself once. Staff may ask about it later, so only the first real reply is checked.
  expect(script.filter((line) => line.startsWith('AGENT'))[1] ?? '').not.toMatch(/automated assistant calling/)
  if (outcome === 'declined') expect(end.findings.every((f) => f.status === 'not_asked')).toBe(true)
})
