import {
  API_BASE,
  type CallEvent,
  type CallSnapshot,
  type CallState,
} from '@callahead/contract'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import type { CallStreamAdapter, CallStreamHandlers } from '../src/api'
import { App, createAppQueryClient } from '../src/app/App'
import {
  createLiveCallStateFromSnapshot,
  liveCallReducer,
} from '../src/features/live/liveCallReducer'
import { LiveCallScreen } from '../src/features/live/LiveCallScreen'
import { QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router'
import { seedMockCall } from '../src/mocks/callEngine'
import { server } from '../src/mocks/server'

function makeBaseSnapshot(overrides: Partial<CallSnapshot> = {}): CallSnapshot {
  return {
    id: 'call-unit-1',
    kind: 'simulated',
    branch: {
      id: 'branch-casa-lima',
      name: 'Casa Lima',
      address: 'Rua de São Miguel 18, 1100-544 Lisboa',
      timeZone: 'Europe/Lisbon',
    },
    state: 'connected',
    statusDetail: 'Asking questions',
    createdAt: '2026-12-19T14:00:00Z',
    startedAt: '2026-12-19T14:00:05Z',
    sharing: { status: 'private' },
    spokenLang: 'pt-PT',
    readingLang: 'en-GB',
    questionIds: ['peanuts', 'step_free_route'],
    lastSeq: 2,
    revision: 0,
    captions: [],
    findings: [],
    followUps: [],
    ...overrides,
  }
}

function createManualStreamAdapter() {
  let activeHandlers: CallStreamHandlers | null = null
  let subscribedCallId: string | null = null
  let subscribedAfterSeq: number | null = null
  let closeCount = 0
  /** Like the real server: events sent before the page subscribes are replayed when it does. */
  let missed: CallEvent[] = []

  const adapter: CallStreamAdapter = {
    subscribe: (callId, afterSeq, handlers) => {
      subscribedCallId = callId
      subscribedAfterSeq = afterSeq
      activeHandlers = handlers
      const replay = missed.filter((event) => event.seq > afterSeq)
      missed = []
      if (replay.length) queueMicrotask(() => act(() => replay.forEach((event) => handlers.onEvent(event))))
      return {
        close: () => {
          closeCount += 1
          if (activeHandlers === handlers) {
            activeHandlers = null
          }
        },
      }
    },
  }

  return {
    adapter,
    get subscribedCallId() {
      return subscribedCallId
    },
    get subscribedAfterSeq() {
      return subscribedAfterSeq
    },
    get closeCount() {
      return closeCount
    },
    emitOpen: () => activeHandlers?.onOpen?.(),
    emitEvent: (event: CallEvent) => {
      if (subscribedCallId === null) missed.push(event)
      else activeHandlers?.onEvent(event)
    },
    emitError: () => activeHandlers?.onError(new Error('stream dropped')),
  }
}

function renderLiveWithAdapter(callId: string, adapter: CallStreamAdapter) {
  const client = createAppQueryClient()
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/calls/${callId}/live`]}>
        <Routes>
          <Route path="/calls/:id/live" element={<LiveCallScreen streamAdapter={adapter} />} />
          <Route path="/calls/:id" element={<h1>Summary placeholder route</h1>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('liveCallReducer unit rules', () => {
  it('ignores duplicates/older seq, allows seq gaps, replaces captions (even already final) and replaces findings by id', () => {
    const initial = createLiveCallStateFromSnapshot(makeBaseSnapshot({ lastSeq: 3 }))

    // Duplicate seq (<= 3) ignored
    const afterDup = liveCallReducer(initial, {
      type: 'apply_event',
      event: {
        callId: 'call-unit-1',
        seq: 3,
        at: '2026-12-19T14:00:10Z',
        type: 'caption',
        utteranceId: 'u-dup',
        final: true,
        speaker: 'staff',
        original: 'Ignored',
        originalLang: 'pt-PT',
        translationStatus: 'not_needed',
      },
    })
    expect(afterDup?.captions).toHaveLength(0)

    // Event for another call ignored
    const afterOtherCall = liveCallReducer(initial, {
      type: 'apply_event',
      event: {
        callId: 'call-other',
        seq: 10,
        at: '2026-12-19T14:00:10Z',
        type: 'state',
        state: 'complete',
      },
    })
    expect(afterOtherCall?.state).toBe('connected')

    // Gap in seq (3 -> 5) is normal and accepted
    const afterFinal1 = liveCallReducer(initial, {
      type: 'apply_event',
      event: {
        callId: 'call-unit-1',
        seq: 5,
        at: '2026-12-19T14:00:12Z',
        type: 'caption',
        utteranceId: 'u-int',
        final: true,
        speaker: 'assistant',
        original: 'Original long question before interruption',
        originalLang: 'pt-PT',
        translated: 'Original long question before interruption',
        translationStatus: 'ok',
      },
    })
    expect(afterFinal1?.lastSeq).toBe(5)
    expect(afterFinal1?.captions).toHaveLength(1)

    // Already-final caption sent again with same utteranceId replaces the old one (interruption)
    const afterCorrected = liveCallReducer(afterFinal1, {
      type: 'apply_event',
      event: {
        callId: 'call-unit-1',
        seq: 6,
        at: '2026-12-19T14:00:13Z',
        type: 'caption',
        utteranceId: 'u-int',
        final: true,
        speaker: 'assistant',
        original: 'Trimmed spoken question',
        originalLang: 'pt-PT',
        translated: 'Trimmed spoken question',
        translationStatus: 'ok',
      },
    })
    expect(afterCorrected?.captions).toHaveLength(1)
    expect(afterCorrected?.captions[0]?.original).toBe('Trimmed spoken question')

    // Finding with known id replaces the old one
    const withFinding1 = liveCallReducer(afterCorrected, {
      type: 'apply_event',
      event: {
        callId: 'call-unit-1',
        seq: 7,
        at: '2026-12-19T14:00:14Z',
        type: 'finding',
        finding: {
          id: 'f-1',
          questionId: 'peanuts',
          topic: 'peanuts',
          status: 'unsure',
          value: 'unknown',
          text: 'Initial note',
          caveats: [],
          source: 'staff',
          observedAt: '2026-12-19T14:00:14Z',
          eligibleForSharing: true,
        },
      },
    })
    const withFinding2 = liveCallReducer(withFinding1, {
      type: 'apply_event',
      event: {
        callId: 'call-unit-1',
        seq: 8,
        at: '2026-12-19T14:00:15Z',
        type: 'finding',
        finding: {
          id: 'f-1',
          questionId: 'peanuts',
          topic: 'peanuts',
          status: 'answered',
          value: 'partial',
          text: 'Updated staff answer',
          caveats: ['Check specials'],
          source: 'staff',
          observedAt: '2026-12-19T14:00:15Z',
          eligibleForSharing: true,
        },
      },
    })
    expect(withFinding2?.findings).toHaveLength(1)
    expect(withFinding2?.findings[0]?.text).toBe('Updated staff answer')
  })
})

describe('Live call screen (/calls/:id/live)', () => {
  it('announces only final captions once, ignores interim captions, supports pausing announcements, and labels uncertain/failed translations', async () => {
    const user = userEvent.setup()
    seedMockCall(makeBaseSnapshot({ id: 'call-captions-1', lastSeq: 2 }))
    const stream = createManualStreamAdapter()

    renderLiveWithAdapter('call-captions-1', stream.adapter)
    expect(await screen.findByText('Casa Lima')).toBeInTheDocument()
    await waitFor(() => {
      expect(stream.subscribedCallId).toBe('call-captions-1')
    })
    expect(stream.subscribedAfterSeq).toBe(2)

    const captionLog = screen.getByTestId('live-caption-announcements')
    const stateLog = screen.getByTestId('live-state-announcements')

    // Timer is NOT inside either live region
    expect(captionLog.textContent).not.toMatch(/\d{2}:\d{2}/)
    expect(stateLog.textContent).not.toMatch(/\d{2}:\d{2}/)

    // 1. Interim caption -> shown visually, MUST NOT be announced!
    act(() => {
      stream.emitEvent({
        callId: 'call-captions-1',
        seq: 3,
        at: '2026-12-19T14:00:10Z',
        type: 'caption',
        utteranceId: 'u-1',
        final: false,
        speaker: 'staff',
        original: 'Olá...',
        originalLang: 'pt-PT',
        translated: 'Hello...',
        translationStatus: 'ok',
      })
    })
    expect(screen.getByText('Speaking...')).toBeInTheDocument()
    expect(captionLog).toBeEmptyDOMElement()

    // 2. Final caption with same utteranceId replaces interim and is announced ONCE
    act(() => {
      stream.emitEvent({
        callId: 'call-captions-1',
        seq: 4,
        at: '2026-12-19T14:00:11Z',
        type: 'caption',
        utteranceId: 'u-1',
        final: true,
        speaker: 'staff',
        original: 'Casa Lima, boa tarde.',
        originalLang: 'pt-PT',
        translated: 'Casa Lima, good afternoon.',
        translationStatus: 'ok',
      })
    })
    expect(screen.queryByText('Speaking...')).not.toBeInTheDocument()
    const translatedP = screen.getByText('Casa Lima, good afternoon.')
    expect(translatedP).toHaveAttribute('lang', 'en-GB')
    const originalP = screen.getByText(/Casa Lima, boa tarde\./)
    expect(originalP).toHaveAttribute('lang', 'pt-PT')
    expect(within(captionLog).getAllByText(/Casa Lima, good afternoon\./)).toHaveLength(1)

    // 3. Re-sending the same utteranceId (e.g. interruption correction) updates text visually
    // without announcing the same utterance a second time!
    act(() => {
      stream.emitEvent({
        callId: 'call-captions-1',
        seq: 5,
        at: '2026-12-19T14:00:12Z',
        type: 'caption',
        utteranceId: 'u-1',
        final: true,
        speaker: 'staff',
        original: 'Casa Lima.',
        originalLang: 'pt-PT',
        translated: 'Casa Lima.',
        translationStatus: 'ok',
      })
    })
    expect(within(captionLog).getAllByText(/Casa Lima/)).toHaveLength(1)

    // Words of ours that staff spoke over arrive empty. The screen says so in words.
    act(() => {
      stream.emitEvent({
        callId: 'call-captions-1',
        seq: 6,
        at: '2026-12-19T14:00:12Z',
        type: 'caption',
        utteranceId: 'u-unheard',
        final: true,
        speaker: 'assistant',
        original: '',
        originalLang: 'pt-PT',
        translationStatus: 'not_needed',
      })
    })
    expect(within(captionLog).getByText('Assistant: Staff spoke before they could hear this.')).toBeInTheDocument()
    expect(screen.getByText('Staff spoke before they could hear this.')).not.toHaveAttribute('lang')

    // 4. Uncertain and failed translations are labelled in words
    act(() => {
      stream.emitEvent({
        callId: 'call-captions-1',
        seq: 7,
        at: '2026-12-19T14:00:13Z',
        type: 'caption',
        utteranceId: 'u-uncertain',
        final: true,
        speaker: 'staff',
        original: 'Talvez partilhado.',
        originalLang: 'pt-PT',
        translated: 'Maybe shared.',
        translationStatus: 'uncertain',
      })
      stream.emitEvent({
        callId: 'call-captions-1',
        seq: 8,
        at: '2026-12-19T14:00:14Z',
        type: 'caption',
        utteranceId: 'u-failed',
        final: true,
        speaker: 'staff',
        original: 'Linha com ruído.',
        originalLang: 'pt-PT',
        translationStatus: 'failed',
      })
    })
    expect(screen.getByText('Uncertain translation')).toBeInTheDocument()
    expect(screen.getByText('Translation failed. Showing original words.')).toBeInTheDocument()

    // 5. Pause announcements toggles aria-live to off while keeping captions visible
    const pauseButton = screen.getByRole('button', { name: 'Pause announcements' })
    await user.click(pauseButton)
    expect(screen.getByRole('button', { name: 'Resume announcements' })).toBeVisible()
    expect(captionLog).toHaveAttribute('aria-live', 'off')
    expect(stateLog).toHaveAttribute('aria-live', 'off')
    expect(screen.getByText(/Screen reader announcements are paused/i)).toBeInTheDocument()
  })

  it('shows New captions button when user scrolls up and resumes following when clicked', async () => {
    const user = userEvent.setup()
    seedMockCall(
      makeBaseSnapshot({
        id: 'call-scroll-1',
        captions: [
          {
            utteranceId: 'u-init',
            final: true,
            speaker: 'staff',
            original: 'Olá',
            originalLang: 'pt-PT',
            translated: 'Hello',
            translationStatus: 'ok',
          },
        ],
      }),
    )
    const stream = createManualStreamAdapter()
    renderLiveWithAdapter('call-scroll-1', stream.adapter)
    await screen.findByText('Hello')

    const scrollRegion = screen.getByTestId('captions-scroll-region')
    Object.defineProperty(scrollRegion, 'scrollHeight', { configurable: true, value: 600 })
    Object.defineProperty(scrollRegion, 'clientHeight', { configurable: true, value: 240 })
    Object.defineProperty(scrollRegion, 'scrollTop', { configurable: true, writable: true, value: 50 })

    fireEvent.scroll(scrollRegion)

    // New caption arrives while scrolled up -> does not jump scrollTop, shows "New captions" button
    act(() => {
      stream.emitEvent({
        callId: 'call-scroll-1',
        seq: 5,
        at: '2026-12-19T14:00:20Z',
        type: 'caption',
        utteranceId: 'u-new',
        final: true,
        speaker: 'staff',
        original: 'Nova resposta',
        originalLang: 'pt-PT',
        translated: 'New reply',
        translationStatus: 'ok',
      })
    })
    expect(scrollRegion.scrollTop).toBe(50)
    const newCaptionsBtn = screen.getByRole('button', { name: 'New captions' })
    expect(newCaptionsBtn).toBeInTheDocument()

    await user.click(newCaptionsBtn)
    expect(scrollRegion.scrollTop).toBe(600)
    expect(screen.queryByRole('button', { name: 'New captions' })).not.toBeInTheDocument()
  })

  it('reuses clientMessageId when checking/retrying an uncertain follow-up and blocks follow-ups when not connected', async () => {
    const user = userEvent.setup()
    seedMockCall(makeBaseSnapshot({ id: 'call-fu-1', state: 'connected' }))
    const stream = createManualStreamAdapter()

    const sentClientIds: string[] = []
    let failFirst = true

    server.use(
      http.post(`${API_BASE}/calls/call-fu-1/follow-ups`, async ({ request }) => {
        const body = (await request.json()) as { clientMessageId: string; text: string }
        sentClientIds.push(body.clientMessageId)
        if (failFirst) {
          failFirst = false
          return HttpResponse.json(
            { error: { code: 'internal', message: 'Temporary error' } },
            { status: 500 },
          )
        }
        return HttpResponse.json(
          { messageId: 'msg-retry-1', status: 'accepted' },
          { status: 201 },
        )
      }),
    )

    renderLiveWithAdapter('call-fu-1', stream.adapter)
    await screen.findByText('Casa Lima')

    await user.click(screen.getByRole('button', {name:'Type a follow-up'}))
    await user.type(screen.getByLabelText('Ask a follow-up question'), 'Is the fryer shared?')
    await user.click(screen.getByRole('button',{name:'Close'}))
    await user.click(screen.getByRole('button',{name:'Type a follow-up'}))
    const input = screen.getByLabelText('Ask a follow-up question')
    expect(input).toHaveValue('Is the fryer shared?')
    await user.click(screen.getByRole('button', { name: 'Send' }))

    // Ambiguous 500 preserves text and says delivery could not be confirmed (NOT "Not asked")
    expect(
      await screen.findByText('We could not confirm that this was sent.'),
    ).toBeInTheDocument()
    expect(screen.queryByText(/Not asked\. This question was not asked/i)).not.toBeInTheDocument()
    expect(input).toHaveValue('Is the fryer shared?')

    // Check and try again reuses the EXACT same clientMessageId
    await user.click(screen.getByRole('button', { name: 'Check and try again' }))
    expect(
      await screen.findByText('Accepted. Waiting for a pause to ask.'),
    ).toBeInTheDocument()
    expect(sentClientIds).toHaveLength(2)
    expect(sentClientIds[1]).toBe(sentClientIds[0])

    // Server emits spoken status
    act(() => {
      stream.emitEvent({
        callId: 'call-fu-1',
        seq: 10,
        at: '2026-12-19T14:00:30Z',
        type: 'message',
        messageId: 'msg-retry-1',
        status: 'spoken',
      })
    })
    expect(screen.getByText('Spoken to staff')).toBeInTheDocument()

    // Once summarising (not connected), follow-up input is disabled
    act(() => {
      stream.emitEvent({
        callId: 'call-fu-1',
        seq: 11,
        at: '2026-12-19T14:00:35Z',
        type: 'state',
        state: 'summarising',
      })
    })
    expect(input).toBeDisabled()
  })

  it('shows Reconnecting without losing captions on stream error, confirms End call even while ringing, and leaves call running on unmount', async () => {
    const user = userEvent.setup()
    seedMockCall(
      makeBaseSnapshot({
        id: 'call-ring-1',
        state: 'ringing',
        startedAt: undefined,
        captions: [
          {
            utteranceId: 'u-keep',
            final: true,
            speaker: 'staff',
            original: 'Mantido',
            originalLang: 'pt-PT',
            translated: 'Kept caption',
            translationStatus: 'ok',
          },
        ],
      }),
    )
    const stream = createManualStreamAdapter()
    let endCalls = 0
    server.use(
      http.post(`${API_BASE}/calls/call-ring-1/end`, () => {
        endCalls += 1
        return HttpResponse.json({ state: 'ending' }, { status: 202 })
      }),
    )

    const { unmount } = renderLiveWithAdapter('call-ring-1', stream.adapter)
    expect(await screen.findByText('Ringing')).toBeInTheDocument()

    // Stream error shows Reconnecting without losing existing captions
    act(() => {
      stream.emitError()
    })
    expect(screen.getByText('Reconnecting...')).toBeInTheDocument()
    expect(screen.getByText('Kept caption')).toBeInTheDocument()

    // Leaving the page closes stream subscription WITHOUT calling POST /end
    unmount()
    expect(stream.closeCount).toBe(1)
    expect(endCalls).toBe(0)

    // Re-render and confirm ending an unanswered (ringing) call
    const stream2 = createManualStreamAdapter()
    renderLiveWithAdapter('call-ring-1', stream2.adapter)
    await screen.findByText('Ringing')

    await user.click(screen.getByRole('button', { name: 'End call' }))
    const dialog = screen.getByRole('dialog', { name: 'End this call?' })
    await user.click(within(dialog).getByRole('button', { name: 'End call now' }))

    expect(await screen.findByRole('button', { name: 'Ending...' })).toBeDisabled()
    expect(endCalls).toBe(1)

    // Wait for cancelled final state from stream
    act(() => {
      stream2.emitEvent({
        callId: 'call-ring-1',
        seq: 12,
        at: '2026-12-19T14:00:40Z',
        type: 'state',
        state: 'cancelled',
      })
    })
    expect(screen.getAllByText('Call cancelled before anyone answered.').length).toBeGreaterThanOrEqual(1)
    expect(screen.getByTestId('live-state-announcements')).toHaveTextContent(
      'Call cancelled before anyone answered.',
    )
    expect(screen.getByRole('link', { name: 'View call summary' })).toHaveAttribute(
      'href',
      '/calls/call-ring-1',
    )
  })

  it('renders distinct wording for every CallState, scheduledFor in branch timezone, and correct call kind labels', async () => {
    const statesToCheck: Array<{ state: CallState; pattern: RegExp }> = [
      { state: 'busy', pattern: /Line was busy/i },
      { state: 'no_answer', pattern: /No answer/i },
      { state: 'declined', pattern: /Call declined/i },
      { state: 'failed', pattern: /Call failed/i },
      { state: 'cancelled', pattern: /Call cancelled/i },
    ]

    for (const entry of statesToCheck) {
      const id = `call-state-${entry.state}`
      seedMockCall(makeBaseSnapshot({ id, state: entry.state }))
      const stream = createManualStreamAdapter()
      const view = renderLiveWithAdapter(id, stream.adapter)
      const label = await screen.findByText(entry.pattern)
      expect(label).toBeInTheDocument()
      // Must never imply anything about food or access
      expect(label.textContent?.toLowerCase()).not.toMatch(/peanut|allerg|wheelchair|toilet|safe/)
      view.unmount()
    }

    // Queued with scheduledFor in branch time zone + demo kind label
    seedMockCall(
      makeBaseSnapshot({
        id: 'call-demo-queued',
        kind: 'demo',
        state: 'queued',
        startedAt: undefined,
        scheduledFor: '2026-12-19T16:00:00Z',
      }),
    )
    const demoStream = createManualStreamAdapter()
    const demoView = renderLiveWithAdapter('call-demo-queued', demoStream.adapter)
    expect(await screen.findByText('Demo call to your phone')).toBeInTheDocument()
    // Once on screen, and perhaps once more in the hidden text for screen readers.
    expect(screen.getAllByText(/Scheduled for 19 Dec 2026, 16:00/i).length).toBeGreaterThan(0)
    demoView.unmount()

    // Real call has NO call kind label
    seedMockCall(makeBaseSnapshot({ id: 'call-real-1', kind: 'real', state: 'complete' }))
    const realStream = createManualStreamAdapter()
    const realView = renderLiveWithAdapter('call-real-1', realStream.adapter)
    expect(await screen.findByText('Casa Lima')).toBeInTheDocument()
    expect(screen.queryByText('Demo call to your phone')).not.toBeInTheDocument()
    expect(screen.queryByText('Simulated call')).not.toBeInTheDocument()
    realView.unmount()
  })

  it('shows persistent ActiveCallBanner when navigating away from an active call without ending it', async () => {
    const user = userEvent.setup()
    seedMockCall(makeBaseSnapshot({ id: 'call-banner-1', state: 'connected' }))
    render(<App queryClient={createAppQueryClient()} initialEntries={['/calls/call-banner-1/live']} />)
    expect(await screen.findByText('Casa Lima')).toBeInTheDocument()

    // Navigate to Explore via brand link
    await user.click(screen.getByRole('link', { name: 'CallAhead' }))
    expect(await screen.findByText('A call is in progress.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Return to live call' })).toHaveAttribute(
      'href',
      '/calls/call-banner-1/live',
    )
  })

  it('Finding 1: renders every caveat next to its answer on Live and notes that answers are not checked until the call ends', async () => {
    seedMockCall(
      makeBaseSnapshot({
        id: 'call-caveats-live',
        state: 'connected',
        findings: [
          {
            id: 'f-peanuts-live',
            questionId: 'peanuts',
            topic: 'peanuts',
            status: 'answered',
            value: 'partial',
            text: 'Grilled dishes can be prepared without peanuts.',
            caveats: ['Confirm daily specials with kitchen staff before ordering.'],
            source: 'staff',
            observedAt: '2026-12-19T14:00:20Z',
            eligibleForSharing: true,
          },
        ],
      }),
    )
    const stream = createManualStreamAdapter()
    renderLiveWithAdapter('call-caveats-live', stream.adapter)

    expect(await screen.findByText('Grilled dishes can be prepared without peanuts.')).toBeInTheDocument()
    expect(
      screen.getByText('Confirm daily specials with kitchen staff before ordering.'),
    ).toBeInTheDocument()
    expect(screen.getByText(/not checked until the call ends/i)).toBeInTheDocument()
  })

  it('Finding 2 (most important): hides favourable provisional answers when downgraded during summarising and final snapshot load fails, then recovers on Try again', async () => {
    const user = userEvent.setup()
    seedMockCall(
      makeBaseSnapshot({
        id: 'call-downgrade-fail',
        state: 'connected',
        lastSeq: 2,
        findings: [
          {
            id: 'f-cross-prov',
            questionId: 'cross_contact',
            topic: 'cross_contact',
            status: 'answered',
            value: 'yes',
            text: 'Provisional: kitchen keeps all utensils separate from peanuts.',
            caveats: ['Not yet checked with the chef.'],
            source: 'staff',
            observedAt: '2026-12-19T14:00:20Z',
            eligibleForSharing: true,
          },
        ],
      }),
    )
    const stream = createManualStreamAdapter()

    let failFinalSnapshot = false
    let snapshotRequests = 0
    const finalSnapshot = makeBaseSnapshot({
      id: 'call-downgrade-fail',
      state: 'complete',
      lastSeq: 12,
      revision: 3,
      endedAt: '2026-12-19T14:01:00Z',
      findings: [
        {
          id: 'f-cross-prov',
          questionId: 'cross_contact',
          topic: 'cross_contact',
          status: 'unsure',
          value: 'unknown',
          text: 'Staff were unsure whether utensils, surfaces or frying oil are kept separate.',
          caveats: ['Ask to speak to the chef before ordering.'],
          source: 'staff',
          observedAt: '2026-12-19T14:00:55Z',
          eligibleForSharing: true,
        },
      ],
    })

    server.use(
      http.get(`${API_BASE}/calls/call-downgrade-fail`, () => {
        snapshotRequests += 1
        if (snapshotRequests === 1) {
          return HttpResponse.json(
            makeBaseSnapshot({
              id: 'call-downgrade-fail',
              state: 'connected',
              lastSeq: 2,
              findings: [
                {
                  id: 'f-cross-prov',
                  questionId: 'cross_contact',
                  topic: 'cross_contact',
                  status: 'answered',
                  value: 'yes',
                  text: 'Provisional: kitchen keeps all utensils separate from peanuts.',
                  caveats: ['Not yet checked with the chef.'],
                  source: 'staff',
                  observedAt: '2026-12-19T14:00:20Z',
                  eligibleForSharing: true,
                },
              ],
            }),
          )
        }
        if (failFinalSnapshot) {
          return HttpResponse.json(
            { error: { code: 'internal', message: 'Snapshot unavailable' } },
            { status: 500 },
          )
        }
        return HttpResponse.json(finalSnapshot)
      }),
    )

    renderLiveWithAdapter('call-downgrade-fail', stream.adapter)
    expect(
      await screen.findByText('Provisional: kitchen keeps all utensils separate from peanuts.'),
    ).toBeInTheDocument()

    // Now the call enters summarising and completes while the terminal snapshot request fails!
    failFinalSnapshot = true
    act(() => {
      stream.emitEvent({
        callId: 'call-downgrade-fail',
        seq: 10,
        at: '2026-12-19T14:00:50Z',
        type: 'state',
        state: 'summarising',
      })
      stream.emitEvent({
        callId: 'call-downgrade-fail',
        seq: 11,
        at: '2026-12-19T14:01:00Z',
        type: 'state',
        state: 'complete',
      })
    })

    // The favourable provisional answer MUST NOT remain anywhere on the page!
    expect(
      await screen.findByRole('button', { name: 'Try again' }),
    ).toBeInTheDocument()
    expect(
      screen.queryByText(/Provisional: kitchen keeps all utensils separate from peanuts/i),
    ).not.toBeInTheDocument()

    // Server recovers -> clicking Try again loads the authoritative terminal snapshot
    failFinalSnapshot = false
    await user.click(screen.getByRole('button', { name: 'Try again' }))

    expect(
      await screen.findByText(
        'Staff were unsure whether utensils, surfaces or frying oil are kept separate.',
      ),
    ).toBeInTheDocument()
    expect(screen.getByText('Staff unsure')).toBeInTheDocument()
    expect(
      screen.queryByText(/Provisional: kitchen keeps all utensils separate from peanuts/i),
    ).not.toBeInTheDocument()
  })

  it('Finding 3: resets state, drafts, and dialogs when navigating between live call IDs', async () => {
    const user = userEvent.setup()
    seedMockCall(
      makeBaseSnapshot({
        id: 'call-a',
        branch: {
          id: 'branch-casa-lima',
          name: 'Casa Lima',
          address: 'Rua A',
          timeZone: 'Europe/Lisbon',
        },
        captions: [
          {
            utteranceId: 'u-a1',
            final: true,
            speaker: 'staff',
            original: 'Casa Lima caption',
            originalLang: 'pt-PT',
            translated: 'Casa Lima caption',
            translationStatus: 'not_needed',
          },
        ],
      }),
    )

    // Call B fails to load its snapshot
    server.use(
      http.get(`${API_BASE}/calls/call-b`, () =>
        HttpResponse.json(
          { error: { code: 'internal', message: 'Failed to load B' } },
          { status: 500 },
        ),
      ),
    )

    const stream = createManualStreamAdapter()
    const client = createAppQueryClient()

    function NavWrapper() {
      return (
        <QueryClientProvider client={client}>
          <MemoryRouter initialEntries={['/calls/call-a/live']}>
            <Routes>
              <Route
                path="/calls/:id/live"
                element={
                  <div>
                    <a href="/calls/call-b/live">Switch</a>
                    <LiveCallScreen streamAdapter={stream.adapter} />
                  </div>
                }
              />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>
      )
    }

    // Use Link from react-router via App instead so navigation stays in-router
    const { unmount } = render(<NavWrapper />)
    expect(await screen.findByText('Casa Lima')).toBeInTheDocument()
    unmount()

    // Test real SPA route transition using App and ActiveCallBanner!
    seedMockCall(
      makeBaseSnapshot({
        id: 'call-a',
        branch: {
          id: 'branch-casa-lima',
          name: 'Casa Lima',
          address: 'Rua A',
          timeZone: 'Europe/Lisbon',
        },
        captions: [
          {
            utteranceId: 'u-a1',
            final: true,
            speaker: 'staff',
            original: 'Casa Lima caption',
            originalLang: 'pt-PT',
            translated: 'Casa Lima caption',
            translationStatus: 'not_needed',
          },
        ],
      }),
    )

    // Session points to call-b as the active call so ActiveCallBanner links directly from /calls/call-a/live to /calls/call-b/live!
    server.use(
      http.get(`${API_BASE}/session`, () =>
        HttpResponse.json({
          user: { id: 'u-1', email: 'diner@example.com', isDemo: false },
          csrfToken: 'csrf-switch',
          activeCallId: 'call-b',
          languages: { spoken: ['pt-PT', 'en-GB'], reading: ['en-GB', 'pt-PT'] },
          calling: {
            allowed: true,
            quota: { usedToday: 1, dailyLimit: 3, usedThisMonth: 1, monthlyLimit: 10 },
          },
        }),
      ),
      http.get(`${API_BASE}/calls/call-b`, () =>
        HttpResponse.json(
          { error: { code: 'internal', message: 'Failed to load B' } },
          { status: 500 },
        ),
      ),
    )

    render(<App queryClient={createAppQueryClient()} initialEntries={['/calls/call-a/live']} />)
    expect(await screen.findByText('Casa Lima')).toBeInTheDocument()
    expect(screen.getByText('Casa Lima caption')).toBeInTheDocument()

    // Type a draft and click the ActiveCallBanner link to /calls/call-b/live
    await user.click(screen.getByRole('button', {name:'Type a follow-up'}))
    await user.type(screen.getByLabelText('Ask a follow-up question'), 'Draft for Casa Lima')
    await user.click(await screen.findByRole('link', { name: 'Return to live call' }))

    // When call-b fails to load, Casa Lima MUST NOT stay visible!
    expect(
      await screen.findByRole('heading', { name: 'Could not load this call' }),
    ).toBeInTheDocument()
    expect(screen.queryByText('Casa Lima')).not.toBeInTheDocument()
    expect(screen.queryByText('Casa Lima caption')).not.toBeInTheDocument()
    expect(screen.queryByDisplayValue('Draft for Casa Lima')).not.toBeInTheDocument()
  })

  it('Finding 6: buffers early SSE message events before HTTP reply, preserves draft on HTTP failed, distinguishes uncertain delivery, and handles spoken -> accepted', async () => {
    const user = userEvent.setup()
    seedMockCall(makeBaseSnapshot({ id: 'call-fu-edges', state: 'connected', lastSeq: 2 }))
    const stream = createManualStreamAdapter()

    let resolveEarlyPost: ((res: Response) => void) | null = null
    let mode: 'early_spoken' | 'http_failed' | 'ambiguous_500' | 'resend_ok' = 'early_spoken'
    const capturedClientIds: string[] = []

    server.use(
      http.post(`${API_BASE}/calls/call-fu-edges/follow-ups`, async ({ request }) => {
        const body = (await request.json()) as { clientMessageId: string; text: string }
        capturedClientIds.push(body.clientMessageId)

        if (mode === 'early_spoken') {
          return new Promise<Response>((resolve) => {
            resolveEarlyPost = resolve
          })
        }
        if (mode === 'http_failed') {
          return HttpResponse.json(
            { messageId: 'msg-failed-1', status: 'failed', reason: 'not_checked' },
            { status: 201 },
          )
        }
        if (mode === 'ambiguous_500') {
          return HttpResponse.json(
            { error: { code: 'internal', message: 'Gateway lost response' } },
            { status: 500 },
          )
        }
        return HttpResponse.json({ messageId: 'msg-resend-2', status: 'accepted' }, { status: 201 })
      }),
    )

    renderLiveWithAdapter('call-fu-edges', stream.adapter)
    await screen.findByText('Casa Lima')

    // 1. Early SSE 'spoken' event arrives BEFORE HTTP reply returns messageId!
    await user.click(screen.getByRole('button', {name:'Type a follow-up'}))
    const input = screen.getByLabelText('Ask a follow-up question')
    await user.type(input, 'Early event question?')
    await user.click(screen.getByRole('button', { name: 'Send' }))

    act(() => {
      stream.emitEvent({
        callId: 'call-fu-edges',
        seq: 5,
        at: '2026-12-19T14:00:20Z',
        type: 'message',
        messageId: 'msg-early-1',
        status: 'spoken',
      })
    })

    // Now the delayed HTTP reply arrives saying 'accepted'
    await act(async () => {
      resolveEarlyPost?.(
        HttpResponse.json({ messageId: 'msg-early-1', status: 'accepted' }, { status: 201 }),
      )
    })

    // Reconciled status MUST be 'Spoken to staff', NOT stuck on 'Accepted'!
    expect(await screen.findByText('Spoken to staff')).toBeInTheDocument()

    // 2. Follow-up can go from spoken BACK to accepted on SSE (staff interruption)
    act(() => {
      stream.emitEvent({
        callId: 'call-fu-edges',
        seq: 6,
        at: '2026-12-19T14:00:22Z',
        type: 'message',
        messageId: 'msg-early-1',
        status: 'accepted',
      })
    })
    expect(screen.getByText('Accepted. Waiting for a pause to ask.')).toBeInTheDocument()

    // 3. HTTP success with status: 'failed' MUST preserve user draft text, say "Not asked", and resend with a FRESH clientMessageId!
    mode = 'http_failed'
    await user.type(input, 'Server rejected question?')
    await user.click(screen.getByRole('button', { name: 'Send' }))

    expect(
      await screen.findAllByText('Not asked: we could not check it. You can send it again.'),
    ).not.toHaveLength(0)
    expect(input).toHaveValue('Server rejected question?')

    // Explicitly resending a confirmed server failure uses a NEW clientMessageId
    mode = 'resend_ok'
    const failedClientId = capturedClientIds[capturedClientIds.length - 1]
    await user.click(screen.getByRole('button', { name: /Send again/i }))
    expect(capturedClientIds[capturedClientIds.length - 1]).not.toBe(failedClientId)

    // 4. Ambiguous 500 failure MUST NOT say "Not asked" — must say "We could not confirm that this was sent."
    mode = 'ambiguous_500'
    await user.clear(input)
    await user.type(input, 'Lost response question?')
    await user.click(screen.getByRole('button', { name: 'Send' }))

    expect(
      await screen.findByText('We could not confirm that this was sent.'),
    ).toBeInTheDocument()
  })

  it('Finding 8: rejects older snapshots so they cannot overwrite newer stream corrections', () => {
    const initial = createLiveCallStateFromSnapshot(
      makeBaseSnapshot({
        lastSeq: 5,
        revision: 1,
        captions: [
          {
            utteranceId: 'u-corr',
            final: true,
            speaker: 'assistant',
            original: 'Original uncorrected text',
            originalLang: 'pt-PT',
            translated: 'Original uncorrected text',
            translationStatus: 'ok',
          },
        ],
        findings: [
          {
            id: 'f-1',
            questionId: 'peanuts',
            topic: 'peanuts',
            status: 'answered',
            value: 'yes',
            text: 'Favourable provisional answer',
            caveats: [],
            source: 'staff',
            observedAt: '2026-12-19T14:00:20Z',
            eligibleForSharing: true,
          },
        ],
      }),
    )

    // Stream delivers newer correction (seq 8 & 9)
    const afterCaptionCorr = liveCallReducer(initial, {
      type: 'apply_event',
      event: {
        callId: 'call-unit-1',
        seq: 8,
        at: '2026-12-19T14:00:30Z',
        type: 'caption',
        utteranceId: 'u-corr',
        final: true,
        speaker: 'assistant',
        original: 'Corrected shorter text',
        originalLang: 'pt-PT',
        translated: 'Corrected shorter text',
        translationStatus: 'ok',
      },
    })
    const afterFindingDowngrade = liveCallReducer(afterCaptionCorr, {
      type: 'apply_event',
      event: {
        callId: 'call-unit-1',
        seq: 9,
        at: '2026-12-19T14:00:31Z',
        type: 'finding',
        finding: {
          id: 'f-1',
          questionId: 'peanuts',
          topic: 'peanuts',
          status: 'unsure',
          value: 'unknown',
          text: 'Downgraded to unsure',
          caveats: ['Check with chef'],
          source: 'staff',
          observedAt: '2026-12-19T14:00:31Z',
          eligibleForSharing: true,
        },
      },
    })

    // An older fallback snapshot (lastSeq: 5) arrives late -> MUST NOT overwrite newer corrections!
    const afterStaleSnapshot = liveCallReducer(afterFindingDowngrade, {
      type: 'hydrate_snapshot',
      snapshot: makeBaseSnapshot({
        lastSeq: 5,
        revision: 1,
        captions: [
          {
            utteranceId: 'u-corr',
            final: true,
            speaker: 'assistant',
            original: 'Original uncorrected text',
            originalLang: 'pt-PT',
            translated: 'Original uncorrected text',
            translationStatus: 'ok',
          },
        ],
        findings: [
          {
            id: 'f-1',
            questionId: 'peanuts',
            topic: 'peanuts',
            status: 'answered',
            value: 'yes',
            text: 'Favourable provisional answer',
            caveats: [],
            source: 'staff',
            observedAt: '2026-12-19T14:00:20Z',
            eligibleForSharing: true,
          },
        ],
      }),
    })

    expect(afterStaleSnapshot?.captions[0]?.translated).toBe('Corrected shorter text')
    expect(afterStaleSnapshot?.findings[0]?.status).toBe('unsure')
    expect(afterStaleSnapshot?.findings[0]?.text).toBe('Downgraded to unsure')
  })

  it('Finding 12: offers End call on the recovery screen when initial snapshot fails for an active call', async () => {
    const user = userEvent.setup()
    let endCalls = 0
    server.use(
      http.get(`${API_BASE}/session`, () =>
        HttpResponse.json({
          user: { id: 'u-1', email: 'diner@example.com', isDemo: false },
          csrfToken: 'csrf-recovery-end',
          activeCallId: 'call-lost-snap',
          languages: { spoken: ['pt-PT', 'en-GB'], reading: ['en-GB', 'pt-PT'] },
          calling: {
            allowed: true,
            quota: { usedToday: 1, dailyLimit: 3, usedThisMonth: 1, monthlyLimit: 10 },
          },
        }),
      ),
      http.get(`${API_BASE}/calls/call-lost-snap`, () =>
        HttpResponse.json(
          { error: { code: 'internal', message: 'Temporary snapshot outage' } },
          { status: 500 },
        ),
      ),
      http.post(`${API_BASE}/calls/call-lost-snap/end`, () => {
        endCalls += 1
        return HttpResponse.json({ state: 'ending' }, { status: 202 })
      }),
    )

    const stream = createManualStreamAdapter()
    renderLiveWithAdapter('call-lost-snap', stream.adapter)

    expect(
      await screen.findByRole('heading', { name: 'Could not load this call' }),
    ).toBeInTheDocument()
    const endBtn = await screen.findByRole('button', { name: 'End call' })
    await user.click(endBtn)
    const dialog = screen.getByRole('dialog', { name: 'End this call?' })
    await user.click(within(dialog).getByRole('button', { name: 'End call now' }))

    expect(endCalls).toBe(1)
  })

  it('Finding 5 (live): rejects offline follow-ups and End call immediately without queuing for auto-replay when back online', async () => {
    const user = userEvent.setup()
    seedMockCall(makeBaseSnapshot({ id: 'call-offline-live', state: 'connected' }))
    const stream = createManualStreamAdapter()
    let followUpPosts = 0
    let endPosts = 0

    server.use(
      http.post(`${API_BASE}/calls/call-offline-live/follow-ups`, () => {
        followUpPosts += 1
        return HttpResponse.json({ messageId: 'm-off', status: 'accepted' }, { status: 201 })
      }),
      http.post(`${API_BASE}/calls/call-offline-live/end`, () => {
        endPosts += 1
        return HttpResponse.json({ state: 'ending' }, { status: 202 })
      }),
    )

    renderLiveWithAdapter('call-offline-live', stream.adapter)
    await screen.findByText('Casa Lima')

    const originalOnLine = navigator.onLine
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false })
    window.dispatchEvent(new Event('offline'))

    try {
      await user.click(screen.getByRole('button', {name:'Type a follow-up'}))
      const input = screen.getByLabelText('Ask a follow-up question')
      await user.type(input, 'Offline question?')
      await user.click(screen.getByRole('button', { name: 'Send' }))

      expect(await screen.findByText(/You appear to be offline/i)).toBeInTheDocument()
      expect(screen.queryByText(/Not asked\. This question was not asked/i)).not.toBeInTheDocument()
      expect(followUpPosts).toBe(0)

      await user.click(screen.getByRole('button', { name: 'End call' }))
      const dialog = screen.getByRole('dialog', { name: 'End this call?' })
      await user.click(within(dialog).getByRole('button', { name: 'End call now' }))
      expect(await screen.findByText(/We could not reach CallAhead to end the call/i)).toBeInTheDocument()
      expect(endPosts).toBe(0)

      // Back online -> neither mutation may replay automatically!
      Object.defineProperty(navigator, 'onLine', { configurable: true, value: true })
      window.dispatchEvent(new Event('online'))
      await new Promise((r) => setTimeout(r, 150))
      expect(followUpPosts).toBe(0)
      expect(endPosts).toBe(0)
    } finally {
      Object.defineProperty(navigator, 'onLine', { configurable: true, value: originalOnLine })
    }
  })

  it('Finding 2 (reducer): replaces findings array completely on terminal snapshot so removed provisional findings do not survive', () => {
    const provisional = createLiveCallStateFromSnapshot(
      makeBaseSnapshot({
        state: 'connected',
        lastSeq: 5,
        findings: [
          {
            id: 'f-prov-removed',
            questionId: 'peanuts',
            topic: 'peanuts',
            status: 'answered',
            value: 'yes',
            text: 'Provisional favourable answer that was dropped during verification',
            caveats: [],
            source: 'staff',
            observedAt: '2026-12-19T14:00:20Z',
            eligibleForSharing: true,
          },
        ],
      }),
    )

    const afterTerminalEvent = liveCallReducer(provisional, {
      type: 'apply_event',
      event: {
        callId: 'call-unit-1',
        seq: 10,
        at: '2026-12-19T14:01:00Z',
        type: 'state',
        state: 'complete',
      },
    })
    expect(afterTerminalEvent?.terminalSnapshotLoaded).toBe(false)

    const afterTerminalSnapshot = liveCallReducer(afterTerminalEvent, {
      type: 'hydrate_snapshot',
      snapshot: makeBaseSnapshot({
        state: 'complete',
        lastSeq: 10,
        revision: 2,
        findings: [
          {
            id: 'f-final-only',
            questionId: 'peanuts',
            topic: 'peanuts',
            status: 'unsure',
            value: 'unknown',
            text: 'Authoritative checked finding',
            caveats: ['Ask the chef'],
            source: 'staff',
            observedAt: '2026-12-19T14:01:00Z',
            eligibleForSharing: true,
          },
        ],
      }),
    })
    expect(afterTerminalSnapshot?.terminalSnapshotLoaded).toBe(true)
    expect(afterTerminalSnapshot?.findings).toHaveLength(1)
    expect(afterTerminalSnapshot?.findings[0]?.id).toBe('f-final-only')
  })

  it('Finding 13: updates accessible caption log in place when an already-final caption is replaced', async () => {
    seedMockCall(makeBaseSnapshot({ id: 'call-sr-replace', lastSeq: 2 }))
    const stream = createManualStreamAdapter()
    renderLiveWithAdapter('call-sr-replace', stream.adapter)
    await screen.findByText('Casa Lima')
    // The snapshot can paint before the stream subscribes. Earlier events replay asynchronously.
    await waitFor(() => expect(stream.subscribedAfterSeq).toBe(2))

    const captionLog = screen.getByTestId('live-caption-announcements')

    act(() => {
      stream.emitEvent({
        callId: 'call-sr-replace',
        seq: 3,
        at: '2026-12-19T14:00:10Z',
        type: 'caption',
        utteranceId: 'u-int-1',
        final: true,
        speaker: 'assistant',
        original: 'Long interrupted sentence with unsaid words.',
        originalLang: 'pt-PT',
        translated: 'Long interrupted sentence with unsaid words.',
        translationStatus: 'ok',
      })
    })
    expect(captionLog).toHaveTextContent('Long interrupted sentence with unsaid words.')

    // Staff interrupts: server replaces u-int-1 with the shorter actually-spoken words
    act(() => {
      stream.emitEvent({
        callId: 'call-sr-replace',
        seq: 4,
        at: '2026-12-19T14:00:12Z',
        type: 'caption',
        utteranceId: 'u-int-1',
        final: true,
        speaker: 'assistant',
        original: 'Short spoken sentence.',
        originalLang: 'pt-PT',
        translated: 'Short spoken sentence.',
        translationStatus: 'ok',
      })
    })

    // Accessible log MUST NOT retain the unsaid words and MUST contain the corrected text
    expect(captionLog).not.toHaveTextContent('unsaid words')
    expect(captionLog).toHaveTextContent('Short spoken sentence.')
  })

  it('Issue #3 (review finding 6): late HTTP accepted never overwrites server failed/spoken from snapshot or consumed buffer and preserves draft text on failed', async () => {
    // 1. Reducer unit check: early failed event buffered -> snapshot confirms failed and consumes buffer -> late HTTP accepted arrives
    const initial = createLiveCallStateFromSnapshot(makeBaseSnapshot({ lastSeq: 2 }))
    const afterSending = liveCallReducer(initial, {
      type: 'follow_up_sending',
      clientMessageId: 'cm-race-1',
      text: 'Do you fry peanuts?',
    })
    const afterEarlyFailedEvent = liveCallReducer(afterSending, {
      type: 'apply_event',
      event: {
        callId: 'call-unit-1',
        seq: 5,
        at: '2026-12-19T14:00:20Z',
        type: 'message',
        messageId: 'msg-race-1',
        status: 'failed',
      },
    })
    const afterSnapshotConsumedBuffer = liveCallReducer(afterEarlyFailedEvent, {
      type: 'hydrate_snapshot',
      snapshot: makeBaseSnapshot({
        lastSeq: 5,
        followUps: [
          {
            clientMessageId: 'cm-race-1',
            messageId: 'msg-race-1',
            text: 'Do you fry peanuts?',
            status: 'failed',
          },
        ],
      }),
    })
    expect(afterSnapshotConsumedBuffer?.pendingMessageEvents['msg-race-1']).toBeUndefined()
    expect(afterSnapshotConsumedBuffer?.followUps[0]?.status).toBe('failed')

    const afterLateHttpAccepted = liveCallReducer(afterSnapshotConsumedBuffer, {
      type: 'follow_up_response',
      clientMessageId: 'cm-race-1',
      messageId: 'msg-race-1',
      status: 'accepted',
    })
    expect(afterLateHttpAccepted?.followUps[0]?.status).toBe('failed')

    // 2. Reducer unit check: snapshot confirms 'spoken' directly (no SSE event) -> late HTTP accepted arrives
    const afterSendingSpoken = liveCallReducer(initial, {
      type: 'follow_up_sending',
      clientMessageId: 'cm-race-2',
      text: 'Is oil shared?',
    })
    const afterSnapshotSpoken = liveCallReducer(afterSendingSpoken, {
      type: 'hydrate_snapshot',
      snapshot: makeBaseSnapshot({
        lastSeq: 6,
        followUps: [
          {
            clientMessageId: 'cm-race-2',
            messageId: 'msg-race-2',
            text: 'Is oil shared?',
            status: 'spoken',
          },
        ],
      }),
    })
    const afterLateAcceptedOverSpoken = liveCallReducer(afterSnapshotSpoken, {
      type: 'follow_up_response',
      clientMessageId: 'cm-race-2',
      messageId: 'msg-race-2',
      status: 'accepted',
    })
    expect(afterLateAcceptedOverSpoken?.followUps[0]?.status).toBe('spoken')

    // 3. Full screen integration test: early failed event + snapshot consuming buffer + late HTTP accepted MUST keep 'failed' AND keep draft text!
    const user = userEvent.setup()
    seedMockCall(makeBaseSnapshot({ id: 'call-fu-race-screen', state: 'connected', lastSeq: 2 }))
    const stream = createManualStreamAdapter()

    let resolveDelayedHttp: ((res: Response) => void) | null = null
    let sentClientMessageId = ''
    let returnFailedSnapshot = false

    server.use(
      http.get(`${API_BASE}/calls/call-fu-race-screen`, () => {
        if (!returnFailedSnapshot) {
          return HttpResponse.json(
            makeBaseSnapshot({ id: 'call-fu-race-screen', state: 'connected', lastSeq: 2 }),
          )
        }
        return HttpResponse.json(
          makeBaseSnapshot({
            id: 'call-fu-race-screen',
            state: 'connected',
            lastSeq: 6,
            followUps: [
              {
                clientMessageId: sentClientMessageId,
                messageId: 'msg-screen-fail-1',
                text: 'Keep my draft text please?',
                status: 'failed',
              },
            ],
          }),
        )
      }),
      http.post(`${API_BASE}/calls/call-fu-race-screen/follow-ups`, async ({ request }) => {
        const body = (await request.json()) as { clientMessageId: string; text: string }
        sentClientMessageId = body.clientMessageId
        return new Promise<Response>((resolve) => {
          resolveDelayedHttp = resolve
        })
      }),
    )

    const client = createAppQueryClient()
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/calls/call-fu-race-screen/live']}>
          <Routes>
            <Route
              path="/calls/:id/live"
              element={<LiveCallScreen streamAdapter={stream.adapter} />}
            />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )

    await screen.findByText('Casa Lima')
    await user.click(screen.getByRole('button', {name:'Type a follow-up'}))
    const input = screen.getByLabelText('Ask a follow-up question')
    await user.type(input, 'Keep my draft text please?')
    await user.click(screen.getByRole('button', { name: 'Send' }))

    // Early SSE failed event arrives while HTTP is still in flight
    act(() => {
      stream.emitEvent({
        callId: 'call-fu-race-screen',
        seq: 5,
        at: '2026-12-19T14:00:20Z',
        type: 'message',
        messageId: 'msg-screen-fail-1',
        status: 'failed',
      })
    })

    // Snapshot refreshes and confirms failed (consuming pendingMessageEvents buffer)
    returnFailedSnapshot = true
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['calls'] })
    })
    expect(
      await screen.findByText(/Not asked\. This question was not asked on the call\./i),
    ).toBeInTheDocument()

    // Delayed HTTP 'accepted' finally resolves -> MUST NOT overwrite failed status AND MUST keep draft text!
    await act(async () => {
      resolveDelayedHttp?.(
        HttpResponse.json({ messageId: 'msg-screen-fail-1', status: 'accepted' }, { status: 201 }),
      )
    })

    expect(
      screen.getByText(/Not asked\. This question was not asked on the call\./i),
    ).toBeInTheDocument()
    expect(screen.queryByText('Accepted. Waiting for a pause to ask.')).not.toBeInTheDocument()
    expect(input).toHaveValue('Keep my draft text please?')
  })
})
