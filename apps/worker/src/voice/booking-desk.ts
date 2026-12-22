// Runs the booking part of one call: when to ask the diner, what their tap does, and how it ends.
// The model only talks. It cannot book without a tap, because it does not even know the date before that.
import {
  type Booking,
  BookingAnswerRequestSchema,
  type BookingReason,
  type BookingRequest,
  type CallState,
  type Finding,
  type Language,
} from '@callahead/contract'
import type Anthropic from '@anthropic-ai/sdk'
import { z } from 'zod'
import { bookingResult, cannotOffer, concerns, asksForMoney, gotWorse, newWarnings, namesDay, namesPeople, namesTime, otherTimes, tableInWords, type Terms } from './booking'
import { RESULT_WORDS } from './phrases'
import { type Secrets, secretsOf } from './placeholders'
import type { BookingCheck, QuestionToCheck, TranscriptLine } from './review'
import { clockExists, localMoment } from './times'

const OFFER_MS = 30_000
/** New offers after the first one. */
const MAX_CHANGES = 2
/** When an open offer must change, the diner gets this long at least to read the new one. Staff are waiting. */
const CHANGED_OFFER_MS = 20_000
/** With less time than this before the table itself, nobody can read an offer and answer it. */
const SHORTEST_OFFER_MS = 5_000
const NOTES_WAIT_MS = 5_000
const NOTES_BEFORE_REPLY_MS = 3_500
/** An offer needs this much time before the call must end. */
const OFFER_NEEDS_MS = NOTES_WAIT_MS + OFFER_MS + 5_000
const DAY_MS = 86_400_000
/** How long a call may go on after the tap, on top of MAX_CALL_SECONDS. */
export const BOOKING_EXTRA_SECONDS = 120

export type StoredBooking = Omit<Booking, keyof Terms> &
  Terms & {
    /** With the name and number. Deleted as soon as the call is over. */
    request?: BookingRequest
    note?: string
    changes: number
    answers: Record<string, 'book' | 'decline'>
    /** Waiting for the notes, just before an offer. */
    preparing?: boolean
    /** Why we could not offer it, the last time we looked. */
    why?: BookingReason | undefined
    /** From the diner's first tap until the end of that attempt, names may be spoken. */
    tapped?: boolean
    /** The answers as the diner saw them in the open offer, and at their yes. */
    shown?: Record<string, Finding>
    before?: Record<string, Finding>
    /** What the diner said yes to, while staff's change is open. */
    previous?: Terms
    /** How many lines the call had when the diner tapped. */
    since?: number
    /** How many lines there were when the offer appeared, if every note was ready by then. */
    shownAt?: number
    /** How many lines there were when the offer appeared. */
    seen?: number
    /** The questions behind the offer. */
    asked?: string[]
    /** Answers for which the check after the call found words of staff that were not in the offer. */
    news?: string[]
    /** Staff's words from before the tap could not be noted, so the diner may have said yes to an old answer. */
    unsure?: boolean
    /** The same, but after the tap: how many lines the call had each time. The agent may have heard bad news that we have no note of. */
    unheard?: number[]
    /** The last of those lines that the agent has been told to read again before it reports a booking. */
    readAgain?: number
    worse?: boolean
    /** Staff added these since the diner said yes. */
    warnings?: string[]
    /** The diner typed a question before deciding about staff's change. Afterwards we ask them again. */
    askAgain?: boolean
    /** We have asked the model once if staff offered something else. */
    askedForOther?: boolean
    /** We have told the model once that staff must hear that there is no booking. */
    askedToSayNo?: boolean
    /** The typed questions that we have told the model once to ask before the end: once for each question. */
    askedForQuestion?: string[] | boolean
    /** How many lines the call had when the first offer was shown. Staff ask for a deposit after that. */
    firstOffer?: number
    /** We have told the model once to read the booking back before it reports it: how many lines the call had then. */
    askedToReadBack?: number
    /** The call ended when only that read-back, or its report, was still missing. */
    reportCut?: boolean
    /** Staff agreed after they had heard all of it, or said all of it themselves. */
    readBack?: boolean
    /** What the agent reported. */
    told?: 'agreed' | BookingReason
    askedForResult?: boolean
    askedForOffer?: boolean
    /** Staff have spoken since the last tap. */
    staffReplied?: boolean
    /** Everything said in the booking part. Deleted after the check. */
    utterances: string[]
    checked?: BookingCheck
  }

/** The parts of a call that the booking needs. */
type BookingCall = {
  booking?: StoredBooking
  state: CallState
  outcome?: string
  holdUntil?: number
  timeZone: string
  speaking: Language
  plan: { readingLang: Language }
  findings: Record<string, Finding>
  transcript: TranscriptLine[]
  followUps: { status: string; reason?: string | undefined }[]
}

export type Host = {
  call(): BookingCall | undefined
  questions(): QuestionToCheck[]
  /** True when the notes about everything staff said are ready. */
  notesReady(): Promise<boolean>
  /** For each note still being written: how many lines the call had when staff spoke. */
  openNotes(): number[]
  watching(): number
  /** Until the call must end, in milliseconds. */
  timeLeft(): number
  /** The diner typed a question that staff have not heard yet. */
  questionWaiting(): boolean
  /** The ids of those questions. */
  questionsWaiting(): string[]
  lines(): number
  /** Saves, and shows the diner. */
  changed(status?: string): void
  /** Lets the agent speak now, without waiting for staff. */
  speak(words: string): void
}

