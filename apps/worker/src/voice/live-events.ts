// Sends a call's events to every browser that is watching (server-sent events).
import { CaptionSchema, type CallEvent, type Caption } from '@callahead/contract'

const encoder = new TextEncoder()
const HEARTBEAT_MS = 15_000
/** A browser this many events behind is dropped. It reconnects and catches up from the saved events. */
const MAX_BEHIND = 500

const asLine = (event: CallEvent) => `id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`
const asText = (event: CallEvent) => encoder.encode(asLine(event))

export class LiveEvents {
  private watchers = new Set<{ send: (event: CallEvent) => void; close: () => void }>()

  constructor(private readonly storage: DurableObjectStorage) {}

  /** How many pages are open on this call. */
  get watching(): number {
    return this.watchers.size
  }

  /** Saves the event first, so that a browser which reconnects misses nothing. */
  publish(event: CallEvent, keep: boolean): void {
    if (keep) void this.storage.put(`event:${String(event.seq).padStart(8, '0')}`, event)
    for (const watcher of this.watchers) watcher.send(event)
  }

  /** Replays saved events after the given number, then continues live, unless the call is over. */
  async watch(after: number, over: boolean): Promise<Response> {
    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>()
    const writer = writable.getWriter()
    const write = (bytes: Uint8Array) => {
      if ((writer.desiredSize ?? 0) < -MAX_BEHIND) {
        stop()
        void writer.abort(new Error('Too far behind')).catch(() => undefined)
      } else void writer.write(bytes).catch(stop)
    }
    const heartbeat = setInterval(() => write(encoder.encode(': still here\n\n')), HEARTBEAT_MS)

    // Events that happen while the old ones are being read wait here, to keep the order right.
    let waiting: CallEvent[] | undefined = []
    const watcher = {
      send: (event: CallEvent) => {
        if (waiting) waiting.push(event)
        else write(asText(event))
      },
      close: () => {
        if (waiting) return void (over = true) // close after the replay below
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
    const missed: CallEvent[] = []
    for (const event of [...saved.values(), ...waiting]) {
      if (event.seq <= last) continue
      last = event.seq
      missed.push(event)
    }
    if (missed.length) write(encoder.encode(missed.map(asLine).join('')))
    waiting = undefined
    if (over) {
      watcher.close()
      this.watchers.delete(watcher)
    }
    return new Response(readable, {
      headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' },
    })
  }

  /** The final words of the call, each in its latest version, in the order they were first said. */
  async captions(): Promise<Caption[]> {
    const latest = new Map<string, Caption>()
    for (const event of (await this.storage.list<CallEvent>({ prefix: 'event:' })).values()) {
      if (event.type === 'caption') latest.set(event.utteranceId, CaptionSchema.parse(event))
    }
    return [...latest.values()]
  }

  /** Deletes these captions for good, in every version. */
  async eraseCaptions(utteranceIds: string[]): Promise<void> {
    const gone = new Set(utteranceIds)
    const saved = await this.storage.list<CallEvent>({ prefix: 'event:' })
    const keys = [...saved].flatMap(([key, event]) => (event.type === 'caption' && gone.has(event.utteranceId) ? [key] : []))
    await Promise.all(keys.map((key) => this.storage.delete(key)))
  }

  closeAll(): void {
    for (const watcher of this.watchers) watcher.close()
    this.watchers.clear()
  }
}
