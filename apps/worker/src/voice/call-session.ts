// One CallSession exists per phone call. It holds the call's state, talks to
// Twilio and Claude, and sends live events to the user's browser.
// The Worker checks Twilio's signature before anything reaches this class.
import Anthropic from '@anthropic-ai/sdk'
import {
  BookingRequestSchema,
  type CallEvent,
  type CallState,
  type Caption,
  type Finding,
  type FollowUp,
  FollowUpRequestSchema,
  type FollowUpReason,
  type FollowUpStatus,
  isTerminalState,
  type Language,
  LanguageTagSchema,
  PhoneNumberSchema,
  TimeZoneSchema,
  TOPICS,
  UtcTimeSchema,
} from '@callahead/contract'
import { z } from 'zod'
import { mayRing, recordCall } from '../api/call-store'
import type { LiveCall } from '../call-port'
import type { Env } from '../env'
import { switchedOn } from '../test-restaurant'
import {
  CallbackSchema,
  callInstructions,
  type CallPlan,
  CallPlanSchema,
  DigitsSchema,
  EndCallSchema,
  introduction,
  labelRemover,
  plannedQuestions,
  questionText,
  SwitchSchema,
  TOOLS,
} from './agent'
import { tableInWords } from './booking'
import { BOOKING_EXTRA_SECONDS, BOOKING_TOOLS, BookingDesk, reportsFull, type StoredBooking } from './booking-desk'
import { LiveEvents } from './live-events'
import { PHONE_IN, PHRASES, RESULT_WORDS } from './phrases'
import { beforeSecrets, fill, heardOf, hide, mayEndInSecret } from './placeholders'
import { describe, parseRelayMessage, type RelayMessage, type RelayReply, spokenText } from './relay-messages'
import { finalFindings, isFitToAsk, isOldNews, type QuestionToCheck, type Review, reviewBooking, reviewCall, takeNotes, type TranscriptLine, whyUnfit } from './review'
import { atGoodHour, atLocalClock, isNight, localTime, minutesLater } from './times'
import { sameLanguage, translate } from './translate'
import { createCall, hangUp, HINTS, limitCall, relayTwiml, TwilioRefusal } from './twilio'
import { HELLO, mayBeRecording, onlyWelcome, soundsRecorded, whoAnswered } from './who-answered'

const StartSchema = z.object({
  callId: z.string(),
  /** test: a developer rings their own phone. */
  kind: z.enum(['real', 'demo', 'test']),
  /** Or a robot that plays the restaurant, in tests. */
  to: PhoneNumberSchema.or(z.string().regex(/^app:AP[0-9a-f]{32}$/)),
  timeZone: TimeZoneSchema,
  scheduledFor: UtcTimeSchema.optional(),
  plan: CallPlanSchema,
  booking: BookingRequestSchema.optional(),
})
/** Somebody rang us. Their number is not here, because we do not need it. */
const PhoneInSchema = StartSchema.pick({ callId: true, timeZone: true, plan: true }).extend({ callSid: z.string() })
const AmdSchema = z.object({ answeredBy: z.string(), callSid: z.string().optional() })
const StatusSchema = z.object({
  status: z.string(),
  sequence: z.number().int().nonnegative(),
  callSid: z.string().optional(),
})

const SPEAK_FIRST_AFTER_MS = 3_000
/** Somebody who tries the demo has to think of a restaurant first. */
const SPEAK_FIRST_DEMO_MS = 6_000
/** The check after a demo call, while the caller waits. */
const RESULTS_WITHIN_MS = 25_000
/** For the welcome and the results of a demo, on top of the longest conversation. */
const DEMO_EXTRA_SECONDS = 180
/** Our voice never speaks faster or slower than this. */
const FASTEST_MS_PER_LETTER = 45
const SLOWEST_MS_PER_LETTER = 100
/** If a hang-up fails, we try again this often. After 4 hours, Twilio itself ends every call. */
const HANG_UP_AGAIN_MS = 30_000
const HANG_UP_WITHIN_MS = 4 * 60 * 60_000
/** How long staff get to add something after our introduction, if they spoke during it. */
const AFTER_INTRO_MS = 1_500
/** "Hello?" is not an answer. Staff heard our question at the end, so give them time to answer it. */
const AFTER_HELLO_MS = 4_000
const FILLER_AFTER_MS = 1_500
/**
 * Twilio waits 0.3 to 1.2 seconds before it calls a sentence finished. After this much of that, we begin to think.
 * If they do go on speaking, that work is thrown away. So there is a limit for each sentence. It was 4 at first, and in a
 * real call of 22 December 2026 those were gone before the last word. The careful model costs more, so it gets fewer.
 */
const EARLY_AFTER_MS = 120
const MAX_EARLY_STARTS = 12
const MAX_EARLY_STARTS_BOOKING = 8
/** While we book, a reply waits for the notes. That should not make us say "one moment" every time. */
const FILLER_WHILE_BOOKING_MS = 3_500
const GIVE_UP_AFTER_MS = 6_000
/** A note that failed within this time is tried once more. */
const NOTES_RETRY_MS = 5_000
/** Staff may need time to ask the kitchen. After this we ask if they are still there. */
const CHECK_SILENCE_MS = 30_000
const END_SILENCE_MS = 120_000
/** Twilio can report the end of a call just before the last words arrive. */
const LAST_WORDS_MS = 2_000
/** With no word from Twilio by now, the call was never placed. */
const NO_NEWS_MS = 60_000
/** Ringing time and some spare, on top of the longest call. Then we clean up, whatever happened. */
const SPARE_MS = 180_000
/** If D1 could not be told how the call ended. */
const REPORT_AGAIN_MS = 30_000
const WRAP_UP_BEFORE_END_MS = 60_000
/** A machine that answered, and then silence: nobody will speak. */
const MACHINE_SILENCE_MS = 10_000
/** In a recording or a phone menu, or after pressing a key: how long we wait for a person. */
const MENU_SILENCE_MS = 60_000
const SAME_MENU_MS = 4_000
/** After only "Welcome to Casa Lima.": a menu goes on sooner than this. A person waits for us. */
const WELCOME_SILENCE_MS = 6_000
/** While on hold, this long before the end, we ask "are you still there?". */
const LAST_CHANCE_MS = 20_000
/** When the line is busy or nobody answers: how often we ring, and how long we wait in between. */
const MAX_MISSES = 3
const RING_AGAIN_MINUTES = 30
/** When staff ask us to ring back. */
const MAX_CALLBACKS = 2
const CALLBACK_MINUTES = 120
const MAX_KEY_PRESSES = 4
const MAX_FOLLOW_UPS = 10
const MAX_REVIEW_ATTEMPTS = 3
const DAY_MS = 24 * 60 * 60 * 1000

/** A question the user typed during the call. Claude knows it by its label: F1, F2... */
type TypedQuestion = FollowUp & { label: string; text: string }

type StoredCall = {
  callId: string
  plan: CallPlan
  kind: z.infer<typeof StartSchema>['kind']
  /** The other person rang us, to try the demo. We never ring them. */
  phoneIn?: boolean
  /** Until then we explain the demo, and "hello?" is not yet the restaurant. */
  explainingUntil?: number
  /** The results are being read out. They cannot be over before `from`, and they are over by `until`. */
  reading?: { from: number; until: number }
  /** Deleted as soon as the last attempt is over. */
  to?: string
  timeZone: string
  /** The language we speak now. Staff can ask for another one. */
  speaking: Language
  twilioCallSid?: string

  // One call can take several attempts: nobody answers, or staff ask us to ring back.
  /** How many times we have rung. */
  attempt: number
  misses: number
  callbacks: number
  /** We are waiting until then to ring. Missing while an attempt is going on. */
  ringAt?: number
  /** Agreed with staff during this attempt. */
  callbackAt?: number
  /** Twilio can still send news about earlier attempts. It is ignored. */
  oldSids: string[]
  /** A person answered in this or an earlier attempt, so there is something to check. */
  talked: boolean
  /** What we had before this attempt. If a machine answers, we go back to this. */
  before: { lines: number; findings: Record<string, Finding> }

  /** Twilio thinks that a machine answered. It is not always right. */
  machine?: boolean
  /** Somebody has answered our introduction, so this is not a recording. */
  person?: boolean
  /** We are in a phone menu or a recording, and have not spoken to a person yet. */
  inMenu?: boolean
  keyPresses: number
  /** We are on hold, and say goodbye then. */
  holdUntil?: number
  doNotCall?: boolean
  /** The user pressed End. Nothing may ring after that. */
  cancelled?: boolean
  /** Twilio's own word for the state: queued, ringing, in-progress, completed, busy, no-answer... */
  twilioStatus: string
  /** Twilio numbers its status updates, because they can arrive out of order. */
  statusSequence: number

  state: CallState
  lastSeq: number
  revision: number
  /** When the first attempt was answered, and when this one was. */
  startedAt?: number
  connectedAt?: number
  endedAt?: number
  statusDetail?: string
  /** True while D1 has not heard about the latest change of state. */
  unreported?: boolean
  /** Why the conversation ended. Missing while it is still going. */
  outcome?: z.infer<typeof EndCallSchema>['outcome'] | 'callback' | 'failed' | 'user_ended'
  /** How many times Claude was told that it cannot end the call yet. */
  endRefusals: number

  /** The conversation as Claude sees it. */
  history: Anthropic.MessageParam[]
  /** Results of the last tool calls. They go to Claude with the next thing staff say. */
  toolResults: Anthropic.ToolResultBlockParam[]
  /** Who said what, for the check after the call. */
  transcript: TranscriptLine[]
  /** Answers so far, by question ID or typed-question label. */
  findings: Record<string, Finding>
  followUps: TypedQuestion[]
  /** Notes failed once, so something staff said may be missing from the answers until the check after the call. */
  missedNotes?: boolean
  /** Notes that are being written now: how many lines the call had for each. */
  openNotes?: number[]
  /** The check of the answers is done, but perhaps not yet the check of the booking. */
  checkedAnswers?: Review
  /** Both checks are done, so after a restart only the last steps are left. */
  reviewed?: boolean
  /** Only if the user asked for a table. */
  booking?: StoredBooking
  /** Our last two speeches, newest first. An interruption can be about either of them. */
  recent: Speech[]

  summaryText?: string
  reviewAttempts: number
  /** True once the check has begun. Nothing said later can change the result. */
  sealed: boolean
  /** When we stop waiting for Twilio to report the end of the call. */
  overdueAt: number
  /** When everything about this call is deleted. */
  deleteAt: number
}

/** Kept with each WebSocket. `callSid` is missing until Twilio has told us. */
type Connection = { attempt: number; callSid?: string }

/** `booking`: said in the booking part, so the text is deleted after the check. */
type LogLine = { at: number; event: string; text?: string; booking?: true }
type EventBody = CallEvent extends infer E ? (E extends CallEvent ? Omit<E, 'callId' | 'seq' | 'at'> : never) : never
type Timer = ReturnType<typeof setTimeout> | undefined

/** One thing the agent says. */
type Speech = {
  utteranceId: string
  /** Only words that Twilio has been given. */
  text: string
  /** How much of `text` is already in the history, and the place of the last part. */
  saved: number
  historyIndex?: number
  /** False if we were stopped before all of it was sent. */
  complete: boolean
  /** Our voice has started on it, so staff have heard at least some of it. */
  voiced?: boolean
  /** Typed questions in this speech, and where each one starts. */
  asked: { label: string; from: number }[]
}

/** Claude's next words, while it is still writing them. */
type Thought = {
  status: string
  finished: Promise<Anthropic.Message>
  /** Passes on every piece, also those from before. */
  listen: (hear: (piece: string) => void) => void
  /** Called at every sign of life. */
  onProgress?: () => void
  failed?: boolean
  drop: () => void
}

/**
 * Work that we began before staff had finished. It counts only if Claude would now be asked exactly the same thing.
 * Nothing in it is spoken, saved or shown before that.
 */
type HeadStart = { words: string; startedAt: number; talk: string; thought: Thought; asked: string; notes: ReturnType<typeof takeNotes>; dropNotes: () => void }

/** Stops both requests. Left alone, old ones would hold up the one that counts: only a few may be open at a time. */
const dropAll = (head: HeadStart | undefined): void => {
  head?.thought.drop()
  head?.dropNotes()
}

/**
 * Twilio's last version of a sentence may add a capital, or a full stop at the very end. Any other difference counts:
 * "não tem amendoim" has no peanuts, and "Não, tem amendoim." has.
 */