// ---------- Tools ----------

const ProposeSchema = z.object({
  date: z.iso.date().optional(),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
  party_size: z.int().min(1).max(12).optional(),
  condition: z.string().trim().min(1).max(200).optional(),
})
const RESULTS = ['agreed', 'full', 'deposit', 'not_by_phone', 'answer_taken_back'] as const
const FinishSchema = z.object({ result: z.enum(RESULTS) })

/** Does the model report that there is no table? */
export const reportsFull = ({ name, input }: { name: string; input: unknown }): boolean => name === 'finish_booking' && FinishSchema.safeParse(input).data?.result === 'full'

export const BOOKING_TOOLS: Anthropic.Tool[] = [
  {
    name: 'ask_customer',
    description: 'Shows the customer a button to book a table. Call it in the same turn in which you ask staff to hold for a moment.',
    input_schema: { type: 'object', additionalProperties: false, properties: {} },
  },
  {
    name: 'propose_change',
    description:
      'Staff offered something other than what the customer said yes to, or made a condition. Shows it to the customer, who decides. Call it in the same turn in which you ask staff to hold. Give only what is different.',
    input_schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        date: { type: 'string', description: 'Year, month and day, such as 2030-03-09.' },
        time: { type: 'string', description: 'Local time at the restaurant, 24 hours, such as "20:30".' },
        party_size: { type: 'integer' },
        condition: { type: 'string', description: 'Only for something else than the date, the time or the number of people. A few words, in the language of the customer. Such as "only high tables".' },
      },
    },
  },
  {
    name: 'finish_booking',
    description: 'Reports how the booking went. Call it before you say goodbye.',
    input_schema: {
      type: 'object',
      additionalProperties: false,
      required: ['result'],
      properties: {
        result: {
          enum: [...RESULTS],
          description:
            'agreed: staff agreed after you read back the day, the time, the number of people and the name, or they agreed and said all of that themselves. full: no table, or staff promise nothing. deposit: only if staff said that they want a deposit, a card or a cancellation fee. not_by_phone: they take no bookings by phone. answer_taken_back: only if a note says that staff changed an earlier answer for the worse.',
        },
      },
    },
  },
]

/** Does this name the day, the time and the number of people of the table? */
const namesTable = (text: string, { date, time, partySize }: Terms): boolean => namesTime(text, time) && namesDay(text, date) && namesPeople(text, partySize)

const GOODBYE = 'Thank staff, say goodbye and call end_call with "completed".'

// ---------- The desk ----------

export class BookingDesk {
  private timer: ReturnType<typeof setTimeout> | undefined
  /** The last tool call was refused only because staff must answer first. So the agent stops talking and waits. */
  staffMustAnswer = false
  /** Counts offers being prepared. An older one must not appear any more. */
  private preparations = 0

  constructor(private readonly host: Host) {}

  static open(request: BookingRequest): StoredBooking {
    const { date, time, partySize, note } = request
    return { request, date, time, partySize, ...(note ? { note } : {}), status: 'requested', changes: 0, answers: {}, utterances: [] }
  }

  private get open(): (BookingCall & { booking: StoredBooking }) | undefined {
    const call = this.host.call()
    return call?.booking && call.state === 'connected' && !call.outcome ? (call as BookingCall & { booking: StoredBooking }) : undefined
  }

  /** What the diner sees. Never the name or number. */
  view(booking: StoredBooking): Booking {
    const { status, reason, offer, noteConfirmed, lateWarning } = booking
    // Staff's change is on the screen only together with the offer.
    const { date, time, partySize, condition } = booking.previous && !offer ? booking.previous : booking
    return {
      status, date, time, partySize,
      ...(reason ? { reason } : {}),
      ...(condition ? { condition } : {}),
      ...(offer ? { offer } : {}),
      ...(noteConfirmed === undefined ? {} : { noteConfirmed }),
      ...(lateWarning ? { lateWarning } : {}),
    }
  }

  /** The real name and number, only after the tap. */
  secrets(): Secrets | undefined {
    const call = this.host.call()
    return call?.booking?.tapped && call.booking.request ? secretsOf(call.booking.request, call.speaking) : undefined
  }

  /** We are waiting for the diner, so silence is normal. */
  get waiting(): boolean {
    const booking = this.host.call()?.booking
    return booking?.status === 'offered' || booking?.preparing === true
  }

