import {
  API_BASE,
  type CallEvent,
  type CallSnapshot,
  type CallState,
} from '@callahead/contract'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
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

  const adapter: CallStreamAdapter = {
    subscribe: (callId, afterSeq, handlers) => {
      subscribedCallId = callId
      subscribedAfterSeq = afterSeq
      activeHandlers = handlers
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
    emitEvent: (event: CallEvent) => activeHandlers?.onEvent(event),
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
    expect(stream.subscribedCallId).toBe('call-captions-1')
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

    // 4. Uncertain and failed translations are labelled in words
    act(() => {
      stream.emitEvent({
        callId: 'call-captions-1',
        seq: 6,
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
        seq: 7,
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
    expect(pauseButton).toHaveAttribute('aria-pressed', 'true')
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

  it('reuses clientMessageId when retrying a failed follow-up and blocks follow-ups when not connected', async () => {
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

    const input = screen.getByLabelText('Ask a follow-up question')
    await user.type(input, 'Is the fryer shared?')
    await user.click(screen.getByRole('button', { name: 'Send' }))

    // Failed send preserves text and says question was not asked
    expect(await screen.findByText(/Not asked\. This question was not asked/i)).toBeInTheDocument()
    expect(input).toHaveValue('Is the fryer shared?')

    // Retry reuses the EXACT same clientMessageId
    await user.click(screen.getByRole('button', { name: 'Retry sending' }))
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
    expect(screen.getByText(/Scheduled for 19 Dec 2026, 16:00/i)).toBeInTheDocument()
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
})
