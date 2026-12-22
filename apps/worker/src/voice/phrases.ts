// The words that never come from a model, in every language we speak and write.
// So the introduction is always complete, and there is something to say when a model is slow or fails.
import type { Language } from '@callahead/contract'

type Introduction = { cannot_phone: string; language_barrier: string; none: string }
type Phrases = {
  /** How our instructions name this language. */
  name: string
  who: Introduction
  introduction: (who: string) => string
  wait: string
  stillThere: string
  goodbye: string
  apology: string
}

/** Spoken on the phone. All our voices are women's voices, and that shows in some languages: "obrigada", not "obrigado". */
export const PHRASES: Record<Language, Phrases> = {
  'en-GB': {
    name: 'British English',
    who: {
      cannot_phone: "a customer who can't make phone calls",
      language_barrier: "a customer who doesn't speak your language",
      none: 'a customer',
    },
    introduction: (who) =>
      `Hello, I'm an automated assistant calling for ${who}. This call is being turned into text for them. ` +
      'May I ask you a few quick questions about allergies and access?',
    wait: 'One moment, please.',
    stillThere: 'Hello, are you still there?',
    goodbye: 'Thank you for your help. Goodbye.',
    apology: "I'm sorry, I'm having a technical problem, so I have to end this call. Thank you. Goodbye.",
  },
  'pt-PT': {
    name: 'European Portuguese (Portugal, not Brazil)',
    who: {
      cannot_phone: 'uma pessoa que não pode fazer chamadas telefónicas',
      language_barrier: 'uma pessoa que não fala português',
      none: 'uma pessoa',
    },
    introduction: (who) =>
      `Olá, sou uma assistente automática e estou a ligar em nome de ${who}. Esta chamada está a ser convertida em texto para essa pessoa. ` +
      'Posso fazer-lhe algumas perguntas rápidas sobre alergias e acessibilidade?',
    wait: 'Um momento, por favor.',
    stillThere: 'Desculpe, ainda está em linha?',
    goodbye: 'Muito obrigada pela sua ajuda. Adeus.',
    apology: 'Peço desculpa, estou com um problema técnico e tenho de terminar a chamada. Muito obrigada pela sua ajuda. Adeus.',
  },
  'es-ES': {
    name: 'Spanish as spoken in Spain',
    who: {
      cannot_phone: 'una persona que no puede hacer llamadas telefónicas',
      language_barrier: 'una persona que no habla español',
      none: 'una persona',
    },
    introduction: (who) =>
      `Hola, soy una asistente automática y llamo de parte de ${who}. Esta llamada se está convirtiendo en texto para esa persona. ` +
      '¿Puedo hacerle unas preguntas rápidas sobre alergias y accesibilidad?',
    wait: 'Un momento, por favor.',
    stillThere: 'Perdone, ¿sigue ahí?',
    goodbye: 'Gracias por su ayuda. Adiós.',
    apology: 'Lo siento, tengo un problema técnico y debo terminar la llamada. Gracias por su ayuda. Adiós.',
  },
  'fr-FR': {
    name: 'French as spoken in France',
    who: {
      cannot_phone: 'une personne qui ne peut pas téléphoner',
      language_barrier: 'une personne qui ne parle pas français',
      none: 'une personne',
    },
    introduction: (who) =>
      `Bonjour, je suis une assistante automatique et j'appelle pour ${who}. Cet appel est converti en texte pour cette personne. ` +
      "Puis-je vous poser quelques questions rapides sur les allergies et l'accessibilité ?",
    wait: "Un instant, s'il vous plaît.",
    stillThere: 'Allô, vous êtes toujours là ?',
    goodbye: 'Merci de votre aide. Au revoir.',
    apology: "Excusez-moi, j'ai un problème technique et je dois terminer cet appel. Merci de votre aide. Au revoir.",
  },
}

