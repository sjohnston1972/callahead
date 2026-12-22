import { API_BASE, type CallEvent, type CallSnapshot } from '@callahead/contract'
import { QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  EventSourceCallStreamAdapter,
  STREAM_RECONNECT_DELAYS_MS,
  type CallStreamAdapter,
  type CallStreamHandlers,
} from '../src/api'
import { App, createAppQueryClient } from '../src/app/App'
import { CHUNK_RELOAD_STORAGE_KEY, clearChunkReload } from '../src/app/chunkReload'
import { ErrorBoundary } from '../src/app/ErrorBoundary'
import { LiveCallScreen } from '../src/features/live/LiveCallScreen'
import { seedMockCall } from '../src/mocks/callEngine'
import {
  DEFAULT_MOCK_USER_EMAIL,
  DEFAULT_MOCK_USER_ID,
  MOCK_DEMO_ACCESS_CODE,
  SEEDED_SHAREABLE_CALL_ID,
} from '../src/mocks/fixtures/lisbon'
import { configureMockSession } from '../src/mocks/handlers'
import { server } from '../src/mocks/server'

function makeBaseSnapshot(overrides: Partial<CallSnapshot> = {}): CallSnapshot {
  return {
    id: 'call-fix5-1',
    kind: 'real',
    branch: {
      id: 'branch-casa-lima',
      name: 'Casa Lima',
      address: 'Rua de São Miguel 18, 1100-544 Lisboa',
      timeZone: 'Europe/Lisbon',
    },
    state: 'connected',
    statusDetail: 'Asking questions',
    createdAt: '2026-12-20T14:00:00Z',
    startedAt: '2026-12-20T14:00:05Z',
    sharing: { status: 'private' },
    spokenLang: 'pt-PT',
    readingLang: 'en-GB',
    questionIds: ['peanuts', 'step_free_route'],
    lastSeq: 2,
    revision: 1,
    captions: [],
    findings: [],
    followUps: [],
    ...overrides,
  }
}

function createManualStreamAdapter() {
  let activeHandlers: CallStreamHandlers | null = null
  const adapter: CallStreamAdapter = {
    subscribe: (_callId, _afterSeq, handlers) => {
      activeHandlers = handlers
      return {
        close: () => {
          if (activeHandlers === handlers) {
            activeHandlers = null
          }
        },
      }
    },
  }
  return {
    adapter,
    get isSubscribed() {
      return activeHandlers !== null
    },
    emitOpen: () => activeHandlers?.onOpen?.(),
    emitEvent: (event: CallEvent) => activeHandlers?.onEvent(event),
    emitError: () => activeHandlers?.onError(new Error('dropped')),
  }
}

function renderAt(path: string, client = createAppQueryClient()) {
  return {
    client,
    ...render(<App queryClient={client} initialEntries={[path]} />),
  }
}

