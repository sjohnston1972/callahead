// The patch panel between the API (Track D, src/api) and the phone call (Track V, src/voice).
// Both sides import these types. Only the lead changes this file.
//
//   API -> call:  the functions in src/voice/session.ts: startCall, readCall, watchCall, sendFollowUp, endCall
//   call -> API:  recordCall in src/api/call-store.ts
//
// Who owns what:
// - While a call is live, the CallSession Durable Object knows everything about it.
// - D1 has one row per call for lists, quotas and sharing. `recordCall` keeps it up to date.
// - Captions stay in the Durable Object. It deletes them after 30 days. They are never copied to D1.
import type { Booking, BookingRequest, CallKind, CallSnapshot, CallState } from '@callahead/contract'
import type { CallPlan } from './voice/agent'

export type NewCall = {
  /** Made by the API, which writes the `calls` row before it calls startCall. */
  callId: string
  kind: Exclude<CallKind, 'simulated'>
  /** E.164. Never goes to logs. */
  to: string
  plan: CallPlan
  /** Of the restaurant, for example Europe/Lisbon. "Ring back at four" means four o'clock there. */
  timeZone: string
  /** UTC. Ring at this time. If missing, ring now. */
  scheduledFor?: string
  /** Only if the user asked for a table. The call forgets the name and number as soon as it is over. */
  booking?: BookingRequest
}

export type StartResult =
  /** It is ringing, waiting for its time, or Twilio did not answer clearly. The user can follow and end it. */
  | { ok: true; state: CallState; scheduledFor?: string }
  /** unfit_question, unfit_note: names, contact details, abuse. calls_disabled: switched off. refused: Twilio said no. */
  | { ok: false; reason: 'unfit_question' | 'unfit_note' | 'calls_disabled' | 'refused' }

/** The parts of a call snapshot that the Durable Object knows. The API adds the branch, the questions and sharing. */
export type LiveCall = Pick<
  CallSnapshot,
  'state' | 'lastSeq' | 'revision' | 'captions' | 'findings' | 'followUps'
> &
  Partial<
    Pick<CallSnapshot, 'statusDetail' | 'scheduledFor' | 'startedAt' | 'endedAt' | 'captionsExpireAt' | 'summaryText'>
  > & { booking?: Booking }

/**
 * Sent on every change of state. It can arrive twice or out of order: ignore it unless `lastSeq` is higher than
 * the stored one. It can also be about a call without a row in D1 (developer test calls): then do nothing.
 * If recordCall throws, the call tries again later.
 */
export type CallReport = {
  callId: string
  lastSeq: number
  revision: number
  state: CallState
  /** How many times we have rung. */
  attempt: number
  scheduledFor?: string
  twilioCallSid?: string
  startedAt?: string
  endedAt?: string
  /** Only with a final state: the checked answers. Replace everything that was stored before. */
  result?: Pick<LiveCall, 'findings' | 'followUps' | 'summaryText' | 'booking'>
  /** Staff asked us never to ring again. Set it on the branch, whatever `lastSeq` says. */
  doNotCall?: boolean
}
