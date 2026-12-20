import { API_BASE, type BranchDetail, type CallEvent, type CallSnapshot } from '@callahead/contract'
import { QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { CallStreamAdapter, CallStreamHandlers } from '../src/api'
import { App, createAppQueryClient } from '../src/app/App'
import {
  resolveBookingDateTimeErrorField,
} from '../src/features/booking/bookingForm'
import { LiveCallScreen } from '../src/features/live/LiveCallScreen'
import {
  classifyBranchTopics,
  evaluateTopicEvidence,
  getStillUnansweredTopics,
} from '../src/features/restaurant/evidenceHelpers'
import { DEMO_PHONE_IN_NUMBERS } from '../src/lib/demoPhone'
import { seedMockCall } from '../src/mocks/callEngine'
import {
  createInitialLisbonBranches,
  DEMO_MOCK_USER_ID,
  SEEDED_SHAREABLE_CALL_ID,
} from '../src/mocks/fixtures/lisbon'
import { configureMockSession } from '../src/mocks/handlers'
import { server } from '../src/mocks/server'

function renderAt(path: string) {
  return render(<App queryClient={createAppQueryClient()} initialEntries={[path]} />)
}

function createManualStreamAdapter() {
  let callbacks: CallStreamHandlers | null = null
  const adapter: CallStreamAdapter = {
    subscribe(_callId, _afterSeq, cb) {
      callbacks = cb
      cb.onOpen?.()
      return {
        close: () => {
          callbacks = null
        },
      }
    },
  }
  return {
    adapter,
    emit(event: CallEvent) {
      callbacks?.onEvent(event)
    },
  }
}

function renderLiveWithAdapter(callId: string, streamAdapter: CallStreamAdapter) {
  const queryClient = createAppQueryClient()
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[`/calls/${callId}/live`]}>
        <Routes>
          <Route
            path="/calls/:id/live"
            element={<LiveCallScreen streamAdapter={streamAdapter} />}
          />
          <Route path="/calls/:id" element={<h1>Summary target</h1>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

function makeBaseSnapshot(overrides: Partial<CallSnapshot> = {}): CallSnapshot {
  const now = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')
  return {
    id: 'call-fix2-test',
    kind: 'real',
    branch: {
      id: 'branch-casa-lima',
      name: 'Casa Lima',
      address: 'Rua de São Miguel 18, 1100-544 Lisboa',
      timeZone: 'Europe/Lisbon',
    },
    state: 'connected',
    createdAt: now,
    startedAt: now,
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

beforeEach(() => {
  window.localStorage.setItem('callahead.introSeen.v1', '1')
})

afterEach(() => {
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true })
})

describe('Fix2 web issues', () => {
  it('#19 and #30: uses one rule for Needs checking and Still to check, and explains what ticking does', async () => {
    const now = Date.parse('2026-12-20T12:00:00Z')
    const recentIso = '2026-12-10T12:00:00Z'
    const oldIso = '2026-08-01T12:00:00Z'

    const firstBranch = createInitialLisbonBranches()[0]
    if (!firstBranch) throw new Error('Expected initial Lisbon branch')
    const baseBranch = firstBranch.detail
    const branchWithCases: BranchDetail = {
      ...baseBranch,
      reports: [
        {
          id: 'rep-recent',
          branchId: baseBranch.id,
          source: 'staff',
          observedAt: recentIso,
          publishedAt: recentIso,
          findings: [
            // Clean recent yes -> confirmed match (not in Still to check)
            { topic: 'allergen_menu', status: 'answered', value: 'yes', text: 'Yes.', caveats: [] },
            // Recent yes WITH warning -> needs checking in BOTH search and restaurant page
            {
              topic: 'peanuts',
              status: 'answered',
              value: 'yes',
              text: 'Yes.',
              caveats: ['Check daily specials.'],
            },
            // Recent yes WITH an older no -> needs checking in BOTH search and restaurant page
            { topic: 'step_free_route', status: 'answered', value: 'yes', text: 'Yes.', caveats: [] },
            // Recent confirmed no -> hidden in search, not in Still to check
            { topic: 'accessible_toilet', status: 'answered', value: 'no', text: 'No.', caveats: [] },
          ],
        },
        {
          id: 'rep-old',
          branchId: baseBranch.id,
          source: 'staff',
          observedAt: oldIso,
          publishedAt: oldIso,
          findings: [
            { topic: 'step_free_route', status: 'answered', value: 'no', text: 'Had steps.', caveats: [] },
          ],
        },
      ],
    }

    expect(evaluateTopicEvidence(branchWithCases.reports, 'allergen_menu', now)).toBe('match')
    expect(evaluateTopicEvidence(branchWithCases.reports, 'peanuts', now)).toBe('needs_checking')
    expect(evaluateTopicEvidence(branchWithCases.reports, 'step_free_route', now)).toBe('needs_checking')
    expect(evaluateTopicEvidence(branchWithCases.reports, 'accessible_toilet', now)).toBe('confirmed_no')
    expect(evaluateTopicEvidence(branchWithCases.reports, 'cross_contact', now)).toBe('needs_checking')

    expect(classifyBranchTopics(branchWithCases.reports, ['allergen_menu'], now)).toBe('match')
    expect(classifyBranchTopics(branchWithCases.reports, ['peanuts'], now)).toBe('unknown')
    expect(classifyBranchTopics(branchWithCases.reports, ['step_free_route'], now)).toBe('unknown')
    expect(classifyBranchTopics(branchWithCases.reports, ['accessible_toilet'], now)).toBeNull()

    const stillToCheck = getStillUnansweredTopics(branchWithCases, [], now).map((i) => i.topic)
    expect(stillToCheck).toEqual(['peanuts', 'cross_contact', 'step_free_route'])

    // On Taberna Oliveira, searching for Peanuts puts it under Needs checking AND opening the page
    // lists Peanuts under "Still to check" with the hint line and pre-ticks it for the call.
    const user = userEvent.setup()
    renderAt('/')
    await screen.findByRole('link', { name: /Taberna Oliveira/i })
    await user.click(screen.getByRole('button', { name: 'Topics' }))
    const dialog = screen.getByRole('dialog', { name: 'Choose topics of interest' })
    await user.click(within(dialog).getByLabelText('Peanuts'))
    await user.click(within(dialog).getByRole('button', { name: 'Apply' }))

    const needsChecking = await screen.findByRole('region', { name: /Needs checking/i })
    await user.click(within(needsChecking).getByRole('link', { name: /Taberna Oliveira/i }))

    const section = await screen.findByRole('region', { name: 'Still to check' })
    expect(within(section).getByText('Tick what you want us to ask.')).toBeInTheDocument()
    expect(within(section).getByLabelText('Peanuts')).toBeChecked()
  })

  it('#18: captions box is a named region and answers column is named and only focusable when scrolling', async () => {
    seedMockCall(makeBaseSnapshot({ id: 'call-a11y-18' }))
    const stream = createManualStreamAdapter()
    renderLiveWithAdapter('call-a11y-18', stream.adapter)

    await screen.findByText('Casa Lima')

    const captionsBox = screen.getByTestId('captions-scroll-region')
    expect(captionsBox).toHaveAttribute('role', 'region')
    expect(captionsBox).toHaveAttribute('tabindex', '0')
    expect(screen.getByRole('region', { name: 'Live captions' })).toBe(captionsBox)

    const answersCol = screen.getByTestId('live-answers-column')
    expect(answersCol).toHaveAttribute('role', 'region')
    expect(answersCol).toHaveAttribute('aria-label', 'Answers so far')
    // In jsdom (non-scrolling / mobile), answers column does not steal keyboard focus.
    expect(answersCol).not.toHaveAttribute('tabindex')
  })

  it('#9: removes deleted booking captions from screen reader announcements without recreating surviving nodes', async () => {
    const initialSnapshot = makeBaseSnapshot({
      id: 'call-booking-captions-9',
      lastSeq: 4,
      captions: [
        {
          utteranceId: 'utt-keep',
          final: true,
          speaker: 'staff',
          original: 'Entrada sem degraus.',
          originalLang: 'pt-PT',
          translated: 'Step-free entrance.',
          translationStatus: 'ok',
        },
        {
          utteranceId: 'utt-booking-private',
          final: true,
          speaker: 'assistant',
          original: 'O nome é Pat Silva, telefone +447700900123.',
          originalLang: 'pt-PT',
          translated: 'The name is Pat Silva, phone +447700900123.',
          translationStatus: 'ok',
        },
      ],
    })

    const keptCaption = initialSnapshot.captions[0]
    if (!keptCaption) throw new Error('Expected initial caption')
    const terminalSnapshot: CallSnapshot = {
      ...initialSnapshot,
      state: 'complete',
      lastSeq: 6,
      captions: [keptCaption],
    }

    let snapshotCalls = 0
    server.use(
      http.get(`${API_BASE}/calls/call-booking-captions-9`, () => {
        snapshotCalls += 1
        return HttpResponse.json(snapshotCalls === 1 ? initialSnapshot : terminalSnapshot)
      }),
    )

    const stream = createManualStreamAdapter()
    renderLiveWithAdapter('call-booking-captions-9', stream.adapter)

    const logRegion = await screen.findByTestId('live-caption-announcements')
    await waitFor(() => {
      expect(logRegion).toHaveTextContent('Staff: Step-free entrance.')
      expect(logRegion).toHaveTextContent('Pat Silva')
    })

    const survivingParagraph = within(logRegion).getByText('Staff: Step-free entrance.')

    act(() => {
      stream.emit({
        callId: 'call-booking-captions-9',
        seq: 5,
        at: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
        type: 'state',
        state: 'complete',
      })
    })

    await waitFor(() => {
      expect(logRegion).not.toHaveTextContent('Pat Silva')
    })
    expect(logRegion).toHaveTextContent('Staff: Step-free entrance.')
    // Surviving DOM node was not recreated so screen readers do not re-read it.
    expect(within(logRegion).getByText('Staff: Step-free entrance.')).toBe(survivingParagraph)
  })

  it('#15: shows short status beside follow-up box, reads out updates, and reports real refusal reasons with wait time', async () => {
    const user = userEvent.setup()
    seedMockCall(makeBaseSnapshot({ id: 'call-fu-15' }))
    const stream = createManualStreamAdapter()

    let attempt = 0
    server.use(
      http.post(`${API_BASE}/calls/call-fu-15/follow-ups`, () => {
        attempt += 1
        if (attempt === 1) {
          return HttpResponse.json(
            {
              error: {
                code: 'rate_limited',
                message: 'Too many follow-up questions.',
                retryAfterSeconds: 60,
              },
            },
            { status: 429, headers: { 'Retry-After': '60' } },
          )
        }
        return HttpResponse.json({ messageId: 'msg-15', status: 'accepted' }, { status: 202 })
      }),
    )

    renderLiveWithAdapter('call-fu-15', stream.adapter)
    await screen.findByText('Casa Lima')

    await user.click(screen.getByRole('button', { name: 'Type a follow-up' }))
    const input = screen.getByLabelText('Ask a follow-up question')
    await user.type(input, 'Is the fryer separate?')
    await user.click(screen.getByRole('button', { name: 'Send' }))

    // 429 shows real reason and wait time right by the text box as an alert, preserving draft text.
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(/Too many questions\. Wait 1 minute and try again\./i)
    expect(input).toHaveValue('Is the fryer separate?')

    // Retry succeeds -> short inline status beside text box + screen reader polite announcement.
    await user.click(screen.getByRole('button', { name: 'Send' }))
    expect(await screen.findByTestId('follow-up-inline-status')).toHaveTextContent(
      'Sent. Waiting for a pause.',
    )
    expect(screen.getByTestId('live-followup-announcements')).toHaveTextContent(
      'Question sent. Waiting for a pause to ask.',
    )

    // Spoken SSE event updates both inline status and screen reader status region.
    act(() => {
      stream.emit({
        callId: 'call-fu-15',
        seq: 3,
        at: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
        type: 'message',
        messageId: 'msg-15',
        status: 'spoken',
      })
    })
    await waitFor(() => {
      expect(screen.getByTestId('follow-up-inline-status')).toHaveTextContent('Asked staff.')
      expect(screen.getByTestId('live-followup-announcements')).toHaveTextContent(
        'Question asked on the call.',
      )
    })
  })

  it('#17: renders Sign in as a primary green button for guests on Ask, Calls and Saved', async () => {
    configureMockSession({ signedIn: false, email: null, isDemo: false })

    const askView = renderAt('/restaurants/branch-casa-lima/ask')
    await screen.findByText(/Calling is not available right now/i)
    const askSignIn = within(screen.getByRole('main')).getByRole('link', { name: 'Sign in' })
    expect(askSignIn.className).toContain('bg-action')
    expect(askSignIn.className).toContain('text-action-text')
    askView.unmount()

    const callsView = renderAt('/calls')
    await screen.findByText('Sign in to view your calls')
    const callsSignIn = within(screen.getByRole('main')).getByRole('link', { name: 'Sign in' })
    expect(callsSignIn.className).toContain('bg-action')
    expect(callsSignIn.className).toContain('text-action-text')
    callsView.unmount()

    const savedView = renderAt('/saved')
    await screen.findByText('Past call summaries')
    const savedSignIn = within(screen.getByRole('main')).getByRole('link', { name: 'Sign in' })
    expect(savedSignIn.className).toContain('bg-action')
    expect(savedSignIn.className).toContain('text-action-text')
    savedView.unmount()
  })

  it('NEW /demo phone-in section: displays required text and UK/US tel: links from one constant', async () => {
    configureMockSession({ signedIn: false, email: null, isDemo: false })
    renderAt('/demo')

    const section = await screen.findByRole('region', {
      name: 'Or ring us and play the restaurant.',
    })
    expect(
      within(section).getByText(
        'The assistant asks its questions. Stay on the line after its goodbye to hear what the diner would see.',
      ),
    ).toBeInTheDocument()

    expect(DEMO_PHONE_IN_NUMBERS).toHaveLength(2)
    const ukLink = within(section).getByRole('link', { name: '+44 141 673 6572 (UK)' })
    const usLink = within(section).getByRole('link', { name: '+1 656 219 4594 (US)' })
    expect(ukLink).toHaveAttribute('href', 'tel:+441416736572')
    expect(usLink).toHaveAttribute('href', 'tel:+16562194594')
  })

  it('#20: Ask screen introduction privacy hint does not contradict table booking', async () => {
    configureMockSession({ signedIn: true, bookings: true })
    const withBooking = renderAt('/restaurants/branch-casa-lima/ask')
    await screen.findByText('How we introduce you')
    expect(
      screen.getByText(
        'The assistant never shares your name or contact details while asking your questions. They are shared only if you say yes to a table that the restaurant offers.',
      ),
    ).toBeInTheDocument()
    withBooking.unmount()

    configureMockSession({ signedIn: true, bookings: false })
    const withoutBooking = renderAt('/restaurants/branch-casa-lima/ask')
    await screen.findByText('How we introduce you')
    expect(
      screen.getByText('The assistant never shares your name or contact details.'),
    ).toBeInTheDocument()
    expect(screen.queryByText(/only shared if you choose to book/i)).not.toBeInTheDocument()
    withoutBooking.unmount()
  })

  it('#21: Welcome dialog mentions table booking only when booking is enabled', async () => {
    window.localStorage.clear()
    configureMockSession({ signedIn: false, bookings: false })
    const offView = renderAt('/')
    const dialogOff = await screen.findByRole('dialog', { name: 'Welcome to CallAhead' })
    await waitFor(() => {
      expect(within(dialogOff).getByText(/A computer assistant asks the staff/i)).toBeInTheDocument()
    })
    expect(within(dialogOff).queryByText(/It can ask for a table too\./i)).not.toBeInTheDocument()
    offView.unmount()

    window.localStorage.clear()
    configureMockSession({ signedIn: false, bookings: true })
    const onView = renderAt('/')
    const dialogOn = await screen.findByRole('dialog', { name: 'Welcome to CallAhead' })
    expect(await within(dialogOn).findByText(/It can ask for a table too\./i)).toBeInTheDocument()
    onView.unmount()
  })

  it('#22: routes booking too-soon rejections to the time box and out-of-range dates to the date box', async () => {
    const nowMs = Date.parse('2026-12-20T18:00:00Z')
    const combinedWorkerMsg =
      'We cannot book for this date and time. Choose a later time, at most 90 days from today.'

    // Valid date (today or tomorrow), time too soon -> marks time box, NOT date box!
    expect(
      resolveBookingDateTimeErrorField(
        { date: '2026-12-20', time: '18:05' },
        'Europe/Lisbon',
        combinedWorkerMsg,
        nowMs,
      ),
    ).toBe('time')
    expect(
      resolveBookingDateTimeErrorField(
        { date: '2026-12-21', time: '09:00' },
        'Europe/Lisbon',
        combinedWorkerMsg,
        nowMs,
      ),
    ).toBe('time')
    // Out-of-range dates -> marks date box!
    expect(
      resolveBookingDateTimeErrorField(
        { date: '2026-12-19', time: '19:00' },
        'Europe/Lisbon',
        combinedWorkerMsg,
        nowMs,
      ),
    ).toBe('date')
    expect(
      resolveBookingDateTimeErrorField(
        { date: '2027-06-01', time: '19:00' },
        'Europe/Lisbon',
        combinedWorkerMsg,
        nowMs,
      ),
    ).toBe('date')
    // Explicit server messages win directly
    expect(
      resolveBookingDateTimeErrorField(
        { date: '2026-12-20', time: '18:05' },
        'Europe/Lisbon',
        'Choose a later booking time.',
        nowMs,
      ),
    ).toBe('time')
    expect(
      resolveBookingDateTimeErrorField(
        { date: '2026-12-20', time: '18:05' },
        'Europe/Lisbon',
        'Choose a booking date within the next 90 days.',
        nowMs,
      ),
    ).toBe('date')

    // Integration check on Ask screen when worker returns the combined message for a valid date.
    const user = userEvent.setup()
    configureMockSession({ signedIn: true, bookings: true })
    server.use(
      http.post(`${API_BASE}/calls`, () =>
        HttpResponse.json(
          { error: { code: 'invalid_request', message: combinedWorkerMsg } },
          { status: 400 },
        ),
      ),
    )

    renderAt('/restaurants/branch-casa-lima/ask')
    await screen.findByText('Casa Lima')
    await user.click(screen.getByLabelText('Peanuts'))
    await user.click(screen.getByLabelText('Book a table if this goes well'))
    await user.type(screen.getByLabelText('First name'), 'Alex')
    await user.type(screen.getByLabelText('Last name'), 'Morgan')
    await user.type(screen.getByLabelText('Phone number'), '7700900123')
    await user.click(screen.getByRole('button', { name: 'Review and call' }))
    await user.click(await screen.findByRole('button', { name: 'Start call' }))

    const timeInput = await screen.findByLabelText(/Time/i)
    await waitFor(() => {
      expect(timeInput).toHaveAttribute('aria-invalid', 'true')
      expect(timeInput).toHaveFocus()
    })
    expect(screen.getByLabelText('Date')).not.toHaveAttribute('aria-invalid', 'true')
  })

  it('#23: offline error notices mention the connection and never repeat the title as body text', async () => {
    server.use(
      http.get(`${API_BASE}/restaurants/branch-casa-lima`, () => HttpResponse.error()),
      http.get(`${API_BASE}/calls/call-offline-check`, () => HttpResponse.error()),
    )

    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false })

    const routes = [
      { path: '/restaurants/branch-casa-lima', title: 'Could not load this restaurant' },
      { path: '/restaurants/branch-casa-lima/ask', title: 'Could not load this restaurant' },
      { path: '/calls/call-offline-check/live', title: 'Could not load this call' },
      { path: '/calls/call-offline-check', title: 'Could not load this call summary' },
      { path: '/calls/call-offline-check/share', title: 'Could not load this call' },
    ]

    for (const route of routes) {
      const view = renderAt(route.path)
      const alert = await screen.findByRole('alert')
      expect(within(alert).getByRole('heading', { name: route.title })).toBeInTheDocument()
      expect(within(alert).getAllByText(route.title)).toHaveLength(1)
      expect(
        within(alert).getByText(
          'You appear to be offline. Check your internet connection and try again.',
        ),
      ).toBeInTheDocument()
      view.unmount()
    }
  })

  it('#24: shows separate email-missing text for normal accounts vs demo calls', async () => {
    const baseBooking = {
      status: 'confirmed' as const,
      date: '2026-12-22',
      time: '19:30',
      partySize: 2,
      emailStatus: 'no_address' as const,
    }

    seedMockCall(
      makeBaseSnapshot({
        id: 'call-normal-no-email',
        kind: 'real',
        state: 'complete',
        booking: baseBooking,
      }),
    )
    const normalView = renderAt('/calls/call-normal-no-email')
    const normalStatus = await screen.findByTestId('booking-email-status')
    expect(normalStatus).toHaveTextContent(/no email address on this account/i)
    expect(normalStatus).not.toHaveTextContent(/demo calls/i)
    normalView.unmount()

    configureMockSession({
      signedIn: true,
      userId: DEMO_MOCK_USER_ID,
      email: null,
      isDemo: true,
    })
    seedMockCall(
      makeBaseSnapshot({
        id: 'call-demo-no-email',
        kind: 'demo',
        state: 'complete',
        booking: baseBooking,
      }),
      DEMO_MOCK_USER_ID,
      'mock-browser-session-1',
    )
    const demoView = renderAt('/calls/call-demo-no-email')
    const demoStatus = await screen.findByTestId('booking-email-status')
    expect(demoStatus).toHaveTextContent('No confirmation email is sent for demo calls.')
    demoView.unmount()
  })

  it('#26: lines up Back to restaurant and Ask again in a matched button row under Call summary', async () => {
    renderAt(`/calls/${SEEDED_SHAREABLE_CALL_ID}`)
    const backBtn = await screen.findByRole('link', { name: 'Back to restaurant' })
    const askBtn = screen.getByRole('link', { name: 'Ask again' })

    expect(backBtn.parentElement).toBe(askBtn.parentElement)
    expect(backBtn.parentElement?.className).toContain('grid')
    expect(backBtn.className).toContain('w-full')
    expect(askBtn.className).toContain('w-full')
  })
})
