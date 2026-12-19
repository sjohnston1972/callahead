import type { BookingRequest, Language, StartCallRequest, Topic } from '@callahead/contract'
import { generateClientId } from '../../lib/format'

export type IntroduceChoice = 'none' | 'cannot_phone' | 'language_barrier'

export interface AskDraftState {
  step: 'form' | 'review'
  selectedTopics: Topic[]
  customQuestion: string
  spokenLang: Language
  readingLang: Language
  introduceChoice: IntroduceChoice
  confirmRecentCheck: boolean
  /** Tracks whether defaults from branch/session have been applied. */
  languagesInitialised: boolean
  /** Frozen payload captured when advancing to step 2 (Review), so late preference loads cannot alter it. */
  reviewedPayload: StartCallRequest | null
  /** Cached idempotency key bound to the exact canonical payload fingerprint. */
  idempotency: { fingerprint: string; key: string } | null
}

export type AskDraftAction =
  | { type: 'init_languages'; spokenLang: Language; readingLang: Language }
  | { type: 'sync_preference_languages'; spokenLang?: Language; readingLang?: Language }
  | { type: 'toggle_topic'; topic: Topic }
  | { type: 'add_topics'; topics: readonly Topic[] }
  | { type: 'set_custom_question'; value: string }
  | { type: 'set_spoken_lang'; lang: Language }
  | { type: 'set_reading_lang'; lang: Language }
  | { type: 'set_introduce'; choice: IntroduceChoice }
  | { type: 'set_confirm_recent_check'; confirmed: boolean }
  | { type: 'go_to_review'; payload: StartCallRequest }
  | { type: 'back_to_form' }
  | { type: 'set_idempotency'; fingerprint: string; key: string }

export function createInitialAskState(initialTopics: readonly Topic[]): AskDraftState {
  return {
    step: 'form',
    selectedTopics: Array.from(new Set(initialTopics)),
    customQuestion: '',
    spokenLang: 'pt-PT',
    readingLang: 'en-GB',
    introduceChoice: 'none',
    confirmRecentCheck: false,
    languagesInitialised: false,
    reviewedPayload: null,
    idempotency: null,
  }
}

export function askDraftReducer(state: AskDraftState, action: AskDraftAction): AskDraftState {
  switch (action.type) {
    case 'init_languages':
      if (state.languagesInitialised) return state
      return {
        ...state,
        spokenLang: action.spokenLang,
        readingLang: action.readingLang,
        languagesInitialised: true,
      }
    case 'sync_preference_languages':
      if (state.step !== 'form') return state
      return {
        ...state,
        spokenLang: action.spokenLang ?? state.spokenLang,
        readingLang: action.readingLang ?? state.readingLang,
      }
    case 'toggle_topic': {
      const exists = state.selectedTopics.includes(action.topic)
      const selectedTopics = exists
        ? state.selectedTopics.filter((t) => t !== action.topic)
        : [...state.selectedTopics, action.topic]
      return { ...state, selectedTopics }
    }
    case 'add_topics': {
      const next = [...state.selectedTopics]
      for (const topic of action.topics) {
        if (!next.includes(topic)) {
          next.push(topic)
        }
      }
      return { ...state, selectedTopics: next }
    }
    case 'set_custom_question':
      return { ...state, customQuestion: action.value.slice(0, 300) }
    case 'set_spoken_lang':
      return { ...state, spokenLang: action.lang }
    case 'set_reading_lang':
      return { ...state, readingLang: action.lang }
    case 'set_introduce':
      return { ...state, introduceChoice: action.choice }
    case 'set_confirm_recent_check':
      return { ...state, confirmRecentCheck: action.confirmed }
    case 'go_to_review':
      return { ...state, step: 'review', reviewedPayload: action.payload }
    case 'back_to_form':
      return { ...state, step: 'form', reviewedPayload: null }
    case 'set_idempotency':
      return {
        ...state,
        idempotency: { fingerprint: action.fingerprint, key: action.key },
      }
  }
}

export function buildStartCallPayload(
  state: AskDraftState,
  branchId: string,
  requiresRecentCheckConfirmation: boolean,
  booking?: BookingRequest,
): StartCallRequest {
  const trimmedCustom = state.customQuestion.trim()
  return {
    branchId,
    spokenLang: state.spokenLang,
    readingLang: state.readingLang,
    questionIds: [...state.selectedTopics],
    ...(trimmedCustom.length > 0 ? { customQuestion: trimmedCustom } : {}),
    ...(state.introduceChoice !== 'none' ? { introduceAs: state.introduceChoice } : {}),
    ...(requiresRecentCheckConfirmation && state.confirmRecentCheck
      ? { confirmRecentCheck: true }
      : {}),
    ...(booking ? { booking } : {}),
  }
}

/**
 * Canonical fingerprint of a call decision. Identical form values produce the
 * same fingerprint (reusing Idempotency-Key across double-taps or network retries);
 * any change to topics, custom question, languages, introduction, confirmation,
 * or booking details produces a new fingerprint and therefore a new Idempotency-Key.
 */
export function fingerprintStartCallPayload(payload: StartCallRequest): string {
  return JSON.stringify({
    branchId: payload.branchId,
    spokenLang: payload.spokenLang,
    readingLang: payload.readingLang,
    questionIds: [...payload.questionIds].sort(),
    customQuestion: payload.customQuestion ?? null,
    introduceAs: payload.introduceAs ?? null,
    confirmRecentCheck: payload.confirmRecentCheck ?? false,
    booking: payload.booking ?? null,
  })
}

export function resolveIdempotencyKey(
  current: { fingerprint: string; key: string } | null,
  payload: StartCallRequest,
): { fingerprint: string; key: string; reused: boolean } {
  const fingerprint = fingerprintStartCallPayload(payload)
  if (current && current.fingerprint === fingerprint) {
    return { fingerprint, key: current.key, reused: true }
  }
  return { fingerprint, key: generateClientId('call'), reused: false }
}