const sameWords = (text: string): string => text.toLowerCase().replace(/\s+/g, ' ').trim().replace(/[.,!…]+$/, '')

export class CallSession implements DurableObject {
  private call: StoredCall | undefined
  private socket: WebSocket | undefined
  private readonly events: LiveEvents
  private lineNumber = 0

  // About the current moment in the conversation. Not saved.
  private turn: AbortController | undefined
  private speech: Speech | undefined
  private interruptedAfter: string | undefined
  private staffUtteranceId: string | undefined
  private heardOurVoice = false
  /** Note-taking jobs run one after another, so a later answer is never overwritten by an earlier one. */
  private notes: Promise<void> = Promise.resolve()
  private readonly desk: BookingDesk
  private limitTimer: Timer
  private introTimer: Timer
  /** Staff often say "Hello?" over our introduction. We wait until it is over, and then answer. */
  private introducing = false
  private saidDuringIntro: string[] = []
  private answerTimer: Timer
  private endTimer: Timer
  private silenceTimer: Timer
  private askedIfThere = false
  private askedOnHold = false
  /** True while a custom question is being checked, so that a second request cannot start the call too. */
  private starting = false
  /** Everything heard since the last key press, before we know who is speaking. */
  private greeting: string[] = []
  /** Counts those checks. Only the newest one may act. 0 means that none is going on. */
  private deciding = 0
  private decisions = 0
  /** When staff began this sentence, and when we last pressed a key. */
  private utteranceBegan = 0
  private keyPressedAt = 0
  /** A key for a second menu that came quickly. */
  private keyTimer: Timer
  /** Set if all we have heard is a welcome. */
  private welcome = ''
  /** Typed questions that are being checked, so that one sent twice is checked once. */
  private readonly checking = new Map<string, Promise<Response>>()
  /** The newest words of each caption, so that an old translation never replaces a newer one. */
  private readonly latestWords = new Map<string, string>()
  private readonly translations = new Set<Promise<void>>()
  /** Set by a tool after which we say nothing, such as pressing a key. */
  private staySilent = false
  /** When Twilio last sent words of a sentence that is still going on. */
  private lastPartialAt: number | undefined
  private headStart: HeadStart | undefined
  private headStartTimer: Timer
  /** The words that the timer waits with, and how often we have begun in this sentence. */
  private headStartWords = ''
  private headStarts = 0
  /** We have changed language, and said nothing in it yet. */
  private mustSpeak = false
  /** The check of the answers while a demo caller waits for them. */
  private results: Promise<boolean> | undefined
  /** Attempts where a machine answered. Notes about them may still arrive, and must not count. */
  private readonly recordings = new Set<number>()

  constructor(
    protected readonly ctx: DurableObjectState,
    protected readonly env: Env,
  ) {
    this.events = new LiveEvents(ctx.storage)
    this.desk = new BookingDesk({
      call: () => this.call,
      questions: () => (this.call ? this.questions(this.call) : []),
      notesReady: () => this.notesReady(),
      openNotes: () => this.call?.openNotes ?? [],
      watching: () => this.events.watching,
      timeLeft: () => (this.call ? this.limit(this.call) - Date.now() : 0),
      questionWaiting: () => this.call?.followUps.some(({ status }) => status === 'accepted') === true,
      questionsWaiting: () => this.call?.followUps.filter(({ status }) => status === 'accepted').map(({ messageId }) => messageId) ?? [],
      lines: () => this.call?.transcript.length ?? 0,
      changed: (status) => this.bookingChanged(status),
      speak: (words) => this.speakUp(words),
    })
    void ctx.blockConcurrencyWhile(async () => {
      this.call = await ctx.storage.get<StoredCall>('call')
      this.socket = ctx.getWebSockets().find((socket) => this.isCurrent(socket))
      const lostNotes = this.call?.openNotes ?? []
      if (this.call && lostNotes.length) {
        // These notes were lost with the memory.
        this.call.missedNotes = true
        this.call.openNotes = []
      }
      // After a restart in the middle of a call, the timers are gone. Start them again.
      if (this.call?.state === 'connected') {
        this.watchSilence(this.call)
        this.introTimer = setTimeout(() => this.pickUp(), 0)
        this.desk.startClock()
        for (const lines of lostNotes) this.desk.notesFailed(lines)
        this.watchLimit(this.call)
        if (this.call.phoneIn && this.call.outcome) this.afterGoodbye(this.call, '', true)
      }
      if (this.call?.state === 'ending') this.hangUpIn(Math.max((this.call.reading?.until ?? 0) - Date.now(), GIVE_UP_AFTER_MS))
    })
  }

  /** `this.call` is changed in memory, so two updates cannot undo each other. This writes it to disk. */
  private save(): void {
    if (this.call) void this.ctx.storage.put('call', this.call)
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    if (url.pathname === '/start') {
      const asked = StartSchema.safeParse(await request.json())
      if (asked.success) return this.start(asked.data)
      // Nothing has been rung yet. 400 tells the API that the customer's question is the problem.
      return new Response('Invalid call', { status: asked.error.issues.every(({ path }) => path.includes('customQuestion')) ? 400 : 500 })
    }
    if (url.pathname === '/phone-in') return this.answerPhoneIn(PhoneInSchema.parse(await request.json()))
    const call = this.call
    if (!call) return new Response('Unknown call', { status: 404 })

    switch (url.pathname) {
      case '/status':
        return this.updateStatus(call, StatusSchema.parse(await request.json()))
      case '/voice':
        return this.connectTwiml(call)
      case '/amd':
        return this.machineNews(call, AmdSchema.parse(await request.json()))
      case '/relay':
        return this.openRelay()
      case '/events':
        return this.events.watch(
          Number(request.headers.get('Last-Event-ID') ?? url.searchParams.get('after')) || 0,
          isTerminalState(call.state),
        )
      case '/messages':
        return this.addFollowUp(call, await request.json().catch(() => null))
      case '/booking':
        return this.desk.answer(await request.json().catch(() => null))
      case '/end':
        return this.endByUser(call)
      case '/erase':
        return this.erase(call)
      case '/snapshot':
        return Response.json(await this.snapshot(call))
      case '/state':
        return Response.json({
          state: call.state,
          twilioStatus: call.twilioStatus,
          outcome: call.outcome,
          findings: Object.values(call.findings),
          followUps: call.followUps,
          booking: call.booking && this.desk.view(call.booking),
          summaryText: call.summaryText,
          timeline: await this.timeline(),
        })
      default:
        return new Response('Not found', { status: 404 })
    }
  }

  // ---------- Starting, Twilio's status, ending ----------

  private async start({ scheduledFor, booking, ...start }: z.infer<typeof StartSchema>): Promise<Response> {
    if (this.call || this.starting) return new Response('Already started', { status: 409 })
    const { plan } = start
    this.starting = true
    const [fit, noteFit] = await Promise.all([
      !plan.customQuestion || this.fitToAsk(plan.customQuestion),
      !booking?.note || isFitToAsk(this.claude(5_000), this.env.CALL_MODEL, booking.note, 'note'),
    ])
    this.starting = false
    if (!fit) {
      return new Response('Please write your question without names or contact details', { status: 400 })
    }
    if (!noteFit) return new Response('Please write your note without names or contact details', { status: 422 })
    const call = this.newCall(start)
    if (booking) call.booking = BookingDesk.open(booking)
    this.call = call
    const at = scheduledFor ? Date.parse(scheduledFor) : 0
    if (at > Date.now()) await this.waitToRing(call, at)
    else {
      const refusal = await this.ring(call)
      if (refusal) return Response.json({ error: refusal }, { status: 502 })
    }
    const { ringAt } = call
    return Response.json(
      { callId: call.callId, state: call.state, ...(ringAt ? { scheduledFor: new Date(ringAt).toISOString() } : {}) },
      { status: 201 },
    )
  }

  private newCall(start: Pick<StoredCall, 'callId' | 'kind' | 'to' | 'timeZone' | 'plan'>): StoredCall {
    return {
      ...start,
      speaking: start.plan.spokenLang,
      attempt: 0,
      misses: 0,
      callbacks: 0,
      oldSids: [],
      talked: false,
      before: { lines: 0, findings: {} },
      keyPresses: 0,
      twilioStatus: 'queued',
      statusSequence: -1,
      state: 'queued',
      lastSeq: 0,
      revision: 0,
      endRefusals: 0,
      history: [],
      toolResults: [],
      transcript: [],
      findings: {},
      followUps: [],
      recent: [],
      reviewAttempts: 0,
      sealed: false,
      overdueAt: 0,
      deleteAt: this.retentionEnd(),
    }
  }

  private connectTwiml(call: StoredCall): Response {
    return new Response(relayTwiml(this.env.APP_HOST, call.callId, call.speaking), { headers: { 'Content-Type': 'text/xml' } })
  }

  /** Somebody rang our number to try the demo. Twilio may ask twice. */
  private async answerPhoneIn({ callSid, ...start }: z.infer<typeof PhoneInSchema>): Promise<Response> {
    if (!this.call) {
      const call = this.newCall({ ...start, kind: 'demo' })
      // They rang us, so it is a person, and this is the only attempt.
      Object.assign(call, { phoneIn: true, person: true, attempt: 1, twilioCallSid: callSid })
      call.overdueAt = Date.now() + this.demoSeconds() * 1000
      this.call = call
      this.setState('ringing')
      await this.ctx.storage.setAlarm(Date.now() + NO_NEWS_MS)
    }
    return this.connectTwiml(this.call)
  }

  /** The longest that a demo call can last, with the welcome and the results. */
  private demoSeconds(): number {
    return Number(this.env.MAX_CALL_SECONDS) + DEMO_EXTRA_SECONDS
  }

  /** Nothing happens until the alarm goes off at this time. */
  private async waitToRing(call: StoredCall, at: number, statusDetail?: string): Promise<void> {
    if (call.twilioCallSid) call.oldSids.push(call.twilioCallSid)
    delete call.twilioCallSid
    delete call.outcome
    delete call.connectedAt
    call.ringAt = at
    call.deleteAt = at + Number(this.env.CAPTION_RETENTION_DAYS) * DAY_MS
    this.setState('queued', statusDetail)
    await this.ctx.storage.setAlarm(Math.min(at, Date.now() + REPORT_AGAIN_MS))
    // The user may cancel while D1 is being told. Then there is another alarm, which must stay.
    if ((await this.reporting) && call.ringAt === at) await this.ctx.storage.setAlarm(at)
  }

  /** Places the phone call. Returns the reason if Twilio refused. */
  private async ring(call: StoredCall): Promise<string | undefined> {
    // Everything that belongs to one attempt starts again. The answers, captions and typed questions stay.
    delete call.ringAt
    delete call.callbackAt
    delete call.connectedAt
    delete call.outcome
    delete call.machine
    delete call.person
    delete call.inMenu
    delete call.holdUntil
    Object.assign(call, {
      history: [], toolResults: [], recent: [], endRefusals: 0, keyPresses: 0, twilioStatus: 'queued', statusSequence: -1,
    })
    call.before = { lines: call.transcript.length, findings: { ...call.findings } }
    call.attempt += 1
    const extraSeconds = call.booking ? BOOKING_EXTRA_SECONDS : 0
    call.overdueAt = Date.now() + (Number(this.env.MAX_CALL_SECONDS) + extraSeconds) * 1000 + SPARE_MS
    this.introducing = this.askedIfThere = this.heardOurVoice = false
    this.greeting = []
    this.welcome = ''
    this.deciding = this.keyPressedAt = 0
    this.saidDuringIntro = []
    this.interruptedAfter = undefined
    this.staffUtteranceId = undefined

    // Save first: Twilio can ask for instructions before createCall returns.
    this.setState('queued', 'Dialling')
    await this.ctx.storage.setAlarm(Date.now() + NO_NEWS_MS)
    try {
      // The main switch may have been turned off while this call was waiting.
      if (!switchedOn(this.env, call.kind, call.to)) throw new TwilioRefusal('calls are switched off')
      if (!call.to) throw new TwilioRefusal('no number')
      // Somebody may have said "never ring again" since then, also on a demo call. If we cannot check, we do not ring.
      if (call.kind !== 'test' && !(await mayRing(this.env, call.callId).catch(() => false))) throw new TwilioRefusal('opted out, or not checked')
      if (call.cancelled) throw new TwilioRefusal('cancelled')
      call.twilioCallSid = await createCall(this.env, call.callId, call.to, extraSeconds)
      this.save()
      // The user may have pressed "end" while we were waiting.
      if (this.wasCancelled()) await hangUp(this.env, call.twilioCallSid).catch(() => undefined)
    } catch (error) {
      const reason = error instanceof TwilioRefusal ? error.message : errorName(error)
      console.error('Could not place call:', reason)
      // No clear "no" from Twilio: the phone may well ring, so the user must be able to follow and end
      // this call. If Twilio never mentions it, the alarm marks it as failed.
      if (!(error instanceof TwilioRefusal)) return undefined
      call.twilioStatus = 'failed'
      await this.finish(call)
      return reason
    }
    return undefined
  }

