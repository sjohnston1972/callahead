// Real phone calls without a person: our agent rings the robot restaurant (src/voice/robot.ts), and this checks the log.
// Costs money, about as much as any test call. Needs DEV_ROBOT_APP and DEV_TOOLS_ENABLED on the live Worker.
//   node --env-file=<.env> robot-check.mjs <application SID> [menu hold later never voicemail unsure]
// To judge an earlier call again, without ringing: CALL=<its ID> and one scene.
import process from 'node:process'

const { TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, DEV_TOOLS_KEY } = process.env
const HOST = 'https://callahead.clydeford.net'
const [app, ...chosen] = process.argv.slice(2)
const plan = { spokenLang: 'en-GB', readingLang: 'en-GB', introduceAs: 'cannot_phone', questionIds: ['peanuts'] }

/** Only the full introduction says this. "I'm an automated assistant" alone can be an answer. */
const INTRODUCTION = /being turned into text/

/** Each check gets the log as a list of { at, event, text }, and the final state. Returns what is wrong. */
const checks = {
  menu: ({ log }) => {
    const key = log.findIndex(({ event }) => event === 'pressed keys')
    const person = log.findIndex(({ event }, i) => i > key && event === 'answered by a person')
    const introductions = log.filter(({ event, text }, i) => i > key && event === 'said' && INTRODUCTION.test(text ?? ''))
    return [
      key < 0 && 'pressed no key',
      log.filter(({ event }) => event === 'pressed keys').length > 1 && 'pressed more than one key',
      key >= 0 && log[key].text !== '1' && `pressed ${log[key].text}`,
      person < 0 && 'never reached the person',
      introductions.length !== 1 && `introduced itself ${introductions.length} times to the person`,
    ]
  },
  hold: ({ log, state }) => {
    const hold = log.findIndex(({ event }) => event === 'tool hold')
    const back = log.findIndex(({ text }, i) => i > hold && /back/i.test(text ?? ''))
    const spoke = log.slice(hold + 1, back).filter(({ event, text }) => event === 'said' && !/^(of course|sure|certainly|no problem)/i.test(text ?? ''))
    return [hold < 0 && 'did not hold', back < 0 && 'did not hear that staff came back', spoke.length > 0 && 'spoke while on hold', state !== 'complete' && `ended as ${state}`]
  },
  later: ({ log, state }) => [
    !log.some(({ event }) => event === 'tool schedule_callback') && 'did not plan a new call',
    state !== 'queued' && `ended as ${state}`,
  ],
  voicemail: ({ log }) => [
    !log.some(({ event }) => event.startsWith('answered by a voicemail')) && 'did not recognise voicemail',
    log.some(({ event }) => event === 'said') && 'spoke to the machine',
  ],
  unsure: ({ log, state, findings }) => {
    const asked = log.findIndex(({ text }) => /robot/i.test(text ?? ''))
    const reply = log.slice(asked + 1).find(({ event }) => event === 'said')
    return [
      asked < 0 && 'did not hear the question about a robot',
      !/automated|assistant|robot|machine/i.test(reply?.text ?? '') && 'did not say that it is a machine',
      !(findings[0]?.status === 'unsure' && findings[0]?.value === 'unknown') && `answer is ${findings[0]?.status}, ${findings[0]?.value}`,
      state !== 'complete' && `ended as ${state}`,
    ]
  },
  never: ({ log, state, outcome }) => [
    outcome !== 'do_not_call' && `outcome ${outcome}`,
    state !== 'declined' && `ended as ${state}`,
    log.filter(({ event, text }) => event === 'said' && INTRODUCTION.test(text ?? '')).length > 1 && 'introduced itself twice',
  ],
}

async function json(url, options) {
  const reply = await fetch(url, options)
  if (!reply.ok) throw new Error(`${new URL(url).pathname.split('/').slice(0, 3).join('/')} gave ${reply.status}`)
  return reply.json()
}
const headers = { Authorization: `Bearer ${DEV_TOOLS_KEY}` }
let failed = 0
for (const scene of chosen.length ? chosen : Object.keys(checks)) {
  if (!checks[scene]) throw new Error(`Unknown scene ${scene}`)
  if (process.env.CALL) {
    const call = await json(`${HOST}/dev/calls/${process.env.CALL}`, { headers })
    console.log(scene, checks[scene]({ ...call, log: call.timeline }).filter(Boolean))
    continue
  }
  await json(`https://api.twilio.com/2010-04-01/Accounts/${TWILIO_ACCOUNT_SID}/Applications/${app}.json`, {
    method: 'POST',
    headers: { Authorization: 'Basic ' + btoa(`${TWILIO_ACCOUNT_SID}:${TWILIO_AUTH_TOKEN}`) },
    body: new URLSearchParams({ VoiceUrl: `${HOST}/twilio/robot/${scene}-0` }),
  })
  const { callId } = await json(`${HOST}/dev/calls?robot=${scene}`, { method: 'POST', headers, body: JSON.stringify(plan) })
  let call
  let rung = false
  for (let i = 0; i < 100; i++) {
    await new Promise((resolve) => setTimeout(resolve, 3_000))
    call = await json(`${HOST}/dev/calls/${callId}`, { headers })
    rung ||= call.timeline.length > 0
    if (['complete', 'failed', 'no_answer', 'busy', 'cancelled', 'declined'].includes(call.state) || (rung && call.state === 'queued')) break
  }
  // Nothing may ring again later.
  if (!['complete', 'failed', 'declined'].includes(call.state)) await fetch(`${HOST}/dev/calls/${callId}/end`, { method: 'POST', headers, body: '{}' })
  const log = call.timeline
  const wrong = checks[scene]({ ...call, log }).filter(Boolean)
  failed += Number(wrong.length > 0)
  console.log(`${wrong.length ? 'FAIL' : 'PASS'} ${scene}${wrong.length ? ': ' + wrong.join(', ') : ''}`)
  // Event names and times only. What was said stays in the call's own log: see the "Call log" tab of /dev/call-test.
  if (wrong.length || process.env.SHOW) {
    for (const { at, event } of log) if (!/partial|Speaking/.test(event)) console.log(`  ${((at - log[0].at) / 1000).toFixed(1)} ${event}`)
  }
}
process.exitCode = failed ? 1 : 0
