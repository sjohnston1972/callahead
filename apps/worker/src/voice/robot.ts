// A robot that plays the restaurant in a real phone call, so that we can test how well Twilio hears each
// language without a person who speaks it. For developers only. Deleted in milestone I1.
// Twilio connects our call to its own "application", and asks us here what that application says.
import type { Language } from '@callahead/contract'

type Scene = { lang: Language; voice: string; lines: string[] }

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
}

/** Says one line, then waits until our agent has finished speaking, and asks us for the next line. */
export function robotTwiml(host: string, sceneName: string, line: number): string {
  const scene = ROBOT_SCENES[sceneName]
  const words = scene?.lines[line]
  if (!scene || !words) return '<?xml version="1.0" encoding="UTF-8"?><Response><Pause length="20"/><Hangup/></Response>'
  const next = `https://${host}/twilio/robot/${sceneName}-${line + 1}`
  return (
    '<?xml version="1.0" encoding="UTF-8"?><Response>' +
    `<Say voice="${scene.voice}" language="${scene.lang}">${words}</Say>` +
    `<Gather input="speech" language="${scene.lang}" speechTimeout="2" timeout="25" actionOnEmptyResult="true" action="${next}" method="POST"/>` +
    '</Response>'
  )
}