function renderLiveWithAdapter(callId: string, adapter: CallStreamAdapter) {
  const client = createAppQueryClient()
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/calls/${callId}/live`]}>
        <Routes>
          <Route path="/calls/:id/live" element={<LiveCallScreen streamAdapter={adapter} />} />
          <Route path="/calls/:id" element={<h1>Summary target</h1>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  sessionStorage.clear()
  window.history.replaceState({}, '', '/')
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true })
})

describe('Fix5 web issues (#40-#46, #48, #51-#54)', () => {
  describe('#41 EventSource reconnect on CLOSED (readyState 2)', () => {
    it('reopens with 1, 2, 4, 8, 8s backoff from last seq, retries immediately on online/visible, never opens two streams, and stops on close', () => {
      vi.useFakeTimers()

      class ControllableEventSource extends EventTarget {
        static instances: ControllableEventSource[] = []
        static openCount = 0
        static maxConcurrentOpen = 0

        readyState = 0
        closed = false
        constructor(readonly url: string) {
          super()
          ControllableEventSource.instances.push(this)
          ControllableEventSource.openCount += 1
          ControllableEventSource.maxConcurrentOpen = Math.max(
            ControllableEventSource.maxConcurrentOpen,
            ControllableEventSource.openCount,
          )
        }
        emitOpen() {
          this.readyState = 1
          this.dispatchEvent(new Event('open'))
        }
        emitEvent(event: CallEvent) {
          this.dispatchEvent(new MessageEvent(event.type, { data: JSON.stringify(event) }))
        }
        failClosed() {
          this.readyState = 2
          this.dispatchEvent(new Event('error'))
        }
        close() {
          if (!this.closed) {
            this.closed = true
            this.readyState = 2
            ControllableEventSource.openCount -= 1
          }
        }
      }

      vi.stubGlobal('EventSource', ControllableEventSource)

      const received: CallEvent[] = []
      const errors: unknown[] = []
      let polledSeq = 2
      const sub = new EventSourceCallStreamAdapter().subscribe('call-41', 2, {
        getAfterSeq: () => polledSeq,
        onEvent: (ev) => received.push(ev),
        onError: (err) => errors.push(err),
      })

      expect(ControllableEventSource.instances).toHaveLength(1)
      expect(ControllableEventSource.instances[0]?.url).toContain('after=2')

      // Receive seq 5, then close permanently -> must retry after 1s with after=5
      ControllableEventSource.instances[0]?.emitOpen()
      ControllableEventSource.instances[0]?.emitEvent({
        callId: 'call-41',
        seq: 5,
        at: '2026-12-20T14:00:10Z',
        type: 'state',
        state: 'connected',
      })
      expect(received).toHaveLength(1)
      ControllableEventSource.instances[0]?.failClosed()

      // Backoff: 1s, 2s, 4s, 8s, 8s
      const expectedDelays = [...STREAM_RECONNECT_DELAYS_MS, 8000]
      for (let i = 0; i < expectedDelays.length; i += 1) {
        const delay = expectedDelays[i]
        if (delay === undefined) throw new Error('Expected delay')
        const before = ControllableEventSource.instances.length
        vi.advanceTimersByTime(delay - 1)
        expect(ControllableEventSource.instances).toHaveLength(before)
        vi.advanceTimersByTime(1)
        expect(ControllableEventSource.instances).toHaveLength(before + 1)
        const latest = ControllableEventSource.instances.at(-1)
        if (!latest) throw new Error('Expected latest EventSource')
        expect(latest.url).toContain(i === 0 ? 'after=5' : 'after=7')
        if (i === 0) {
          // Simulate polling advancing seq to 7 while stream was down
          polledSeq = 7
        }
        latest.failClosed()
      }

      // Immediate retry on browser 'online' event (while waiting on 8s timer)
      const countBeforeOnline = ControllableEventSource.instances.length
      window.dispatchEvent(new Event('online'))
      expect(ControllableEventSource.instances).toHaveLength(countBeforeOnline + 1)
      ControllableEventSource.instances.at(-1)?.failClosed()

      // Immediate retry when document becomes visible
      const countBeforeVisible = ControllableEventSource.instances.length
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        value: 'visible',
      })
      document.dispatchEvent(new Event('visibilitychange'))
      expect(ControllableEventSource.instances).toHaveLength(countBeforeVisible + 1)

      // Never two streams open at the same time
      expect(ControllableEventSource.maxConcurrentOpen).toBe(1)

      // Unsubscribing stops all reconnects even on online/timers
      ControllableEventSource.instances.at(-1)?.failClosed()
      sub.close()
      const countAfterClose = ControllableEventSource.instances.length
      vi.advanceTimersByTime(20_000)
      window.dispatchEvent(new Event('online'))
      expect(ControllableEventSource.instances).toHaveLength(countAfterClose)
    })

    it('announces connection loss once across repeated failures and restoration once on recovery', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      const baseSnap = makeBaseSnapshot({
        id: 'call-41-announce',
        state: 'connected',
        statusDetail: 'Asking questions',
      })
      let snapshotDetail = 'Asking questions'
      server.use(
        http.get(`${API_BASE}/calls/call-41-announce`, () =>
          HttpResponse.json({
            ...baseSnap,
            statusDetail: snapshotDetail,
          }),
        ),
      )

      const stream = createManualStreamAdapter()
      renderLiveWithAdapter('call-41-announce', stream.adapter)
      await screen.findByText('Casa Lima')
      await waitFor(() => expect(stream.isSubscribed).toBe(true))

      const stateRegion = screen.getByTestId('live-state-announcements')

      // Initial open while never disconnected must NOT announce "Connection restored."
      act(() => {
        stream.emitOpen()
      })
      expect(stateRegion).not.toHaveTextContent('Connection restored.')

      // First error announces connection loss
      act(() => {
        stream.emitError()
      })
      expect(stateRegion).toHaveTextContent(/Reconnecting\.\.\. Connection lost\./i)

      // While still reconnecting, fallback snapshot poll updates the state announcement
      snapshotDetail = 'Checking with kitchen'
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5100)
      })
      await waitFor(() => {
        expect(stateRegion).toHaveTextContent('Connected. Checking with kitchen')
      })

      // A further error while still reconnecting must NOT overwrite with "Connection lost" again
      act(() => {
        stream.emitError()
      })
      expect(stateRegion).toHaveTextContent('Connected. Checking with kitchen')
      expect(stateRegion).not.toHaveTextContent(/Connection lost/i)

      // Recovery announces restoration once
      act(() => {
        stream.emitOpen()
      })
      expect(stateRegion).toHaveTextContent('Connection restored.')

      // Another state update followed by a duplicate open must NOT re-announce "Connection restored."
      act(() => {
        stream.emitEvent({
          callId: 'call-41-announce',
          seq: 4,
          at: '2026-12-20T14:00:25Z',
          type: 'state',
          state: 'connected',
          statusDetail: 'Back on the line',
        })
      })
      expect(stateRegion).toHaveTextContent('Connected. Back on the line')

      act(() => {
        stream.emitOpen()
      })
      expect(stateRegion).toHaveTextContent('Connected. Back on the line')
      expect(stateRegion).not.toHaveTextContent('Connection restored.')
    })
  })

  describe('#40 and #44 Delete account safety and booking warnings', () => {
    it('shows the account email and booking warning in the delete-account dialog, closes when another account signs in, and stops if server session changed before delete', async () => {
      const user = userEvent.setup()
      configureMockSession({
        signedIn: true,
        userId: DEFAULT_MOCK_USER_ID,
        email: DEFAULT_MOCK_USER_EMAIL,
        isDemo: false,
      })

      renderAt('/preferences')
      const openBtn = await screen.findByRole('button', { name: 'Delete my account' })
      await user.click(openBtn)

      const dialog = screen.getByRole('dialog', { name: 'Delete your account?' })
      expect(within(dialog).getByText(`Account: ${DEFAULT_MOCK_USER_EMAIL}`)).toBeInTheDocument()
      expect(
        within(dialog).getByText(
          'This does not cancel any table that is booked. Ring the restaurant to cancel.',
        ),
      ).toBeInTheDocument()

      // Account switches in another tab -> new signed-in tab broadcasts automatically (no focus event),
      // closing the dialog and showing + announcing the "not deleted" notice.
      configureMockSession({
        signedIn: true,
        userId: 'user-b',
        email: 'bob@example.com',
        isDemo: false,
      })
      const secondTab = render(
        <App queryClient={createAppQueryClient()} initialEntries={['/']} />,
      )
      await waitFor(() => {
        expect(screen.queryByRole('dialog', { name: 'Delete your account?' })).not.toBeInTheDocument()
      })
      const alertNotice = await screen.findByRole('alert')
      expect(alertNotice).toHaveTextContent(
        'Another account is now signed in. Your account was not deleted.',
      )
      secondTab.unmount()

      // Now open as Bob, then server switches to Charlie BEFORE clicking Confirm (no focus event!)
      await user.click(screen.getByRole('button', { name: 'Delete my account' }))
      const bobDialog = screen.getByRole('dialog', { name: 'Delete your account?' })
      expect(within(bobDialog).getByText('Account: bob@example.com')).toBeInTheDocument()

      let deleteCalls = 0
      server.use(
        http.delete(`${API_BASE}/account`, () => {
          deleteCalls += 1
          return new HttpResponse(null, { status: 204 })
        }),
      )
      configureMockSession({
        signedIn: true,
        userId: 'user-c',
        email: 'charlie@example.com',
        isDemo: false,
      })

      await user.click(within(bobDialog).getByRole('button', { name: 'Delete my account' }))

      await waitFor(() => {
        expect(screen.queryByRole('dialog', { name: 'Delete your account?' })).not.toBeInTheDocument()
      })
      expect(deleteCalls).toBe(0)
      expect(
        await screen.findByText('Another account is now signed in. Your account was not deleted.'),
      ).toBeInTheDocument()
    })

    it('shows the table cancellation warning and tel: link when deleting a call with confirmed, unconfirmed, or checking booking, and omits it otherwise', async () => {
      const user = userEvent.setup()

      seedMockCall(
        makeBaseSnapshot({
          id: 'call-del-confirmed',
          state: 'complete',
          booking: {
            status: 'confirmed',
            date: '2027-01-16',
            time: '19:30',
            partySize: 2,
            restaurantPhone: '+351218874321',
          },
        }),
      )

      const view1 = renderAt('/calls/call-del-confirmed')
      await user.click(await screen.findByRole('button', { name: 'Delete this call' }))
      const dialog1 = screen.getByRole('dialog', { name: 'Delete this call?' })
      expect(
        within(dialog1).getByText(
          'This does not cancel your table. To cancel it, ring the restaurant.',
        ),
      ).toBeInTheDocument()
      expect(within(dialog1).getByRole('link', { name: /\+351218874321/ })).toHaveAttribute(
        'href',
        'tel:+351218874321',
      )
      view1.unmount()

      seedMockCall(
        makeBaseSnapshot({
          id: 'call-del-unconfirmed',
          state: 'complete',
          booking: {
            status: 'unconfirmed',
            date: '2027-01-16',
            time: '19:30',
            partySize: 2,
          },
        }),
      )
      const view2 = renderAt('/calls/call-del-unconfirmed')
      await user.click(await screen.findByRole('button', { name: 'Delete this call' }))
      const dialog2 = screen.getByRole('dialog', { name: 'Delete this call?' })
      expect(
        within(dialog2).getByText(
          'This does not cancel your table. To cancel it, ring the restaurant.',
        ),
      ).toBeInTheDocument()
      expect(within(dialog2).queryByRole('link')).not.toBeInTheDocument()
      view2.unmount()

      seedMockCall(
        makeBaseSnapshot({
          id: 'call-del-checking',
          state: 'complete',
          booking: {
            status: 'checking',
            date: '2027-01-16',
            time: '19:30',
            partySize: 2,
            restaurantPhone: '+351218874321',
          },
        }),
      )
      const viewChecking = renderAt('/calls/call-del-checking')
      await user.click(await screen.findByRole('button', { name: 'Delete this call' }))
      const dialogChecking = screen.getByRole('dialog', { name: 'Delete this call?' })
      expect(
        within(dialogChecking).getByText(
          'This does not cancel your table. To cancel it, ring the restaurant.',
        ),
      ).toBeInTheDocument()
      expect(within(dialogChecking).getByRole('link', { name: /\+351218874321/ })).toHaveAttribute(
        'href',
        'tel:+351218874321',
      )
      viewChecking.unmount()

      seedMockCall(
        makeBaseSnapshot({
          id: 'call-del-not-booked',
          state: 'complete',
          booking: {
            status: 'not_booked',
            reason: 'full',
            date: '2027-01-16',
            time: '19:30',
            partySize: 2,
          },
        }),
      )
      const view3 = renderAt('/calls/call-del-not-booked')
      await user.click(await screen.findByRole('button', { name: 'Delete this call' }))
      const dialog3 = screen.getByRole('dialog', { name: 'Delete this call?' })
      expect(
        within(dialog3).queryByText(/This does not cancel your table/i),
      ).not.toBeInTheDocument()
      view3.unmount()
    })
  })

  describe('#43 Browser Back guard on live call with unsettled booking', () => {
    it('blocks real history Back with the same leave dialog, stays on Stay, and leaves on Leave anyway in one press', async () => {
      const user = userEvent.setup()
      class IdleEventSource extends EventTarget {
        readyState = 1
        close() {
          this.readyState = 2
        }
      }
      vi.stubGlobal('EventSource', IdleEventSource)
      seedMockCall(
        makeBaseSnapshot({
          id: 'call-back-43',
          state: 'connected',
          booking: {
            status: 'requested',
            date: '2027-01-16',
            time: '19:30',
            partySize: 2,
          },
        }),
      )

      window.history.replaceState({}, '', '/calls')

      render(<App queryClient={createAppQueryClient()} />)
      expect(await screen.findByRole('heading', { level: 1, name: 'Calls' })).toBeInTheDocument()

      // Navigate into the live call through React Router so history holds a router-managed entry
      await user.click(await screen.findByRole('link', { name: 'Return to live call' }))
      expect(await screen.findByText('Casa Lima')).toBeInTheDocument()
      expect(window.location.pathname).toBe('/calls/call-back-43/live')

      // Real browser history Back opens the leave dialog via useBlocker
      act(() => {
        window.history.back()
      })
      const dialog = await screen.findByRole('dialog', { name: 'Leave this call?' })
      expect(within(dialog).getByText(/If you leave now, we will not book a table/i)).toBeInTheDocument()

      await user.click(within(dialog).getByRole('button', { name: 'Stay on live call' }))
      expect(screen.queryByRole('dialog', { name: 'Leave this call?' })).not.toBeInTheDocument()
      expect(window.location.pathname).toBe('/calls/call-back-43/live')
      expect(screen.getByRole('heading', { level: 1, name: 'Live call' })).toBeInTheDocument()

      // Trigger real history Back again and confirm Leave anyway -> navigates away in one press
      act(() => {
        window.history.back()
      })
      const dialog2 = await screen.findByRole('dialog', { name: 'Leave this call?' })
      await user.click(within(dialog2).getByRole('button', { name: 'Leave anyway' }))
      expect(await screen.findByRole('heading', { level: 1, name: 'Calls' })).toBeInTheDocument()
      expect(window.location.pathname).toBe('/calls')
    })
  })

  describe('#45 Composer focus during send and call ending while typing/sending', () => {
    it('keeps textarea enabled and focused while sending, blocks a second send, and keeps words + moves focus to View call summary when call ends', async () => {
      const user = userEvent.setup()
      seedMockCall(makeBaseSnapshot({ id: 'call-45-unit', state: 'connected', lastSeq: 2 }))
      const stream = createManualStreamAdapter()

      let resolvePost: ((res: Response) => void) | null = null
      let postCount = 0
      server.use(
        http.post(`${API_BASE}/calls/call-45-unit/follow-ups`, () => {
          postCount += 1
          return new Promise<Response>((resolve) => {
            resolvePost = resolve
          })
        }),
      )

      renderLiveWithAdapter('call-45-unit', stream.adapter)
      await screen.findByText('Casa Lima')

      await user.click(screen.getByRole('button', { name: 'Type a follow-up' }))
      const textarea = screen.getByLabelText('Ask a follow-up question')
      await user.type(textarea, 'Are the chips cooked separately?')
      await user.click(screen.getByRole('button', { name: 'Send' }))

      // While sending: textarea stays enabled and focused, Send button is disabled
      expect(textarea).toBeEnabled()
      expect(textarea).toHaveFocus()
      expect(screen.getByRole('button', { name: 'Sending...' })).toBeDisabled()
      expect(postCount).toBe(1)

      // Complete first send -> box clears and remains focused
      await act(async () => {
        resolvePost?.(HttpResponse.json({ messageId: 'm-45-1', status: 'accepted' }, { status: 202 }))
      })
      await waitFor(() => expect(textarea).toHaveValue(''))
      expect(textarea).toBeEnabled()
      expect(textarea).toHaveFocus()

      // User starts typing another question and the call ends mid-draft
      await user.type(textarea, 'Do you have gluten-free bread?')
      act(() => {
        stream.emitEvent({
          callId: 'call-45-unit',
          seq: 5,
          at: '2026-12-20T14:02:00Z',
          type: 'state',
          state: 'complete',
        })
      })

      const unsentAlert = await screen.findByTestId('live-unsent-on-end')
      expect(unsentAlert).toHaveTextContent(
        'Your question was not sent, because the call has ended.',
      )
      expect(unsentAlert).toHaveTextContent('Do you have gluten-free bread?')

      const viewSummary = screen.getByRole('link', { name: 'View call summary' })
      await waitFor(() => {
        expect(viewSummary).toHaveFocus()
      })
    })

    it('strips sent question from the start when user keeps typing while sending, and leaves box untouched if edited another way', async () => {
      const user = userEvent.setup()
      seedMockCall(makeBaseSnapshot({ id: 'call-45-typing', state: 'connected', lastSeq: 2 }))
      const stream = createManualStreamAdapter()

      const sentBodies: string[] = []
      let resolvePost: ((res: Response) => void) | null = null
      server.use(
        http.post(`${API_BASE}/calls/call-45-typing/follow-ups`, async ({ request }) => {
          const json = (await request.json()) as { text: string }
          sentBodies.push(json.text)
          return new Promise<Response>((resolve) => {
            resolvePost = resolve
          })
        }),
      )

      renderLiveWithAdapter('call-45-typing', stream.adapter)
      await screen.findByText('Casa Lima')

      await user.click(screen.getByRole('button', { name: 'Type a follow-up' }))
      const textarea = screen.getByLabelText('Ask a follow-up question')

      // 1. User sends first question and keeps typing new words at the end while it is in flight
      await user.type(textarea, 'Is the fryer separate?')
      await user.click(screen.getByRole('button', { name: 'Send' }))
      expect(sentBodies).toEqual(['Is the fryer separate?'])

      await user.type(textarea, ' What about dessert?')
      expect(textarea).toHaveValue('Is the fryer separate? What about dessert?')

      await act(async () => {
        resolvePost?.(HttpResponse.json({ messageId: 'm-t-1', status: 'accepted' }, { status: 202 }))
      })

      // Only the new words remain in the box, so sending again never asks the first question twice
      await waitFor(() => expect(textarea).toHaveValue('What about dessert?'))
      await user.click(screen.getByRole('button', { name: 'Send' }))
      expect(sentBodies).toEqual(['Is the fryer separate?', 'What about dessert?'])

      // 2. While the second question is in flight, user edits the box in another way (replaces it)
      await user.clear(textarea)
      await user.type(textarea, 'Do you have oat milk?')
      await act(async () => {
        resolvePost?.(HttpResponse.json({ messageId: 'm-t-2', status: 'accepted' }, { status: 202 }))
      })
      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled()
      })
      expect(textarea).toHaveValue('Do you have oat milk?')
    })

    it.each([
      ['a new question that begins in the same way', 'Is it halal', true, 'Is it halal certified?', 'Is it halal certified?'],
      ['the same question again, on purpose', 'Is it halal', true, 'Is it halal', 'Is it halal'],
      ['a longer word', 'Is the oil', false, 'y fish grilled?', 'Is the oily fish grilled?'],
      ['only the words that were added', 'Is it halal', false, ' And vegan?', 'And vegan?'],
    ])('after sending, the box keeps %s', async (_, sent, clears, typed, left) => {
      const user = userEvent.setup()
      seedMockCall(makeBaseSnapshot({ id: 'call-45-same', state: 'connected', lastSeq: 2 }))
      const stream = createManualStreamAdapter()
      let answer: ((response: Response) => void) | null = null
      server.use(
        http.post(
          `${API_BASE}/calls/call-45-same/follow-ups`,
          () => new Promise<Response>((resolve) => (answer = resolve)),
        ),
      )
      renderLiveWithAdapter('call-45-same', stream.adapter)
      await screen.findByText('Casa Lima')
      await user.click(screen.getByRole('button', { name: 'Type a follow-up' }))
      const textarea = screen.getByLabelText('Ask a follow-up question')
      await user.type(textarea, sent)
      await user.click(screen.getByRole('button', { name: 'Send' }))
      if (clears) await user.clear(textarea)
      await user.type(textarea, typed)
      await act(async () => {
        answer?.(HttpResponse.json({ messageId: 'm-s-1', status: 'accepted' }, { status: 202 }))
      })
      await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled())
      expect(textarea).toHaveValue(left)
    })
  })

  describe('#42 Offline requests fail immediately without endless Loading...', () => {
    it('fails immediately when offline on Explore and Restaurant pages and recovers on Try again when back online', async () => {
      const user = userEvent.setup()
      Object.defineProperty(navigator, 'onLine', { configurable: true, value: false })

      const exploreView = renderAt('/')
      expect(
        await screen.findByText(
          'You appear to be offline. Check your internet connection and try again.',
        ),
      ).toBeInTheDocument()
      expect(screen.queryByText('Searching restaurants...')).not.toBeInTheDocument()

      Object.defineProperty(navigator, 'onLine', { configurable: true, value: true })
      await user.click(screen.getByRole('button', { name: 'Try again' }))
      expect(await screen.findByRole('link', { name: /Casa Lima/i })).toBeInTheDocument()
      exploreView.unmount()

      Object.defineProperty(navigator, 'onLine', { configurable: true, value: false })
      const branchView = renderAt('/restaurants/branch-casa-lima')
      expect(
        await screen.findByText(
          'You appear to be offline. Check your internet connection and try again.',
        ),
      ).toBeInTheDocument()
      expect(screen.queryByText('Loading restaurant details...')).not.toBeInTheDocument()

      Object.defineProperty(navigator, 'onLine', { configurable: true, value: true })
      await user.click(screen.getByRole('button', { name: 'Try again' }))
      expect(await screen.findByRole('heading', { level: 1, name: /Casa Lima/i })).toBeInTheDocument()
      branchView.unmount()
    })

    it('treats ordinary TypeError as a general fault with Reload the page, reloads chunk errors once via sessionStorage, updates offline notice on online, and focuses heading after Try again', async () => {
      const user = userEvent.setup()
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

      try {
        // 1. Ordinary TypeError -> general notice with "Reload the page" only (NOT "Try again" / internet message)
        function ThrowOrdinaryTypeError(): null {
          throw new TypeError("Cannot read properties of undefined (reading 'name')")
        }
        const onReloadOrdinary = vi.fn()
        const ordinaryView = render(
          <MemoryRouter>
            <ErrorBoundary onReload={onReloadOrdinary}>
              <ThrowOrdinaryTypeError />
            </ErrorBoundary>
          </MemoryRouter>,
        )
        expect(
          screen.getByText(
            'CallAhead ran into an unexpected error. Try reloading or return to Explore.',
          ),
        ).toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Reload the page' })).toBeInTheDocument()
        expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument()
        expect(onReloadOrdinary).not.toHaveBeenCalled()
        ordinaryView.unmount()

        // 2. Chunk load error while online (1st time) -> reloads once by itself and remembers in sessionStorage
        function ThrowChunkError(): null {
          throw new TypeError(
            'Failed to fetch dynamically imported module: http://127.0.0.1:4173/assets/Saved.js',
          )
        }
        const onReloadChunk1 = vi.fn()
        const chunkView1 = render(
          <MemoryRouter>
            <ErrorBoundary onReload={onReloadChunk1}>
              <ThrowChunkError />
            </ErrorBoundary>
          </MemoryRouter>,
        )
        expect(onReloadChunk1).toHaveBeenCalledTimes(1)
        expect(sessionStorage.getItem(CHUNK_RELOAD_STORAGE_KEY)).toBe('1')
        chunkView1.unmount()

        // 3. Chunk load error while online (2nd time, sessionStorage already marked) -> no loop, shows BOTH buttons
        const onReloadChunk2 = vi.fn()
        const chunkView2 = render(
          <MemoryRouter>
            <ErrorBoundary onReload={onReloadChunk2}>
              <ThrowChunkError />
            </ErrorBoundary>
          </MemoryRouter>,
        )
        expect(onReloadChunk2).not.toHaveBeenCalled()
        // The internet is fine, so it is not blamed. Only the sentence is an alert, not the title and the buttons.
        expect(screen.getByRole('alert')).toHaveTextContent(
          /^This page could not be loaded. There may be a new version of CallAhead, so please reload the page.$/,
        )
        expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual([
          'Reload the page',
          'Try again',
        ])
        // "Try again" that fails again keeps the keyboard on this page.
        await user.click(screen.getByRole('button', { name: 'Try again' }))
        await waitFor(() =>
          expect(screen.getByRole('heading', { name: 'Something went wrong' })).toHaveFocus(),
        )
        expect(onReloadChunk2).not.toHaveBeenCalled()
        chunkView2.unmount()

        // Once a page file has loaded again, the next new version may reload once more.
        clearChunkReload()
        const onReloadChunk3 = vi.fn()
        const chunkView3 = render(
          <MemoryRouter>
            <ErrorBoundary onReload={onReloadChunk3}>
              <ThrowChunkError />
            </ErrorBoundary>
          </MemoryRouter>,
        )
        expect(onReloadChunk3).toHaveBeenCalledTimes(1)
        chunkView3.unmount()

        // 4. Offline chunk error -> offline notice updates by itself on 'online', and "Try again" focuses page heading
        sessionStorage.clear()
        Object.defineProperty(navigator, 'onLine', { configurable: true, value: false })
        let shouldFail = true
        function RecoverablePage() {
          if (shouldFail) {
            throw new TypeError(
              'Failed to fetch dynamically imported module: http://127.0.0.1:4173/assets/Demo.js',
            )
          }
          return <h1 tabIndex={-1}>Recovered page</h1>
        }
        const onReloadOffline = vi.fn()
        const offlineView = render(
          <MemoryRouter>
            <main id="main-content" tabIndex={-1}>
              <ErrorBoundary onReload={onReloadOffline}>
                <RecoverablePage />
              </ErrorBoundary>
            </main>
          </MemoryRouter>,
        )
        expect(onReloadOffline).not.toHaveBeenCalled()
        expect(
          screen.getByText(
            'You appear to be offline. Check your internet connection and try again.',
          ),
        ).toBeInTheDocument()

        // Coming back online updates the notice by itself
        Object.defineProperty(navigator, 'onLine', { configurable: true, value: true })
        act(() => {
          window.dispatchEvent(new Event('online'))
        })
        expect(
          screen.getByText('You are back online. Try again to load this page.'),
        ).toBeInTheDocument()
        expect(
          screen.queryByText(
            'You appear to be offline. Check your internet connection and try again.',
          ),
        ).not.toBeInTheDocument()

        // Clicking "Try again" renders the page and moves focus to its heading
        shouldFail = false
        await user.click(screen.getByRole('button', { name: 'Try again' }))
        const recoveredHeading = await screen.findByRole('heading', {
          level: 1,
          name: 'Recovered page',
        })
        expect(recoveredHeading).toHaveFocus()
        offlineView.unmount()
      } finally {
        consoleErrorSpy.mockRestore()
      }
    })
  })

  describe('#40 Signing out in another tab', () => {
    it('says that nobody is signed in, not that another account is', async () => {
      const user = userEvent.setup()
      configureMockSession({ signedIn: true, userId: 'user-a', email: 'alice@example.com', isDemo: false })
      renderAt('/preferences')
      await user.click(await screen.findByRole('button', { name: 'Delete my account' }))
      await screen.findByRole('dialog', { name: 'Delete your account?' })
      configureMockSession({ signedIn: false })
      act(() => {
        window.dispatchEvent(new Event('focus'))
      })
      expect(
        await screen.findByText('You were signed out. Your account was not deleted.'),
      ).toBeInTheDocument()
      expect(screen.queryByText(/Another account is now signed in/)).not.toBeInTheDocument()
    })
  })

  describe('#46 and #52 Retention wording and Demo page translation/phone-in copy', () => {
    it('shows distinct real-call vs demo-call 30-day retention text, presets captions to English, suggests live translation, and explains phone-in demo', async () => {
      const user = userEvent.setup()

      // Real call review
      const askView = renderAt('/restaurants/branch-casa-lima/ask')
      await screen.findByRole('button', { name: 'Review and call' })
      await user.click(screen.getByLabelText(/^Peanuts/i))
      await user.click(screen.getByRole('button', { name: 'Review and call' }))
      expect(
        screen.getByText(
          'We keep the word-for-word text of your call for 30 days, and the person who runs CallAhead can read it to fix faults. The answers and the summary stay until you delete the call.',
        ),
      ).toBeInTheDocument()
      askView.unmount()

      // Demo page phone-in + Step 2
      configureMockSession({ signedIn: false })
      const demoView = renderAt('/demo')
      const phoneIn = await screen.findByRole('region', {
        name: 'Or ring us and play the restaurant.',
      })
      expect(
        within(phoneIn).getByText(
          'You hear the result on the phone. Nothing appears on this page.',
        ),
      ).toBeInTheDocument()
      expect(
        within(phoneIn).getByText(
          'We delete everything about a demo call after 30 days. Until then, the person who runs CallAhead can read the text to fix faults.',
        ),
      ).toBeInTheDocument()

      // Unlock Step 2 (with lowercase code — also verifies #54!)
      await user.type(screen.getByLabelText('Demo access code'), MOCK_DEMO_ACCESS_CODE.toLowerCase())
      await user.click(screen.getByRole('button', { name: 'Continue' }))

      const captionSelect = await screen.findByLabelText('Language for your captions')
      expect(captionSelect).toHaveValue('en-GB')
      expect(
        screen.getByText(
          'To see live translation, choose Portuguese and answer in Portuguese, or choose captions in another language.',
        ),
      ).toBeInTheDocument()
      expect(
        screen.getAllByText(
          'We delete everything about a demo call after 30 days. Until then, the person who runs CallAhead can read the text to fix faults.',
        ).length,
      ).toBe(2)
      demoView.unmount()
    })
  })

  describe('#48 Refused typed question reasons and question_limit', () => {
    it('shows each refusal reason, offers Send again only for not_checked, keeps words for others, and disables box on question_limit with no wait time', async () => {
      const user = userEvent.setup()
      seedMockCall(makeBaseSnapshot({ id: 'call-48-reasons', state: 'connected', lastSeq: 2 }))
      const stream = createManualStreamAdapter()

      let nextReply:
        | { status: 202; body: { messageId: string; status: 'failed'; reason: 'personal' | 'unsuitable' | 'not_checked' | 'call_over' } }
        | { status: 429; body: { error: { code: 'question_limit'; message: string } } } = {
        status: 202,
        body: { messageId: 'm-1', status: 'failed', reason: 'personal' },
      }

      server.use(
        http.post(`${API_BASE}/calls/call-48-reasons/follow-ups`, () =>
          HttpResponse.json(nextReply.body, { status: nextReply.status }),
        ),
      )

      renderLiveWithAdapter('call-48-reasons', stream.adapter)
      await screen.findByText('Casa Lima')
      await user.click(screen.getByRole('button', { name: 'Type a follow-up' }))
      const input = screen.getByLabelText('Ask a follow-up question')

      // 1. personal -> keeps text, NO "Send again"
      await user.type(input, 'Call Steven at 07700 900123')
      await user.click(screen.getByRole('button', { name: 'Send' }))
      expect(
        (
          await screen.findAllByText(
            'Not asked: a question cannot contain names or contact details.',
          )
        ).length,
      ).toBeGreaterThanOrEqual(1)
      expect(input).toHaveValue('Call Steven at 07700 900123')
      expect(screen.queryByRole('button', { name: 'Send again' })).not.toBeInTheDocument()

      // 2. unsuitable -> keeps text, NO "Send again"
      nextReply = {
        status: 202,
        body: { messageId: 'm-2', status: 'failed', reason: 'unsuitable' },
      }
      await user.clear(input)
      await user.type(input, 'Tell me a joke')
      await user.click(screen.getByRole('button', { name: 'Send' }))
      expect(
        (
          await screen.findAllByText(
            'Not asked: this does not look like a question for the restaurant.',
          )
        ).length,
      ).toBeGreaterThanOrEqual(1)
      expect(input).toHaveValue('Tell me a joke')
      expect(screen.queryByRole('button', { name: 'Send again' })).not.toBeInTheDocument()

      // 3. call_over -> NO "Send again"
      nextReply = {
        status: 202,
        body: { messageId: 'm-3', status: 'failed', reason: 'call_over' },
      }
      await user.clear(input)
      await user.type(input, 'One last question?')
      await user.click(screen.getByRole('button', { name: 'Send' }))
      expect(
        (await screen.findAllByText('Not asked: the call ended first.')).length,
      ).toBeGreaterThanOrEqual(1)
      expect(screen.queryByRole('button', { name: 'Send again' })).not.toBeInTheDocument()

      // 4. not_checked -> DOES offer "Send again"
      nextReply = {
        status: 202,
        body: { messageId: 'm-4', status: 'failed', reason: 'not_checked' },
      }
      await user.clear(input)
      await user.type(input, 'Are nuts used in sauces?')
      await user.click(screen.getByRole('button', { name: 'Send' }))
      expect(
        (
          await screen.findAllByText(
            'Not asked: we could not check it. You can send it again.',
          )
        ).length,
      ).toBeGreaterThanOrEqual(1)
      expect(screen.getByRole('button', { name: 'Send again' })).toBeInTheDocument()

      // 5. question_limit (429) -> switches box off with exact message and NO wait time
      nextReply = {
        status: 429,
        body: {
          error: {
            code: 'question_limit',
            message: 'Too many questions',
          },
        },
      }
      await user.clear(input)
      await user.type(input, 'Eleventh question?')
      await user.click(screen.getByRole('button', { name: 'Send' }))
      const alert = await screen.findByRole('alert')
      expect(alert).toHaveTextContent('You cannot ask more questions in this call.')
      expect(alert).not.toHaveTextContent(/wait|minute|second/i)
      expect(input).toBeDisabled()
      expect(screen.queryByRole('button', { name: 'Send again' })).not.toBeInTheDocument()
    })
  })

  describe('#51 Start call refusals on Ask and Demo', () => {
    it('handles conflict (active call vs busy restaurant), restaurant_limit, daily_cap_reached and quota_reached on Ask', async () => {
      const user = userEvent.setup()

      let errorToReturn: { status: number; code: string; message: string } = {
        status: 409,
        code: 'conflict',
        message: 'Busy',
      }
      let sessionActiveCallId: string | null = null

      server.use(
        http.get(`${API_BASE}/session`, () =>
          HttpResponse.json({
            user: { id: DEFAULT_MOCK_USER_ID, email: DEFAULT_MOCK_USER_EMAIL, isDemo: false },
            csrfToken: 'csrf-51',
            activeCallId: sessionActiveCallId,
            languages: { spoken: ['pt-PT', 'en-GB'], reading: ['en-GB', 'pt-PT'] },
            calling: {
              allowed: true,
              quota: { usedToday: 0, dailyLimit: 3, usedThisMonth: 0, monthlyLimit: 10 },
            },
          }),
        ),
        http.post(`${API_BASE}/calls`, () =>
          HttpResponse.json(
            { error: { code: errorToReturn.code, message: errorToReturn.message } },
            { status: errorToReturn.status },
          ),
        ),
      )

      renderAt('/restaurants/branch-casa-lima/ask')
      await screen.findByRole('button', { name: 'Review and call' })
      await user.click(screen.getByLabelText(/^Peanuts/i))
      await user.click(screen.getByRole('button', { name: 'Review and call' }))

      // 1. conflict with NO active call in session -> restaurant already on phone
      await user.click(screen.getByRole('button', { name: 'Start call' }))
      expect(
        await screen.findByText(
          'This restaurant is already on the phone with us. Try again in a few minutes.',
        ),
      ).toBeInTheDocument()

      // 2. restaurant_limit -> had its calls for today
      errorToReturn = { status: 429, code: 'restaurant_limit', message: 'Limit' }
      await user.click(screen.getByRole('button', { name: 'Start call' }))
      expect(
        await screen.findByText(
          'This restaurant has already had its calls for today. Try again tomorrow.',
        ),
      ).toBeInTheDocument()

      // 3. daily_cap_reached -> site daily cap sentence
      errorToReturn = { status: 429, code: 'daily_cap_reached', message: 'Cap' }
      await user.click(screen.getByRole('button', { name: 'Start call' }))
      expect(
        await screen.findByText(
          'CallAhead has reached its daily call limit for all users today. Please try again tomorrow.',
        ),
      ).toBeInTheDocument()

      // 4. quota_reached -> diner's own limit
      errorToReturn = { status: 429, code: 'quota_reached', message: 'Quota' }
      await user.click(screen.getByRole('button', { name: 'Start call' }))
      expect(
        await screen.findByText(
          'You have reached your call limit and cannot start another call right now.',
        ),
      ).toBeInTheDocument()

      // 5. conflict WITH active call in refreshed session -> shows active call notice + link
      errorToReturn = { status: 409, code: 'conflict', message: 'Active call' }
      sessionActiveCallId = 'call-active-51'
      await user.click(screen.getByRole('button', { name: 'Start call' }))
      expect(
        await screen.findByText(
          'A call is already in progress. Open it or wait for it to finish before starting another.',
        ),
      ).toBeInTheDocument()
      expect(screen.getByRole('link', { name: 'Open live call' })).toHaveAttribute(
        'href',
        '/calls/call-active-51/live',
      )
    })

    it('handles daily_cap_reached and conflict with session refresh on /demo', async () => {
      const user = userEvent.setup()
      let demoError: { status: number; code: string } = { status: 429, code: 'daily_cap_reached' }
      let demoActiveCallId: string | null = null

      server.use(
        http.get(`${API_BASE}/session`, () =>
          HttpResponse.json({
            user: { id: 'demo-user', email: null, isDemo: true },
            csrfToken: 'csrf-demo-51',
            activeCallId: demoActiveCallId,
            languages: { spoken: ['pt-PT', 'en-GB'], reading: ['en-GB', 'pt-PT'] },
            calling: { allowed: true, quota: null },
          }),
        ),
        http.post(`${API_BASE}/demo/calls`, () =>
          HttpResponse.json(
            { error: { code: demoError.code, message: 'Refused' } },
            { status: demoError.status },
          ),
        ),
      )

      renderAt('/demo')
      await user.selectOptions(await screen.findByLabelText('Country'), '+44')
      await user.type(screen.getByLabelText('Phone number'), '7700900123')
      await user.click(screen.getByLabelText('I agree to receive one automated call to this number'))

      // daily_cap_reached
      await user.click(screen.getByRole('button', { name: 'Start demo call' }))
      expect(
        await screen.findByText('The daily demo call limit has been reached. Try again tomorrow.'),
      ).toBeInTheDocument()

      // conflict WITHOUT active call in session -> demo-specific number-busy message (never restaurant message)
      demoError = { status: 409, code: 'conflict' }
      demoActiveCallId = null
      await user.click(screen.getByRole('button', { name: 'Start demo call' }))
      expect(
        await screen.findByText(
          'A demo call to this number is already running. Try again in a few minutes.',
        ),
      ).toBeInTheDocument()
      expect(
        screen.queryByText(/This restaurant is already on the phone with us/i),
      ).not.toBeInTheDocument()

      // restaurant_limit branch was removed for demo -> falls through to generic demo call error
      demoError = { status: 429, code: 'restaurant_limit' }
      await user.click(screen.getByRole('button', { name: 'Start demo call' }))
      expect(
        await screen.findByText('Could not start the demo call right now. Please try again.'),
      ).toBeInTheDocument()
      expect(
        screen.queryByText(/This restaurant has already had its calls for today/i),
      ).not.toBeInTheDocument()

      // conflict with active call -> refreshes session and links to live call
      demoError = { status: 409, code: 'conflict' }
      demoActiveCallId = 'call-demo-active-51'
      await user.click(screen.getByRole('button', { name: 'Start demo call' }))
      expect(await screen.findByRole('link', { name: 'Open live call' })).toHaveAttribute(
        'href',
        '/calls/call-demo-active-51/live',
      )
    })
  })

  describe('#53 Sound wave moves only while somebody speaks', () => {
    it('moves only for 2 seconds after a live caption and never on hold, in silence, when paused, or with reduced motion', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
      seedMockCall(makeBaseSnapshot({ id: 'call-53-wave', state: 'connected', lastSeq: 2 }))
      const stream = createManualStreamAdapter()

      renderLiveWithAdapter('call-53-wave', stream.adapter)
      await screen.findByText('Casa Lima')
      await waitFor(() => expect(stream.isSubscribed).toBe(true))

      const wave = screen.getByTestId('live-sound-wave')
      // Silent initially even when connected
      expect(wave).toHaveAttribute('data-speaking', 'false')
      expect(wave.className).not.toContain('speaking')

      // Live caption starts wave, then 2 seconds of silence stops it
      act(() => {
        stream.emitEvent({
          callId: 'call-53-wave',
          seq: 3,
          at: '2026-12-20T14:00:10Z',
          type: 'caption',
          utteranceId: 'u-53-1',
          final: false,
          speaker: 'staff',
          original: 'Boa tarde',
          originalLang: 'pt-PT',
          translationStatus: 'pending',
        })
      })
      expect(wave).toHaveAttribute('data-speaking', 'true')
      expect(wave.className).toContain('speaking')

      act(() => {
        vi.advanceTimersByTime(2000)
      })
      expect(wave).toHaveAttribute('data-speaking', 'false')
      expect(wave.className).not.toContain('speaking')

      // Pause announcements stops wave immediately even while speaking
      act(() => {
        stream.emitEvent({
          callId: 'call-53-wave',
          seq: 4,
          at: '2026-12-20T14:00:13Z',
          type: 'caption',
          utteranceId: 'u-53-2',
          final: true,
          speaker: 'assistant',
          original: 'Olá',
          originalLang: 'pt-PT',
          translationStatus: 'not_needed',
        })
      })
      expect(wave).toHaveAttribute('data-speaking', 'true')
      await user.click(screen.getByRole('button', { name: 'Pause announcements' }))
      expect(wave).toHaveAttribute('data-speaking', 'false')

      // Resume announcements -> speaking again until hold arrives
      await user.click(screen.getByRole('button', { name: 'Resume announcements' }))
      act(() => {
        stream.emitEvent({
          callId: 'call-53-wave',
          seq: 5,
          at: '2026-12-20T14:00:14Z',
          type: 'state',
          state: 'connected',
          statusDetail: 'On hold',
        })
        stream.emitEvent({
          callId: 'call-53-wave',
          seq: 6,
          at: '2026-12-20T14:00:15Z',
          type: 'caption',
          utteranceId: 'u-53-3',
          final: false,
          speaker: 'staff',
          original: 'Um momento',
          originalLang: 'pt-PT',
          translationStatus: 'pending',
        })
      })
      expect(wave).toHaveAttribute('data-speaking', 'false')
    })

    it('never moves when prefers-reduced-motion: reduce is active', async () => {
      const originalMatchMedia = window.matchMedia
      window.matchMedia = vi.fn().mockImplementation((query: string) => ({
        matches: query === '(prefers-reduced-motion: reduce)',
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }))

      try {
        seedMockCall(makeBaseSnapshot({ id: 'call-53-rm', state: 'connected', lastSeq: 2 }))
        const stream = createManualStreamAdapter()
        renderLiveWithAdapter('call-53-rm', stream.adapter)
        await screen.findByText('Casa Lima')
        await waitFor(() => expect(stream.isSubscribed).toBe(true))

        act(() => {
          stream.emitEvent({
            callId: 'call-53-rm',
            seq: 3,
            at: '2026-12-20T14:00:10Z',
            type: 'caption',
            utteranceId: 'u-rm-1',
            final: true,
            speaker: 'staff',
            original: 'Sim',
            originalLang: 'pt-PT',
            translationStatus: 'not_needed',
          })
        })

        expect(screen.getByTestId('live-sound-wave')).toHaveAttribute('data-speaking', 'false')
      } finally {
        window.matchMedia = originalMatchMedia
      }
    })
  })

  describe('#54 Mock server parity with real worker', () => {
    it('accepts demo code in any case, emits SSE event: names, and returns 409 stale_preview when publishing a withdrawn report again', async () => {
      // Establish session & CSRF token
      const sessionRes = await fetch(`${API_BASE}/session`)
      const sessionJson = (await sessionRes.json()) as { csrfToken: string }
      const csrf = sessionJson.csrfToken

      // 1. Mock SSE emits `event: <type>` matching real server (live-events.ts)
      const startRes = await fetch(`${API_BASE}/calls`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrf,
          'Idempotency-Key': 'idem-54-sse',
        },
        body: JSON.stringify({
          branchId: 'branch-casa-lima',
          spokenLang: 'pt-PT',
          readingLang: 'en-GB',
          questionIds: ['peanuts'],
        }),
      })
      expect(startRes.status).toBe(201)
      const { callId } = (await startRes.json()) as { callId: string }

      const sseRes = await fetch(`${API_BASE}/calls/${callId}/events?after=0`)
      expect(sseRes.status).toBe(200)
      const reader = sseRes.body?.getReader()
      if (!reader) throw new Error('Expected SSE reader')
      let rawChunk = ''
      for (let i = 0; i < 6 && !rawChunk.includes('event: '); i += 1) {
        const next = await reader.read()
        if (next.done) break
        rawChunk += new TextDecoder().decode(next.value)
      }
      await reader.cancel()
      expect(rawChunk).toMatch(/^event: (state|caption|finding|message|booking)$/m)

      // 2. Publish -> withdraw -> publish again (same idempotency key AND new key with same previewId) => 409 stale_preview
      const seededSnapRes = await fetch(`${API_BASE}/calls/${SEEDED_SHAREABLE_CALL_ID}`)
      expect(seededSnapRes.status).toBe(200)
      const seededSnap = (await seededSnapRes.json()) as {
        revision: number
        findings: Array<{ id: string; eligibleForSharing: boolean }>
      }
      const eligibleId = seededSnap.findings.find((f) => f.eligibleForSharing)?.id
      if (!eligibleId) throw new Error('Expected eligible finding on seeded shareable call')

      const previewRes = await fetch(`${API_BASE}/calls/${SEEDED_SHAREABLE_CALL_ID}/preview`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrf,
        },
        body: JSON.stringify({
          findingIds: [eligibleId],
          revision: seededSnap.revision,
        }),
      })
      expect(previewRes.status).toBe(200)
      const { previewId } = (await previewRes.json()) as { previewId: string }

      const pubRes = await fetch(`${API_BASE}/reports`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrf,
          'Idempotency-Key': 'idem-54-pub',
        },
        body: JSON.stringify({ previewId }),
      })
      expect(pubRes.status).toBe(201)
      const { reportId } = (await pubRes.json()) as { reportId: string }

      const delRes = await fetch(`${API_BASE}/reports/${reportId}`, {
        method: 'DELETE',
        headers: { 'X-CSRF-Token': csrf },
      })
      expect(delRes.status).toBe(204)

      // Replay with SAME Idempotency-Key -> 409 stale_preview (matches handler.ts)
      const replaySameKey = await fetch(`${API_BASE}/reports`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrf,
          'Idempotency-Key': 'idem-54-pub',
        },
        body: JSON.stringify({ previewId }),
      })
      expect(replaySameKey.status).toBe(409)
      const replaySameKeyJson = (await replaySameKey.json()) as { error: { code: string } }
      expect(replaySameKeyJson.error.code).toBe('stale_preview')

      // Replay with NEW Idempotency-Key & same previewId -> 409 stale_preview (matches reports.ts)
      const replayNewKey = await fetch(`${API_BASE}/reports`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrf,
          'Idempotency-Key': 'idem-54-pub-2',
        },
        body: JSON.stringify({ previewId }),
      })
      expect(replayNewKey.status).toBe(409)
      const replayNewKeyJson = (await replayNewKey.json()) as { error: { code: string } }
      expect(replayNewKeyJson.error.code).toBe('stale_preview')

      // 3. Demo code accepted in lowercase
      const codeRes = await fetch(`${API_BASE}/auth/demo-code`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrf,
        },
        body: JSON.stringify({ code: MOCK_DEMO_ACCESS_CODE.toLowerCase() }),
      })
      expect(codeRes.status).toBe(204)
    })
  })
})