  /** What the model is told with every turn. `nothingNew`: what it will be told if the notes that we still wait for change nothing. */
  statusNote(nothingNew = false): string | undefined {
    const call = this.host.call()
    if (!call?.booking) return undefined
    const { booking } = call
    if (this.waiting) {
      return 'BOOKING: you have asked the customer, and they are deciding now. If staff speak, ask them kindly for one more moment. You do not know the answer, so tell staff nothing about it.'
    }
    if (booking.status === 'requested') {
      booking.why = this.blocked({ ...call, booking })
      return booking.why
        ? `BOOKING: the customer cannot book now. Do not mention a booking. After the summary: ${GOODBYE}`
        : 'BOOKING: the customer may want a table. Once staff have confirmed your summary, do step 1 of BOOKING A TABLE. You do not know the date, time or number of people yet.'
    }
    if (booking.askAgain) {
      return `BOOKING: staff offered this: ${tableInWords(booking)}. The customer has not decided yet, because they typed a question first. Ask staff that question. When they have answered, ask them to hold, and call ask_customer in the same turn. Do not book yet.`
    }
    if (booking.status === 'booking' && !booking.told) {
      const note = booking.note
        ? ` Their message for the restaurant: ${JSON.stringify(booking.note)}. It is not a question: staff only need to note it. Say it once in the whole call, and say nothing else about them.`
        : ' They have no message for the restaurant, so do not mention one.'
      const heard = this.heard({ ...call, booking })
      const again = this.askedBefore({ ...call, booking })
      /** "Two ticks" is no answer, whatever we asked last. */
      const onlyTime = 'If they only want time, in whatever words, such as "two ticks", "bear with me" or "let me grab the book", they have not answered yet: agree in two or three words, in the language of the call, and call hold. A wait such as "two minutes" is not a time or a number of people.'
      const finish = 'thank them, say goodbye, and call finish_booking with "agreed" and end_call with "completed" in this turn.'
      const other = this.otherTime({ ...call, booking }, 'staff')
      const unseen = this.unseen(booking, nothingNew)
      const unchecked = booking.worse || unseen || other ? '' : this.unchecked({ ...call, booking }, nothingNew).words
      // One next step, and at the very end. With several instructions in one note, the agent missed the one that counted.
      let next: string
      if (booking.worse) {
        next = 'Do not book: staff have just changed an earlier answer for the worse. Say that the customer needs to think about it and that staff should not book the table, and call finish_booking with "answer_taken_back".'
      } else if (unseen) {
        next = `Staff have just given a warning that the customer has not seen: ${JSON.stringify(unseen)} Only the customer can decide about that. Say that you will ask them, ask staff to hold, and call propose_change in the same turn, with the warning as the condition.${other ? ` They have also said "${other}": if that is the only time they offer, give that time in the same call.` : ''} Do not agree to the table before that.`
      } else if (other) {
        next = `Staff have just said "${other}", and the customer has said yes only to ${booking.time}. If staff offer that time, or want the table back then, the customer decides and not you: say that you will ask them, ask staff to hold, and call propose_change in the same turn. Never turn it down.`
      } else if (this.host.questionWaiting()) {
        next = 'Ask staff the question that the customer has just typed, as it says above. It may be about food or access. Do not finish the booking before they have answered it.'
      } else if (heard === 'nothing') {
        next = again
          ? 'Staff know this table already. Tell them that the customer says yes, and say the day of the month, the time, the number of people and [NAME] in that same sentence, with the day and the time in digits. Ask if that is booked. This is also the read-back, so afterwards you will not say it all again.'
          : 'Ask staff for exactly that table, also if they suggested another day or time before. Once they agree to it, it is booked.'
      } else {
        next = `${
          heard === 'request'
            ? `You have already asked staff for this table, and they heard you, so never make the request again unless they ask you to repeat it. ${onlyTime} ${
                this.agreedInFull({ ...call, booking })
                  ? `Staff have just said the day, the time and the number of people themselves, and all of it is right. So do not read it back. If they agree to the table without a condition, ${finish}`
                  : 'If they agree to the table, say the day, the time, the number of people and [NAME] yourself, once, with the day of the month and the time in digits, and ask if that is right. Keep it as short as you can: no weekday, and nothing before or after it. After that yes, call finish_booking with "agreed".'
              }`
            : `You have already asked staff for this table, and you have already read the booking back. Do not do either again, unless they ask you to repeat it or correct something. ${again ? `${onlyTime} ` : ''}If they have just said yes without a condition, in any words, ${finish}`
        } If they offer something else, ask them to hold and call propose_change.`
      }
      // The call's own note says "ask the typed question in this turn". Staff's offer would be lost if that came first.
      if ((unseen || other) && !booking.worse && this.host.questionWaiting()) next += ' Do this first. The question that the customer typed comes after their decision.'
      if (unchecked) {
        next = `Our notes have missed these words of staff: ${JSON.stringify(unchecked)} Read them yourself first. If they say anything about food, allergies, the kitchen, the entrance or access that the customer may not know yet, only the customer can decide about that: say that you will ask them, ask staff to hold, and call propose_change in the same turn, with it as the condition. If not: ${next}`
      }
      const clean = booking.worse || unseen || other || unchecked ? '' : ' No earlier answer has become worse. Once staff have agreed, never say that it is not booked, or that you cannot confirm it.'
      return `BOOKING: the customer has said YES to exactly this: ${tableInWords(booking)}.${note} If staff offer something different, do not refuse it and do not accept it: the customer may well want it, and you do not know. So never say what the customer needs or would rather have, such as "a table, not stools". The booking is under [NAME], so from now on say nothing about an allergy, an illness, a wheelchair or steps, except what is in their message: the customer has not agreed to have that written beside their name. You do have a phone number and the spelling of the name now. If staff ask, give them: write [PHONE] or [NAME_SPELLED].${clean}\nYOUR NEXT STEP: ${next}`
    }
    return booking.told === 'agreed' ? `BOOKING: done. ${GOODBYE}` : `BOOKING: there will be no booking. If staff may think that there is one, say clearly that there is none. ${GOODBYE}`
  }

