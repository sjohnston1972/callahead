// One CallSession exists per phone call. It holds the call's state, talks to
// Twilio and Claude, and sends live events to the user's browser.
// The Worker checks Twilio's signature before anything reaches this class.
import Anthropic from '@anthropic-ai/sdk'
import {
  type CallEvent,
  type CallState,
  type Caption,
  type Finding,
  type FollowUp,
  FollowUpRequestSchema,
  type FollowUpStatus,
  isTerminalState,
  PhoneNumberSchema,
} from '@callahead/contract'
import { z } from 'zod'
import { recordCall } from '../api/call-store'
import type { LiveCall } from '../call-port'
import type { Env } from '../env'
import {
  callInstructions,
  type CallPlan,
  CallPlanSchema,
  EndCallSchema,
  introduction,
  labelRemover,
  PHRASES,
  plannedQuestions,
  questionText,
  TOOLS,
} from './agent'
import { LiveEvents } from './live-events'
import { describe, parseRelayMessage, type RelayMessage, type RelayReply, spokenText } from './relay-messages'
import { finalFindings, isFitToAsk, type QuestionToCheck, type Review, reviewCall, takeNotes, type TranscriptLine } from './review'
import { createCall, hangUp, relayTwiml, TwilioRefusal } from './twilio'

const StartSchema = z.object({ callId: z.string(), to: PhoneNumberSchema, plan: CallPlanSchema })
const StatusSchema = z.object({
  status: z.string(),
  sequence: z.number().int().nonnegative(),
  callSid: z.string().optional(),
})

const SPEAK_FIRST_AFTER_MS = 3_000
/** How long staff get to add something after our introduction, if they spoke during it. */
const AFTER_INTRO_MS = 1_500
const FILLER_AFTER_MS = 1_500
const GIVE_UP_AFTER_MS = 6_000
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
const MAX_FOLLOW_UPS = 10
const MAX_REVIEW_ATTEMPTS = 3
const DAY_MS = 24 * 60 * 60 * 1000

/** A question the user typed during the call. Claude knows it by its label: F1, F2... */
type TypedQuestion = FollowUp & { label: string; text: string }

