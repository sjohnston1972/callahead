import {
  API_BASE,
  type BookingDetails,
  type CallEvent,
  type CallSnapshot,
} from '@callahead/contract'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { App, createAppQueryClient } from '../src/app/App'
import { BookingFields } from '../src/features/booking/BookingFields'
import { BookingOffer } from '../src/features/booking/BookingOffer'
import { BookingResult } from '../src/features/booking/BookingResult'
import {
  createInitialBookingDraft,
  formatVenueTimeZoneShort,
} from '../src/features/booking/bookingForm'
import {
  createLiveCallStateFromSnapshot,
  liveCallReducer,
} from '../src/features/live/liveCallReducer'
import { seedMockCall, setMockBookingScenario } from '../src/mocks/callEngine'
import { DEFAULT_MOCK_USER_ID } from '../src/mocks/fixtures/lisbon'
import { server } from '../src/mocks/server'

function makeSnapshot(id: string, overrides: Partial<CallSnapshot> = {}): CallSnapshot {
  return {
    id,
    kind: 'simulated',
    branch: {
      id: 'branch-casa-lima',
      name: 'Casa Lima',
      address: 'Rua de São Miguel 18, 1100-544 Lisboa',
      timeZone: 'Europe/Lisbon',
    },
    state: 'connected',
    createdAt: '2026-12-20T12:00:00Z',
    startedAt: '2026-12-20T12:00:05Z',
    spokenLang: 'pt-PT',
    readingLang: 'en-GB',
    questionIds: ['peanuts'],
    captions: [],
    findings: [],
    followUps: [],
    sharing: { status: 'private' },
    lastSeq: 5,
    revision: 0,
    ...overrides,
  }
}

