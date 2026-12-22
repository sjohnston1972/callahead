import { API_BASE, CallEventSchema, type CallEvent } from '@callahead/contract'

export interface CallStreamSubscription {
  close: () => void
}

export interface CallStreamHandlers {
  onOpen?: () => void
  onEvent: (event: CallEvent) => void
  onError: (error: unknown) => void
  /** Optional hook returning the newest sequence number known by the caller (e.g. via polling). */
  getAfterSeq?: () => number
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

/** Reconnect backoff when EventSource enters CLOSED (readyState 2): 1s, 2s, 4s, then every 8s. */
export const STREAM_RECONNECT_DELAYS_MS = [1000, 2000, 4000, 8000] as const

const EVENT_SOURCE_CLOSED = 2

/**
 * Production Server-Sent Events adapter using browser EventSource on
 * GET /api/v1/calls/:id/events (same-origin cookies, ?after= on open,
 * and native Last-Event-ID on automatic reconnect). When the browser closes
 * EventSource permanently (readyState === 2), reopens a new stream with
 * exponential backoff (1, 2, 4, 8s) and retries immediately on online or
 * tab visibility return, never keeping two streams open at the same time.
 */
export class EventSourceCallStreamAdapter implements CallStreamAdapter {
  subscribe(
    callId: string,
    afterSeq: number,
    handlers: CallStreamHandlers,
  ): CallStreamSubscription {
    if (typeof EventSource === 'undefined') {
      handlers.onError(new Error('EventSource is not supported in this environment.'))
      return { close: () => undefined }
    }

    let closed = false
    let currentSource: EventSource | null = null
    let detachCurrent: (() => void) | null = null
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null
    let lastSeq = Math.max(0, Math.floor(afterSeq))
    let retryAttempt = 0

    const clearReconnectTimer = () => {
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer)
        reconnectTimer = null
      }
    }

    const closeCurrentSource = () => {
      detachCurrent?.()
      detachCurrent = null
      currentSource = null
    }

    const scheduleReconnect = () => {
      if (closed || reconnectTimer !== null) return
      const delayMs =
        STREAM_RECONNECT_DELAYS_MS[Math.min(retryAttempt, STREAM_RECONNECT_DELAYS_MS.length - 1)] ??
        8000
      retryAttempt += 1
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null
        openSource()
      }, delayMs)
    }

    const openSource = () => {
      if (closed) return
      clearReconnectTimer()
      // Never allow two EventSource streams at the same time.
      closeCurrentSource()

      const externalSeq = handlers.getAfterSeq ? Math.max(0, Math.floor(handlers.getAfterSeq())) : 0
      const resumeAfter = Math.max(lastSeq, externalSeq)
      const url = `${API_BASE}/calls/${encodeURIComponent(callId)}/events?after=${resumeAfter}`

      const source = new EventSource(url, { withCredentials: true })
      currentSource = source

      const handleOpen = () => {
        if (closed || currentSource !== source) return
        retryAttempt = 0
        handlers.onOpen?.()
      }

      const handleRawEvent = (raw: Event) => {
        if (closed || currentSource !== source) return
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

        lastSeq = Math.max(lastSeq, parsed.data.seq)
        retryAttempt = 0
        handlers.onEvent(parsed.data)
      }

      const handleError = (event: Event) => {
        if (closed || currentSource !== source) return
        const isClosedForGood = source.readyState === EVENT_SOURCE_CLOSED
        if (isClosedForGood) {
          closeCurrentSource()
        }
        handlers.onError(event)
        if (isClosedForGood && !closed) {
          scheduleReconnect()
        }
      }

      source.addEventListener('open', handleOpen)
      source.addEventListener('error', handleError)
      for (const eventName of SSE_EVENT_NAMES) {
        source.addEventListener(eventName, handleRawEvent)
      }

      detachCurrent = () => {
        source.removeEventListener('open', handleOpen)
        source.removeEventListener('error', handleError)
        for (const eventName of SSE_EVENT_NAMES) {
          source.removeEventListener(eventName, handleRawEvent)
        }
        source.close()
      }
    }

    const retryImmediatelyIfDisconnected = () => {
      if (closed) return
      if (
        reconnectTimer !== null ||
        currentSource === null ||
        currentSource.readyState === EVENT_SOURCE_CLOSED
      ) {
        openSource()
      }
    }

    const handleOnline = () => {
      retryImmediatelyIfDisconnected()
    }

    const handleVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        retryImmediatelyIfDisconnected()
      }
    }

    if (typeof window !== 'undefined') {
      window.addEventListener('online', handleOnline)
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange)
    }

    openSource()

    return {
      close: () => {
        if (closed) return
        closed = true
        clearReconnectTimer()
        closeCurrentSource()
        if (typeof window !== 'undefined') {
          window.removeEventListener('online', handleOnline)
        }
        if (typeof document !== 'undefined') {
          document.removeEventListener('visibilitychange', handleVisibilityChange)
        }
      },
    }
  }
}

export const defaultCallStreamAdapter: CallStreamAdapter = new EventSourceCallStreamAdapter()
