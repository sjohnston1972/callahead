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

/** How good an answer is for the diner. */
const rank = (finding?: Finding) => (finding?.status === 'answered' ? { no: 0, unknown: 1, partial: 2, yes: 3 }[finding.value] : 1)

/**
 * Did an answer get worse since the diner said yes? A new warning counts only on a "yes" or "partly": the others were no surprise.
 * `quick`: the notes during the call are quick and sometimes muddled, so only a clear change counts then. The check
 * after the call counts everything.
 */
export function gotWorse(before: Record<string, Finding>, after: Record<string, Finding>, quick = false): boolean {
  return Object.entries(after).some(([key, now]) => {
    const then = before[key]
    if (quick && now.status === 'answered' && now.value === 'unknown') return false
    if (rank(now) < rank(then)) return true
    if (quick) return false
    // The same warning comes back in other words, so we count them.
    return rank(now) >= 2 && rank(now) === rank(then) && now.caveats.length > (then?.caveats.length ?? 0)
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