function renderAt(path: string, client = createAppQueryClient()) {
  return {
    client,
    ...render(<App queryClient={client} initialEntries={[path]} />),
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('B1 review fixes — Issues #1 to #7', () => {
  describe('Issue #1: late HTTP answer and stale snapshot cannot overwrite newer offers', () => {
    it('ignores booking_answer_applied when screen already moved on to offer 2', () => {
      const initial = createLiveCallStateFromSnapshot(
        makeSnapshot('call-race-1', {
          lastSeq: 5,
          booking: {
            status: 'offered',
            date: '2027-01-15',
            time: '19:30',
            partySize: 2,
            offer: {
              id: 'offer-1',
              kind: 'all_met',
              expiresAt: '2027-01-15T12:00:30Z',
              change: false,
              concerns: [],
            },
          },
        }),
      )

      // Offer 2 arrives on the live SSE stream before HTTP response for offer 1 returns.
      const offer2Event: CallEvent = {
        callId: 'call-race-1',
        seq: 7,
        at: '2027-01-15T12:00:10Z',
        type: 'booking',
        booking: {
          status: 'offered',
          date: '2027-01-15',
          time: '20:00',
          partySize: 2,
          condition: 'Only high tables',
          offer: {
            id: 'offer-2',
            kind: 'all_met',
            expiresAt: '2027-01-15T12:00:40Z',
            change: true,
            previous: { date: '2027-01-15', time: '19:30', partySize: 2 },
            concerns: [],
          },
        },
      }
      const afterOffer2 = liveCallReducer(initial, { type: 'apply_event', event: offer2Event })
      expect(afterOffer2?.booking?.offer?.id).toBe('offer-2')

      // Late HTTP response from tapping offer-1 arrives with { status: 'booking' }.
      const afterLateReply = liveCallReducer(afterOffer2, {
        type: 'booking_answer_applied',
        offerId: 'offer-1',
        booking: {
          status: 'booking',
          date: '2027-01-15',
          time: '19:30',
          partySize: 2,
        },
      })

      // Offer 2 MUST remain on screen untouched!
      expect(afterLateReply?.booking?.status).toBe('offered')
      expect(afterLateReply?.booking?.offer?.id).toBe('offer-2')
      expect(afterLateReply?.booking?.time).toBe('20:00')
    })

    it('rejects a refetched snapshot whose lastSeq is older than the newest live event (including terminal)', () => {
      const initial = createLiveCallStateFromSnapshot(
        makeSnapshot('call-stale-snap', {
          lastSeq: 5,
          booking: {
            status: 'offered',
            date: '2027-01-15',
            time: '19:30',
            partySize: 2,
            offer: {
              id: 'offer-1',
              kind: 'all_met',
              expiresAt: '2027-01-15T12:00:30Z',
              change: false,
              concerns: [],
            },
          },
        }),
      )

      const newerEvent: CallEvent = {
        callId: 'call-stale-snap',
        seq: 8,
        at: '2027-01-15T12:00:10Z',
        type: 'booking',
        booking: {
          status: 'offered',
          date: '2027-01-15',
          time: '20:00',
          partySize: 2,
          offer: {
            id: 'offer-2',
            kind: 'not_all_met',
            expiresAt: '2027-01-15T12:00:40Z',
            change: true,
            previous: { date: '2027-01-15', time: '19:30', partySize: 2 },
            concerns: [{ questionId: 'peanuts', text: 'Staff unsure.' }],
          },
        },
      }
      const afterEvent = liveCallReducer(initial, { type: 'apply_event', event: newerEvent })
      expect(afterEvent?.lastSeq).toBe(8)
      expect(afterEvent?.booking?.offer?.id).toBe('offer-2')

      // Stale active snapshot with lastSeq 6 must be ignored
      const afterStaleActive = liveCallReducer(afterEvent, {
        type: 'hydrate_snapshot',
        snapshot: makeSnapshot('call-stale-snap', {
          lastSeq: 6,
          booking: {
            status: 'booking',
            date: '2027-01-15',
            time: '19:30',
            partySize: 2,
          },
        }),
      })
      expect(afterStaleActive?.booking?.offer?.id).toBe('offer-2')
      expect(afterStaleActive?.lastSeq).toBe(8)

      // Stale terminal snapshot with lastSeq 7 (< 8) must also be ignored
      const afterStaleTerminal = liveCallReducer(afterEvent, {
        type: 'hydrate_snapshot',
        snapshot: makeSnapshot('call-stale-snap', {
          state: 'complete',
          lastSeq: 7,
          booking: {
            status: 'not_booked',
            reason: 'declined',
            date: '2027-01-15',
            time: '19:30',
            partySize: 2,
          },
        }),
      })
      expect(afterStaleTerminal?.booking?.offer?.id).toBe('offer-2')
      expect(afterStaleTerminal?.state).toBe('connected')
    })
  })

  describe('Issue #2: countdown uses server time (event.at / snapshot Date header) and never exceeds 30s', () => {
    it('shows 30s (not 150s) when the device clock is 2 minutes slow on a live SSE event', () => {
      vi.useFakeTimers()
      // Server time is 12:00:00Z, device clock is 2 minutes SLOW (11:58:00Z)
      vi.setSystemTime(new Date('2027-01-15T11:58:00Z'))

      const initial = createLiveCallStateFromSnapshot(
        makeSnapshot('call-slow-clock', { lastSeq: 5 }),
      )
      const offerEvent: CallEvent = {
        callId: 'call-slow-clock',
        seq: 6,
        at: '2027-01-15T12:00:00Z',
        type: 'booking',
        booking: {
          status: 'offered',
          date: '2027-01-15',
          time: '19:30',
          partySize: 2,
          offer: {
            id: 'offer-slow-1',
            kind: 'all_met',
            expiresAt: '2027-01-15T12:00:30Z',
            change: false,
            concerns: [],
          },
        },
      }
      const next = liveCallReducer(initial, { type: 'apply_event', event: offerEvent })
      if (!next?.booking) throw new Error('Expected booking state')

      render(
        <BookingOffer
          booking={next.booking}
          timeZone="Europe/Lisbon"
          offerDeadlineMs={next.offerClock?.deadlineMs}
          isSubmitting={false}
          answerError={null}
          onAnswer={vi.fn()}
        />,
      )

      expect(screen.getByTestId('booking-offer-countdown')).toHaveTextContent('30 seconds left')
      expect(screen.getByTestId('booking-offer-countdown')).not.toHaveTextContent('150')

      act(() => {
        vi.advanceTimersByTime(10_000)
      })
      expect(screen.getByTestId('booking-offer-countdown')).toHaveTextContent('20 seconds left')
    })

    it('uses snapshot Date header when device clock is 2 minutes fast on reload, and clamps to <= 30s', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      // Server Date header is 12:00:05 GMT, offer expires at 12:00:30Z (25s left),
      // while device clock is 2 minutes FAST (12:02:00Z).
      vi.setSystemTime(new Date('2027-01-15T12:02:00Z'))

      server.use(
        http.get(`${API_BASE}/calls/call-fast-clock`, () =>
          HttpResponse.json(
            makeSnapshot('call-fast-clock', {
              booking: {
                status: 'offered',
                date: '2027-01-15',
                time: '19:30',
                partySize: 2,
                offer: {
                  id: 'offer-fast-1',
                  kind: 'not_all_met',
                  expiresAt: '2027-01-15T12:00:30Z',
                  change: false,
                  concerns: [{ questionId: 'peanuts', text: 'Staff unsure.' }],
                },
              },
            }),
            {
              headers: {
                Date: 'Fri, 15 Jan 2027 12:00:05 GMT',
                'Cache-Control': 'no-store',
              },
            },
          ),
        ),
        http.get(`${API_BASE}/calls/call-fast-clock/events`, () => {
          const stream = new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(': connected\n\n'))
            },
          })
          return new HttpResponse(stream, {
            headers: { 'Content-Type': 'text/event-stream' },
          })
        }),
      )

      renderAt('/calls/call-fast-clock/live')
      const countdown = await screen.findByTestId('booking-offer-countdown')
      expect(countdown).toHaveTextContent('25 seconds left')
      expect(countdown).not.toHaveTextContent('Waiting for the restaurant')
    })

    it('never shows more than 30 seconds even if expiresAt is > 30s ahead of event.at', () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2027-01-15T12:00:00Z'))

      const initial = createLiveCallStateFromSnapshot(makeSnapshot('call-clamp', { lastSeq: 1 }))
      const event: CallEvent = {
        callId: 'call-clamp',
        seq: 2,
        at: '2027-01-15T12:00:00Z',
        type: 'booking',
        booking: {
          status: 'offered',
          date: '2027-01-15',
          time: '19:30',
          partySize: 2,
          offer: {
            id: 'offer-clamp-1',
            kind: 'all_met',
            expiresAt: '2027-01-15T12:00:45Z',
            change: false,
            concerns: [],
          },
        },
      }
      const next = liveCallReducer(initial, { type: 'apply_event', event })
      if (!next?.booking) throw new Error('Expected booking state')

      render(
        <BookingOffer
          booking={next.booking}
          timeZone="Europe/Lisbon"
          offerDeadlineMs={next.offerClock?.deadlineMs}
          isSubmitting={false}
          answerError={null}
          onAnswer={vi.fn()}
        />,
      )

      expect(screen.getByTestId('booking-offer-countdown')).toHaveTextContent('30 seconds left')
    })
  })

  describe('Issue #3: keyboard focus stays inside the popup from the heading in both directions', () => {
    it('wraps Shift+Tab from heading to last button and Tab from heading to first button without escaping', () => {
      const booking: BookingDetails = {
        status: 'offered',
        date: '2027-01-15',
        time: '19:30',
        partySize: 2,
        offer: {
          id: 'offer-focus-1',
          kind: 'all_met',
          expiresAt: '2027-01-15T12:00:30Z',
          change: false,
          concerns: [],
        },
      }

      render(
        <div>
          <button type="button">Outside before</button>
          <BookingOffer
            booking={booking}
            timeZone="Europe/Lisbon"
            isSubmitting={false}
            answerError={null}
            onAnswer={vi.fn()}
          />
          <button type="button">Outside after</button>
        </div>,
      )

      const dialog = screen.getByRole('dialog')
      const heading = within(dialog).getByRole('heading', {
        name: 'Staff said yes to everything you asked',
      })
      const bookBtn = within(dialog).getByRole('button', { name: 'Book this table' })
      const notNowBtn = within(dialog).getByRole('button', { name: 'Not now' })

      expect(document.activeElement).toBe(heading)

      // Shift+Tab from heading MUST wrap to the last button inside the dialog (not escape behind!)
      fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
      expect(document.activeElement).toBe(notNowBtn)

      // Tab from last button wraps to first button
      fireEvent.keyDown(document, { key: 'Tab' })
      expect(document.activeElement).toBe(bookBtn)

      // Shift+Tab from first button wraps to last button
      fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
      expect(document.activeElement).toBe(notNowBtn)

      // Tab from heading moves to first button inside dialog
      heading.focus()
      fireEvent.keyDown(document, { key: 'Tab' })
      expect(document.activeElement).toBe(bookBtn)
    })
  })

  describe('Issue #4: uses offer.previous (also after reload) and removes previousBookingTerms from reducer', () => {
    it('renders You asked for beside Restaurant offered directly from offer.previous on reload', async () => {
      const expiresAt = new Date(Date.now() + 25_000).toISOString().replace(/\.\d{3}Z$/, 'Z')
      seedMockCall(
        makeSnapshot('call-change-reload', {
          booking: {
            status: 'offered',
            date: '2027-01-15',
            time: '20:00',
            partySize: 2,
            condition: 'Only high tables',
            offer: {
              id: 'offer-change-reload-1',
              kind: 'all_met',
              expiresAt,
              change: true,
              previous: { date: '2027-01-15', time: '19:30', partySize: 2 },
              concerns: [],
            },
          },
        }),
        DEFAULT_MOCK_USER_ID,
      )

      const state = createLiveCallStateFromSnapshot(makeSnapshot('call-check-shape'))
      expect('previousBookingTerms' in state).toBe(false)

      renderAt('/calls/call-change-reload/live')
      const comparison = await screen.findByTestId('booking-offer-change-comparison')
      expect(comparison).toHaveTextContent('You asked for')
      expect(comparison).toHaveTextContent('19:30')
      expect(comparison).toHaveTextContent('Restaurant offered')
      expect(comparison).toHaveTextContent('20:00')
      expect(comparison).toHaveTextContent('Only high tables')
    })
  })

  describe('Issue #5: time zone abbreviation uses the booking date and time, never today', () => {
    it('shows summer WEST/BST for a July booking made in winter across fields, offer, previous terms, and summary', () => {
      vi.useFakeTimers()
      // Today is 20 December 2026 (winter: Lisbon is WET, London is GMT)
      vi.setSystemTime(new Date('2026-12-20T12:00:00Z'))

      expect(formatVenueTimeZoneShort('Europe/Lisbon', '2027-07-15', '19:00')).toBe('WEST')
      expect(formatVenueTimeZoneShort('Europe/London', '2027-07-15', '19:00')).toBe('BST')
      expect(formatVenueTimeZoneShort('Europe/London', '2027-01-15', '19:00')).toBe('GMT')

      // BookingFields shows WEST when date is in July even though today is December
      const draft = {
        ...createInitialBookingDraft('Europe/Lisbon', ['peanuts']),
        enabled: true,
        date: '2027-07-15',
        time: '19:00',
      }
      const { unmount: unmountFields } = render(
        <BookingFields
          idPrefix="ask"
          mode="real"
          timeZone="Europe/Lisbon"
          draft={draft}
          errors={{}}
          onChange={vi.fn()}
          onClearError={vi.fn()}
        />,
      )
      expect(screen.getByText(/WEST/)).toBeInTheDocument()
      unmountFields()

      // BookingOffer shows GMT for March winter previous terms and BST for April summer offered terms
      const { unmount: unmountOffer } = render(
        <BookingOffer
          booking={{
            status: 'offered',
            date: '2027-04-10',
            time: '19:00',
            partySize: 2,
            offer: {
              id: 'offer-dst-1',
              kind: 'all_met',
              expiresAt: '2026-12-20T12:00:30Z',
              change: true,
              previous: { date: '2027-03-10', time: '19:00', partySize: 2 },
              concerns: [],
            },
          }}
          timeZone="Europe/London"
          isSubmitting={false}
          answerError={null}
          onAnswer={vi.fn()}
        />,
      )
      const comparison = screen.getByTestId('booking-offer-change-comparison')
      expect(comparison).toHaveTextContent('19:00 (GMT)')
      expect(comparison).toHaveTextContent('19:00 (BST)')
      unmountOffer()

      // BookingResult shows BST for a July London booking when viewed in December
      render(
        <BookingResult
          timeZone="Europe/London"
          booking={{
            status: 'confirmed',
            date: '2027-07-15',
            time: '19:00',
            partySize: 2,
          }}
        />,
      )
      expect(screen.getByTestId('booking-result')).toHaveTextContent('19:00 (BST)')
    })
  })

  describe('Issue #6: withdrawn offer announces once, new offer gets focus, and taps within 500 ms are ignored', () => {
    it('closes withdrawn offer, announces "We will ask you again in a moment.", focuses new offer, and ignores taps within 500 ms', () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2027-01-15T12:00:00Z'))

      const onAnswer = vi.fn()
      const offer1: BookingDetails = {
        status: 'offered',
        date: '2027-01-15',
        time: '19:30',
        partySize: 2,
        offer: {
          id: 'offer-w-1',
          kind: 'all_met',
          expiresAt: '2027-01-15T12:00:30Z',
          change: false,
          concerns: [],
        },
      }

      const { rerender } = render(
        <BookingOffer
          booking={offer1}
          timeZone="Europe/Lisbon"
          offerDeadlineMs={Date.now() + 30_000}
          isSubmitting={false}
          answerError={null}
          onAnswer={onAnswer}
        />,
      )
      expect(screen.getByRole('dialog')).toBeInTheDocument()

      // Offer 1 is taken away before its time -> status returns to 'requested'
      rerender(
        <BookingOffer
          booking={{
            status: 'requested',
            date: '2027-01-15',
            time: '19:30',
            partySize: 2,
          }}
          timeZone="Europe/Lisbon"
          isSubmitting={false}
          answerError={null}
          onAnswer={onAnswer}
        />,
      )

      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      expect(screen.getByTestId('booking-offer-announcement')).toHaveTextContent(
        'We will ask you again in a moment.',
      )

      // A new offer (offer-w-2) arrives -> panel opens, heading gets focus, fresh announcement, 500 ms tap guard active
      act(() => {
        vi.advanceTimersByTime(1000)
      })
      const offer2: BookingDetails = {
        status: 'offered',
        date: '2027-01-15',
        time: '19:30',
        partySize: 2,
        offer: {
          id: 'offer-w-2',
          kind: 'not_all_met',
          expiresAt: '2027-01-15T12:00:31Z',
          change: false,
          concerns: [{ questionId: 'peanuts', text: 'Staff clarified fryer is shared.' }],
        },
      }
      rerender(
        <BookingOffer
          booking={offer2}
          timeZone="Europe/Lisbon"
          offerDeadlineMs={Date.now() + 30_000}
          isSubmitting={false}
          answerError={null}
          onAnswer={onAnswer}
        />,
      )

      const panel = screen.getByTestId('booking-offer-panel')
      const panelHeading = within(panel).getByRole('heading', {
        name: 'Review answers before booking',
      })
      expect(document.activeElement).toBe(panelHeading)
      expect(screen.getByTestId('booking-offer-announcement')).toHaveTextContent(
        /Review answers before booking.*30 seconds left/,
      )

      // Tap within 500 ms MUST be ignored so a tap meant for offer-w-1 cannot trigger offer-w-2
      const bookAnywayBtn = within(panel).getByRole('button', { name: 'Book anyway' })
      fireEvent.click(bookAnywayBtn)
      act(() => {
        vi.advanceTimersByTime(499)
      })
      fireEvent.click(bookAnywayBtn)
      expect(onAnswer).not.toHaveBeenCalled()

      // At 500 ms after replacement, tapping works normally
      act(() => {
        vi.advanceTimersByTime(1)
      })
      fireEvent.click(bookAnywayBtn)
      expect(onAnswer).toHaveBeenCalledTimes(1)
      expect(onAnswer).toHaveBeenCalledWith('offer-w-2', 'book')
    })

    it('supports the simulated offer_withdrawn mock scenario (offer 1 withdrawn, new offer 2 follows)', async () => {
      setMockBookingScenario('offer_withdrawn')
      const sessionRes = await fetch(`${API_BASE}/session`)
      const { csrfToken } = (await sessionRes.json()) as { csrfToken: string }

      const startRes = await fetch(`${API_BASE}/calls`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrfToken,
          'Idempotency-Key': 'idem-withdrawn-1',
        },
        body: JSON.stringify({
          branchId: 'branch-casa-lima',
          spokenLang: 'pt-PT',
          readingLang: 'en-GB',
          questionIds: ['peanuts', 'step_free_route'],
          confirmRecentCheck: true,
          booking: {
            date: '2027-01-20',
            time: '19:30',
            partySize: 2,
            firstName: 'Alex',
            lastName: 'Morgan',
            phoneNumber: '+447700900123',
          },
        }),
      })
      expect(startRes.status).toBe(201)
      const { callId } = (await startRes.json()) as { callId: string }

      // First offer (all_met) appears, then is withdrawn, then a new offer (not_all_met) arrives
      let firstOfferId = ''
      await waitFor(
        async () => {
          const res = await fetch(`${API_BASE}/calls/${callId}`)
          const snap = (await res.json()) as CallSnapshot
          expect(snap.booking?.status).toBe('offered')
          expect(snap.booking?.offer?.kind).toBe('all_met')
          firstOfferId = snap.booking?.offer?.id ?? ''
        },
        { timeout: 6000, interval: 25 },
      )
      expect(firstOfferId).toBeTruthy()

      let secondOfferId = ''
      await waitFor(
        async () => {
          const res = await fetch(`${API_BASE}/calls/${callId}`)
          const snap = (await res.json()) as CallSnapshot
          expect(snap.booking?.status).toBe('offered')
          expect(snap.booking?.offer?.kind).toBe('not_all_met')
          expect(snap.booking?.offer?.id).not.toBe(firstOfferId)
          secondOfferId = snap.booking?.offer?.id ?? ''
        },
        { timeout: 6000, interval: 30 },
      )
      expect(secondOfferId).toBeTruthy()

      // Answering withdrawn offer 1 is rejected with 409; answering offer 2 succeeds with 200
      const staleRes = await fetch(`${API_BASE}/calls/${callId}/booking`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
        body: JSON.stringify({ offerId: firstOfferId, decision: 'book' }),
      })
      expect(staleRes.status).toBe(409)

      const okRes = await fetch(`${API_BASE}/calls/${callId}/booking`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
        body: JSON.stringify({ offerId: secondOfferId, decision: 'book' }),
      })
      expect(okRes.status).toBe(200)
    })
  })

  describe('Issue #7: popup heading has real flex gap from subtext so focus ring cannot touch it', () => {
    it('renders the dialog heading wrapper with a flex gap not overridden by m-0', () => {
      render(
        <BookingOffer
          booking={{
            status: 'offered',
            date: '2027-01-15',
            time: '19:30',
            partySize: 2,
            offer: {
              id: 'offer-gap-1',
              kind: 'all_met',
              expiresAt: '2027-01-15T12:00:30Z',
              change: false,
              concerns: [],
            },
          }}
          timeZone="Europe/Lisbon"
          isSubmitting={false}
          answerError={null}
          onAnswer={vi.fn()}
        />,
      )

      const dialog = screen.getByRole('dialog')
      const heading = within(dialog).getByRole('heading', {
        name: 'Staff said yes to everything you asked',
      })
      const wrapper = heading.parentElement
      expect(wrapper?.className).toContain('flex-col')
      expect(wrapper?.className).toMatch(/gap-(?:3|3\.5|4)/)
    })
  })
})
