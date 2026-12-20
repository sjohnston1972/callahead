import { CallEventSchema, type CallEvent } from '@callahead/contract'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EventSourceCallStreamAdapter } from '../src/api/stream'

/** As in a browser: an event with a name goes only to listeners for that name. */
class FakeEventSource extends EventTarget {
  static last: FakeEventSource
  constructor(readonly url: string) {
    super()
    FakeEventSource.last = this
  }
  close() {}
}

afterEach(() => vi.unstubAllGlobals())

describe('the real event stream', () => {
  it('passes on every type of event in the contract', () => {
    vi.stubGlobal('EventSource', FakeEventSource)
    const seen: CallEvent[] = []
    new EventSourceCallStreamAdapter().subscribe('c1', 0, { onEvent: (event) => seen.push(event), onError: () => undefined })

    const base = { callId: 'c1', at: '2027-01-15T20:00:00.000Z' }
    const table = { date: '2027-01-16', time: '20:00', partySize: 2 }
    const offer = { id: 'o1', kind: 'all_met', expiresAt: '2027-01-15T20:00:30.000Z', change: false, concerns: [] }
    const bodies: Record<CallEvent['type'], object> = {
      state: { state: 'connected' },
      caption: { utteranceId: 'u1', final: true, speaker: 'staff', original: 'Sim.', originalLang: 'pt-PT', translationStatus: 'pending' },
      message: { messageId: 'm1', clientMessageId: 'k1', status: 'accepted' },
      finding: {
        finding: {
          id: 'f1', questionId: 'peanuts', topic: 'peanuts', status: 'answered', value: 'yes', text: 'None.',
          caveats: [], source: 'staff', observedAt: base.at, eligibleForSharing: false,
        },
      },
      booking: { booking: { status: 'offered', ...table, offer } },
    }
    const sent = Object.entries(bodies).map(([type, body], index) => ({ ...base, type, seq: index + 1, ...body }))
    expect(CallEventSchema.options.map((option) => option.shape.type.value).sort()).toEqual(Object.keys(bodies).sort())
    for (const event of sent) FakeEventSource.last.dispatchEvent(new MessageEvent(event.type, { data: JSON.stringify(event) }))

    expect(seen.map(({ type }) => type)).toEqual(Object.keys(bodies))
  })
})