  /** What the diner must hear about before we may book. */
  private unseen(booking: StoredBooking, nothingNew = false): string | undefined {
    if (booking.warnings?.length) return booking.warnings.join(' ')
    return booking.unsure || (!nothingNew && this.host.openNotes().some((lines) => this.missing(booking, lines))) ? 'Staff said something that we could not check, so an earlier answer may have changed.' : undefined
  }

  /** Words of staff since the diner's yes that we could not note, or not yet. We must not say that they changed nothing. */
  private unchecked({ booking, transcript }: BookingCall & { booking: StoredBooking }, nothingNew = false): { words: string; last: number } {
    const lines = [...new Set([...(booking.unheard ?? []), ...(nothingNew ? [] : this.host.openNotes())])].filter((line) => line > (booking.since ?? 0))
    return { words: lines.map((line) => transcript[line - 1]?.text ?? '').join(' ').trim(), last: Math.max(0, ...lines) }
  }

  /** Did staff say this while the diner was deciding? Then neither the offer nor the yes took it into account. */
  private missing({ seen = 0, since = 0 }: StoredBooking, lines: number): boolean {
    return lines > seen && lines <= since
  }

  /**
   * What staff have heard from us since the diner's last yes. An interrupted line keeps only what they heard.
   * The note above changes with it. With the same note in every turn, the agent asked for the same thing again and again.
   * A read-back has the name, the day, the time and the number of people. "It's [NAME]" or "the 8 pm one for [NAME]" may only answer a question of staff.
   */
  private heard(call: BookingCall & { booking: StoredBooking }): 'nothing' | 'request' | 'read_back' {
    const { booking, transcript } = call
    const named = transcript.slice(booking.since ?? 0).filter(({ speaker, text }) => speaker === 'assistant' && text.includes('[NAME]'))
    if (!named.length) return 'nothing'
    return named.slice(this.askedBefore(call) ? 0 : 1).some(({ text }) => namesTime(text, booking.time) && namesDay(text, booking.date) && namesPeople(text, booking.partySize)) ? 'read_back' : 'request'
  }

  /**
   * Had staff heard about this table before the diner's last yes? Then they made the change themselves, so telling them
   * "yes" with all of it in one sentence is the read-back. In a real call of 22 December 2026 they heard all of it once more.
   */
  private askedBefore({ booking, transcript }: BookingCall & { booking: StoredBooking }): boolean {
    return transcript.slice(booking.firstOffer ?? booking.since ?? 0, booking.since ?? 0).some(({ speaker, text }) => speaker === 'assistant' && text.includes('[NAME]'))
  }

  /** Have staff agreed to the whole table in one piece? Either they answered our read-back, or they said all of it themselves. */
  private agreedInFull(call: BookingCall & { booking: StoredBooking }): boolean {
    const { booking, transcript } = call
    const lines = transcript.slice(booking.since ?? 0)
    const whole = (text: string) => namesTable(text, booking)
    // "Sorry, which day did you say?" is no answer, but "Yes, that's right. Anything else?" is.
    const answers = (text: string) => text.split(/(?<=[.?!])\s+/).some((sentence) => !sentence.trim().endsWith('?'))
    const asked = lines.findIndex(({ speaker, text }) => speaker === 'assistant' && text.includes('[NAME]'))
    if (asked < 0) return false
    const later = lines.slice(this.askedBefore(call) ? asked : asked + 1)
    const ours = later.findIndex(({ speaker, text }) => speaker === 'assistant' && text.includes('[NAME]') && whole(text))
    return later.some(({ speaker, text }, index) => speaker === 'staff' && answers(text) && ((ours >= 0 && index > ours) || whole(text)))
  }

  /** A time that staff or we named last, and that the diner has not said yes to. Nobody may book that for them. */
  private otherTime({ booking, transcript }: BookingCall & { booking: StoredBooking }, speaker: TranscriptLine['speaker']): string | undefined {
    const last = transcript.slice(booking.since ?? 0).findLast((line) => line.speaker === speaker)?.text ?? ''
    return otherTimes(last, booking.time)[0]
  }

  private blocked(call: BookingCall & { booking: StoredBooking }): BookingReason | undefined {
    const why = cannotOffer(call.booking, call.timeZone, this.host.watching(), Date.now())
    return why ?? (this.host.timeLeft() < OFFER_NEEDS_MS ? 'not_offered' : undefined)
  }

