// The rules for booking a table. Our code decides what the diner sees and what counts as booked, not the model.
import type { BookingOffer, BookingReason, BookingStatus, Finding, Language } from '@callahead/contract'
import { RESULT_WORDS } from './phrases'
import type { QuestionToCheck } from './review'
import { localMoment } from './times'

/** What we ask the restaurant for. Staff can offer something else. */
export type Terms = { date: string; time: string; partySize: number; condition?: string }

/** What stands between the diner and an easy yes. Empty means a popup. */
export function concerns(questions: QuestionToCheck[], reading: Language): BookingOffer['concerns'] {
  const words = RESULT_WORDS[reading]
  return questions.flatMap(({ questionId, question, draft }) => {
    const met = draft?.status === 'answered' && draft.value === 'yes'
    if (met && draft.caveats.length === 0) return []
    // Every warning stays, also when it seems to repeat the answer. Code cannot tell a repetition from a contradiction.
    const said = draft ? [...(met ? [] : [draft.text]), ...draft.caveats].join(' ') : words.unconfirmed
    return [{ questionId, text: questionId === 'custom' ? `${words.youAsked(question)} ${said}` : said }]
  })
}

/** Why we must not offer a table now. */
export function cannotOffer(terms: Terms, timeZone: string, watching: number, now: number): 'time_passed' | 'not_watching' | undefined {
  if (localMoment(timeZone, terms.date, terms.time) <= now) return 'time_passed'
  return watching > 0 ? undefined : 'not_watching'
}

/** "Friday 15 January 2027, 20:00, 2 people". With the weekday, so that the model never has to work it out. */
export function tableInWords({ date, time, partySize, condition }: Terms): string {
  const day = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
    .format(new Date(`${date}T12:00:00Z`))
    .replace(',', '')
  const people = partySize === 1 ? '1 person' : `${partySize} people`
  return `${day}, ${time}, ${people}${condition ? `, condition: ${JSON.stringify(condition)}` : ''}`
}

