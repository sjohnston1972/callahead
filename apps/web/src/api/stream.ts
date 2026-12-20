import { API_BASE, CallEventSchema, type CallEvent } from '@callahead/contract'

export interface CallStreamSubscription {
  close: () => void
}

export interface CallStreamHandlers {
  onOpen?: () => void
  onEvent: (event: CallEvent) => void
  onError: (error: unknown) => void
}

export interface CallStreamAdapter {
  subscribe: (
    callId: string,
    afterSeq: number,
    handlers: CallStreamHandlers,
  ) => CallStreamSubscription
}

// The browser only hears events that it listens to by name. A type that is missing here is a compile error.
const EVERY_EVENT: Record<CallEvent['type'], true> = {
  state: true,
  caption: true,
  message: true,
  finding: true,
  booking: true,
}
const SSE_EVENT_NAMES = Object.keys(EVERY_EVENT)

/**
 * Production Server-Sent Events adapter using browser EventSource on
 * GET /api/v1/calls/:id/events (same-origin cookies, ?after= on open,
 * and native Last-Event-ID on automatic reconnect).
 */
export class EventSourceCallStreamAdapter implements CallStreamAdapter {
  subscribe(
    callId: string,
    afterSeq: number,
    handlers: CallStreamHandlers,
  ): CallStreamSubscription {
    const safeAfter = Math.max(0, Math.floor(afterSeq))
    const url = `${API_BASE}/calls/${encodeURIComponent(callId)}/events?after=${safeAfter}`

    if (typeof EventSource === 'undefined') {
      handlers.onError(new Error('EventSource is not supported in this environment.'))
      return { close: () => undefined }
    }

    const source = new EventSource(url, { withCredentials: true })
    let closed = false

    const handleOpen = () => {
      if (closed) return
      handlers.onOpen?.()
    }

    const handleRawEvent = (raw: Event) => {
      if (closed) return
      const messageEvent = raw as MessageEvent<string>
      if (typeof messageEvent.data !== 'string' || messageEvent.data.length === 0) return

      let parsedJson: unknown
      try {
        parsedJson = JSON.parse(messageEvent.data)
      } catch {
        return
      }

      const parsed = CallEventSchema.safeParse(parsedJson)
      if (!parsed.success) return
      if (parsed.data.callId !== callId) return

      handlers.onEvent(parsed.data)
    }

    const handleError = (event: Event) => {
      if (closed) return
      handlers.onError(event)
    }

    source.addEventListener('open', handleOpen)
    source.addEventListener('error', handleError)
    for (const eventName of SSE_EVENT_NAMES) {
      source.addEventListener(eventName, handleRawEvent)
    }

    return {
      close: () => {
        if (closed) return
        closed = true
        source.removeEventListener('open', handleOpen)
        source.removeEventListener('error', handleError)
        for (const eventName of SSE_EVENT_NAMES) {
          source.removeEventListener(eventName, handleRawEvent)
        }
        source.close()
      },
    }
  }
}

export const defaultCallStreamAdapter: CallStreamAdapter = new EventSourceCallStreamAdapter()