  /** Returns a message for the model if the tool call was refused. */
  useTool(name: string, rawInput: unknown, spoken: string): string | undefined {
    const speaks = spoken !== ''
    const call = this.open
    if (!call) return 'There is no booking in this call.'
    const { booking } = call
    if (this.waiting) return 'The customer is still deciding. Wait for their answer.'
    if (name === 'ask_customer') {
      if (booking.status !== 'requested' && !booking.askAgain) return 'The customer has already answered.'
      booking.why = this.blocked(call)
      if (this.host.questionWaiting()) return 'The customer has just typed a question. Ask staff that first.'
      if (booking.why) return `The customer cannot book now after all. Say so in a few words. ${GOODBYE}`
      if (!speaks) return 'Say that the customer may want to book a table, and ask staff to hold for a moment. Then call this in the same turn.'
      const change = booking.askAgain === true
      delete booking.askAgain
      void this.offer(change)
      return undefined
    }
    if (name === 'finish_booking' && booking.told) {
      // The same report again changes nothing, so it is no reason to talk on.
      return FinishSchema.safeParse(rawInput).data?.result === booking.told ? undefined : 'You have already reported how the booking went. The check after the call decides.'
    }
    if (booking.status !== 'booking' || booking.told) return 'The customer has not said yes, so you cannot book.'
    if (name === 'propose_change') return this.propose(call, rawInput, speaks)
    const input = FinishSchema.safeParse(rawInput)
    if (!input.success) return 'That input is not valid.'
    if (booking.askAgain) return 'The customer has not decided about the new table yet. Ask staff to hold, and call ask_customer in the same turn.'
    if (!booking.staffReplied) return 'Staff have not answered yet. Ask them for the table now.'
    // The agent hears more than our notes show, when those are late or failed.
    if (input.data.result === 'answer_taken_back' && !booking.worse && !booking.unheard?.length && !this.host.openNotes().length) {
      return 'No earlier answer has become worse. If staff have agreed to the table, it is booked: call finish_booking with "agreed".'
    }
    if (input.data.result === 'agreed' && booking.worse) {
      return 'Staff have just changed an earlier answer for the worse. Tell them not to book the table, and call finish_booking with "answer_taken_back".'
    }
    if (input.data.result === 'agreed' && this.unseen(booking)) {
      return `Staff have given a warning that the customer has not seen: ${JSON.stringify(this.unseen(booking))} Ask staff to hold, and call propose_change with it as the condition. If they have also named another time or day, give that too.`
    }
    const { words, last } = this.unchecked(call)
    // Once for each time, because nearly always staff have only agreed.
    if (input.data.result === 'agreed' && words && last > (booking.readAgain ?? 0)) {
      booking.readAgain = last
      return `Not yet. Our notes have missed these words of staff: ${JSON.stringify(words)} If they say anything about food, allergies, the kitchen, the entrance or access that the customer may not know yet, ask staff to hold, and call propose_change with it as the condition. If staff have only agreed to the table, make the same calls again, and do not say goodbye twice.`
    }
    if (input.data.result === 'full' && !booking.changes && !booking.askedForOther) {
      booking.askedForOther = true
      return 'Did staff offer anything at all: another time, another day, the bar, outside? Then the customer must decide, not you: ask staff to hold, and call propose_change in the same turn. If they offered nothing, do not ask again and do not mention this check: say a short goodbye, and call finish_booking with "full" and end_call again.'
    }
    // Otherwise staff only hear our fixed goodbye, and may keep a table that nobody wants.
    if (['answer_taken_back', 'deposit'].includes(input.data.result) && !speaks && !booking.askedToSayNo) {
      booking.askedToSayNo = true
      // So that an end_call in the same turn is refused too.
      delete booking.askedForResult
      return 'Staff have not heard it yet. Tell them now, in one sentence, that there is no booking and that they should not keep the table, and say goodbye. Then call finish_booking and end_call again, in the same turn.'
    }
    const other = input.data.result === 'agreed' ? this.otherTime(call, 'assistant') : undefined
    if (other) {
      return `You asked staff for ${other}, but the customer has said yes only to ${booking.time}. Say that you must ask the customer first, ask staff to hold, and call propose_change with that time in the same turn.`
    }
    // The last check, because the ones above look at what was said last. Once only: if the question was asked without its label, we cannot see that, and the booking must go on.
    const asked = Array.isArray(booking.askedForQuestion) ? booking.askedForQuestion : []
    const waiting = this.host.questionsWaiting()
    if (input.data.result === 'agreed' && waiting.some((id) => !asked.includes(id))) {
      booking.askedForQuestion = [...asked, ...waiting]
      return 'Not yet: the customer has just typed a question. Ask staff that first.'
    }
    // A misheard day or number of people only comes out when staff hear all of it. We ask for that once: if the
    // words were spoken in another form, we may not recognise them, and the check after the call decides.
    booking.readBack = this.agreedInFull(call)
    if (input.data.result === 'agreed' && !booking.readBack) {
      // It reads the booking back and reports it in one turn. Then staff must get the time to answer.
      const { askedToReadBack } = booking
      const silentSince = askedToReadBack !== undefined && !call.transcript.slice(askedToReadBack).some(({ speaker }) => speaker === 'staff')
      if (namesTable(spoken, booking) || (silentSince && speaks)) {
        booking.askedToReadBack ??= call.transcript.length
        this.staffMustAnswer = true
        return 'Not yet: staff have not answered your read-back. Wait for their answer. After their yes, make the same calls again.'
      }
      booking.readBack = false
    }
    if (input.data.result === 'agreed' && !booking.readBack && booking.askedToReadBack === undefined) {
      booking.askedToReadBack = call.transcript.length
      return 'Not yet: staff have not agreed to all of it together. Say the day of the month, the time, the number of people and [NAME] now, once, in one sentence with digits, and ask if that is right. Call nothing in that turn. After their yes, make the same calls again.'
    }
    // Issue #27: a vague answer is no table, not a deposit. The checks above ran on what the agent said;
    // only the reason that the diner sees changes.
    const paid = call.transcript.slice(booking.firstOffer ?? 0).some(({ speaker, text }) => speaker === 'staff' && asksForMoney(text))
    booking.told = input.data.result === 'deposit' && !paid ? 'full' : input.data.result
    if (booking.told !== 'agreed') Object.assign(booking, { status: 'not_booked', reason: booking.told })
    this.host.changed()
    return undefined
  }