  private wasCancelled(): boolean {
    return this.call?.cancelled === true
  }

  private retentionEnd(): number {
    return Date.now() + Number(this.env.CAPTION_RETENTION_DAYS) * DAY_MS
  }

  private async updateStatus(call: StoredCall, update: z.infer<typeof StatusSchema>): Promise<Response> {
    // About an earlier attempt, or we are between two attempts.
    if (call.ringAt || (update.callSid && call.oldSids.includes(update.callSid))) return new Response(null, { status: 204 })
    if (update.callSid && !call.twilioCallSid) {
      call.twilioCallSid = update.callSid
      this.save()
      // The user ended the call before we knew its ID.
      if (call.cancelled) await hangUp(this.env, update.callSid).catch(() => undefined)
    }
    if (update.sequence > call.statusSequence) {
      call.statusSequence = update.sequence
      call.twilioStatus = update.status
      this.save()
      if (update.status === 'ringing' && call.state === 'queued') this.setState('ringing')
      if (update.status === 'in-progress') this.markConnected(call)
      if (['completed', 'busy', 'no-answer', 'failed', 'canceled'].includes(update.status)) await this.finish(call)
    }
    return new Response(null, { status: 204 })
  }

  private markConnected(call: StoredCall): void {
    if (call.state !== 'queued' && call.state !== 'ringing') return
    call.connectedAt = Date.now()
    call.startedAt ??= call.connectedAt
    this.watchLimit(call)
    this.setState('connected', 'Asking questions')
  }

  /** Twilio ends every call at the limit. A call with a booking has spare time there, so before the tap we keep to the normal limit. */
  private limit(call: StoredCall): number {
    return (call.connectedAt ?? Date.now()) + (Number(this.env.MAX_CALL_SECONDS) + (call.booking?.tapped ? BOOKING_EXTRA_SECONDS : 0)) * 1000
  }

  private watchLimit(call: StoredCall): void {
    clearTimeout(this.limitTimer)
    // Twilio has no limit for a call that somebody makes to us, so ours must work.
    if (!call.booking && !call.phoneIn) return
    this.limitTimer = setTimeout(() => {
      if (call.state !== 'connected' || call.outcome) return
      // After a tap there is more time.
      if (this.limit(call) > Date.now()) return this.watchLimit(call)
      this.stopTurn()
      call.outcome = 'staff_ended'
      const { goodbye } = PHRASES[call.speaking]
      this.sayFixed(call, goodbye)
      this.afterGoodbye(call, goodbye)
    }, Math.max(this.limit(call) - Date.now(), 1_000))
  }

  private bookingChanged(status?: string): void {
    const { call } = this
    if (!call?.booking) return
    this.emit({ type: 'booking', booking: this.desk.view(call.booking) })
    this.note(`booking: ${call.booking.status}${call.booking.reason ? `, ${call.booking.reason}` : ''}`)
    if (status && call.state === 'connected' && !call.outcome && !call.holdUntil) this.setState('connected', status)
    this.watchSilence(call)
  }

  /** The diner has answered, so the agent speaks now. If staff asked us to hold, it waits until they are back. */
  private speakUp(words: string): void {
    const { call } = this
    if (!call || call.state !== 'connected' || call.outcome) return
    this.watchLimit(call)
    if (call.holdUntil) return
    this.stopTurn()
    this.ctx.waitUntil(this.reply(call, words))
  }

  private async endByUser(call: StoredCall): Promise<Response> {
    if (!isTerminalState(call.state) && call.state !== 'summarising') {
      call.cancelled = true
      if (call.outcome === 'callback') call.outcome = 'user_ended'
      call.outcome ??= 'user_ended'
      if (call.ringAt) {
        // Nothing is ringing, so there is nothing to hang up.
        delete call.ringAt
        await this.finish(call)
        return Response.json({ state: call.state }, { status: 202 })
      }
      this.stopTurn()
      this.setState('ending')
      try {
        if (call.twilioCallSid) await hangUp(this.env, call.twilioCallSid)
        else this.sendToTwilio({ type: 'end' })
      } catch (error) {
        console.error('Could not hang up:', error instanceof Error ? error.message : 'unknown')
        this.sendToTwilio({ type: 'end' }) // a second way to end it
      }
    }
    return Response.json({ state: call.state }, { status: 202 })
  }

  /** The phone call is over. Safe to run more than once. */
  private async finish(call: StoredCall): Promise<void> {
    if (isTerminalState(call.state) || call.state === 'summarising' || call.ringAt) return
    this.stopTurn()
    dropAll(this.takeHeadStart())
    for (const timer of [this.introTimer, this.endTimer, this.silenceTimer, this.answerTimer, this.keyTimer, this.limitTimer]) clearTimeout(timer)
    if (call.outcome === 'voicemail') {
      // A recording is not staff. Nothing it said may count as an answer.
      this.recordings.add(call.attempt)
      call.transcript.length = Math.min(call.transcript.length, call.before.lines)
      call.findings = { ...call.before.findings }
    } else if (call.connectedAt) call.talked = true

    const again = this.ringAgain(call)
    if (again) {
      this.desk.reset()
      return this.waitToRing(call, again.at, again.why)
    }
    for (const followUp of call.followUps) if (followUp.status === 'accepted') this.setFollowUp(followUp, 'failed', 'call_over')
    call.deleteAt = this.retentionEnd()
    this.desk.callEnded()

    if (call.talked) {
      this.setState('summarising')
      // An alarm does the checking, because Cloudflare runs an alarm again if it is cut short.
      await this.ctx.storage.setAlarm(Date.now() + (this.socket ? LAST_WORDS_MS : 0))
      return
    }
    const reasons: Record<string, CallState> = { busy: 'busy', 'no-answer': 'no_answer', canceled: 'cancelled' }
    if (call.cancelled) this.setState('cancelled')
    else if (call.outcome === 'voicemail') this.setState('no_answer')
    else this.setState(reasons[call.twilioStatus] ?? 'failed')
    await this.ctx.storage.setAlarm(Date.now() + LAST_WORDS_MS) // makes sure that D1 knows, then waits 30 days
  }

  /** Should we ring again, and when? */
  private ringAgain(call: StoredCall): { at: number; why: string } | undefined {
    if (call.cancelled || call.doNotCall) return undefined
    if (call.outcome === 'callback' && call.callbackAt) {
      return { at: call.callbackAt, why: 'Staff asked us to ring back' }
    }
    const noAnswer = !call.outcome && !call.connectedAt && ['busy', 'no-answer'].includes(call.twilioStatus)
    // A judge agreed to one call, and a developer does not want to be rung again later.
    if (call.kind !== 'real' || (call.outcome !== 'voicemail' && !noAnswer)) return undefined
    call.misses += 1
    if (call.misses >= MAX_MISSES) return undefined
    const at = atGoodHour(minutesLater(RING_AGAIN_MINUTES), call.timeZone)
    return { at, why: call.twilioStatus === 'busy' ? 'The line was busy. We will ring again' : 'Nobody answered. We will ring again' }
  }

  /** Runs when it is time to ring. Runs during the call, in case Twilio goes quiet. Then to check the answers. Then, 30 days later, to delete everything. */
  async alarm(): Promise<void> {
    const call = this.call
    if (call?.ringAt) {
      const { ringAt } = call
      const reported = !call.unreported || (await this.report(call))
      if (call.ringAt !== ringAt) return // cancelled or changed since then, with an alarm of its own
      const now = Date.now()
      // The alarm may have come late.
      if (now >= ringAt && isNight(now, call.timeZone)) return this.waitToRing(call, atGoodHour(now, call.timeZone), call.statusDetail)
      if (now >= ringAt) return void (await this.ring(call))
      return this.ctx.storage.setAlarm(reported ? ringAt : Math.min(ringAt, now + REPORT_AGAIN_MS))
    }
    if (call && !isTerminalState(call.state) && call.state !== 'summarising') {
      const neverPlaced = call.statusSequence < 0 && !call.connectedAt
      if (!neverPlaced && Date.now() < call.overdueAt) return this.ctx.storage.setAlarm(call.overdueAt)
      call.outcome ??= 'failed'
      const over = !call.twilioCallSid || (await hangUp(this.env, call.twilioCallSid).then(() => true, (error: unknown) => isOver(error)))
      // Twilio may have no limit for a call that somebody made to us. So we try until it has really ended.
      if (call.phoneIn && !over && Date.now() < call.overdueAt + HANG_UP_WITHIN_MS) {
        this.sendToTwilio({ type: 'end' })
        return this.ctx.storage.setAlarm(Date.now() + HANG_UP_AGAIN_MS)
      }
      return this.finish(call)
    }
    if (call?.state === 'summarising' && !(await this.review(call))) {
      return this.ctx.storage.setAlarm(Date.now() + 2_000)
    }
    await this.reporting // it may still be on its way
    if (call?.unreported && Date.now() < call.deleteAt && !(await this.report(call))) {
      return this.ctx.storage.setAlarm(Date.now() + REPORT_AGAIN_MS)
    }
    if (call && Date.now() < call.deleteAt) return this.ctx.storage.setAlarm(call.deleteAt)
    this.events.closeAll()
    this.call = undefined
    await this.ctx.storage.deleteAll()
  }

  /** The owner deleted this call: forget everything now, also the call log. Only after the call has ended. */
  private async erase(call: StoredCall): Promise<Response> {
    if (!isTerminalState(call.state)) return new Response('The call has not ended', { status: 409 })
    this.events.closeAll()
    this.call = undefined
    await this.ctx.storage.deleteAlarm()
    await this.ctx.storage.deleteAll()
    return new Response(null, { status: 204 })
  }

  /** Every question of this call with its answer so far. */
  private questions(call: StoredCall): QuestionToCheck[] {
    return [
      ...plannedQuestions(call.plan).map((id) => ({ key: id as string, questionId: id, question: questionText(id, call.plan) })),
      ...call.followUps
        .filter(({ status }) => status === 'spoken') // the others were never put to staff
        .map(({ label, text }) => ({ key: label, questionId: 'custom' as const, question: text })),
    ].map((question) => ({ ...question, draft: call.findings[question.key] }))
  }

  /** Waits for every note, also those about words that staff said in the meantime. */
  private async notesReady(): Promise<boolean> {
    let last
    do await (last = this.notes)
    while (last !== this.notes)
    return !this.call?.missedNotes
  }

  /** Writes down what staff just said, beside the conversation, so it never delays our reply. */
  private async writeNotes(call: StoredCall, transcript: TranscriptLine[], theirLine: number, head?: HeadStart): Promise<void> {
    const { attempt } = call
    try {
      const questions = this.questions(call)
      const take = () => takeNotes(this.claude(15_000), this.env.CALL_MODEL, questions, transcript, call.plan.readingLang)
      const startedAt = Date.now()
      const ahead = head?.asked === this.noteKey(questions, transcript) ? head.notes : undefined
      if (!ahead) head?.dropNotes()
      let notes = await (ahead ?? take()).catch((error: unknown) => {
        // One bad reply is no reason to miss a warning. After a long wait, or after the goodbye, a second try would come too late to help.
        if (Date.now() - startedAt > NOTES_RETRY_MS || call.state !== 'connected' || call.outcome) throw error
        this.note(`notes failed once: ${errorName(error)}`)
        return take()
      })
      // "Answered, but unknown" makes no sense, so ask once more. Such a note once cancelled a good booking.
      if (notes.some(({ status, value }) => status === 'answered' && value === 'unknown')) notes = await take()
      for (const note of this.recordings.has(attempt) ? [] : notes) {
        const question = questions.find(({ key }) => key === note.key)
        // Once the check after the call has started, its answers are the ones that count.
        if (!question || call.revision > 0) continue
        // Staff may have cut a typed question off since then, so this cannot be its answer.
        if (call.followUps.some(({ label, status }) => label === note.key && status !== 'spoken')) continue
        // The diner has seen this answer, and staff have said nothing new about it. A second opinion of the model is no change.
        const { shownAt } = call.booking ?? {}
        if (shownAt !== undefined && call.findings[note.key] && isOldNews(transcript, note.staff_quote, shownAt)) {
          this.note(`old news about ${note.key}: ignored`)
          continue
        }
        const finding: Finding = {
          id: call.findings[note.key]?.id ?? crypto.randomUUID(),
          questionId: question.questionId,
          topic: question.questionId,
          status: note.status,
          // Only a real answer may be yes, no or partial.
          value: note.status === 'answered' ? note.value : 'unknown',
          text: note.text,
          caveats: note.caveats,
          source: 'staff',
          observedAt: new Date().toISOString(),
          eligibleForSharing: false, // decided by the check after the call
        }
        call.findings[note.key] = finding
        this.emit({ type: 'finding', finding })
        this.note(`noted ${note.key}: ${finding.status}, ${finding.value}`, note.text)
      }
      this.desk.answersChanged()
    } catch (error) {
      // Not serious: every answer is worked out again after the call.
      call.missedNotes = true
      this.note(`notes failed: ${errorName(error)}`)
      this.desk.notesFailed(theirLine)
    } finally {
      call.openNotes = call.openNotes?.slice(1) ?? []
      this.save()
    }
  }

