// A robot that plays the restaurant in a real phone call, so that we can test how well Twilio hears each
// language without a person who speaks it. For developers only. Deleted in milestone I1.
// Twilio connects our call to its own "application", and asks us here what that application says.
import type { Language } from '@callahead/contract'

/** Words, or a silence in seconds. With `key`, it is a phone menu: it goes on only when we press a key. */
type Step = string | { parts: (string | number)[]; key?: true }
type Scene = { lang: Language; voice: string; lines: Step[] }

const ENGLISH = { lang: 'en-GB', voice: 'Google.en-GB-Wavenet-B' } as const

export const ROBOT_SCENES: Record<string, Scene> = {
  portuguese: {
    lang: 'pt-PT',
    voice: 'Google.pt-PT-Wavenet-B',
    lines: [
      'Casa Lima, boa tarde.',
      'Sim, diga lá.',
      'O frango satay e o bolo de chocolate levam amendoim. O satay pode ser feito sem o molho.',
      'Sim, a fritadeira é a mesma para tudo. Os utensílios, não sei dizer.',
      'Temos uma ementa de alergénios. É só pedir ao balcão.',
      'Há um degrau à entrada, mas temos uma porta lateral sem degraus.',
      'Não, não temos casa de banho adaptada. Fica na cave e só há escadas.',
      'Sim, está certo.',
      'De nada, boa tarde.',
    ],
  },
  english: {
    lang: 'en-GB',
    voice: 'Google.en-GB-Wavenet-B',
    lines: [
      'Casa Lima, good afternoon.',
      'Sorry, I only speak English.',
      'Yes, go ahead.',
      'The satay and the chocolate cake have peanuts in them.',
      'Yes, everything goes in the same fryer.',
      'We have an allergen menu. Just ask at the bar.',
      'There is one step at the front, but the side door has no steps.',
      'No, the toilets are in the basement.',
      'Yes, that is right.',
      'Goodbye.',
    ],
  },
  // A table, for the test of a booking from the website. The diner must tap within 20 seconds of "eu espero".
  booking: {
    lang: 'pt-PT',
    voice: 'Google.pt-PT-Wavenet-B',
    lines: [
      'Casa Lima, boa tarde.',
      'Sim, diga lá.',
      'Nenhum dos nossos pratos leva amendoim, e não temos amendoim na cozinha.',
      'Sim, está certo.',
      { parts: ['Claro, eu espero.', 20, 'Sim, temos mesa a essa hora.'] },
      'Sim, está certo. Fica reservada.',
      'De nada, boa tarde.',
    ],
  },
  // The four tests that Steven did by hand on 19 Dec 2026. test/voice/robot-check.mjs runs them and judges the result.
  hold: {
    ...ENGLISH,
    lines: [
      'Hello, Casa Lima.',
      'Yes, go ahead.',
      { parts: ['One moment, please.', 45, "Hello, I'm back. The satay has peanuts in it, and we can make it without them."] },
      'Yes, that is right.',
      'Yes.',
      'Goodbye.',
    ],
  },
  later: { ...ENGLISH, lines: ['Hello?', 'We are very busy. Can you call back tomorrow after four?', 'Goodbye.'] },
  voicemail: {
    ...ENGLISH,
    lines: ['You have reached Casa Lima. We are closed at the moment. Please leave your name and number after the tone.'],
  },
  // After the last line, the robot stays quiet for 20 seconds and then hangs up.
  unsure: { ...ENGLISH, lines: ['Hello, Casa Lima.', 'Are you a robot?', 'OK, go ahead.', "I don't know, sorry."] },
  never: { ...ENGLISH, lines: ['Hello?', "No. Please don't call here again.", 'Goodbye.'] },
  menu: {
    ...ENGLISH,
    lines: [
      { parts: ['Welcome to Casa Lima.', 1, 'For reservations, press 1.', 1, 'For opening hours, press 2.'], key: true },
      'Hello, reservations, how can I help?',
      'Sorry, I have to go now. Goodbye.',
    ],
  },
}

/** Says one line, then waits until our agent has finished speaking, and asks us for the next line. */
export function robotTwiml(host: string, sceneName: string, line: number): string {
  const scene = ROBOT_SCENES[sceneName]
  const step = scene?.lines[line]
  if (!scene || !step) return '<?xml version="1.0" encoding="UTF-8"?><Response><Pause length="20"/><Hangup/></Response>'
  const next = `https://${host}/twilio/robot/${sceneName}-${line + 1}`
  const { parts, key = false } = typeof step === 'string' ? { parts: [step] } : step
  const words = parts
    .map((part) =>
      typeof part === 'number' ? `<Pause length="${part}"/>` : `<Say voice="${scene.voice}" language="${scene.lang}">${part}</Say>`,
    )
    .join('')
  if (key) {
    return `<?xml version="1.0" encoding="UTF-8"?><Response><Gather input="dtmf" numDigits="1" timeout="15" action="${next}" method="POST">${words}</Gather><Hangup/></Response>`
  }
  return (
    '<?xml version="1.0" encoding="UTF-8"?><Response>' +
    words +
    `<Gather input="speech" language="${scene.lang}" speechTimeout="2" timeout="25" actionOnEmptyResult="true" action="${next}" method="POST"/>` +
    '</Response>'
  )
}