  private propose(call: BookingCall & { booking: StoredBooking }, rawInput: unknown, speaks: boolean): string | undefined {
    const { booking } = call
    const input = ProposeSchema.safeParse(rawInput)
    if (!input.success || Object.values(input.data).every((value) => value === undefined)) return 'Give what is different: date, time, party_size or condition.'
    const { date = booking.date, time = booking.time, party_size: partySize = booking.partySize, condition } = input.data
    const at = localMoment(call.timeZone, date, time)
    if (!(at > Date.now() && at < Date.now() + 91 * DAY_MS) || !clockExists(call.timeZone, date, time)) return 'That day or time is not possible. Ask staff again what they mean.'
    const late = this.host.timeLeft() < OFFER_NEEDS_MS
    if (late || booking.changes >= MAX_CHANGES) {
      this.close('not_booked', late ? 'call_ended' : 'too_many_changes')
      return `No more changes are possible in this call. Say that the customer will ring themselves, and that there is no booking now. ${GOODBYE}`
    }
    if (!speaks) return 'Say that you will ask the customer, and ask staff to hold for a moment. Then call this in the same turn.'
    booking.changes += 1
    delete booking.askAgain
    booking.previous ??= {
      date: booking.date, time: booking.time, partySize: booking.partySize, ...(booking.condition ? { condition: booking.condition } : {}),
    }
    Object.assign(booking, { date, time, partySize, ...(condition ? { condition } : {}) })
    void this.offer(true)
    return undefined
  }

  private async offer(change: boolean): Promise<void> {
    const call = this.open
    if (!call) return
    const { booking } = call
    const preparation = ++this.preparations
    clearTimeout(this.timer)
    // An offer that replaces an open one ends at about the same time, so that staff do not wait twice as long.
    const until = booking.offer && Date.parse(booking.offer.expiresAt)
    booking.preparing = true
    // Until the new offer is ready, nothing can be tapped.
    delete booking.offer
    booking.status = booking.tapped ? 'booking' : 'requested'
    this.host.changed('Waiting for your answer')
    // Staff's last words may have changed an answer. Without those notes, no answer counts as a clear yes.
    const ready = await Promise.race([
      this.host.notesReady(),
      new Promise<false>((resolve) => setTimeout(() => resolve(false), NOTES_WAIT_MS)),
    ])
    if (this.open !== call || this.preparations !== preparation || !booking.preparing) return
    const { unconfirmed } = RESULT_WORDS[call.plan.readingLang]
    const questions = this.host.questions().map((question) => {
      const { draft } = question
      if (ready || !draft || (draft.value !== 'yes' && draft.value !== 'partial')) return question
      // A limit or warning that staff gave stays on the screen, whatever we do not know.
      const caveats = draft.value === 'partial' ? [draft.text, ...draft.caveats] : draft.caveats
      return { ...question, draft: { ...draft, status: 'unsure' as const, value: 'unknown' as const, text: unconfirmed, caveats } }
    })
    const list = concerns(questions, call.plan.readingLang)
    // Nobody can book a table whose time has come, so the offer ends then at the latest.
    const beforeTable = localMoment(call.timeZone, booking.date, booking.time) - Date.now()
    const lasts = Math.min(until ? Math.max(until - Date.now(), CHANGED_OFFER_MS) : OFFER_MS, beforeTable)
    if (lasts < SHORTEST_OFFER_MS) {
      this.close('not_booked', 'time_passed')
      return this.host.speak('(CUSTOMER, in the app: it is too late for that table now. Tell staff clearly that there is no booking.)')
    }
    if (this.host.timeLeft() < lasts) {
      this.close('not_booked', booking.tapped ? 'call_ended' : 'not_offered')
      return this.host.speak('(CUSTOMER, in the app: no answer in time. Tell staff clearly that there is no booking.)')
    }
    delete booking.preparing
    delete booking.unsure
    delete booking.unheard
    booking.status = 'offered'
    booking.asked = questions.map(({ key }) => key)
    booking.shown = structuredClone(Object.fromEntries(questions.flatMap(({ key, draft }) => (draft ? [[key, draft]] : []))))
    booking.seen = this.host.lines()
    booking.firstOffer ??= booking.seen
    booking.shownAt = ready ? this.host.lines() : undefined
    booking.offer = {
      id: crypto.randomUUID(),
      kind: list.length ? 'not_all_met' : 'all_met',
      expiresAt: new Date(Date.now() + lasts).toISOString(),
      change,
      ...(change && booking.previous ? { previous: booking.previous } : {}),
      concerns: list,
    }
    this.host.changed()
    this.startClock()
  }