  /** Checks every answer and writes the summary. Returns false if it should be tried again. */
  private async review(call: StoredCall): Promise<boolean> {
    call.sealed = true
    this.save()
    if (!call.reviewed && !(await (this.results ?? this.check(call)))) return false
    this.desk.settle(call.findings)
    await this.forgetBooking(call)
    if (call.outcome === 'failed') this.setState('failed')
    else this.setState(call.outcome === 'declined' || call.outcome === 'do_not_call' ? 'declined' : 'complete')
    return true
  }

  /** The checks themselves. Their result is saved before anything is deleted. */
  private async check(call: StoredCall): Promise<boolean> {
    await this.notes
    await this.finishTranslations(call)
    const questions = this.questions(call)
    let review: Review | null = null
    const { booking } = call
    try {
      const [answers, table] = await Promise.allSettled([
        call.checkedAnswers ?? reviewCall(this.claude(45_000), this.env.OFFLINE_MODEL, questions, call.transcript, call.plan.readingLang),
        booking?.tapped && !booking.checked
          ? reviewBooking(this.claude(45_000), this.env.OFFLINE_MODEL, tableInWords(booking), booking.note, call.transcript, booking.since ?? 0)
          : undefined,
      ])
      if (booking && table.status === 'fulfilled' && table.value) booking.checked = table.value
      if (answers.status === 'fulfilled') review = call.checkedAnswers = answers.value
      const failed = [answers, table].find(({ status }) => status === 'rejected') as PromiseRejectedResult | undefined
      if (failed) throw failed.reason
    } catch (error) {
      console.error('Review failed:', errorName(error))
      call.reviewAttempts += 1
      this.save()
      if (call.reviewAttempts < MAX_REVIEW_ATTEMPTS) return false
    }
    const { findings, summary } = finalFindings(questions, call.transcript, review, new Date().toISOString(), call.plan.readingLang)
    // Only checked answers are left.
    call.findings = Object.fromEntries(findings.map((finding, index) => [questions[index]?.key, finding]))
    call.summaryText = summary
    if (booking) {
      const isNews = (quote: string) => !isOldNews(call.transcript, quote, booking.shownAt ?? 0)
      // Where the status differs, the text is ours ("we could not confirm this") and not news from staff.
      booking.news = review?.answers.filter(({ key, status, staff_quote }) => isNews(staff_quote) && call.findings[key]?.status === status).map(({ key }) => key)
    }
    call.revision += 1
    call.reviewed = true
    delete call.checkedAnswers
    for (const finding of findings) this.emit({ type: 'finding', finding })
    return true
  }

  /** Staff may have repeated the name or number in ways that no code can find. So everything said in the booking part goes. */
  private async forgetBooking(call: StoredCall): Promise<void> {
    if (!call.booking?.utterances.length) return
    const gone = new Set(call.booking.utterances)
    call.transcript = call.transcript.filter(({ id }) => !gone.has(id))
    call.history = []
    call.toolResults = []
    call.recent = []
    await this.events.eraseCaptions(call.booking.utterances)
    const log = await this.ctx.storage.list<LogLine>({ prefix: 'log:' })
    for (const [key, { at, event, booking }] of log) if (booking) void this.ctx.storage.put(key, { at, event })
    call.booking.utterances = []
    this.save()
  }

  // ---------- Live events for the browser ----------

  private emit(body: EventBody, keep = true): void {
    const call = this.call
    if (!call) return
    call.lastSeq += 1
    this.save()
    this.events.publish(
      { ...body, callId: call.callId, seq: call.lastSeq, at: new Date().toISOString() } as CallEvent,
      keep,
    )
  }

  private setState(state: CallState, statusDetail?: string): void {
    const call = this.call
    // "queued" can mean several things one after the other: waiting, and then dialling.
    if (!call || (call.state === state && call.statusDetail === statusDetail && state !== 'queued')) return
    const isNews = call.state !== state || state === 'queued'
    call.state = state
    if (statusDetail) call.statusDetail = statusDetail
    else delete call.statusDetail
    if (state === 'summarising' || isTerminalState(state)) call.endedAt ??= Date.now()
    if (isTerminalState(state)) {
      delete call.to
      this.desk.settle(call.findings) // also deletes the name, however the call ended
    }
    if (isNews) call.unreported = true
    const scheduledFor = call.ringAt && new Date(call.ringAt).toISOString()
    this.emit({ type: 'state', state, ...(statusDetail ? { statusDetail } : {}), ...(scheduledFor ? { scheduledFor } : {}) })
    if (isNews) {
      this.reporting = this.report(call)
      this.ctx.waitUntil(this.reporting)
    }
    if (isTerminalState(state)) this.events.closeAll() // this was the last event
  }

  /** Tells D1 about the latest state. Returns false if that failed, and the alarm tries again. */
  private reporting: Promise<boolean> | undefined
  private async report(call: StoredCall): Promise<boolean> {
    const { callId, lastSeq, revision, state, twilioCallSid } = call
    const { scheduledFor, startedAt, endedAt, findings, followUps, summaryText, booking } = await this.snapshot(call)
    try {
      await recordCall(this.env, {
        callId,
        lastSeq,
        revision,
        state,
        attempt: call.attempt,
        ...(scheduledFor ? { scheduledFor } : {}),
        ...(call.doNotCall ? { doNotCall: true } : {}),
        ...(twilioCallSid ? { twilioCallSid } : {}),
        ...(startedAt ? { startedAt } : {}),
        ...(endedAt ? { endedAt } : {}),
        ...(isTerminalState(state) ? { result: { findings, followUps, ...(summaryText ? { summaryText } : {}), ...(booking ? { booking } : {}) } } : {}),
      })
      if (call.state === state) call.unreported = false
      this.save()
      return true
    } catch (error) {
      console.error('Could not record the call:', errorName(error))
      return false
    }
  }

  private async snapshot(call: StoredCall): Promise<LiveCall> {
    const { state, lastSeq, revision, statusDetail, summaryText, ringAt, startedAt, endedAt } = call
    const time = (at: number) => new Date(at).toISOString()
    return {
      state,
      lastSeq,
      revision,
      captions: await this.events.captions(),
      findings: Object.values(call.findings),
      followUps: call.followUps.map(({ messageId, clientMessageId, text, status, reason }) => ({ messageId, clientMessageId, text, status, ...(reason ? { reason } : {}) })),
      ...(statusDetail ? { statusDetail } : {}),
      ...(summaryText ? { summaryText } : {}),
      ...(call.booking ? { booking: this.desk.view(call.booking) } : {}),
      ...(ringAt ? { scheduledFor: time(ringAt) } : {}),
      ...(startedAt ? { startedAt: time(startedAt) } : {}),
      ...(endedAt ? { endedAt: time(endedAt), captionsExpireAt: time(call.deleteAt) } : {}),
    }
  }

  /** Captions that are not final are sent but not saved. Final ones are translated, if the customer needs that. */
  private caption(utteranceId: string, speaker: Caption['speaker'], text: string, final: boolean, lang?: string): void {
    const call = this.call
    if (!call) return
    if (call.booking?.tapped && !call.booking.utterances.includes(utteranceId)) call.booking.utterances.push(utteranceId)
    const { yourName, yourNumber } = RESULT_WORDS[call.plan.readingLang]
    const original = text.replace(/\[NAME(_SPELLED)?\]/g, yourName).replaceAll('[PHONE]', yourNumber)
    const originalLang = lang ?? call.speaking
    const translating = !sameLanguage(originalLang, call.plan.readingLang) && /\p{L}/u.test(original)
    const translationStatus = translating ? 'pending' : 'not_needed'
    const caption: Caption = { utteranceId, final, speaker, original, originalLang, translationStatus }
    this.latestWords.set(utteranceId, original)
    this.emit({ type: 'caption', ...caption }, final)
    if (!final || !translating) return
    const job: Promise<void> = this.translateCaption(call, caption).finally(() => this.translations.delete(job))
    this.translations.add(job)
  }

  /** Sends the caption again with its translation. Our reply to staff never waits for this. */
  private async translateCaption(call: StoredCall, caption: Caption): Promise<void> {
    const { utteranceId, original } = caption
    const line = call.transcript.findIndex(({ id }) => id === utteranceId)
    const before = call.transcript.slice(0, line < 0 ? undefined : line).slice(-4).map(({ text }) => text)
    let result: Pick<Caption, 'translated' | 'translationStatus'> = { translationStatus: 'failed' }
    try {
      const reply = await translate(this.claude(8_000), this.env.CALL_MODEL, call.plan.readingLang, original, before)
      result = { translated: reply.translation, translationStatus: reply.uncertain ? 'uncertain' : 'ok' }
    } catch (error) {
      this.note(`translation failed: ${errorName(error)}`)
    }
    const stillTrue = (this.latestWords.get(utteranceId) ?? original) === original
    if (stillTrue && !isTerminalState(call.state)) this.emit({ type: 'caption', ...caption, ...result })
  }

  /** After a restart in the middle of a call, some translations may never have arrived. */
  private async finishTranslations(call: StoredCall): Promise<void> {
    await Promise.all(this.translations)
    const missing = (await this.events.captions()).filter(({ translationStatus }) => translationStatus === 'pending')
    await Promise.all(missing.map((caption) => this.translateCaption(call, caption)))
  }

  // ---------- Questions typed by the user ----------

  private fitToAsk(text: string): Promise<boolean> {
    return isFitToAsk(this.claude(5_000), this.env.CALL_MODEL, text)
  }

  private async addFollowUp(call: StoredCall, body: unknown): Promise<Response> {
    const request = FollowUpRequestSchema.safeParse(body)
    if (!request.success) return new Response('Invalid message', { status: 400 })
    const { clientMessageId, text } = request.data
    const known = call.followUps.find((followUp) => followUp.clientMessageId === clientMessageId)
    if (known) return followUpReply(known)
    const open = () => call.state === 'connected' && !call.outcome
    if (!open()) return new Response('The call is not connected', { status: 409 })
    if (call.followUps.length + this.checking.size >= MAX_FOLLOW_UPS) return new Response('Too many messages', { status: 429 })

    const check = async () => {
      const unfit = await whyUnfit(this.claude(5_000), this.env.CALL_MODEL, text)
      const label = `F${call.followUps.length + 1}`
      const followUp: TypedQuestion = { label, messageId: crypto.randomUUID(), clientMessageId, text, status: 'accepted' }
      call.followUps.push(followUp)
      // "failed" means that staff never hear it. The call may also have ended during the check.
      const reason = unfit ?? (open() ? undefined : 'call_over')
      this.setFollowUp(followUp, reason ? 'failed' : 'accepted', reason)
      this.save()
      this.note(`typed question ${label}: ${followUp.status}`, text)
      if (followUp.status === 'accepted') this.desk.questionTyped()
      return followUpReply(followUp)
    }
    let checking = this.checking.get(clientMessageId)
    if (!checking) {
      checking = check().finally(() => this.checking.delete(clientMessageId))
      this.checking.set(clientMessageId, checking)
    }
    return (await checking).clone()
  }

