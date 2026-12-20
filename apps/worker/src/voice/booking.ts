// The rules for booking a table. Our code decides what the diner sees and what counts as booked, not the model.
import type { BookingOffer, BookingReason, BookingStatus, Finding, Language } from '@callahead/contract'
import { RESULT_WORDS } from './phrases'
import type { QuestionToCheck } from './review'
import { localMoment } from './times'

/** What we ask the restaurant for. Staff can offer something else. */
export type Terms = { date: string; time: string; partySize: number; condition?: string }

/** Is this warning already a whole statement of the answer? Part of one is not enough: "risk of peanuts" also stands in "there is no risk of peanuts". */
const repeats = (answer: string, warning: string) =>
  answer.split(/[.!?;]|, and that /).some((part) => plain(part).replace(/^staff (said|say) (that )?/, '') === plain(warning))

/** What stands between the diner and an easy yes. Empty means a popup. */
export function concerns(questions: QuestionToCheck[], reading: Language): BookingOffer['concerns'] {
  const words = RESULT_WORDS[reading]
  return questions.flatMap(({ questionId, question, draft }) => {
    const met = draft?.status === 'answered' && draft.value === 'yes'
    if (met && draft.caveats.length === 0) return []
    const said = !draft ? words.unconfirmed : met ? draft.caveats.join(' ') : [draft.text, ...draft.caveats.filter((caveat) => !repeats(draft.text, caveat))].join(' ')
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

function clockTimes(text: string, agreed: string): { words: string; same: boolean }[] {
  const minutes = (hours: string, rest = '0') => (Number(hours) * 60 + Number(rest)) % 720
  const [hours = '', rest] = agreed.split(':')
  return [...text.matchAll(CLOCK)]
    .filter((found) => Number(found[1]) < 24)
    .map((found) => ({ words: found[0].trim(), same: minutes(found[1] ?? '', found[2]) === minutes(hours, rest) }))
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

/** `told`: what the agent reported. `checked`: what the check after the call found, or null if it failed. */
export function bookingResult(
  told: 'agreed' | BookingReason | undefined,
  checked: 'agreed' | 'unclear' | 'not_agreed' | null,
): { status: Extract<BookingStatus, 'confirmed' | 'unconfirmed' | 'not_booked'>; reason?: BookingReason } {
  if (told === 'agreed') return { status: checked === 'agreed' ? 'confirmed' : 'unconfirmed' }
  const sure = checked === 'not_agreed' || (told && checked === null)
  return sure ? { status: 'not_booked', reason: told ?? 'call_ended' } : { status: 'unconfirmed' }
}