const CLOCK = /(?<![\d:])(\d{1,2})(?:\s?(?::|h(?!\p{L}))\s?([0-5]\d)?(?!\d)(?:\s?([ap])\.?m\b)?|\s?([ap])\.?m\b|\s(?:horas|heures|o'clock)\b)/giu

/** The clock times in a sentence that are not the agreed one. "8:30 pm", "20h30" and "20:30" are the same. Only digits: words are left to the model. */
export function otherTimes(text: string, agreed: string): string[] {
  return clockTimes(text, agreed).flatMap(({ words, same }) => (same ? [] : [words]))
}

/** Does this sentence name the agreed time in digits? */
export const namesTime = (text: string, agreed: string): boolean => clockTimes(text, agreed).some(({ same }) => same)

/** A month after a number makes it a day: "for 8 January" is the 8th, while "for 8" is a party of 8. Whole names only, and never "may" or "mar", which are also other words. */
const MONTH = '(?:\\s+(?:of\\s+|de\\s+)?(?:january|february|march|april|june|july|august|september|october|november|december|jan|feb|apr|jun|jul|aug|sept?|oct|nov|dec|janeiro|fevereiro|março|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro|enero|febrero|marzo|mayo|junio|julio|septiembre|setiembre|octubre|noviembre|diciembre|janvier|février|mars|avril|mai|juin|juillet|août|septembre|octobre|novembre|décembre)(?![\\p{L}\\p{N}]))'
/** Numbers of people: "for 2", "party of 2", "table of 2", "mesa de 2", "2 people". */
const PEOPLE = new RegExp(`\\b(?:for|para|pour|party of|table of|group of|mesa de|groupe de|grupo de)\\s+\\d+\\b(?!${MONTH})|\\b\\d+\\s+(?:people|person|guests|pess|pers)`, 'giu')

/** Does it name the day of the month, in digits? The 8 of "8 pm" and the 2 of "for 2" are not days. */
export function namesDay(text: string, date: string): boolean {
  const rest = text.replace(CLOCK, ' ').replace(PEOPLE, ' ')
  return new RegExp(`(?<!\\d)0?${Number(date.slice(8))}(?!\\d)`).test(rest)
}

/** Number words for 1 to 12 in the call languages, so that "two people" counts like "2 people". */
const COUNTS: string[][] = [
  ['one', 'um', 'uma', 'uno', 'una', 'un', 'une'], ['two', 'dois', 'duas', 'dos', 'deux'], ['three', 'tres', 'trois'],
  ['four', 'quatro', 'cuatro', 'quatre'], ['five', 'cinco', 'cinq'], ['six', 'seis'], ['seven', 'sete', 'siete', 'sept'],
  ['eight', 'oito', 'ocho', 'huit'], ['nine', 'nove', 'nueve', 'neuf'], ['ten', 'dez', 'diez', 'dix'],
  ['eleven', 'onze', 'once'], ['twelve', 'doze', 'doce', 'douze'],
]
const PERSONS = '(?:people|persons?|guests|adults|adultos|adultes|pax|covers|pessoas?|personas?|personnes?|pers|comensales|cubiertos|couverts?|convives)'
/** Lower case, without accents: speech-to-text often leaves them out. */
const unaccented = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

/** Does it name the number of people? "for 2", "a table for two", "duas pessoas", "deux couverts", "the two of us". */
export function namesPeople(text: string, partySize: number): boolean {
  const words = COUNTS[partySize - 1] ?? []
  const n = `(?:${partySize}|${words.join('|')})`
  // "para um jantar" and "pour un diner" are not one person, so a party of 1 needs a word such as "person".
  const after = `(?:for|para|pour|party of|table of|group of|mesa de|groupe de|grupo de)\\s+(?:a\\s+)?(?:${partySize}${partySize > 1 && words.length ? '|' + words.join('|') : ''})` +
    `(?![\\p{L}\\p{N}:/]|[.,]\\d|\\s*(?:pm|am|p\\.m|a\\.m|h|o'clock|horas|heures)(?!\\p{L}))(?!${MONTH.normalize('NFD').replace(/\p{M}/gu, '')}|\\s+may(?!\\p{L}))`
  const before = `${n}\\s+${PERSONS}(?!\\p{L})|the\\s+${n}\\s+of\\s+us`
  return new RegExp(`(?<![\\p{L}\\p{N}:/])(?:${after}|${before})`, 'iu').test(unaccented(text))
}

/** Staff asked for money or a card: a deposit, a card number, a fee or an amount. Words such as "carte", "sinal" or "frais" alone also mean other things. */
export function asksForMoney(text: string): boolean {
  return /(?<![\p{L}\p{N}])(?:deposits?|(?:credit |debit )?cards?(?: details| number)?|pre-?pa(?:y|id|yment)|payments?|pay (?:upfront|up front|in advance|now|a |when you book)|needs? to pay|prepago|(?:deixar|dejar) (?:um |una )?(?:sinal|senal)|(?:booking|cancell?ation|no-?show) (?:fee|charge)s?|fees?|we charge|charge of|(?:um |pagar (?:um |o )?)sinal|sinal de|depositos?|cartao|cartoes|caucao|pagamentos?|pagar|pago antecipado|antecipad\w*|una senal|senal de|tarjetas?|fianza|anticipo|cobra\w*|pagos?|acomptes?|depot de garantie|depots?|(?:une |la |de )caution|arrhes|carte (?:bancaire|de credit|bleue)|numero de (?:carte|tarjeta)|cb|empreinte\w*|paiements?|prepaiement|payer|regler|frais (?:d['’]|de )\w+)(?![\p{L}])|\d+\s*(?:euros?|pounds?|libras?|quid|€|£)|[£€]\s*\d/iu.test(unaccented(text))
}

/** "8 am" and "20:00" are exact. "8" and "8:00" can be morning or evening, so they fit both. */
function clockTimes(text: string, agreed: string): { words: string; same: boolean }[] {
  const [hours = 0, minutes = 0] = agreed.split(':').map(Number)
  return [...text.matchAll(CLOCK)]
    .filter((found) => Number(found[1]) < 24)
    .map((found) => {
      const hour = Number(found[1])
      const half = (found[3] ?? found[4])?.toLowerCase()
      const exact = half ? (hour % 12) + (half === 'p' ? 12 : 0) : hour
      const sameHour = half || hour > 12 || hour === 0 ? exact === hours : hour % 12 === hours % 12
      return { words: found[0].trim(), same: sameHour && Number(found[2] ?? 0) === minutes }
    })
}

/** How good an answer is for the diner. */
const rank = (finding?: Finding) => (finding?.status === 'answered' ? { no: 0, unknown: 1, partial: 2, yes: 3 }[finding.value] : 1)

const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

/** Did an answer get clearly worse since the diner said yes? For example from yes to partly, or from no to nothing known. */
export function gotWorse(before: Record<string, Finding>, after: Record<string, Finding>): boolean {
  return Object.entries(after).some(([key, now]) => rank(now) < rank(before[key]))
}

/**
 * Warnings that the diner has not seen, whatever the answer was. Another limit counts too: "only the bar" instead of
 * "only the terrace", or staff who are not sure and say why. `isNews`: did staff say something new for this answer, or are only our words for it different?
 */
export function newWarnings(before: Record<string, Finding>, after: Record<string, Finding>, isNews: (key: string) => boolean = () => true): string[] {
  return Object.entries(after).flatMap(([key, now]) => {
    const then = before[key]
    const known = new Set([...(then?.caveats ?? []), then?.text ?? ''].map(plain))
    const limited = now.status === 'unsure' || (now.status === 'answered' && now.value === 'partial')
    const limit = limited && rank(then) > 0 && rank(then) <= rank(now) && isNews(key)
    return [...(limit ? [now.text] : []), ...now.caveats].filter((words) => !known.has(plain(words)))
  })
}

/** `told`: what the agent reported. `checked`: what the check after the call found, or null if it failed. `readBack`: staff agreed to the day, the time and the number of people together. */
export function bookingResult(
  told: 'agreed' | BookingReason | undefined,
  checked: 'agreed' | 'unclear' | 'not_agreed' | null,
  readBack = true,
): { status: Extract<BookingStatus, 'confirmed' | 'unconfirmed' | 'not_booked'>; reason?: BookingReason } {
  if (told === 'agreed') return { status: checked === 'agreed' && readBack ? 'confirmed' : 'unconfirmed' }
  const sure = checked === 'not_agreed' || (told && checked === null)
  return sure ? { status: 'not_booked', reason: told ?? 'call_ended' } : { status: 'unconfirmed' }
}