  private setFollowUp(followUp: TypedQuestion, status: FollowUpStatus, reason?: FollowUpReason): void {
    followUp.status = status
    if (reason) followUp.reason = reason
    this.emit({ type: 'message', messageId: followUp.messageId, status, ...(reason ? { reason } : {}) })
  }

  // ---------- Messages from Twilio ----------

  private openRelay(): Response {
    const { call } = this
    // Each attempt to ring has one connection.
    if (!call || call.ringAt || this.ctx.getWebSockets().some((socket) => this.isCurrent(socket))) {
      return new Response('Not expected', { status: 409 })
    }
    const { 0: client, 1: server } = new WebSocketPair()
    this.ctx.acceptWebSocket(server)
    // Cloudflare keeps this with the connection, also when it puts us to sleep.
    // It counts only after Twilio has told us which phone call it belongs to.
    server.serializeAttachment({ attempt: call.attempt } satisfies Connection)
    this.note('connected')
    return new Response(null, { status: 101, webSocket: client })
  }

  /** Does this connection belong to the attempt that is going on now? */
  private isCurrent(socket: WebSocket): boolean {
    const { attempt, callSid } = (socket.deserializeAttachment() ?? {}) as Partial<Connection>
    return callSid !== undefined && attempt === this.call?.attempt
  }

  /** Twilio's first message says which phone call this is. An earlier attempt can connect late. */
  private accept(socket: WebSocket, callSid: string): boolean {
    const { call } = this
    const { attempt } = (socket.deserializeAttachment() ?? {}) as Partial<Connection>
    if (!call || call.ringAt || attempt !== call.attempt || call.oldSids.includes(callSid)) return false
    if (this.ctx.getWebSockets().some((other) => other !== socket && this.isCurrent(other))) return false // one is enough
    if (callSid !== (call.twilioCallSid ??= callSid)) return false
    socket.serializeAttachment({ attempt, callSid } satisfies Connection)
    this.socket = socket
    return true
  }

  async webSocketMessage(socket: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    const message = parseRelayMessage(raw)
    const call = this.call
    if (message?.type === 'setup' && !this.accept(socket, message.callSid)) return socket.close()
    if (!this.isCurrent(socket)) return
    if (!call || call.sealed || call.ringAt || isTerminalState(call.state)) return // too late to count
    if (!message) return this.note('message not understood')
    const partial = message.type === 'prompt' && !message.last
    const secrets = this.desk.secrets()
    // An interruption can end in the middle of a name, so with a name its words stay out of the log.
    if (!partial) this.note(describe(message), secrets ? (message.type === 'interrupt' ? undefined : hide(spokenText(message) ?? '', secrets)) : spokenText(message))
    // The phone call is over. Last words still count, but nothing may start again.
    if (call.state === 'summarising' && message.type !== 'prompt' && message.type !== 'interrupt') return
    const ourVoice = message.type === 'info' && message.name === 'agentSpeaking'
    if (!ourVoice) this.askedIfThere = false
    // After "are you still there?", the sound of our own voice does not count as an answer.
    if (!this.askedIfThere) this.watchSilence(call)

    switch (message.type) {
      case 'setup':
        if (call.outcome) return this.sendToTwilio({ type: 'end' }) // the user ended it while it rang
        this.markConnected(call)
        return call.phoneIn ? this.explainDemo(call) : this.waitToIntroduce(call)
      case 'prompt':
        return this.staffSaid(call, message)
      case 'interrupt':
        return this.interrupted(call, message.utteranceUntilInterrupt.trim())
      case 'info':
        if (message.name === 'clientSpeaking') {
          clearTimeout(this.answerTimer)
          if (message.value === 'on') clearTimeout(this.introTimer)
          else {
            this.waitToIntroduce(call)
            this.answerAfterIntro(call)
          }
        }
        if (message.name === 'agentSpeaking') this.ourVoice(call, message.value === 'on')
        return
      case 'error':
        return this.fail(call, 'relay error')
      default:
        return
    }
  }

  async webSocketClose(socket: WebSocket, code: number): Promise<void> {
    socket.close()
    if (!this.call || !this.isCurrent(socket)) return // an earlier attempt, or it never said which call it was
    this.note(`connection closed, code ${code}`)
    this.socket = undefined
    if (this.call.state === 'queued') return // that attempt is already over
    // 1000 is a normal hang-up, by either side. Anything else is a broken connection.
    if (code !== 1000 && this.call.state === 'connected') this.call.outcome ??= 'failed'
    await this.finish(this.call)
  }

  async webSocketError(socket: WebSocket): Promise<void> {
    await this.webSocketClose(socket, 1006)
  }

  private async staffSaid(call: StoredCall, message: Extract<RelayMessage, { type: 'prompt' }>): Promise<void> {
    const secrets = this.desk.secrets()
    const text = secrets ? hide(message.voicePrompt.trim(), secrets) : message.voicePrompt.trim()
    if (!text) {
      if (message.last) dropAll(this.takeHeadStart())
      return
    }
    // Before and after the pretend call, nothing that the caller says is part of it.
    if (call.phoneIn && (call.outcome || Date.now() < (call.explainingUntil ?? 0))) return
    clearTimeout(this.keyTimer)
    if (!this.staffUtteranceId) this.utteranceBegan = Date.now()
    const utteranceId = (this.staffUtteranceId ??= crypto.randomUUID())
    const lang = LanguageTagSchema.safeParse(message.lang).data ?? call.speaking
    this.caption(utteranceId, 'staff', text, message.last, lang)
    if (!message.last) {
      this.lastPartialAt = Date.now()
      this.planHeadStart(call, { id: utteranceId, speaker: 'staff', text, lang })
      // The rest of this sentence is still to come, so what they said during our introduction waits again.
      this.answerAfterIntro(call)
      return
    }
    // How long Twilio waited to be sure that they had finished. The rest of a pause is ours, and is in the log already.
    if (this.lastPartialAt) this.note(`their last new word came ${Date.now() - this.lastPartialAt} ms before that`)
    this.lastPartialAt = undefined
    this.staffUtteranceId = undefined
    const { headStarts } = this
    const head = this.takeHeadStart()
    if (headStarts && !head) this.note(`head start: none running at the end, after ${headStarts}`)
    call.transcript.push({ id: utteranceId, speaker: 'staff', text, lang })
    // Our own speech that they cut off may be added below, after this line.
    const theirLine = call.transcript.length
    this.save()
    const talking = call.state === 'connected' && !call.outcome
    if (!talking) head?.thought.drop() // last words are still noted
    if (talking && call.history.length === 0) return this.firstWords(call, text)
    if (talking && call.holdUntil) {
      delete call.holdUntil
      this.setState('connected', 'Asking questions')
      this.watchSilence(call)
    }
    if (talking && !call.person && (await this.menuAfterAll(call, text))) return
    if (talking && this.introducing) {
      this.saidDuringIntro.push(text)
      return
    }
    if (talking) call.person = true
    this.desk.staffSpoke()
    this.stopTurn()
    this.confirmAsked(call)
    const heardSoFar = structuredClone(call.transcript)
    call.openNotes = [...(call.openNotes ?? []), theirLine]
    this.save()
    this.notes = this.notes.then(() => this.writeNotes(call, heardSoFar, theirLine, head))
    // Last words during our goodbye are still noted, but not answered.
    await Promise.all([talking ? this.reply(call, this.withEarlierWords(text), head) : undefined, this.notes])
  }

  // ---------- A head start ----------

  /** Staff may have said their last word. If no other word comes, begin. */
  private planHeadStart(call: StoredCall, line: TranscriptLine): void {
    const words = sameWords(line.text)
    if (words === this.headStartWords) return
    dropAll(this.headStart)
    this.headStart = undefined
    clearTimeout(this.headStartTimer)
    this.headStartWords = words
    if (this.headStarts >= (call.booking?.tapped ? MAX_EARLY_STARTS_BOOKING : MAX_EARLY_STARTS)) return
    this.headStartTimer = setTimeout(() => this.startEarly(call, line, words), EARLY_AFTER_MS)
  }

  /** Their sentence is over, or the call is. Whoever takes it, uses it or drops it. */
  private takeHeadStart(): HeadStart | undefined {
    const head = this.headStart
    clearTimeout(this.headStartTimer)
    this.headStart = undefined
    this.headStartWords = ''
    this.headStarts = 0
    return head
  }

  /** Asks Claude what we would ask if these were all their words. Changes nothing in the call. */
  private startEarly(call: StoredCall, line: TranscriptLine, words: string): void {
    // Only in the plain part of a conversation. Anywhere else, their last word changes more than the transcript.
    if (call !== this.call || call.state !== 'connected' || call.outcome || !call.person || call.history.length === 0) return
    if (this.turn || this.introducing || this.deciding || this.saidDuringIntro.length || this.desk.waiting) return
    // A typed question counts as asked only when staff have finished.
    if (call.recent[0]?.asked.length || call.followUps.some(({ status }) => status === 'accepted')) return
    const secrets = this.desk.secrets()
    if (secrets && mayEndInSecret(line.text, secrets)) return
    this.headStarts += 1
    const { openNotes } = call
    call.transcript.push(line)
    call.openNotes = [...(openNotes ?? []), call.transcript.length]
    try {
      const questions = this.questions(call)
      const transcript = structuredClone(call.transcript)
      const stop = new AbortController()
      const notes = takeNotes(this.claude(15_000), this.env.CALL_MODEL, questions, transcript, call.plan.readingLang, stop.signal)
      notes.catch(() => undefined)
      const thought = this.think(call, this.statusNote(call, this.desk.needsNotes), this.withWords(call, line.text))
      this.headStart = { words, startedAt: Date.now(), talk: this.talkKey(call), thought, asked: this.noteKey(questions, transcript), notes, dropNotes: () => stop.abort() }
    } catch (error) {
      // We only lose time: the answer begins when they have finished.
      this.note(`head start failed: ${errorName(error)}`)
    } finally {
      call.transcript.pop()
      if (openNotes) call.openNotes = openNotes
      else delete call.openNotes
    }
  }

  /** Everything that a reply rests on, apart from the last words of staff and the note that goes with them. */
  private talkKey(call: StoredCall): string {
    return JSON.stringify([call.history, call.toolResults, call.booking?.tapped === true, this.instructions(call)])
  }

  private noteKey(questions: QuestionToCheck[], transcript: TranscriptLine[]): string {
    return JSON.stringify([questions, transcript.map(({ speaker, text }) => [speaker, sameWords(text)])])
  }

  private withWords(call: StoredCall, text: string): Anthropic.MessageParam[] {
    return [...call.history, { role: 'user', content: [...call.toolResults, { type: 'text', text }] }]
  }

  // ---------- The conversation ----------

  /** Somebody or something answered. A recording must not get our introduction. */
  private async firstWords(call: StoredCall, text: string): Promise<void> {
    clearTimeout(this.introTimer)
    // The end of a menu that we have already answered.
    if (this.utteranceBegan < this.keyPressedAt) return
    this.greeting.push(text)
    const heard = this.greeting.join(' ')
    if (!call.phoneIn && (call.inMenu || this.deciding || mayBeRecording(heard, call.machine === true))) {
      const decision = (this.deciding = ++this.decisions)
      const { who, digits } = await whoAnswered(this.claude(4_000), this.env.CALL_MODEL, heard)
      if (this.deciding !== decision) return // more was said since then, and that is being checked
      this.deciding = 0
      this.note(`answered by a ${who}`)
      if (call.state !== 'connected' || call.outcome || call.history.length > 0) return
      if (who === 'voicemail') return this.leaveMachine(call)
      if (who !== 'person') {
        if (who === 'recording') this.greeting = []
        return this.listenToMenu(call, digits, who === 'recording' ? heard : '')
      }
      call.inMenu = false
      this.setState('connected', 'Asking questions')
    }
    this.introduce(call, heard)
  }