type StoredCall = {
  callId: string
  plan: CallPlan
  twilioCallSid?: string
  /** Twilio's own word for the state: queued, ringing, in-progress, completed, busy, no-answer... */
  twilioStatus: string
  /** Twilio numbers its status updates, because they can arrive out of order. */
  statusSequence: number

  state: CallState
  lastSeq: number
  revision: number
  connectedAt?: number
  endedAt?: number
  statusDetail?: string
  /** True while D1 has not heard about the latest change of state. */
  unreported?: boolean
  /** Why the conversation ended. Missing while it is still going. */
  outcome?: 'completed' | 'declined' | 'staff_ended' | 'failed' | 'user_ended'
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

type LogLine = { at: number; event: string; text?: string }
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
  /** Typed questions in this speech, and where each one starts. */
  asked: { label: string; from: number }[]
}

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
  private introTimer: Timer
  /** Staff often say "Hello?" over our introduction. We wait until it is over, and then answer. */
  private introducing = false
  private saidDuringIntro: string[] = []
  private answerTimer: Timer
  private endTimer: Timer
  private silenceTimer: Timer
  private askedIfThere = false
  /** Typed questions that are being checked, so that one sent twice is checked once. */
  private readonly checking = new Map<string, Promise<Response>>()

  constructor(
    protected readonly ctx: DurableObjectState,
    protected readonly env: Env,
  ) {
    this.events = new LiveEvents(ctx.storage)
    this.socket = ctx.getWebSockets()[0]
    void ctx.blockConcurrencyWhile(async () => {
      this.call = await ctx.storage.get<StoredCall>('call')
      // After a restart in the middle of a call, the timers are gone. Start them again.
      if (this.call?.state === 'connected') {
        this.watchSilence(this.call)
        this.introTimer = setTimeout(() => this.pickUp(), 0)
      }
      if (this.call?.state === 'ending') this.hangUpIn(GIVE_UP_AFTER_MS)
    })
  }

  /** `this.call` is changed in memory, so two updates cannot undo each other. This writes it to disk. */
  private save(): void {
    if (this.call) void this.ctx.storage.put('call', this.call)
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    if (url.pathname === '/start') return this.start(StartSchema.parse(await request.json()))
    const call = this.call
    if (!call) return new Response('Unknown call', { status: 404 })

    switch (url.pathname) {
      case '/status':
        return this.updateStatus(call, StatusSchema.parse(await request.json()))
      case '/voice':
        return new Response(relayTwiml(this.env.APP_HOST, call.callId, call.plan.spokenLang), {
          headers: { 'Content-Type': 'text/xml' },
        })
      case '/relay':
        return this.openRelay()
      case '/events':
        return this.events.watch(
          Number(request.headers.get('Last-Event-ID') ?? url.searchParams.get('after')) || 0,
          isTerminalState(call.state),
        )
      case '/messages':
        return this.addFollowUp(call, await request.json().catch(() => null))
      case '/end':
        return this.endByUser(call)
      case '/snapshot':
        return Response.json(await this.snapshot(call))
      case '/state':
        return Response.json({
          state: call.state,
          twilioStatus: call.twilioStatus,
          outcome: call.outcome,
          findings: Object.values(call.findings),
          followUps: call.followUps,
          summaryText: call.summaryText,
          timeline: await this.timeline(),
        })
      default:
        return new Response('Not found', { status: 404 })
    }
  }

  // ---------- Starting, Twilio's status, ending ----------

  private async start({ callId, to, plan }: z.infer<typeof StartSchema>): Promise<Response> {
    if (this.call) return new Response('Already started', { status: 409 })
    if (plan.customQuestion && !(await this.fitToAsk(plan.customQuestion))) {
      return new Response('Please write your question without names or contact details', { status: 400 })
    }
    // Save first: Twilio can ask for instructions before createCall returns.
    const call: StoredCall = {
      callId,
      plan,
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
      overdueAt: Date.now() + Number(this.env.MAX_CALL_SECONDS) * 1000 + SPARE_MS,
      deleteAt: this.retentionEnd(),
    }
    this.call = call
    this.emit({ type: 'state', state: 'queued', statusDetail: 'Dialling' })
    await this.ctx.storage.setAlarm(Date.now() + NO_NEWS_MS)
    try {
      call.twilioCallSid = await createCall(this.env, callId, to)
      this.save()
      // The user may have pressed "end" while we were waiting.
      if (call.outcome === 'user_ended') await hangUp(this.env, call.twilioCallSid).catch(() => undefined)
      return Response.json({ callId, state: call.state }, { status: 201 })
    } catch (error) {
      const reason = error instanceof TwilioRefusal ? error.message : errorName(error)
      console.error('Could not place call:', reason)
      // No clear "no" from Twilio: the phone may well ring, so the user must be able to follow and end
      // this call. If Twilio never mentions it, the alarm marks it as failed.
      if (!(error instanceof TwilioRefusal)) return Response.json({ callId, state: call.state }, { status: 201 })
      call.twilioStatus = 'failed'
      await this.finish(call)
      return Response.json({ error: reason }, { status: 502 })
    }
  }

  private retentionEnd(): number {
    return Date.now() + Number(this.env.CAPTION_RETENTION_DAYS) * DAY_MS
  }

  private async updateStatus(call: StoredCall, update: z.infer<typeof StatusSchema>): Promise<Response> {
    if (update.callSid && !call.twilioCallSid) {
      call.twilioCallSid = update.callSid
      this.save()
      // The user ended the call before we knew its ID.
      if (call.outcome === 'user_ended') await hangUp(this.env, update.callSid).catch(() => undefined)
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
    this.setState('connected', 'Asking questions')
  }

  private async endByUser(call: StoredCall): Promise<Response> {
    if (!isTerminalState(call.state) && call.state !== 'summarising') {
      call.outcome ??= 'user_ended'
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
    if (isTerminalState(call.state) || call.state === 'summarising') return
    this.stopTurn()
    for (const timer of [this.introTimer, this.endTimer, this.silenceTimer]) clearTimeout(timer)
    for (const followUp of call.followUps) if (followUp.status === 'accepted') this.setFollowUp(followUp, 'failed')
    call.deleteAt = this.retentionEnd()

    if (call.connectedAt) {
      this.setState('summarising')
      // An alarm does the checking, because Cloudflare runs an alarm again if it is cut short.
      await this.ctx.storage.setAlarm(Date.now() + (this.socket ? LAST_WORDS_MS : 0))
      return
    }
    const reasons: Record<string, CallState> = { busy: 'busy', 'no-answer': 'no_answer', canceled: 'cancelled' }
    this.setState(call.outcome === 'user_ended' ? 'cancelled' : (reasons[call.twilioStatus] ?? 'failed'))
    await this.ctx.storage.setAlarm(Date.now() + LAST_WORDS_MS) // makes sure that D1 knows, then waits 30 days
  }

  /** Runs during the call, in case Twilio goes quiet. Then to check the answers. Then, 30 days later, to delete everything. */
  async alarm(): Promise<void> {
    const call = this.call
    if (call && !isTerminalState(call.state) && call.state !== 'summarising') {
      const neverPlaced = call.statusSequence < 0 && !call.connectedAt
      if (!neverPlaced && Date.now() < call.overdueAt) return this.ctx.storage.setAlarm(call.overdueAt)
      call.outcome ??= 'failed'
      if (call.twilioCallSid) await hangUp(this.env, call.twilioCallSid).catch(() => undefined)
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

  /** Every question of this call with its answer so far. */
  private questions(call: StoredCall): QuestionToCheck[] {
    return [
      ...plannedQuestions(call.plan).map((id) => ({ key: id as string, questionId: id, question: questionText(id, call.plan) })),
      ...call.followUps
        .filter(({ status }) => status === 'spoken') // the others were never put to staff
        .map(({ label, text }) => ({ key: label, questionId: 'custom' as const, question: text })),
    ].map((question) => ({ ...question, draft: call.findings[question.key] }))
  }

  /** Writes down what staff just said, beside the conversation, so it never delays our reply. */
  private async writeNotes(call: StoredCall, transcript: TranscriptLine[]): Promise<void> {
    try {
      const questions = this.questions(call)
      for (const note of await takeNotes(this.claude(15_000), this.env.CALL_MODEL, questions, transcript)) {
        const question = questions.find(({ key }) => key === note.key)
        // Once the check after the call has started, its answers are the ones that count.
        if (!question || call.revision > 0) continue
        // Staff may have cut a typed question off since then, so this cannot be its answer.
        if (call.followUps.some(({ label, status }) => label === note.key && status !== 'spoken')) continue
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
    } catch (error) {
      // Not serious: every answer is worked out again after the call.
      this.note(`notes failed: ${errorName(error)}`)
    }
  }

  /** Checks every answer and writes the summary. Returns false if it should be tried again. */
  private async review(call: StoredCall): Promise<boolean> {
    call.sealed = true
    this.save()
    await this.notes
    const questions = this.questions(call)
    let review: Review | null = null
    try {
      review = await reviewCall(this.claude(45_000), this.env.OFFLINE_MODEL, questions, call.transcript)
    } catch (error) {
      console.error('Review failed:', errorName(error))
      call.reviewAttempts += 1
      this.save()
      if (call.reviewAttempts < MAX_REVIEW_ATTEMPTS) return false
    }
    const { findings, summary } = finalFindings(questions, call.transcript, review, new Date().toISOString())
    // Only checked answers are left.
    call.findings = Object.fromEntries(findings.map((finding, index) => [questions[index]?.key, finding]))
    call.summaryText = summary
    call.revision += 1
    for (const finding of findings) this.emit({ type: 'finding', finding })
    this.setState(call.outcome === 'declined' || call.outcome === 'failed' ? call.outcome : 'complete')
    return true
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
    if (!this.call || this.call.state === state) return
    this.call.state = state
    if (statusDetail) this.call.statusDetail = statusDetail
    else delete this.call.statusDetail
    if (state === 'summarising' || isTerminalState(state)) this.call.endedAt ??= Date.now()
    this.call.unreported = true
    this.emit({ type: 'state', state, ...(statusDetail ? { statusDetail } : {}) })
    this.reporting = this.report(this.call)
    this.ctx.waitUntil(this.reporting)
    if (isTerminalState(state)) this.events.closeAll() // this was the last event
  }

  /** Tells D1 about the latest state. Returns false if that failed, and the alarm tries again. */
  private reporting: Promise<boolean> | undefined
  private async report(call: StoredCall): Promise<boolean> {
    const { callId, lastSeq, revision, state, twilioCallSid } = call
    const { startedAt, endedAt, findings, followUps, summaryText } = await this.snapshot(call)
    try {
      await recordCall(this.env, {
        callId,
        lastSeq,
        revision,
        state,
        attempt: 1,
        ...(twilioCallSid ? { twilioCallSid } : {}),
        ...(startedAt ? { startedAt } : {}),
        ...(endedAt ? { endedAt } : {}),
        ...(isTerminalState(state) ? { result: { findings, followUps, ...(summaryText ? { summaryText } : {}) } } : {}),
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
    const { state, lastSeq, revision, statusDetail, summaryText, connectedAt, endedAt } = call
    const time = (at: number) => new Date(at).toISOString()
    return {
      state,
      lastSeq,
      revision,
      captions: await this.events.captions(),
      findings: Object.values(call.findings),
      followUps: call.followUps.map(({ messageId, clientMessageId, text, status }) => ({ messageId, clientMessageId, text, status })),
      ...(statusDetail ? { statusDetail } : {}),
      ...(summaryText ? { summaryText } : {}),
      ...(connectedAt ? { startedAt: time(connectedAt) } : {}),
      ...(endedAt ? { endedAt: time(endedAt), captionsExpireAt: time(call.deleteAt) } : {}),
    }
  }

  /** Captions that are not final are sent but not saved. V3 adds translation. */
  private caption(utteranceId: string, speaker: Caption['speaker'], original: string, final: boolean): void {
    const originalLang = this.call?.plan.spokenLang ?? 'en-GB'
    this.emit(
      { type: 'caption', utteranceId, final, speaker, original, originalLang, translationStatus: 'not_needed' },
      final,
    )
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
      const fit = await this.fitToAsk(text)
      const label = `F${call.followUps.length + 1}`
      const followUp: TypedQuestion = { label, messageId: crypto.randomUUID(), clientMessageId, text, status: 'accepted' }
      call.followUps.push(followUp)
      // "failed" means that staff never hear it. The call may also have ended during the check.
      this.setFollowUp(followUp, fit && open() ? 'accepted' : 'failed')
      this.save()
      this.note(`typed question ${label}: ${followUp.status}`, text)
      return followUpReply(followUp)
    }
    let checking = this.checking.get(clientMessageId)
    if (!checking) {
      checking = check().finally(() => this.checking.delete(clientMessageId))
      this.checking.set(clientMessageId, checking)
    }
    return (await checking).clone()
  }

  private setFollowUp(followUp: TypedQuestion, status: FollowUpStatus): void {
    followUp.status = status
    this.emit({ type: 'message', messageId: followUp.messageId, status })
  }

  // ---------- Messages from Twilio ----------

  private openRelay(): Response {
    // One phone call has one media connection.
    if (this.ctx.getWebSockets().length > 0) return new Response('Already connected', { status: 409 })
    const { 0: client, 1: server } = new WebSocketPair()
    this.ctx.acceptWebSocket(server)
    this.socket = server
    this.note('connected')
    return new Response(null, { status: 101, webSocket: client })
  }

  async webSocketMessage(_socket: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    const message = parseRelayMessage(raw)
    const call = this.call
    if (!call || call.sealed || isTerminalState(call.state)) return // too late to count
    if (!message) return this.note('message not understood')
    const partial = message.type === 'prompt' && !message.last
    if (!partial) this.note(describe(message), spokenText(message))
    // The phone call is over. Last words still count, but nothing may start again.
    if (call.state === 'summarising' && message.type !== 'prompt' && message.type !== 'interrupt') return
    const ourVoice = message.type === 'info' && message.name === 'agentSpeaking'
    if (!ourVoice) this.askedIfThere = false
    // After "are you still there?", the sound of our own voice does not count as an answer.
    if (!this.askedIfThere) this.watchSilence(call)

    switch (message.type) {
      case 'setup':
        call.twilioCallSid ??= message.callSid
        if (call.outcome) return this.sendToTwilio({ type: 'end' }) // the user ended it while it rang
        this.markConnected(call)
        return this.waitToIntroduce(call)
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
    this.note(`connection closed, code ${code}`)
    this.socket = undefined
    socket.close()
    if (!this.call) return
    // 1000 is a normal hang-up, by either side. Anything else is a broken connection.
    if (code !== 1000 && this.call.state === 'connected') this.call.outcome ??= 'failed'
    await this.finish(this.call)
  }

  async webSocketError(socket: WebSocket): Promise<void> {
    await this.webSocketClose(socket, 1006)
  }

  private async staffSaid(call: StoredCall, message: Extract<RelayMessage, { type: 'prompt' }>): Promise<void> {
    const text = message.voicePrompt.trim()
    if (!text) return
    const utteranceId = (this.staffUtteranceId ??= crypto.randomUUID())
    this.caption(utteranceId, 'staff', text, message.last)
    if (!message.last) return
    this.staffUtteranceId = undefined
    call.transcript.push({ id: utteranceId, speaker: 'staff', text })
    this.save()
    const talking = call.state === 'connected' && !call.outcome
    if (talking && call.history.length === 0) return this.introduce(call, text)
    if (talking && this.introducing) {
      this.saidDuringIntro.push(text)
      return
    }
    this.stopTurn()
    this.confirmAsked(call)
    const heardSoFar = structuredClone(call.transcript)
    this.notes = this.notes.then(() => this.writeNotes(call, heardSoFar))
    // Last words during our goodbye are still noted, but not answered.
    await Promise.all([talking ? this.reply(call, this.withEarlierWords(text)) : undefined, this.notes])
  }

  // ---------- The conversation ----------

  /** Staff normally speak first. If nobody does, we do. */
  private waitToIntroduce(call: StoredCall): void {
    clearTimeout(this.introTimer)
    if (call.history.length > 0) return
    this.introTimer = setTimeout(() => this.introduce(call, '(Nobody has spoken yet.)'), SPEAK_FIRST_AFTER_MS)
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
        if (call.history.length === 0) return this.introduce(call, '(Nobody has spoken yet.)')
        next()
      }, delay)
    }
    after(CHECK_SILENCE_MS, () => {
      this.askedIfThere = true
      call.history.push({ role: 'assistant', content: PHRASES.stillThere })
      this.sayFixed(call, PHRASES.stillThere)
      after(END_SILENCE_MS - CHECK_SILENCE_MS, () => {
        call.outcome = 'staff_ended'
        this.sayFixed(call, PHRASES.goodbye)
        this.hangUpAfterSpeech(PHRASES.goodbye)
      })
    })
  }

  /** The fixed introduction. It cannot be interrupted, because staff must hear that this is a machine. */
  private introduce(call: StoredCall, greeting: string): void {
    clearTimeout(this.introTimer)
    if (call.history.length > 0 || call.outcome) return
    const text = introduction(call.plan)
    call.history.push({ role: 'user', content: greeting }, { role: 'assistant', content: text })
    this.introducing = true
    this.sayFixed(call, text, false)
    // Normally Twilio tells us when our voice stops. This is in case it does not.
    clearTimeout(this.answerTimer)
    this.answerTimer = setTimeout(() => this.introductionOver(call), text.length * 80)
  }

  private introductionOver(call: StoredCall): void {
    if (!this.introducing) return
    this.introducing = false
    this.answerAfterIntro(call)
  }

  /** Staff spoke during our introduction. If they add nothing now, answer what they said then. */
  private answerAfterIntro(call: StoredCall): void {
    if (this.introducing || this.saidDuringIntro.length === 0) return
    clearTimeout(this.answerTimer)
    this.answerTimer = setTimeout(() => {
      if (call.state !== 'connected' || call.outcome || this.turn) return
      void this.reply(call, this.withEarlierWords('(Nothing more yet.)'))
    }, AFTER_INTRO_MS)
  }

  private withEarlierWords(text: string): string {
    clearTimeout(this.answerTimer)
    const earlier = this.saidDuringIntro.splice(0).join(' ')
    return earlier ? `(While you were introducing yourself, staff said: ${JSON.stringify(earlier)} Since then:) ${text}` : text
  }

  private sayFixed(call: StoredCall, text: string, interruptible = true): void {
    call.recent = []
    this.heardOurVoice = false
    this.sendToTwilio({ type: 'text', token: text, last: true, lang: call.plan.spokenLang, interruptible })
    this.recordSpeech(call, { utteranceId: crypto.randomUUID(), text })
  }

  private recordSpeech(call: StoredCall, { utteranceId, text }: Pick<Speech, 'utteranceId' | 'text'>): void {
    call.transcript.push({ id: utteranceId, speaker: 'assistant', text })
    this.caption(utteranceId, 'assistant', text, true)
    this.note('said', text)
  }

  /** Facts that change during the call. Sent with each request, but not kept in the history. */
  private statusNote(call: StoredCall): string {
    const lines: string[] = []
    const next = call.followUps.find(({ status }) => status === 'accepted')
    if (next) lines.push(`The customer typed a question. Ask it in this turn: [${next.label}] ${JSON.stringify(next.text)}`)
    if (this.interruptedAfter !== undefined) {
      lines.push(`Staff interrupted you. They heard only this: ${JSON.stringify(this.interruptedAfter)}`)
    }
    const used = Date.now() - (call.connectedAt ?? Date.now())
    if (Number(this.env.MAX_CALL_SECONDS) * 1000 - used < WRAP_UP_BEFORE_END_MS) {
      lines.push('Less than a minute is left. Thank staff, say goodbye and call end_call with "staff_ended" now.')
    }
    return lines.join('\n') || 'Carry on with the call.'
  }

  private claude(timeout: number): Anthropic {
    return new Anthropic({ apiKey: this.env.ANTHROPIC_API_KEY, maxRetries: 1, timeout })
  }

  /** Staff have finished speaking: get Claude's answer and speak it while it is being written. */
  private async reply(call: StoredCall, staffText?: string): Promise<void> {
    const turn = new AbortController()
    this.turn = turn
    const startedAt = Date.now()
    if (staffText !== undefined) {
      call.history.push({ role: 'user', content: [...call.toolResults, { type: 'text', text: staffText }] })
      call.toolResults = []
    }
    this.save()
    this.heardOurVoice = false
    const speech: Speech = { utteranceId: crypto.randomUUID(), text: '', saved: 0, complete: false, asked: [] }
    this.speech = speech
    const lang = call.plan.spokenLang

    // If Claude is slow, say "one moment". If it stays silent, apologise and hang up.
    const filler = setTimeout(() => {
      this.sendToTwilio({ type: 'text', token: `${PHRASES.wait} `, last: false, lang })
      this.note('slow reply: said one moment')
    }, FILLER_AFTER_MS)
    let giveUp: Timer
    const progress = () => {
      clearTimeout(giveUp)
      giveUp = setTimeout(() => this.fail(call, 'timeout'), GIVE_UP_AFTER_MS)
    }
    progress()

    // Twilio must be told which piece is the last one, so each piece waits for the next.
    let held = ''
    const speak = (piece: string, last: boolean) => {
      if (held) this.sendToTwilio({ type: 'text', token: held, last, lang })
      speech.text += held
      held = piece
    }

    // Claude writes a label such as [F1] where it asks a typed question. That is how we know it was asked.
    const removeLabels = labelRemover()

    try {
      const claude = this.claude(GIVE_UP_AFTER_MS * 2)
      for (let round = 1; ; round++) {
        let newRound = true
        const stream = claude.messages.stream(
          {
            model: this.env.CALL_MODEL,
            max_tokens: 1000,
            // Measured on 19 Dec 2026: the first words take about 0.4 s like this, and over 1 s with thinking on.
            thinking: { type: 'disabled' },
            output_config: { effort: 'low' },
            system: [{ type: 'text', text: callInstructions(call.plan), cache_control: { type: 'ephemeral' } }],
            tools: TOOLS,
            messages: [...call.history, { role: 'system', content: this.statusNote(call) }],
          },
          { signal: turn.signal },
        )
        stream.on('text', (piece) => {
          if (turn.signal.aborted) return
          progress()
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
        })
        const reply = await stream.finalMessage()
        if (turn.signal.aborted) return
        if (reply.stop_reason === 'refusal' || reply.stop_reason === 'max_tokens') throw new Error(reply.stop_reason)
        progress()

        this.interruptedAfter = undefined
        if (reply.content.length === 0) throw new Error('empty reply')
        call.history.push({ role: 'assistant', content: reply.content })
        if (!newRound) speech.historyIndex = call.history.length - 1
        const refused = this.useTools(call, reply.content)
        const done = call.outcome !== undefined || ((speech.text || held) !== '' && !refused)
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
      if (call.outcome) {
        if (!speech.text) this.sayFixed(call, PHRASES.goodbye)
        this.hangUpAfterSpeech(speech.text || PHRASES.goodbye)
      }
    } catch (error) {
      if (!turn.signal.aborted) this.fail(call, errorName(error))
    } finally {
      clearTimeout(filler)
      clearTimeout(giveUp)
      if (this.turn === turn) this.turn = undefined
    }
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
  private interrupted(call: StoredCall, heard: string): void {
    // The report can arrive after we have started the next reply. So find the speech that these words belong to.
    const current = this.speech?.text ? [this.speech] : []
    const speeches = [...current, ...call.recent]
    // Until our voice has started again, staff can only have cut off the older one.
    if (!this.heardOurVoice) speeches.reverse()
    const speech = speeches.find(({ text }) => heard && text.trim().startsWith(heard)) ?? speeches[0]
    if (!speech) return
    if (speech === this.speech) this.stopTurn()
    this.confirmAsked(call, speech, heard.length)
    call.recent = call.recent.filter((other) => other !== speech)
    this.interruptedAfter = heard
    const line = call.transcript.find(({ id }) => id === speech.utteranceId)
    if (line) line.text = heard
    // Claude does not accept an empty message, so words nobody heard become "...".
    const shown = heard ? `${heard}...` : '...'
    this.caption(speech.utteranceId, 'assistant', shown, true)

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

  /** Runs the tools Claude asked for. Returns true if any was refused, so Claude must hear about it now. */
  private useTools(call: StoredCall, blocks: Anthropic.ContentBlock[]): boolean {
    let refused = false
    for (const block of blocks) {
      if (block.type !== 'tool_use') continue
      const problem = this.useTool(call, block.name, block.input)
      if (problem) refused = true
      this.note(`tool ${block.name}${problem ? ' refused' : ''}`, JSON.stringify(block.input))
      call.toolResults.push({
        type: 'tool_result',
        tool_use_id: block.id,
        content: problem ?? 'Done.',
        is_error: problem !== undefined,
      })
    }
    return refused
  }

  /** Returns a message for Claude if the tool call was refused. */
  private useTool(call: StoredCall, name: string, rawInput: unknown): string | undefined {
    if (name === 'end_call') {
      const input = EndCallSchema.safeParse(rawInput)
      if (!input.success) return 'That input is not valid.'
      if (input.data.outcome === 'completed' && call.followUps.some(({ status }) => status === 'accepted') && call.endRefusals < 2) {
        call.endRefusals += 1
        return 'Do not end yet. The customer has just typed another question. Ask it now.'
      }
      call.outcome = input.data.outcome
      return undefined
    }
    return 'There is no such tool.'
  }

  // ---------- Hanging up ----------

  /** Something broke: apologise, end the call, and keep the answers so far. */
  private fail(call: StoredCall, reason: string): void {
    if (call.outcome || call.state === 'summarising' || isTerminalState(call.state)) return
    console.error('Conversation failed:', reason)
    this.note(`failed: ${reason}`)
    call.outcome = 'failed'
    this.stopTurn()
    this.sayFixed(call, PHRASES.apology)
    this.hangUpAfterSpeech(PHRASES.apology)
  }

  private hangUpAfterSpeech(text: string): void {
    this.setState('ending')
    // Normally Twilio tells us when our voice stops. This is in case it does not.
    this.hangUpIn(4_000 + text.length * 90)
  }

  private ourVoice(call: StoredCall, on: boolean): void {
    if (on) this.heardOurVoice = true
    else if (this.heardOurVoice) {
      this.confirmAsked(call)
      this.introductionOver(call)
      if (call.state === 'ending') this.hangUpIn(600)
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
      this.socket?.send(JSON.stringify(message))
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
    void this.ctx.storage.put(key, { at: Date.now(), event, text })
  }

  private async timeline(): Promise<LogLine[]> {
    const lines = await this.ctx.storage.list<LogLine>({ prefix: 'log:' })
    return [...lines.values()]
  }
}

function followUpReply({ messageId, status }: TypedQuestion): Response {
  return Response.json({ messageId, status }, { status: 202 })
}

/** The kind of error, never its full message, which can contain what was said. */
function errorName(error: unknown): string {
  if (error instanceof Anthropic.APIError) return `Claude error ${error.status ?? error.constructor.name}`
  return error instanceof Error ? error.constructor.name : 'unknown'
}