/** Said to somebody who rings our number and plays the restaurant. It is not part of the pretend call. */
export const PHONE_IN = {
  welcome:
    'Welcome to CallAhead. This is an automated demo. The call is turned into text, which we keep for 30 days. ' +
    'You play a restaurant. I ring you for a customer who has a peanut allergy and uses a wheelchair. Make up any answers you like. ' +
    'After my goodbye, stay on the line to hear what the customer sees. ' +
    'Now, please answer the phone as your restaurant would.',
  checking: 'That was the call. One moment, please, while I check the answers for the customer.',
  results: 'Here is what the customer sees.',
  warnings: (count: number) => (count === 1 ? 'The screen also shows one warning from staff with these answers.' : `The screen also shows ${count} warnings from staff with these answers.`),
  unclear: (labels: string) => `Not confirmed: ${labels}. The customer is told to ask about that again.`,
  nothing: 'We could not confirm any answers, and the customer is told exactly that.',
  slow: 'Sorry, the check is taking too long, so I cannot read out the result.',
  end: 'Thank you for trying CallAhead. To see it ring your own phone, go to callahead dot clydeford dot net, slash demo. Goodbye.',
  full: 'Thank you for ringing CallAhead. Our phone demo has reached its limit for today. Please try again tomorrow, or see the demo at callahead dot clydeford dot net, slash demo. Goodbye.',
  closed: 'Thank you for ringing CallAhead. Our phone demo is closed at the moment. You can see the app at callahead dot clydeford dot net. Goodbye.',
  problem: "Thank you for ringing CallAhead. I'm sorry, we have a technical problem. Please try again in a few minutes. Goodbye.",
}

type ResultWords = {
  /** Shown instead of the real ones in captions. */
  yourName: string
  yourNumber: string
  notAsked: string
  noAnswer: string
  unconfirmed: string
  disagree: string
  contradiction: string
  youAsked: (question: string) => string
  /** Added to the summary when a warning may be missing from it. */
  readWarnings: string
  partSummary: (answered: number, all: number) => string
}

/** Written in the results, in the language that the customer reads. */
export const RESULT_WORDS: Record<Language, ResultWords> = {
  'en-GB': {
    yourName: '[your name]',
    yourNumber: '[your number]',
    notAsked: 'This question was not asked.',
    noAnswer: 'Staff did not answer this question.',
    unconfirmed: 'We could not confirm this answer from what staff said.',
    disagree: 'Our two checks of this answer did not agree, so please confirm it with the restaurant.',
    contradiction: 'What staff said about this was not clear.',
    youAsked: (question) => `You asked: "${question}"`,
    readWarnings: 'Please also read the warnings under each answer.',
    partSummary: (answered, all) =>
      `Staff clearly answered ${answered} of ${all} questions. We could not fully confirm the rest, so please read each answer.`,
  },
  'pt-PT': {
    yourName: '[o seu nome]',
    yourNumber: '[o seu número]',
    notAsked: 'Esta pergunta não foi feita.',
    noAnswer: 'O restaurante não respondeu a esta pergunta.',
    unconfirmed: 'Não conseguimos confirmar esta resposta com o que o restaurante disse.',
    disagree: 'As nossas duas verificações desta resposta não coincidem. Confirme-a com o restaurante.',
    contradiction: 'O que o restaurante disse sobre isto não foi claro.',
    youAsked: (question) => `A sua pergunta: "${question}"`,
    readWarnings: 'Leia também os avisos por baixo de cada resposta.',
    partSummary: (answered, all) =>
      `O restaurante respondeu claramente a ${answered} de ${all} perguntas. Não conseguimos confirmar o resto por completo, por isso leia cada resposta.`,
  },
  'es-ES': {
    yourName: '[su nombre]',
    yourNumber: '[su número]',
    notAsked: 'Esta pregunta no se hizo.',
    noAnswer: 'El restaurante no respondió a esta pregunta.',
    unconfirmed: 'No pudimos confirmar esta respuesta con lo que dijo el restaurante.',
    disagree: 'Nuestras dos comprobaciones de esta respuesta no coinciden. Confírmela con el restaurante.',
    contradiction: 'Lo que dijo el restaurante sobre esto no quedó claro.',
    youAsked: (question) => `Su pregunta: "${question}"`,
    readWarnings: 'Lea también los avisos que hay debajo de cada respuesta.',
    partSummary: (answered, all) =>
      `El restaurante respondió con claridad a ${answered} de ${all} preguntas. No pudimos confirmar del todo el resto, así que lea cada respuesta.`,
  },
  'fr-FR': {
    yourName: '[votre nom]',
    yourNumber: '[votre numéro]',
    notAsked: "Cette question n'a pas été posée.",
    noAnswer: "Le restaurant n'a pas répondu à cette question.",
    unconfirmed: "Nous n'avons pas pu confirmer cette réponse d'après ce que le restaurant a dit.",
    disagree: 'Nos deux vérifications de cette réponse ne concordent pas. Confirmez-la auprès du restaurant.',
    contradiction: "Ce que le restaurant a dit à ce sujet n'était pas clair.",
    youAsked: (question) => `Votre question : "${question}"`,
    readWarnings: 'Lisez aussi les avertissements sous chaque réponse.',
    partSummary: (answered, all) =>
      `Le restaurant a répondu clairement à ${answered} questions sur ${all}. Nous n'avons pas pu confirmer entièrement le reste, alors lisez chaque réponse.`,
  },
}