  /**
   * "Welcome to Casa Lima.", and then a pause: that sounds like a person, so we introduce ourselves to a recording.
   * So keep checking until somebody has answered us. True if it is a recording, or if more was said during the check.
   */
  private async menuAfterAll(call: StoredCall, text: string): Promise<boolean> {
    this.greeting.push(text)
    if (!this.deciding && !call.machine && !soundsRecorded(text)) return false
    const decision = (this.deciding = ++this.decisions)
    // If more is said during the check, both are answered together, in this order.
    this.saidDuringIntro.push(text)
    const { who, digits, failed } = await whoAnswered(this.claude(4_000), this.env.CALL_MODEL, this.greeting.join(' '))
    if (this.deciding !== decision) return true
    this.deciding = 0
    if (call.state !== 'connected' || call.outcome) return true
    if (who === 'person' || failed) {
      this.saidDuringIntro.pop() // these words are answered now
      return false
    }
    this.note(`answered by a ${who} after all`)
    if (who === 'voicemail') return this.leaveMachine(call), true
    this.stopTurn()
    clearTimeout(this.answerTimer)
    // Any new text cuts off our introduction.
    if (this.introducing) this.sendToTwilio({ type: 'text', token: ' ', last: true, lang: call.speaking })
    this.introducing = false
    this.saidDuringIntro = []
    call.history = []
    call.toolResults = []
    if (who === 'recording') this.greeting = []
    this.listenToMenu(call, digits)
    return true
  }

  /** Says nothing until a person speaks. A menu can come in pieces, so we keep what we heard. */
  private listenToMenu(call: StoredCall, digits: string, heard = ''): void {
    call.inMenu = true
    this.welcome = onlyWelcome(heard) ? heard : ''
    this.setState('connected', 'Navigating phone menu')
    this.watchSilence(call)
    if (!digits) return
    const press = () => {
      if (call.state !== 'connected' || call.outcome || call.history.length > 0) return
      if (this.pressKeys(call, digits)) return this.leaveMachine(call)
      this.greeting.push(`(We pressed ${digits}.)`)
      this.watchSilence(call)
    }
    // Right after a key, we mostly hear the rest of the same menu. So wait, and press only if nothing more is said.
    const wait = this.keyPressedAt + SAME_MENU_MS - Date.now()
    if (wait <= 0) return press()
    clearTimeout(this.keyTimer)
    this.keyTimer = setTimeout(press, wait)
  }

  /** Returns a message for Claude if that is too many. */
  private pressKeys(call: StoredCall, digits: string): string | undefined {
    if (call.keyPresses >= MAX_KEY_PRESSES) return 'You have pressed enough keys. Call end_call with "voicemail".'
    call.keyPresses += 1
    this.keyPressedAt = Date.now()
    this.sendToTwilio({ type: 'sendDigits', digits })
    this.note('pressed keys', digits)
    return undefined
  }

  /** Hangs up without a message. */
  private leaveMachine(call: StoredCall): void {
    call.outcome = 'voicemail'
    this.stopTurn()
    this.setState('ending')
    this.hangUpIn(0)
  }

  /** Twilio listens to the first seconds of the call and tells us if it sounds like a machine. */
  private machineNews(call: StoredCall, { answeredBy, callSid }: z.infer<typeof AmdSchema>): Response {
    const isThisAttempt = !callSid || !call.twilioCallSid || callSid === call.twilioCallSid
    if (isThisAttempt && call.state === 'connected' && !call.outcome) {
      this.note(`Twilio says: ${/^[a-z_]{1,30}$/.test(answeredBy) ? answeredBy : 'unknown'}`)
      if (answeredBy === 'fax') this.leaveMachine(call)
      // It is often wrong about a long greeting. So this alone never ends a call.
      if (answeredBy.startsWith('machine')) {
        call.machine = true
        this.save()
        // Say nothing until we have heard who it is.
        clearTimeout(this.introTimer)
        this.watchSilence(call)
      }
    }
    return new Response(null, { status: 204 })
  }

  /** Has anybody spoken since our introduction? */
  private heardAnyone(call: StoredCall): boolean {
    const lines = call.transcript.slice(call.before.lines)
    const introduced = lines.findIndex(({ speaker }) => speaker === 'assistant')
    return lines.slice(introduced + 1).some(({ speaker }) => speaker === 'staff')
  }

  /** Staff normally speak first. If nobody does, we do. */
  private waitToIntroduce(call: StoredCall): void {
    clearTimeout(this.introTimer)
    if (call.history.length > 0 || call.inMenu || call.machine || this.deciding) return
    const wait = call.phoneIn ? SPEAK_FIRST_DEMO_MS : SPEAK_FIRST_AFTER_MS
    this.introTimer = setTimeout(() => this.introduce(call, '(Nobody has spoken yet.)'), explaining(call) + wait)
  }

  // ---------- Only in the phone-in demo: before and after the pretend call ----------

  /** For the caller, and not part of the pretend call. So it is not in the captions, and the checks do not see it. */
  private tell(text: string): void {
    this.heardOurVoice = false
    this.sendToTwilio({ type: 'text', token: text, last: true, lang: 'en-GB', interruptible: false })
    this.note('told the caller', text)
  }

  private explainDemo(call: StoredCall): void {
    call.explainingUntil = Date.now() + PHONE_IN.welcome.length * SLOWEST_MS_PER_LETTER
    call.overdueAt = Date.now() + this.demoSeconds() * 1000
    this.save()
    this.tell(PHONE_IN.welcome)
    if (call.twilioCallSid) {
      const limited = limitCall(this.env, call.twilioCallSid, this.demoSeconds() + 30)
      this.ctx.waitUntil(limited.catch((error: unknown) => this.note(`Twilio set no limit: ${errorName(error)}`)))
    }
    this.waitToIntroduce(call)
    this.watchSilence(call)
  }

  private explanationOver(call: StoredCall): void {
    if (!call.explainingUntil) return
    delete call.explainingUntil
    this.save()
    this.waitToIntroduce(call)
  }

  /** The real check of the answers, while the caller waits. Then they hear what the customer would see. */
  private async readResults(call: StoredCall, restarted = false): Promise<void> {
    if (!restarted) this.tell(PHONE_IN.checking)
    const check = call.reviewed ? Promise.resolve(true) : this.check(call).catch(() => false)
    this.results = check
    // After a failure, the normal check after the call tries again.
    void check.then((done) => (this.results = done ? check : undefined))
    let timer: Timer
    const tooLong = new Promise<boolean>((resolve) => (timer = setTimeout(() => resolve(false), RESULTS_WITHIN_MS)))
    const checked = await Promise.race([check, tooLong])
    clearTimeout(timer)
    if (call.state !== 'connected') return // they have hung up
    const result = checked ? `${PHONE_IN.results} ${resultAloud(call)}` : PHONE_IN.slow
    const words = `${result} ${PHONE_IN.end}`
    this.tell(words)
    // Our voice may still be on from "one moment", and Twilio says nothing when this follows it. `reading.from` keeps an early end from counting.
    this.heardOurVoice = true
    const now = Date.now()
    // "One moment, please" may still be going on, so its end must not look like the end of this.
    const until = now + (PHONE_IN.checking.length + words.length) * SLOWEST_MS_PER_LETTER + GIVE_UP_AFTER_MS
    call.reading = { from: now + words.length * FASTEST_MS_PER_LETTER, until }
    this.setState('ending')
    this.hangUpIn(until - now)
  }

  /** After a restart: if staff are still waiting for an answer, give it now. */
  private pickUp(): void {
    const { call } = this
    if (!call || call.state !== 'connected' || call.outcome || this.turn) return
    if (call.history.length === 0) this.waitToIntroduce(call)
    else if (call.history.at(-1)?.role === 'user') void this.reply(call)
  }

  /** Makes sure that a call never stays silent for ever. Runs again after every sign of life from staff. */
  private watchSilence(call: StoredCall): void {
    clearTimeout(this.silenceTimer)
    const after = (delay: number, next: () => void) => {
      this.silenceTimer = setTimeout(() => {
        if (call.state !== 'connected' || call.outcome || this.turn) return
        next()
      }, delay)
    }
    if (call.history.length === 0) {
      // Never introduce ourselves to a recording. Without a person, hang up.
      if (this.welcome && !this.deciding && !call.machine) {
        return after(WELCOME_SILENCE_MS, () => {
          call.inMenu = false
          this.greeting = [this.welcome]
          this.setState('connected', 'Asking questions')
          this.introduce(call, this.welcome)
        })
      }
      if (call.inMenu || this.deciding) return after(MENU_SILENCE_MS, () => this.leaveMachine(call))
      if (call.machine) return after(MACHINE_SILENCE_MS, () => this.leaveMachine(call))
      return after(CHECK_SILENCE_MS + explaining(call), () => this.introduce(call, '(Nobody has spoken yet.)'))
    }
    if (call.machine && !this.introducing && !this.heardAnyone(call)) {
      return after(MACHINE_SILENCE_MS, () => this.leaveMachine(call))
    }
    // While the diner decides, silence is normal. The offer has its own clock.
    if (this.desk.waiting && !call.holdUntil) return
    const { stillThere, goodbye } = PHRASES[call.speaking]
    const ask = () => {
      this.askedIfThere = true
      call.history.push({ role: 'assistant', content: stillThere })
      this.sayFixed(call, stillThere)
    }
    const leave = () => {
      call.outcome = 'staff_ended'
      this.sayFixed(call, goodbye)
      this.afterGoodbye(call, goodbye)
    }
    if (call.holdUntil) {
      // Noises in the kitchen start this again, but the end of the hold does not move.
      const left = call.holdUntil - Date.now()
      if (this.askedOnHold) return after(Math.max(left, 0), leave)
      return after(Math.max(left - LAST_CHANCE_MS, 0), () => {
        this.askedOnHold = true
        ask()
        after(LAST_CHANCE_MS, leave)
      })
    }
    after(CHECK_SILENCE_MS, () => {
      ask()
      after(END_SILENCE_MS - CHECK_SILENCE_MS, leave)
    })
  }

  /** The fixed introduction. It cannot be interrupted, because staff must hear that this is a machine. */
  private introduce(call: StoredCall, greeting: string): void {
    clearTimeout(this.introTimer)
    if (call.history.length > 0 || call.outcome) return
    delete call.explainingUntil
    this.greeting.push('(We introduced ourselves.)')
    const text = introduction(call.plan, call.speaking)
    call.history.push({ role: 'user', content: greeting }, { role: 'assistant', content: text })
    this.introducing = true
    this.sayFixed(call, text, false)
    // Normally Twilio tells us when our voice stops. This is in case it does not.
    clearTimeout(this.answerTimer)
    this.answerTimer = setTimeout(() => this.introductionOver(call), text.length * 80)
    this.watchSilence(call)
  }

  private introductionOver(call: StoredCall): void {
    if (!this.introducing) return
    this.introducing = false
    this.watchSilence(call)
    this.answerAfterIntro(call)
  }

  /** Staff spoke during our introduction. If they add nothing now, answer what they said then. */
  private answerAfterIntro(call: StoredCall): void {
    if (this.introducing || this.deciding || this.saidDuringIntro.length === 0) return
    clearTimeout(this.answerTimer)
    const onlyHello = this.saidDuringIntro.every((text) => HELLO.test(text))
    this.answerTimer = setTimeout(() => {
      if (call.state !== 'connected' || call.outcome || this.turn || this.deciding) return
      const nothingMore = '(Nothing more yet. They have now heard your whole introduction, so repeat none of it. Ask in a few words if you may go on.)'
      void this.reply(call, this.withEarlierWords(nothingMore))
    }, onlyHello ? AFTER_HELLO_MS : AFTER_INTRO_MS)
  }

  private withEarlierWords(text: string): string {
    clearTimeout(this.answerTimer)
    const earlier = this.saidDuringIntro.splice(0).join(' ')
    return earlier ? `(While you were introducing yourself, staff said: ${JSON.stringify(earlier)} Since then:) ${text}` : text
  }

  /** The introduction cannot be interrupted by staff, but our own code can stop it. */
  private sayFixed(call: StoredCall, text: string, interruptible = true): void {
    call.recent = []
    this.heardOurVoice = false
    this.sendToTwilio({ type: 'text', token: text, last: true, lang: call.speaking, interruptible, ...(interruptible ? {} : { preemptible: true }) })
    this.recordSpeech(call, { utteranceId: crypto.randomUUID(), text })
  }

  private recordSpeech(call: StoredCall, { utteranceId, text }: Pick<Speech, 'utteranceId' | 'text'>): void {
    call.transcript.push({ id: utteranceId, speaker: 'assistant', text, lang: call.speaking })
    this.caption(utteranceId, 'assistant', text, true)
    this.note('said', text)
  }

