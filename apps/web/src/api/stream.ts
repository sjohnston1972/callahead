import type { CallEvent } from '@callahead/contract'

/**
 * Single call-stream adapter interface for live call captions and state updates.
 * Implemented in W2 behind both SSE and the mock event generator.
 */
export interface CallStreamSubscription {
  close: () => void
}

export interface CallStreamAdapter {
  subscribe: (
    callId: string,
    afterSeq: number,
    handlers: {
      onEvent: (event: CallEvent) => void
      onError: (error: unknown) => void
    },
  ) => CallStreamSubscription
}
