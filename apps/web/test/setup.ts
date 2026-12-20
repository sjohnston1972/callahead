import '@testing-library/jest-dom/vitest'
import { cleanup, configure } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, beforeEach, vi } from 'vitest'
import { setCsrfToken } from '../src/api'
import { resetMockState } from '../src/mocks/handlers'
import { server } from '../src/mocks/server'

// The default of 1 second is too short when every package is tested at the same time.
configure({ asyncUtilTimeout: 5_000 })

const openEventSources = new Set<FetchEventSource>()

/**
 * Lightweight W3C EventSource polyfill for jsdom tests backed by fetch(),
 * allowing EventSourceCallStreamAdapter to run directly against MSW's sse()
 * handler with ?after= and Last-Event-ID reconnection in Vitest.
 */
class FetchEventSource extends EventTarget {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSED = 2

  readonly url: string
  readonly withCredentials: boolean
  readyState: number = FetchEventSource.CONNECTING

  private abortController: AbortController | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private lastEventId = ''
  private closed = false

  constructor(url: string | URL, init?: EventSourceInit) {
    super()
    this.url = typeof url === 'string' ? url : url.toString()
    this.withCredentials = Boolean(init?.withCredentials)
    openEventSources.add(this)
    void this.connect()
  }

  private async connect(): Promise<void> {
    if (this.closed) return
    this.readyState = FetchEventSource.CONNECTING
    const controller = new AbortController()
    this.abortController = controller

    const headers: Record<string, string> = {
      Accept: 'text/event-stream',
    }
    if (this.lastEventId) {
      headers['Last-Event-ID'] = this.lastEventId
    }

    try {
      const response = await fetch(this.url, {
        method: 'GET',
        headers,
        credentials: this.withCredentials ? 'include' : 'same-origin',
        signal: controller.signal,
      })

      if (this.closed) return

      if (!response.ok || !response.body) {
        this.handleDisconnect()
        return
      }

      this.readyState = FetchEventSource.OPEN
      this.dispatchEvent(new Event('open'))

      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''

      while (!this.closed) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        buffer = buffer.replace(/\r\n/g, '\n')

        let boundary = buffer.indexOf('\n\n')
        while (boundary !== -1) {
          const rawBlock = buffer.slice(0, boundary)
          buffer = buffer.slice(boundary + 2)
          this.dispatchBlock(rawBlock)
          boundary = buffer.indexOf('\n\n')
        }
      }

      if (!this.closed) {
        // Per the W3C EventSource spec, an unexpected stream close triggers error + reconnect with Last-Event-ID.
        this.handleDisconnect()
      }
    } catch {
      if (this.closed) return
      this.handleDisconnect()
    }
  }

  private dispatchBlock(block: string): void {
    if (!block.trim() || this.closed) return
    let eventName = 'message'
    const dataLines: string[] = []
    let id: string | null = null

    for (const line of block.split('\n')) {
      if (line.startsWith(':')) continue
      const colonIdx = line.indexOf(':')
      const field = colonIdx === -1 ? line : line.slice(0, colonIdx)
      let value = colonIdx === -1 ? '' : line.slice(colonIdx + 1)
      if (value.startsWith(' ')) value = value.slice(1)

      if (field === 'event') eventName = value || 'message'
      else if (field === 'data') dataLines.push(value)
      else if (field === 'id') id = value
    }

    if (id !== null) {
      this.lastEventId = id
    }
    if (dataLines.length === 0) return

    const message = new MessageEvent(eventName, {
      data: dataLines.join('\n'),
      lastEventId: this.lastEventId,
    })
    this.dispatchEvent(message)
  }

  private handleDisconnect(): void {
    if (this.closed) return
    this.readyState = FetchEventSource.CONNECTING
    this.dispatchEvent(new Event('error'))
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      if (!this.closed) {
        void this.connect()
      }
    }, 80)
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.readyState = FetchEventSource.CLOSED
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    this.abortController?.abort()
    this.abortController = null
    openEventSources.delete(this)
  }
}

beforeAll(() => {
  Object.defineProperty(window, 'scrollTo', {
    configurable: true,
    writable: true,
    value: vi.fn(),
  })
  Object.defineProperty(globalThis, 'EventSource', {
    configurable: true,
    writable: true,
    value: FetchEventSource,
  })
  server.listen({ onUnhandledFrame: 'error' })
})

// Visitors who have been here before. test/intro.test.tsx covers the first visit.
beforeEach(() => window.localStorage.setItem('callahead.introSeen.v1', '1'))

afterEach(() => {
  for (const source of [...openEventSources]) {
    source.close()
  }
  openEventSources.clear()
  cleanup()
  server.resetHandlers()
  resetMockState()
  setCsrfToken(null)
  window.localStorage.clear()
  delete document.documentElement.dataset.textSize
  delete document.documentElement.dataset.contrast
})

afterAll(() => {
  server.close()
})