  /** Facts that change during the call. Sent with each request, but not kept in the history. */
  private statusNote(call: StoredCall, nothingNew = false): string {
    const { name } = PHRASES[call.speaking]
    const lines = [`It is now ${localTime(Date.now(), call.timeZone)} at the restaurant.`]
    const next = call.followUps.find(({ status }) => status === 'accepted')
    if (next) lines.push(`The customer typed a question. Ask it in this turn, in ${name}: [${next.label}] ${JSON.stringify(next.text)}`)
    if (this.interruptedAfter !== undefined) {
      lines.push(`Staff interrupted you. They heard only this: ${JSON.stringify(this.interruptedAfter)}`)
    }
    const booking = this.desk.statusNote(nothingNew)
    const wrapUp = this.limit(call) - Date.now() < WRAP_UP_BEFORE_END_MS && !this.desk.waiting
    // Too late to begin with a table, but a booking that has begun still counts.
    if (booking && !(wrapUp && call.booking?.status === 'requested')) lines.push(booking)
    if (wrapUp) {
      lines.push('Less than a minute is left. Thank staff, say goodbye and call end_call with "staff_ended" now.')
    }
    return lines.join('\n')
  }

  private claude(timeout: number): Anthropic {
    return new Anthropic({ apiKey: this.env.ANTHROPIC_API_KEY, maxRetries: 1, timeout })
  }

  /** Asks Claude for the next words. They wait until `listen` is called. */
  private think(call: StoredCall, status: string, messages: Anthropic.MessageParam[]): Thought {
    const careful = call.booking?.tapped === true
    const stream = this.claude(GIVE_UP_AFTER_MS * 2).messages.stream({
      model: careful ? this.env.BOOKING_MODEL : this.env.CALL_MODEL,
      max_tokens: careful ? 4000 : 1000,
      // Measured on 19 Dec 2026: the first words take about 0.4 s like this, and over 1 s with thinking on.
      // While booking it may think, at the lowest effort. Without that, Sonnet said its reasoning aloud to staff.
      // Measured again on 22 Dec: Haiku is 0.5 s faster there, but asked for the name twice and turned staff's offer down.
      thinking: { type: careful ? 'adaptive' : 'disabled' },
      output_config: { effort: 'low' },
      system: [{ type: 'text', text: this.instructions(call), cache_control: { type: 'ephemeral' } }],
      tools: call.booking ? [...TOOLS, ...BOOKING_TOOLS] : TOOLS,
      messages: [...messages, { role: 'system', content: status }],
    })
    const pieces: string[] = []
    let listener: ((piece: string) => void) | undefined
    const thought: Thought = {
      status,
      finished: stream.finalMessage(),
      listen: (hear) => {
        listener = hear
        pieces.splice(0).forEach(hear)
      },
      drop: () => stream.abort(),
    }
    // Thinking is progress too, although nobody hears it.
    stream.on('streamEvent', () => thought.onProgress?.())
    stream.on('text', (piece) => {
      if (listener) listener(piece)
      else pieces.push(piece)
    })
    // Nobody may be waiting for it when it fails. Whoever does wait still hears about it.
    thought.finished.catch(() => (thought.failed = true))
    return thought
  }

  /** Staff have finished speaking: get Claude's answer and speak it while it is being written. */
  private async reply(call: StoredCall, staffText?: string, head?: HeadStart): Promise<void> {
    const turn = new AbortController()
    this.turn = turn
    const startedAt = Date.now()
    const sameTalk = head !== undefined && staffText !== undefined && !head.thought.failed && sameWords(staffText) === head.words && this.talkKey(call) === head.talk
    if (staffText !== undefined) {
      call.history = this.withWords(call, staffText)
      call.toolResults = []
    }
    this.save()
    this.heardOurVoice = false
    const speech: Speech = { utteranceId: crypto.randomUUID(), text: '', saved: 0, complete: false, asked: [] }
    this.speech = speech
    this.staySilent = this.mustSpeak = false
    let saidWait = false

    // If Claude is slow, say "one moment". If it stays silent, apologise and hang up.
    const filler = setTimeout(() => {
      this.sendToTwilio({ type: 'text', token: `${PHRASES[call.speaking].wait} `, last: false, lang: call.speaking })
      saidWait = true
      this.note('slow reply: said one moment')
    }, this.desk.secrets() ? FILLER_WHILE_BOOKING_MS : FILLER_AFTER_MS)
    let giveUp: Timer
    const progress = () => {
      clearTimeout(giveUp)
      giveUp = setTimeout(() => this.fail(call, 'timeout'), GIVE_UP_AFTER_MS)
    }
    progress()

    // Twilio must be told which piece is the last one, so each piece waits for the next.
    let held = ''
    const speak = (piece: string, last: boolean) => {
      if (held) this.sendToTwilio({ type: 'text', token: held, last, lang: call.speaking })
      speech.text += held
      held = piece
    }

    // Claude writes a label such as [F1] where it asks a typed question. That is how we know it was asked.
    const removeLabels = labelRemover()
    /** We asked the model to look again if there is really no table. What it writes next waits until we know if it is meant for staff. */
    let lookedAgain = false
    let saidGoodbye = false
    /** From now on, this thought lives and dies with our turn. */
    const use = (thought: Thought): Thought => {
      thought.onProgress = () => {
        if (!turn.signal.aborted) progress()
      }
      if (turn.signal.aborted) thought.drop()
      else turn.signal.addEventListener('abort', thought.drop, { once: true })
      return thought
    }
    const think = (status: string) => use(this.think(call, status, call.history))

    try {
      // While we book, the reply must know the notes about what staff just said. Usually they change nothing.
      // So Claude starts at once, as if they do. Not a word of it is used until we know: if they do change
      // something, it is thrown away and Claude is asked again.
      // Often it could begin even earlier, before Twilio was sure that staff had finished.
      const { needsNotes } = this.desk
      const expected = this.statusNote(call, needsNotes)
      const ahead = head && sameTalk && head.thought.status === expected ? head.thought : undefined
      if (head) {
        // Without their words. It tells us from real calls if we are too strict.
        const onlyLetters = (text: string) => text.replace(/[^\p{L}\p{N}]/gu, '').toLowerCase()
        const why = sameWords(staffText ?? '') === head.words ? 'something else changed' : onlyLetters(staffText ?? '') === onlyLetters(head.words) ? 'other punctuation' : 'other words'
        this.note(ahead ? `head start: ${startedAt - head.startedAt} ms` : `head start: not used, ${why}`)
      }
      if (!ahead) head?.thought.drop()
      const early = ahead ? use(ahead) : needsNotes ? think(expected) : undefined
      await this.desk.beforeReply()
      if (turn.signal.aborted) return
      for (let round = 1; ; round++) {
        let newRound = true
        let waiting = ''
        const status = this.statusNote(call)
        const guessed = round === 1 && early?.status === status
        if (round === 1 && early && !guessed) {
          early.drop()
          this.note('the notes changed something: thought again')
        }
        const thought = guessed && early ? early : think(status)
        const say = (piece: string) => {
          const { words, labels } = removeLabels(piece)
          const soFar = speech.text.length + held.length
          const space = newRound && soFar ? ' ' : ''
          for (const { label, at } of labels) speech.asked.push({ label, from: soFar + space.length + at })
          if (!words) return
          if (!speech.text && !held) {
            clearTimeout(filler)
            this.note(`first words ready after ${Date.now() - startedAt} ms`)
          }
          newRound = false
          speak(space + words, false)
          // Show each sentence as soon as it is complete.
          if (/[.?!]\s*$/.test(speech.text)) this.caption(speech.utteranceId, 'assistant', speech.text, false)
        }
        thought.listen((piece) => {
          if (turn.signal.aborted) return
          if (lookedAgain) waiting += piece
          else say(piece)
        })
        const reply = await thought.finished
        if (turn.signal.aborted) return
        if (reply.stop_reason === 'refusal' || reply.stop_reason === 'max_tokens') throw new Error(reply.stop_reason)
        progress()

        this.interruptedAfter = undefined
        // Thinking may only be sent back if nothing before it has changed, but our notes change with every turn. So it is not kept.
        // If there is still no table, staff only need a goodbye. The model used that moment to explain itself to them.
        const silent = lookedAgain && reply.content.some((block) => block.type === 'tool_use' && reportsFull(block))
        const content: Anthropic.ContentBlockParam[] = reply.content.filter(({ type }) => type !== 'thinking' && type !== 'redacted_thinking' && !(silent && type === 'text'))
        if (silent && !saidGoodbye) {
          const text = PHRASES[call.speaking].goodbye
          say(text)
          content.unshift({ type: 'text', text })
        } else if (waiting && !silent) say(waiting)
        if (content.length === 0) throw new Error('empty reply')
        call.history.push({ role: 'assistant', content })
        if (!newRound) speech.historyIndex = call.history.length - 1
        const refused = this.useTools(call, reply.content, round < 3)
        lookedAgain ||= refused && reply.content.some((block) => block.type === 'tool_use' && reportsFull(block))
        saidGoodbye ||= refused && (speech.text || held) !== '' && reply.content.some((block) => block.type === 'tool_use' && block.name === 'end_call')
        const done = call.outcome !== undefined || this.staySilent || ((speech.text || held) !== '' && !refused)
        // The goodbye came in an earlier round, so nothing follows now. Twilio must still hear that the speech is over.
        if (saidGoodbye && done && !held) this.sendToTwilio({ type: 'text', token: ' ', last: true, lang: call.speaking })
        // "One moment" was the start of a speech. End it, because what follows is silence or another language.
        if (saidWait && !speech.text && !held) {
          this.sendToTwilio({ type: 'text', token: ' ', last: true, lang: call.speaking })
          saidWait = false
        }
        speak('', done)
        speech.saved = speech.text.length
        this.save()

        // Usually Claude speaks and saves in one go. Then the results can wait for the next thing staff say.
        if (done) break
        if (call.toolResults.length === 0 || round === 4) throw new Error('nothing to say')
        call.history.push({ role: 'user', content: call.toolResults })
        call.toolResults = []
      }
      speech.complete = true
      this.endSpeech(call, speech)
      if (call.outcome === 'voicemail') this.leaveMachine(call)
      else if (call.outcome) {
        const { goodbye } = PHRASES[call.speaking]
        if (!speech.text) this.sayFixed(call, goodbye)
        this.afterGoodbye(call, speech.text || goodbye)
      }
    } catch (error) {
      if (!turn.signal.aborted) this.fail(call, errorName(error))
    } finally {
      clearTimeout(filler)
      clearTimeout(giveUp)
      if (this.turn === turn) this.turn = undefined
    }
  }

  private instructions(call: StoredCall): string {
    const answered = plannedQuestions(call.plan).filter((id) => call.before.findings[id]?.status === 'answered')
    return callInstructions(call.plan, call.speaking, call.talked, answered, call.booking !== undefined, call.phoneIn)
  }

  private endSpeech(call: StoredCall, speech: Speech): void {
    this.speech = undefined
    if (!speech.text) return
    call.recent = [speech, ...call.recent].slice(0, 2)
    this.recordSpeech(call, speech)
  }

  /** Stops Claude if it is still writing, and keeps what has already been spoken. */
  private stopTurn(): void {
    const { turn, speech, call } = this
    this.turn = undefined
    if (!turn || !call) return
    turn.abort()
    if (!speech) return
    const unsaved = speech.text.slice(speech.saved)
    if (unsaved.trim()) {
      call.history.push({ role: 'assistant', content: unsaved })
      speech.historyIndex = call.history.length - 1
    }
    this.endSpeech(call, speech)
  }

  /** Staff spoke over the agent: forget the words they did not hear. */
  private interrupted(call: StoredCall, heardWords: string): void {
    const secrets = this.desk.secrets()
    // The report can arrive after we have started the next reply. So find the speech that these words belong to.
    const current = this.speech?.text ? [this.speech] : []
    const speeches = [...current, ...call.recent]
    const [newest] = speeches
    // Until our voice has started again, staff can only have cut off the older one.
    if (!this.heardOurVoice) speeches.reverse()
    const speech = heardWords
      ? (speeches.find(({ text }) => heardOf(text, heardWords, secrets) !== undefined) ??
        // No match. If one of them has a name in it, these words may be that name.
        (secrets && speeches.find(({ text }) => fill(text, undefined) !== text)) ??
        speeches[0])
      : (speeches.find(({ voiced }) => !voiced) ?? newest) // they heard nothing, so our voice had not started on it
    if (!speech) return
    if (speech === this.speech) this.stopTurn()
    const heard = heardOf(speech.text, heardWords, secrets) ?? beforeSecrets(speech.text, heardWords, secrets)
    this.confirmAsked(call, speech, heard.length)
    call.recent = call.recent.filter((other) => other !== speech)
    this.interruptedAfter = heard
    const line = call.transcript.find(({ id }) => id === speech.utteranceId)
    if (line) line.text = heard
    // Claude does not accept an empty message, so words nobody heard become "...".
    const shown = `${heard.replace(/[.…]+$/, '')}...`
    // The screen explains an empty caption in words.
    this.caption(speech.utteranceId, 'assistant', heard && shown, true, line?.lang)

    const message = speech.historyIndex === undefined ? undefined : call.history[speech.historyIndex]
    if (message) {
      const tools = typeof message.content === 'string' ? [] : message.content.filter(({ type }) => type !== 'text')
      message.content = [{ type: 'text', text: shown }, ...tools]
    }
    this.save()
  }