  /** Also after a restart in the middle of an offer. */
  startClock(): void {
    const booking = this.host.call()?.booking
    if (booking?.preparing) return void this.offer(booking.changes > 0)
    if (!booking?.offer) return
    const { id, expiresAt } = booking.offer
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      if (this.open?.booking.offer?.id !== id) return
      this.close('not_booked', 'no_answer')
      this.host.speak('(CUSTOMER, in the app: no answer in time. Tell staff clearly that there is no booking.)')
    }, Date.parse(expiresAt) - Date.now() + 1)
  }

  /** The diner's tap: POST /calls/:id/booking. */
  answer(body: unknown): Response {
    const answer = BookingAnswerRequestSchema.safeParse(body)
    if (!answer.success) return new Response('Invalid answer', { status: 400 })
    const { offerId, decision } = answer.data
    const booking = this.host.call()?.booking
    if (!booking) return new Response('No booking', { status: 404 })
    // The same answer again is harmless: a double click, or a request that was sent twice.
    if (booking.answers[offerId] === decision) return Response.json(this.view(booking))
    const call = this.open
    const { offer } = booking
    if (!call || offer?.id !== offerId || Date.now() > Date.parse(offer.expiresAt)) return new Response('This offer has ended', { status: 409 })

    booking.answers[offerId] = decision
    if (decision === 'decline') {
      this.close('not_booked', 'declined')
      this.host.speak(
        booking.tapped
          ? '(CUSTOMER, in the app: No, I do not want this table. Tell staff clearly that there is no booking and that they need not keep a table.)'
          : '(CUSTOMER, in the app: No, I do not want to book.)',
      )
    } else {
      clearTimeout(this.timer)
      delete booking.offer
      booking.status = 'booking'
      booking.tapped = true
      // What the diner saw, not what we know by now.
      booking.before = booking.shown ?? {}
      this.compare(call)
      booking.since = this.host.lines()
      delete booking.previous
      delete booking.staffReplied
      delete booking.askedForQuestion
      delete booking.askedForResult
      delete booking.askedToReadBack
      this.host.changed('Booking your table')
      this.host.speak(`(CUSTOMER, in the app: I pressed yes. Please book exactly this for me: ${tableInWords(booking)}. Staff are back on the line: ask them now.)`)
    }
    return Response.json(this.view(booking))
  }

  private close(status: 'not_booked', reason: BookingReason): void {
    const booking = this.host.call()?.booking
    if (!booking) return
    clearTimeout(this.timer)
    delete booking.offer
    delete booking.preparing
    booking.status = status
    booking.reason = reason
    // After a tap, the check must still look at what staff may have agreed to.
    if (booking.tapped) booking.told ??= reason
    this.host.changed('Asking questions')
  }

  /** While we book, the agent must know at once if staff take an answer back. So it waits a moment for the notes. */
  async beforeReply(): Promise<void> {
    if (!this.needsNotes) return
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([this.host.notesReady(), new Promise((resolve) => (timer = setTimeout(resolve, NOTES_BEFORE_REPLY_MS)))])
    clearTimeout(timer)
  }

  /** While we book, a reply must know what the notes say about the last words of staff. */
  get needsNotes(): boolean {
    const booking = this.open?.booking
    return booking?.status === 'booking' && !booking.told && this.host.openNotes().length > 0
  }

  /** The agent must still report how the booking went. */
  get reportOpen(): boolean {
    const booking = this.open?.booking
    return booking?.status === 'booking' && !booking.told
  }

  /** Staff have said something. */
  staffSpoke(): void {
    const call = this.open
    if (call?.booking.status === 'booking') call.booking.staffReplied = true
  }

  /** The diner typed a question during an offer. Staff answer that first, and then we ask about the table again. */
  questionTyped(): void {
    const call = this.open
    if (!call || !this.waiting) return
    const { booking } = call
    clearTimeout(this.timer)
    this.preparations += 1
    delete booking.offer
    delete booking.preparing
    booking.status = booking.tapped ? 'booking' : 'requested'
    // Staff's change stays, and we ask about it again later.
    if (booking.previous) booking.askAgain = true
    delete booking.askedForOffer
    this.host.changed('Asking questions')
    this.host.speak('(CUSTOMER, in the app: Wait, I have typed a question. Ask it first. After the answer, ask me about the table again in the same way as before.)')
  }

  private compare({ booking, findings, plan }: BookingCall & { booking: StoredBooking }): void {
    const { before } = booking
    if (!before) return
    booking.worse = gotWorse(before, findings)
    booking.warnings = this.host.questions().flatMap(({ key, questionId, question, draft }) => {
      const found = draft ? newWarnings(before, { [key]: draft }) : []
      // "Only for small cars." says nothing without the question that the diner typed.
      return questionId === 'custom' && found.length ? [`${RESULT_WORDS[plan.readingLang].youAsked(question)} ${found.join(' ')}`] : found
    })
  }

  /** New notes have arrived. */
  answersChanged(): void {
    const call = this.open
    if (!call) return
    const { booking } = call
    if (booking.offer) {
      // The diner is looking at an old answer. Take the offer away, and make a new one with the new answers.
      const { shown = {}, asked = [] } = booking
      const isNew = this.host.questions().some((question) => {
        const { key } = question
        if (!concerns([question], call.plan.readingLang).length) return false
        return !asked.includes(key) || !concerns([{ ...question, draft: shown[key] }], call.plan.readingLang).length
      })
      if (isNew || gotWorse(shown, call.findings) || newWarnings(shown, call.findings).length) void this.offer(booking.offer.change)
    } else if (booking.status === 'booking' && !booking.told) this.compare(call)
  }

  /** Why the model may not hang up yet. */
  beforeEnding(outcome: string): string | undefined {
    const call = this.open
    if (!call) return undefined
    const { booking } = call
    if (outcome === 'completed' && booking.askAgain && !booking.askedForResult) {
      booking.askedForResult = true
      return 'The customer has not decided about the new table yet. Ask staff to hold, and call ask_customer in the same turn.'
    }
    if (outcome === 'completed' && this.waiting) return 'The customer is still deciding. Wait for their answer.'
    if (booking.status === 'booking' && !booking.told && !booking.askedForResult && ['completed', 'staff_ended'].includes(outcome)) {
      booking.askedForResult = true
      return 'First call finish_booking, to report how the booking went. If staff have not clearly agreed yet, read it back and ask them.'
    }
    if (booking.status === 'requested' && outcome === 'completed' && !booking.askedForOffer) {
      booking.why = this.blocked(call)
      if (booking.why) return undefined
      booking.askedForOffer = true
      return 'Not yet: the customer may want a table. Say so, ask staff to hold for a moment, and call ask_customer in the same turn.'
    }
    return undefined
  }

  /** Staff said something that we could not note down. `lines`: how far the call was then. */
  notesFailed(lines: number): void {
    const call = this.open
    if (!call) return
    const { booking } = call
    if (booking.offer) {
      // Good news on the screen may be old. Make a new offer, in which it does not count.
      if (Object.values(booking.shown ?? {}).some(({ value }) => value === 'yes' || value === 'partial')) void this.offer(booking.offer.change)
    } else if (booking.status === 'booking' && !booking.told) {
      if (this.missing(booking, lines)) booking.unsure = true
      else if (lines > (booking.since ?? 0)) booking.unheard = [...(booking.unheard ?? []), lines]
    }
  }

  /** We ring again later. A tap counts only for the call in which it was made. */
  reset(): void {
    const booking = this.host.call()?.booking
    if (!booking?.request) return
    clearTimeout(this.timer)
    this.preparations += 1
    const call = this.host.call()
    if (call) call.booking = { ...BookingDesk.open(booking.request), answers: booking.answers, utterances: booking.utterances }
    this.host.changed()
  }

  /** The phone call is over. Without a tap, so is the booking. */
  callEnded(): void {
    const booking = this.host.call()?.booking
    if (!booking || ['checking', 'confirmed', 'unconfirmed'].includes(booking.status)) return
    clearTimeout(this.timer)
    this.preparations += 1
    const { waiting } = this
    delete booking.offer
    delete booking.preparing
    if (booking.tapped) {
      // Staff may have agreed, whatever the agent reported. The check decides.
      // Staff may hang up after their yes, before the agent can report it again. If nothing else stood in the way,
      // the check after the call decides alone. It waits for notes that are only late, so those are not in the way.
      const call = this.host.call() as BookingCall & { booking: StoredBooking }
      const inTheWay = waiting || booking.askAgain || booking.worse || this.unseen(booking, true) || this.unchecked(call, true).words ||
        this.otherTime(call, 'staff') || this.otherTime(call, 'assistant') || call.followUps.some(({ status, reason }) => status === 'accepted' || reason === 'call_over')
      if (!booking.told && booking.askedToReadBack !== undefined && !inTheWay) {
        booking.reportCut = true
        booking.readBack = this.agreedInFull(call)
      }
      booking.told ??= waiting || booking.askAgain ? 'call_ended' : undefined
      booking.status = 'checking'
      delete booking.reason
    } else if (booking.status !== 'not_booked') {
      booking.status = 'not_booked'
      booking.reason = waiting ? 'call_ended' : (booking.why ?? 'not_offered')
    }
    if (!booking.tapped) delete booking.request
    this.host.changed()
  }

  /** The check after the call is done. Forgets the name, the number and the note. */
  settle(findings: Record<string, Finding>): void {
    const booking = this.host.call()?.booking
    if (!booking) return
    if (booking.status === 'checking') {
      const news = gotWorse(booking.before ?? {}, findings) || newWarnings(booking.before ?? {}, findings, (key) => booking.news?.includes(key) === true).length > 0
      const told = booking.told ?? (booking.reportCut && booking.checked?.agreed === 'agreed' && !news ? 'agreed' : undefined)
      const { status, reason } = bookingResult(told, booking.checked?.agreed ?? null, booking.readBack === true || booking.checked?.read_back === true)
      // The diner turned staff's other table down, or did not answer. Then the table that they did want is the one to show.
      // If staff may think that they have a booking, it is about the other one.
      const { previous } = booking
      const other = previous && (previous.date !== booking.date || previous.time !== booking.time || previous.partySize !== booking.partySize)
      booking.status = status
      if (reason) booking.reason = reason
      if (status === 'not_booked' && other) {
        delete booking.condition
        Object.assign(booking, previous)
        // "You chose not to book" is about the other table. For this one, staff had nothing.
        if (reason === 'declined' || reason === 'no_answer') booking.reason = 'full'
      }
      if (booking.note && status === 'confirmed') booking.noteConfirmed = booking.checked?.note_acknowledged === true
      if (status !== 'not_booked' && news) booking.lateWarning = true
      this.host.changed()
    }
    delete booking.request
    delete booking.note
    delete booking.before
    delete booking.shown
    delete booking.shownAt
    delete booking.seen
    delete booking.news
    delete booking.unsure
    delete booking.unheard
    delete booking.readAgain
    delete booking.asked
    delete booking.warnings
    delete booking.previous
    delete booking.askedToReadBack
    delete booking.reportCut
    delete booking.readBack
    delete booking.since
    delete booking.tapped
    delete booking.checked
  }
}
