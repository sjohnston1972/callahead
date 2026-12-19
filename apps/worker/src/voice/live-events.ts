// Sends a call's events to every browser that is watching (server-sent events).
import type { CallEvent } from '@callahead/contract'

const encoder = new TextEncoder()
const HEARTBEAT_MS = 15_000

const asText = (event: CallEvent) =>
  encoder.encode(`id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)

export class LiveEvents {
  private watchers = new Set<{ send: (event: CallEvent) => void; close: () => void }>()

  constructor(private readonly storage: DurableObjectStorage) {}

  /** Saves the event first, so that a browser which reconnects misses nothing. */
  publish(event: CallEvent, keep: boolean): void {
    if (keep) void this.storage.put(`event:${String(event.seq).padStart(8, '0')}`, event)
    for (const watcher of this.watchers) watcher.send(event)
  }

  /** Replays saved events after the given number, then continues live. */
  async watch(after: number): Promise<Response> {
    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>()
    const writer = writable.getWriter()
    const write = (bytes: Uint8Array) => void writer.write(bytes).catch(stop)
    const heartbeat = setInterval(() => write(encoder.encode(': still here\n\n')), HEARTBEAT_MS)

    // Events that happen while the old ones are being read wait here, to keep the order right.
    let waiting: CallEvent[] | undefined = []
    const watcher = {
      send: (event: CallEvent) => {
        if (waiting) waiting.push(event)
        else write(asText(event))
      },
      close: () => {
        clearInterval(heartbeat)
        void writer.close().catch(() => undefined)
      },
    }
    const stop = () => {
      clearInterval(heartbeat)
      this.watchers.delete(watcher)
    }
    void writer.closed.catch(stop)
    this.watchers.add(watcher)

    const saved = await this.storage.list<CallEvent>({ prefix: 'event:' })
    let last = after
    for (const event of [...saved.values(), ...waiting]) {
      if (event.seq <= last) continue
      last = event.seq
      write(asText(event))
    }
    waiting = undefined
    return new Response(readable, {
      headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' },
    })
  }

  closeAll(): void {
    for (const watcher of this.watchers) watcher.close()
    this.watchers.clear()
  }
}