  /** Typed questions that staff have heard are "spoken". If staff cut one off, it waits to be asked again. */
  private confirmAsked(call: StoredCall, speech = call.recent[0], heard = Infinity): void {
    for (const { label, from } of speech?.asked ?? []) {
      const followUp = call.followUps.find((known) => known.label === label)
      if (!speech || !followUp || followUp.status === 'failed') continue
      // The question runs to the next question mark. A missing last letter or two does not matter.
      const length = speech.text.slice(from).search(/[?]/)
      const end = length < 0 ? speech.text.trimEnd().length : from + length
      const sent = length >= 0 || (speech.complete && end > from)
      const status = sent && Math.min(heard, speech.text.length) >= end - 2 ? 'spoken' : 'accepted'
      if (followUp.status !== status) this.setFollowUp(followUp, status)
    }
  }

  /** Runs the tools Claude asked for. Returns true if any was refused, so Claude must hear about it now. `mayAskAgain`: there is time for another try. */
  private useTools(call: StoredCall, blocks: Anthropic.ContentBlock[], mayAskAgain: boolean): boolean {
    let refused = false
    let reportRefused = false
    this.desk.staffMustAnswer = false
    const words = blocks.map((block) => (block.type === 'text' ? block.text : '')).join(' ').trim()
    const speaks = words !== ''
    // When it asks staff to hold, it sometimes also says that it is on hold itself. Then the diner's answer would wait for staff.
    const asksDiner = blocks.some((block) => block.type === 'tool_use' && ['ask_customer', 'propose_change'].includes(block.name))
    // Hanging up comes last, whatever order Claude wrote them in. Otherwise the call ends before a refused booking is put right.
    const hangsUp = (block: Anthropic.ContentBlock) => Number(block.type === 'tool_use' && block.name === 'end_call')
    for (const block of [...blocks].sort((a, b) => hangsUp(a) - hangsUp(b))) {
      if (block.type !== 'tool_use') continue
      const problem =
        reportRefused && mayAskAgain && block.name === 'end_call' && EndCallSchema.safeParse(block.input).data?.outcome === 'completed'
          ? 'Do not hang up yet: finish_booking was refused. Do first what it says there.'
          : asksDiner && block.name === 'hold'
            ? undefined
            : this.useTool(call, block.name, block.input, words)
      if (block.name === 'finish_booking' && problem) reportRefused ||= this.desk.reportOpen
      if (block.name === 'switch_language') this.mustSpeak = !problem
      else if (speaks) this.mustSpeak = false
      // After a question to staff, the agent waits for them instead of talking on.
      if (problem && !(speaks && this.desk.staffMustAnswer)) refused = true
      this.note(`tool ${block.name}${problem ? ' refused' : ''}`, JSON.stringify(block.input))
      call.toolResults.push({
        type: 'tool_result',
        tool_use_id: block.id,
        // After a refusal the model writes again at once, and it must not explain itself to staff.
        content: problem ? `${problem} (Staff cannot hear this. Every word that you write next is spoken to them.)` : 'Done.',
        is_error: problem !== undefined,
      })
    }
    return refused
  }

  /** Returns a message for Claude if the tool call was refused. */
  private useTool(call: StoredCall, name: string, rawInput: unknown, words: string): string | undefined {
    const speaks = words !== ''
    if (name === 'end_call') {
      const input = EndCallSchema.safeParse(rawInput)
      if (!input.success) return 'That input is not valid.'
      if (input.data.outcome === 'do_not_call') {
        // This wins over everything else.
        call.doNotCall = true
        call.outcome = 'do_not_call'
        delete call.callbackAt
        return undefined
      }
      if (call.outcome === 'callback') return undefined // we have promised to ring again
      const notYet = this.desk.beforeEnding(input.data.outcome)
      if (notYet) return notYet
      if (input.data.outcome === 'completed' && call.followUps.some(({ status }) => status === 'accepted') && call.endRefusals < 2) {
        call.endRefusals += 1
        return 'Do not end yet. The customer has just typed another question. Ask it now.'
      }
      call.outcome = input.data.outcome
      return undefined
    }
    if (name === 'hold') {
      if (this.mustSpeak && !speaks) return 'You have just changed language, and staff are waiting to hear you. Say who you are in that language now.'
      call.holdUntil = Date.now() + END_SILENCE_MS
      this.askedOnHold = false
      this.staySilent = true
      this.setState('connected', 'On hold')
      this.watchSilence(call)
      return undefined
    }
    if (name === 'send_digits') {
      const input = DigitsSchema.safeParse(rawInput)
      if (!input.success) return 'Use one to six of the keys 0-9, * and #.'
      const problem = this.pressKeys(call, input.data.digits)
      this.staySilent = !problem
      return problem
    }
    if (name === 'switch_language') {
      const input = SwitchSchema.safeParse(rawInput)
      if (!input.success) return 'You cannot speak that language.'
      const { language } = input.data
      call.speaking = language
      this.sendToTwilio({ type: 'language', ttsLanguage: language, transcriptionLanguage: language, hints: HINTS[language] })
      return undefined
    }
    if (name === 'schedule_callback') return this.agreeCallback(call, rawInput)
    if (BOOKING_TOOLS.some((tool) => tool.name === name)) {
      const problem = this.desk.useTool(name, rawInput, words)
      // We have asked staff to hold, so wait for the diner in silence.
      if (this.desk.waiting) this.staySilent = true
      return problem
    }
    return 'There is no such tool.'
  }

  /** Returns a message for Claude if we cannot ring at that time. */
  private agreeCallback(call: StoredCall, rawInput: unknown): string | undefined {
    if (call.doNotCall) return 'Staff said never to ring again, so you cannot ring back.'
    if (call.kind === 'demo' || call.callbacks >= MAX_CALLBACKS) {
      return 'You cannot ring back this time. Tell staff so, thank them, say goodbye and call end_call with "staff_ended".'
    }
    const input = CallbackSchema.safeParse(rawInput)
    if (!input.success) return 'Give the time like "16:00", and at most 7 days from today.'
    const { time, days_from_today: days = 0 } = input.data
    const now = Date.now()
    const at = time
      ? atLocalClock(now, call.timeZone, time, days)
      : atGoodHour(days ? atLocalClock(now, call.timeZone, '15:00', days) : minutesLater(CALLBACK_MINUTES), call.timeZone)
    if (at < now) return `That time has passed. It is now ${localTime(now, call.timeZone)} there. Ask staff again when to ring.`
    if (isNight(at, call.timeZone)) return `That is ${localTime(at, call.timeZone)} there. Nobody is there at that time. Ask staff which time they mean.`
    call.callbacks += 1
    call.callbackAt = at
    call.outcome = 'callback'
    return undefined
  }

  // ---------- Hanging up ----------

  /** Something broke: apologise, end the call, and keep the answers so far. */
  private fail(call: StoredCall, reason: string): void {
    if (call.outcome || call.state === 'summarising' || isTerminalState(call.state)) return
    console.error('Conversation failed:', reason)
    this.note(`failed: ${reason}`)
    call.outcome = 'failed'
    this.stopTurn()
    const { apology } = PHRASES[call.speaking]
    this.sayFixed(call, apology)
    this.hangUpAfterSpeech(apology)
  }

  /** Somebody who plays the restaurant hears the results first. */
  private afterGoodbye(call: StoredCall, text: string, restarted = false): void {
    if (call.phoneIn && (call.outcome === 'completed' || call.outcome === 'staff_ended')) this.ctx.waitUntil(this.readResults(call, restarted))
    else this.hangUpAfterSpeech(text)
  }

  private hangUpAfterSpeech(text: string): void {
    this.setState('ending')
    // Normally Twilio tells us when our voice stops. This is in case it does not.
    this.hangUpIn(4_000 + text.length * 90)
  }

  private ourVoice(call: StoredCall, on: boolean): void {
    if (on) {
      this.heardOurVoice = true
      // There was only a pause.
      if (call.reading) this.hangUpIn(call.reading.until - Date.now())
      for (const speech of [this.speech, ...call.recent]) if (speech?.text) speech.voiced = true
    } else if (this.heardOurVoice) {
      this.confirmAsked(call)
      this.introductionOver(call)
      this.explanationOver(call)
      if (call.state === 'ending' && Date.now() >= (call.reading?.from ?? 0)) this.hangUpIn(call.reading ? 1_500 : 600)
    }
  }

  private hangUpIn(delay: number): void {
    clearTimeout(this.endTimer)
    this.endTimer = setTimeout(() => {
      this.sendToTwilio({ type: 'end' })
      this.note('hung up')
    }, delay)
  }

  private sendToTwilio(message: RelayReply): void {
    try {
      // The real name and number are put in here and nowhere else.
      const real = message.type === 'text' ? { ...message, token: fill(message.token, this.desk.secrets()) } : message
      this.socket?.send(JSON.stringify(real))
    } catch {
      this.note('could not send: the call has gone')
    }
  }

  // ---------- The call's own log ----------

  /**
   * Adds a line to this call's own log. `text` is what was said. It is kept here
   * and nowhere else, so that alarm() can delete it.
   */
  private note(event: string, text?: string): void {
    // Time first, then a counter, so lines from the same millisecond stay in order.
    const key = `log:${Date.now()}:${String(this.lineNumber++).padStart(6, '0')}`
    void this.ctx.storage.put(key, { at: Date.now(), event, text, ...(this.call?.booking?.tapped ? { booking: true } : {}) })
  }

  private async timeline(): Promise<LogLine[]> {
    const lines = await this.ctx.storage.list<LogLine>({ prefix: 'log:' })
    return [...lines.values()]
  }
}

/** What the customer sees, in words that work without a screen. Every uncertain answer is named, and no warning goes unmentioned. */
function resultAloud({ findings: all, summaryText, plan }: StoredCall): string {
  const findings = Object.values(all)
  const words = RESULT_WORDS[plan.readingLang]
  const answered = findings.filter(({ status }) => status === 'answered')
  const unclear = findings.filter(({ status, value }) => status !== 'answered' || value === 'unknown').map(({ topic }) => (topic === 'custom' ? 'your question' : TOPICS[topic].label))
  const warnings = findings.flatMap(({ caveats }) => caveats)
  // If the checks found a mistake, or put back a warning that the summary had lost, the summary is not enough for somebody
  // who only listens. Then we read out the checked answers with their warnings.
  const isSummary = summaryText && summaryText !== words.partSummary(answered.length, findings.length) && !summaryText.includes(words.readWarnings)
  const texts = isSummary ? [summaryText] : [...answered.map(({ text }) => text), ...warnings]
  return [
    ...(texts.length ? texts.map((text) => (/[.!?]$/.test(text) ? text : `${text}.`)) : [PHONE_IN.nothing]),
    ...(unclear.length ? [PHONE_IN.unclear(unclear.join(', '))] : []),
    ...(isSummary && warnings.length ? [PHONE_IN.warnings(warnings.length)] : []),
  ].join(' ')
}

/** How long the welcome of the phone-in demo still takes, at most. */
const explaining = ({ explainingUntil = 0 }: StoredCall) => Math.max(explainingUntil - Date.now(), 0)

/** Twilio does not know this call (20404), or says that it has ended (21220). After any other error it may still go on. */
const isOver = (error: unknown) => error instanceof TwilioRefusal && / (404\/20404|400\/21220)$/.test(error.message)

function followUpReply({ messageId, status, reason }: TypedQuestion): Response {
  return Response.json({ messageId, status, ...(reason ? { reason } : {}) }, { status: 202 })
}

/** The kind of error, never its full message, which can contain what was said. */
function errorName(error: unknown): string {
  if (error instanceof Anthropic.APIError) return `Claude error ${error.status ?? error.constructor.name}`
  return error instanceof Error ? error.constructor.name : 'unknown'
}
