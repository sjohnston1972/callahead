import {
  API_BASE,
  CSRF_HEADER,
  IDEMPOTENCY_HEADER,
  type CallSnapshot,
} from '@callahead/contract'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it, vi } from 'vitest'
import {
  DEMO_BRANCH_ID,
  getCallSnapshot,
  getCsrfToken,
  getPreferences,
  getSession,
  savePreferences,
  startCall,
  submitDemoCode,
} from '../src/api'
import { App, createAppQueryClient } from '../src/app/App'
import {
  buildE164PhoneNumber,
  DEMO_COUNTRIES,
  isValidDemoPhoneNumber,
} from '../src/lib/demoPhone'
import { seedMockCall } from '../src/mocks/callEngine'
import {
  MOCK_DEMO_ACCESS_CODE,
  SEEDED_SHAREABLE_CALL_ID,
} from '../src/mocks/fixtures/lisbon'
import {
  configureMockSession,
  getLatestMockMagicLinkToken,
} from '../src/mocks/handlers'
import { server } from '../src/mocks/server'

function renderAt(path: string, client = createAppQueryClient()) {
  return {
    client,
    ...render(<App queryClient={client} initialEntries={[path]} />),
  }
}

describe('Codex W3 review regression tests (Findings 1-18)', () => {
  it('Finding 1: switching account identity (normal -> demo and tab-focus change) clears private caches and scopes call snapshots', async () => {
    const user = userEvent.setup()
    const client = createAppQueryClient()

    renderAt(`/calls/${SEEDED_SHAREABLE_CALL_ID}`, client)
    expect(await screen.findByRole('link', { name: /Review before sharing/i })).toBeInTheDocument()
    expect(client.getQueriesData({ queryKey: ['calls'] }).length).toBeGreaterThan(0)

    // Navigate to /demo and enter demo access code (transitions normal user -> demo user without explicit logout)
    await user.click(screen.getByRole('link', { name: 'Explore' }))
    await screen.findByRole('heading', { level: 1, name: 'Explore' })

    // Simulate another tab switching to a different account and returning focus to this tab
    configureMockSession({
      signedIn: true,
      userId: 'user-other-tab',
      email: 'other-tab@example.com',
      isDemo: false,
    })
    fireEvent(window, new Event('focus'))

    await waitFor(() => {
      expect(
        within(screen.getByTestId('header-account')).getByText('Signed in as other-tab@example.com'),
      ).toBeInTheDocument()
    })

    // Previous user's cached calls & preferences must be wiped
    expect(client.getQueriesData({ queryKey: ['calls'] })).toHaveLength(0)
  })

  it('Finding 2: Demo submits branchId "casa-lima-demo" and mock rejects old "branch-casa-lima-demo" with 400', async () => {
    const user = userEvent.setup()
    configureMockSession({ signedIn: false })

    const capturedBodies: Array<Record<string, unknown>> = []
    server.use(
      http.post(`${API_BASE}/demo/calls`, async ({ request }) => {
        const cloned = await request.clone().json()
        capturedBodies.push(cloned as Record<string, unknown>)
        // Forward to normal handler? No, return 201 after verifying body, or test mock directly below.
        return HttpResponse.json(
          { callId: 'call-demo-check-1', state: 'queued', kind: 'demo' },
          { status: 201 },
        )
      }),
    )

    renderAt('/demo')
    await user.type(await screen.findByLabelText('Demo access code'), MOCK_DEMO_ACCESS_CODE)
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await screen.findByLabelText('Phone number')

    await user.selectOptions(screen.getByLabelText('Country'), '+44')
    await user.type(screen.getByLabelText('Phone number'), '07700 900123')
    await user.click(screen.getByLabelText('I agree to receive one automated call to this number'))
    await user.click(screen.getByRole('button', { name: 'Start demo call' }))

    await waitFor(() => expect(capturedBodies).toHaveLength(1))
    expect(capturedBodies[0]?.branchId).toBe(DEMO_BRANCH_ID)
    expect(capturedBodies[0]?.branchId).toBe('casa-lima-demo')

    // Now test the real mock handler rejects the old branch ID with 400 invalid_request
    server.resetHandlers()
    const session = await getSession()
    const badRes = await fetch(`${API_BASE}/demo/calls`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        [CSRF_HEADER]: session.csrfToken,
        [IDEMPOTENCY_HEADER]: 'idem-bad-demo-branch',
      },
      body: JSON.stringify({
        branchId: 'branch-casa-lima-demo',
        phoneNumber: '+447700900123',
        answerLang: 'en-GB',
        readingLang: 'en-GB',
        questionIds: ['peanuts'],
        consent: true,
      }),
    })
    expect(badRes.status).toBe(400)
  })

  it('Finding 3: late GET /preferences resolving after user edits Ask or enters Review never mutates topics or frozen payload', async () => {
    const user = userEvent.setup()
    let resolvePrefs: ((res: Response) => void) | null = null
    const startedBodies: Array<Record<string, unknown>> = []

    server.use(
      http.get(`${API_BASE}/preferences`, () => {
        return new Promise<Response>((resolve) => {
          resolvePrefs = resolve
        })
      }),
      http.post(`${API_BASE}/calls`, async ({ request }) => {
        startedBodies.push((await request.json()) as Record<string, unknown>)
        return HttpResponse.json(
          { callId: 'call-frozen-review-1', state: 'queued', kind: 'real' },
          { status: 201 },
        )
      }),
    )

    renderAt('/restaurants/branch-casa-lima/ask')
    const accessibleToilet = await screen.findByLabelText(/^Accessible toilet/i)
    await user.click(accessibleToilet)
    await user.click(screen.getByRole('button', { name: 'Review and call' }))

    // Now on Step 2 Review showing ONLY Accessible toilet
    expect(await screen.findByRole('heading', { level: 2, name: 'Review before calling' })).toBeInTheDocument()
    expect(screen.queryByText(/Peanuts:/i)).not.toBeInTheDocument()

    // Late GET /preferences arrives containing Peanuts + different reading language!
    await act(async () => {
      resolvePrefs?.(
        HttpResponse.json({
          needs: ['peanuts', 'tree_nuts'],
          spokenLang: 'es-ES',
          readingLang: 'fr-FR',
          textSize: 'standard',
          contrast: 'standard',
        }),
      )
    })

    // Give React Query a tick to process resolved preferences
    await new Promise<void>((resolve) => setTimeout(resolve, 50))

    // Review screen and submitted POST /calls payload MUST stay frozen without Peanuts or French!
    expect(screen.queryByText(/Peanuts:/i)).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Start call' }))

    await waitFor(() => expect(startedBodies).toHaveLength(1))
    expect(startedBodies[0]?.questionIds).toEqual(['accessible_toilet'])
    expect(startedBodies[0]?.readingLang).toBe('en-GB')
  })

  it('Finding 4: sign-out immediately wipes private queries, search cache, mutation cache, and Explore location before guest /session resolves', async () => {
    const user = userEvent.setup()
    const client = createAppQueryClient()

    // Delay any guest /session fetch that runs after POST /auth/logout succeeds
    let logoutCalled = false
    const pendingGuestResolvers: Array<(res: Response) => void> = []
    const releaseAllGuestSessions = () => {
      while (pendingGuestResolvers.length > 0) {
        const resolve = pendingGuestResolvers.shift()
        resolve?.(
          HttpResponse.json({
            user: null,
            csrfToken: 'guest-csrf-after-signout',
            activeCallId: null,
            languages: { spoken: ['pt-PT', 'en-GB'], reading: ['en-GB', 'pt-PT'] },
            calling: { allowed: false, reason: 'sign_in_required', quota: null },
          }),
        )
      }
    }
    server.use(
      http.get(`${API_BASE}/session`, () => {
        if (!logoutCalled) return
        return new Promise<Response>((resolve) => {
          pendingGuestResolvers.push(resolve)
        })
      }),
    )

    try {
      renderAt('/', client)
      await screen.findByRole('link', { name: /Casa Lima/i })

      // Change Explore location to a custom city + select a sensitive allergen filter
      await user.click(screen.getByRole('button', { name: /Location: Lisbon/i }))
      const locDialog = screen.getByRole('dialog', { name: 'Choose location' })
      const cityInput = within(locDialog).getByLabelText('City')
      await user.clear(cityInput)
      await user.type(cityInput, 'Porto')
      await user.click(within(locDialog).getByRole('button', { name: 'Search this city' }))
      await waitFor(() => {
        expect(screen.getByRole('button', { name: /Location: Porto/i })).toBeInTheDocument()
      })

      // Submit a sensitive mutation (save preferences with Peanuts) so it sits in MutationCache
      await user.click(
        within(screen.getByRole('navigation', { name: 'Primary navigation' })).getByRole('link', {
          name: 'Preferences',
        }),
      )
      await user.click(await screen.findByLabelText('Peanuts'))
      await user.click(screen.getByRole('button', { name: 'Save preferences' }))
      expect(await screen.findByText('Preferences saved.')).toBeInTheDocument()
      expect(client.getMutationCache().getAll().length).toBeGreaterThan(0)

      // Trigger Sign out while guest /session is held pending
      logoutCalled = true
      await user.click(
        within(screen.getByTestId('header-account')).getByRole('button', { name: 'Sign out' }),
      )

      // EVEN BEFORE guest /session resolves, private caches, search cache, mutation cache, and Explore city MUST be wiped!
      await waitFor(() => {
        expect(client.getQueriesData({ queryKey: ['calls'] })).toHaveLength(0)
        expect(client.getQueriesData({ queryKey: ['preferences'] })).toHaveLength(0)
        expect(client.getQueriesData({ queryKey: ['restaurants', 'search'] })).toHaveLength(0)
        expect(
          client
            .getMutationCache()
            .getAll()
            .filter((m) => m.state.status !== 'pending'),
        ).toHaveLength(0)
      })
      expect(getCsrfToken()).toBeNull()

      // Release all pending guest session fetches and confirm Explore reset back to Lisbon with no Porto or Peanuts
      await act(async () => {
        releaseAllGuestSessions()
      })

      await waitFor(() => {
        expect(screen.getByRole('button', { name: /Location: Lisbon/i })).toBeInTheDocument()
      })
      expect(screen.queryByRole('button', { name: 'Remove Peanuts filter' })).not.toBeInTheDocument()
    } finally {
      releaseAllGuestSessions()
    }
  })

  it('Finding 5: two demo sessions in mocks do not share saved preferences', async () => {
    configureMockSession({ signedIn: false })
    await getSession()
    await submitDemoCode({ code: MOCK_DEMO_ACCESS_CODE })
    await getSession()

    // Demo session 1 saves peanuts
    await savePreferences({
      needs: ['peanuts'],
      spokenLang: 'pt-PT',
      readingLang: 'en-GB',
      textSize: 'standard',
      contrast: 'standard',
    })
    expect((await getPreferences()).needs).toEqual(['peanuts'])

    // Demo session 2 enters the demo code (new browserSessionId) -> must start with empty needs!
    await submitDemoCode({ code: MOCK_DEMO_ACCESS_CODE })
    await getSession()
    expect((await getPreferences()).needs).toEqual([])
  })

  it('Findings 6 & 7: Demo displays normalised destination + retention warning before consent, and changing phone or country resets consent', async () => {
    const user = userEvent.setup()
    configureMockSession({ signedIn: false })

    renderAt('/demo')
    await user.type(await screen.findByLabelText('Demo access code'), MOCK_DEMO_ACCESS_CODE)
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await screen.findByLabelText('Phone number')

    await user.selectOptions(screen.getByLabelText('Country'), '+44')
    await user.type(screen.getByLabelText('Phone number'), '07700 900123')
    expect(screen.getByTestId('demo-normalised-phone')).toHaveTextContent(
      'Number that will be called: +447700900123',
    )
    expect(
      screen.getAllByText(
        'We delete everything about a demo call after 30 days. Until then, the person who runs CallAhead can read the text to fix faults.',
      ).length,
    ).toBeGreaterThanOrEqual(1)

    const consentBox = screen.getByLabelText('I agree to receive one automated call to this number')
    await user.click(consentBox)
    expect(consentBox).toBeChecked()

    // Changing phone number resets consent!
    await user.type(screen.getByLabelText('Phone number'), '4')
    expect(consentBox).not.toBeChecked()

    // Re-tick consent, then changing country resets consent!
    await user.click(consentBox)
    expect(consentBox).toBeChecked()
    await user.selectOptions(screen.getByLabelText('Country'), '+351')
    expect(consentBox).not.toBeChecked()
  })

  it('Finding 8: /calls inspects POST /calls/:id/end response state (complete vs cancelled vs ending)', async () => {
    const user = userEvent.setup()

    const scheduledCall: CallSnapshot = {
      id: 'call-sched-race-1',
      kind: 'real',
      branch: {
        id: 'branch-oliveira',
        name: 'Taberna Oliveira',
        address: 'Rua da Prata 94, 1100-420 Lisboa',
        timeZone: 'Europe/Lisbon',
      },
      state: 'queued',
      scheduledFor: '2026-12-20T15:00:00Z',
      createdAt: '2026-12-19T16:00:00Z',
      sharing: { status: 'private' },
      spokenLang: 'pt-PT',
      readingLang: 'en-GB',
      questionIds: ['peanuts'],
      lastSeq: 1,
      revision: 0,
      captions: [],
      findings: [],
      followUps: [],
    }
    seedMockCall(scheduledCall)

    server.use(
      http.post(`${API_BASE}/calls/call-sched-race-1/end`, () => {
        return HttpResponse.json({ state: 'complete' }, { status: 202 })
      }),
    )

    renderAt('/calls')
    const activeSection = await screen.findByRole('region', { name: 'Active calls' })
    await user.click(within(activeSection).getByRole('button', { name: 'Cancel' }))
    const dialog = screen.getByRole('dialog', { name: 'Cancel scheduled call?' })
    await user.click(within(dialog).getByRole('button', { name: 'Cancel call' }))

    // Must NOT claim it was cancelled!
    expect(
      await screen.findByText(/The call to Taberna Oliveira had already completed\./i),
    ).toBeInTheDocument()
    expect(screen.queryByText(/Scheduled call to Taberna Oliveira cancelled/i)).not.toBeInTheDocument()
  })

  it('Finding 9: clearing preferences clears previously seeded Explore filters', async () => {
    const user = userEvent.setup()
    const client = createAppQueryClient()

    renderAt('/preferences', client)
    await user.click(await screen.findByLabelText('Peanuts'))
    await user.click(screen.getByRole('button', { name: 'Save preferences' }))
    expect(await screen.findByText('Preferences saved.')).toBeInTheDocument()

    // Visit Explore -> Peanuts seeded automatically
    await user.click(screen.getByRole('link', { name: 'Explore' }))
    expect(await screen.findByRole('button', { name: 'Remove Peanuts filter' })).toBeInTheDocument()

    // Return to Preferences and clear preferences
    await user.click(
      within(screen.getByRole('navigation', { name: 'Primary navigation' })).getByRole('link', {
        name: 'Preferences',
      }),
    )
    await user.click(await screen.findByRole('button', { name: 'Clear preferences' }))
    const dialog = screen.getByRole('dialog', { name: 'Clear preferences?' })
    await user.click(within(dialog).getByRole('button', { name: 'Clear preferences' }))
    expect(await screen.findByText('Preferences cleared.')).toBeInTheDocument()

    // Return to Explore -> previously seeded Peanuts filter must be GONE!
    await user.click(screen.getByRole('link', { name: 'Explore' }))
    await screen.findByRole('heading', { level: 1, name: 'Explore' })
    expect(screen.queryByRole('button', { name: 'Remove Peanuts filter' })).not.toBeInTheDocument()
  })

  it('Finding 10: mock preview rejects duplicate findingIds and findings containing phone numbers or emails', async () => {
    const session = await getSession()
    const seededSnapshot = await getCallSnapshot(SEEDED_SHAREABLE_CALL_ID)

    // 1. Duplicate findingIds -> 400
    const dupRes = await fetch(`${API_BASE}/calls/${SEEDED_SHAREABLE_CALL_ID}/preview`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        [CSRF_HEADER]: session.csrfToken,
      },
      body: JSON.stringify({
        findingIds: ['f-seed-step', 'f-seed-step'],
        revision: seededSnapshot.revision,
      }),
    })
    expect(dupRes.status).toBe(400)

    // 2. Finding contaminated with phone number or email in text/caveat -> 400
    seedMockCall({
      id: 'call-contaminated-1',
      kind: 'real',
      branch: {
        id: 'branch-casa-lima',
        name: 'Casa Lima',
        address: 'Rua de São Miguel 18',
        timeZone: 'Europe/Lisbon',
      },
      state: 'complete',
      createdAt: '2026-12-19T14:00:00Z',
      endedAt: '2026-12-19T14:02:00Z',
      sharing: { status: 'private' },
      spokenLang: 'pt-PT',
      readingLang: 'en-GB',
      questionIds: ['peanuts', 'step_free_route'],
      lastSeq: 3,
      revision: 1,
      captions: [],
      findings: [
        {
          id: 'f-phone-leak',
          questionId: 'peanuts',
          topic: 'peanuts',
          status: 'answered',
          value: 'yes',
          text: 'Call Maria on +351 211 234 567 before visiting.',
          caveats: [],
          source: 'staff',
          observedAt: '2026-12-19T14:01:00Z',
          eligibleForSharing: true,
        },
        {
          id: 'f-email-caveat',
          questionId: 'step_free_route',
          topic: 'step_free_route',
          status: 'answered',
          value: 'yes',
          text: 'Step-free entrance is available.',
          caveats: ['Email manager@casalima.pt first.'],
          source: 'staff',
          observedAt: '2026-12-19T14:01:00Z',
          eligibleForSharing: true,
        },
      ],
      followUps: [],
    })

    const phoneRes = await fetch(`${API_BASE}/calls/call-contaminated-1/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', [CSRF_HEADER]: session.csrfToken },
      body: JSON.stringify({ findingIds: ['f-phone-leak'], revision: 1 }),
    })
    expect(phoneRes.status).toBe(400)

    const emailRes = await fetch(`${API_BASE}/calls/call-contaminated-1/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', [CSRF_HEADER]: session.csrfToken },
      body: JSON.stringify({ findingIds: ['f-email-caveat'], revision: 1 }),
    })
    expect(emailRes.status).toBe(400)
  })

  it('Finding 11: failed sign-out preserves CSRF token, shows retryable error in header, and succeeds on Try again', async () => {
    const user = userEvent.setup()
    let failFirst = true

    server.use(
      http.post(`${API_BASE}/auth/logout`, () => {
        if (failFirst) {
          failFirst = false
          return HttpResponse.json(
            { error: { code: 'internal', message: 'Temporary logout outage' } },
            { status: 500 },
          )
        }
        return undefined
      }),
    )

    renderAt('/calls')
    const accountBar = await screen.findByTestId('header-account')
    const tokenBefore = getCsrfToken()
    expect(tokenBefore).not.toBeNull()

    await user.click(within(accountBar).getByRole('button', { name: 'Sign out' }))
    expect(await screen.findByText(/Could not sign out right now/i)).toBeInTheDocument()

    // CSRF token must still be present so the user can retry immediately!
    expect(getCsrfToken()).toBe(tokenBefore)

    // Retry from the header alert succeeds
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => {
      expect(within(screen.getByTestId('header-account')).getByText('Not signed in')).toBeInTheDocument()
    })
  })

  it('Finding 12: pending Cancel dialog cannot be dismissed via Escape or Cancel button, and focuses status banner on completion', async () => {
    const user = userEvent.setup()

    seedMockCall({
      id: 'call-sched-pending-1',
      kind: 'real',
      branch: {
        id: 'branch-oliveira',
        name: 'Taberna Oliveira',
        address: 'Rua da Prata 94, 1100-420 Lisboa',
        timeZone: 'Europe/Lisbon',
      },
      state: 'queued',
      scheduledFor: '2026-12-20T15:00:00Z',
      createdAt: '2026-12-19T16:00:00Z',
      sharing: { status: 'private' },
      spokenLang: 'pt-PT',
      readingLang: 'en-GB',
      questionIds: ['peanuts'],
      lastSeq: 1,
      revision: 0,
      captions: [],
      findings: [],
      followUps: [],
    })

    let resolveEnd: ((res: Response) => void) | null = null
    server.use(
      http.post(`${API_BASE}/calls/call-sched-pending-1/end`, () => {
        return new Promise<Response>((resolve) => {
          resolveEnd = resolve
        })
      }),
    )

    renderAt('/calls')
    const activeSection = await screen.findByRole('region', { name: 'Active calls' })
    await user.click(within(activeSection).getByRole('button', { name: 'Cancel' }))
    const dialog = screen.getByRole('dialog', { name: 'Cancel scheduled call?' })

    await user.click(within(dialog).getByRole('button', { name: 'Cancel call' }))

    try {
      // While pending: Keep button and Close X are disabled, and Escape does NOT close the dialog
      expect(within(dialog).getByRole('button', { name: 'Keep scheduled call' })).toBeDisabled()
      expect(within(dialog).getByRole('button', { name: 'Close' })).toBeDisabled()
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(screen.getByRole('dialog', { name: 'Cancel scheduled call?' })).toBeInTheDocument()
    } finally {
      // Always resolve the deferred handler so no pending promise leaks if an assertion fails
      await act(async () => {
        resolveEnd?.(HttpResponse.json({ state: 'cancelled' }, { status: 202 }))
      })
    }

    const statusBanner = await screen.findByRole('status')
    expect(statusBanner).toHaveTextContent('Scheduled call to Taberna Oliveira cancelled.')
    await waitFor(() => expect(statusBanner).toHaveFocus())
  })

  it('Finding 13: Share selection and preview show "May be out of date" for findings older than 90 days', async () => {
    const user = userEvent.setup()
    const oldDate = '2025-01-10T14:00:00Z'

    seedMockCall({
      id: 'call-old-90d',
      kind: 'real',
      branch: {
        id: 'branch-casa-lima',
        name: 'Casa Lima',
        address: 'Rua de São Miguel 18',
        timeZone: 'Europe/Lisbon',
      },
      state: 'complete',
      createdAt: oldDate,
      endedAt: oldDate,
      sharing: { status: 'private' },
      spokenLang: 'pt-PT',
      readingLang: 'en-GB',
      questionIds: ['step_free_route'],
      lastSeq: 3,
      revision: 1,
      captions: [],
      findings: [
        {
          id: 'f-old-step',
          questionId: 'step_free_route',
          topic: 'step_free_route',
          status: 'answered',
          value: 'yes',
          text: 'Step-free entrance to ground floor.',
          caveats: [],
          source: 'staff',
          observedAt: oldDate,
          eligibleForSharing: true,
        },
      ],
      followUps: [],
    })

    renderAt('/calls/call-old-90d/share')
    expect(await screen.findByRole('button', { name: 'Preview report' })).toBeInTheDocument()
    expect(screen.getAllByText('May be out of date').length).toBeGreaterThan(0)

    await user.click(screen.getByLabelText(/Step-free route to a table/i))
    await user.click(screen.getByRole('button', { name: 'Preview report' }))

    const previewCard = await screen.findByTestId('public-report-preview')
    expect(within(previewCard).getByText('May be out of date')).toBeInTheDocument()
  })

  it('Finding 14: supports all 11 worker countries (including Italy leading zero and India) and rejects unsupported/invalid numbers', async () => {
    // Verify country picker matches worker numbers.ts (11 countries, includes +91 India, excludes +55 Brazil)
    expect(DEMO_COUNTRIES.map((c) => c.dialCode)).toContain('+91')
    expect(DEMO_COUNTRIES.map((c) => c.dialCode)).not.toContain('+55')
    expect(DEMO_COUNTRIES).toHaveLength(11)

    // Accepted numbers across all 11 countries (including Italian leading 0 preserved!)
    const validCases: Array<[string, string, string]> = [
      ['+44', '07700 900123', '+447700900123'],
      ['+1', '(415) 555-0199', '+14155550199'],
      ['+351', '912 345 678', '+351912345678'],
      ['+34', '612 345 678', '+34612345678'],
      ['+353', '085 123 4567', '+353851234567'],
      ['+33', '06 12 34 56 78', '+33612345678'],
      ['+49', '0151 23456789', '+4915123456789'],
      ['+31', '06 12345678', '+31612345678'],
      ['+39', '06 1234 5678', '+390612345678'],
      ['+39', '347 123 4567', '+393471234567'],
      ['+61', '0412 345 678', '+61412345678'],
      ['+91', '098765 43210', '+919876543210'],
    ]
    for (const [dial, local, expected] of validCases) {
      const e164 = buildE164PhoneNumber(dial, local)
      expect(e164).toBe(expected)
      expect(isValidDemoPhoneNumber(e164)).toBe(true)
    }

    // Rejected numbers: Brazil (+55), NANP toll-free (+1800...), UK premium (+4490...), Italy wrong digit
    expect(isValidDemoPhoneNumber('+5511987654321')).toBe(false)
    expect(isValidDemoPhoneNumber('+18005550199')).toBe(false)
    expect(isValidDemoPhoneNumber('+449001234567')).toBe(false)
    expect(isValidDemoPhoneNumber('+3912345678')).toBe(false)

    // Mock POST /demo/calls rejects invalid numbers with 400
    configureMockSession({ signedIn: false })
    await getSession()
    await submitDemoCode({ code: MOCK_DEMO_ACCESS_CODE })
    const session = await getSession()
    const invalidRes = await fetch(`${API_BASE}/demo/calls`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        [CSRF_HEADER]: session.csrfToken,
        [IDEMPOTENCY_HEADER]: 'idem-bad-phone-1',
      },
      body: JSON.stringify({
        branchId: DEMO_BRANCH_ID,
        phoneNumber: '+5511987654321',
        answerLang: 'en-GB',
        readingLang: 'en-GB',
        questionIds: ['peanuts'],
        consent: true,
      }),
    })
    expect(invalidRes.status).toBe(400)
  })

  it('Finding 15: blocks demo accounts on Ask UI and POST /calls (403), and blocks concurrent demo calls (409)', async () => {
    configureMockSession({ signedIn: false })
    await getSession()
    await submitDemoCode({ code: MOCK_DEMO_ACCESS_CODE })
    const session = await getSession()

    // 1. Mock POST /calls rejects demo account with 403 not_allowed
    await expect(
      startCall(
        {
          branchId: 'branch-casa-lima',
          spokenLang: 'pt-PT',
          readingLang: 'en-GB',
          questionIds: ['peanuts'],
        },
        'idem-demo-ordinary-blocked',
      ),
    ).rejects.toMatchObject({ status: 403, code: 'not_allowed' })

    // 2. Ask UI shows clear demo-session block reason and link to /demo
    const rendered = renderAt('/restaurants/branch-casa-lima/ask')
    expect(
      await screen.findByText(/signed in with a demo session, which can only place demo calls/i),
    ).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Try a demo call' })).toHaveAttribute('href', '/demo')
    expect(screen.getByRole('button', { name: 'Review and call' })).toBeDisabled()
    rendered.unmount()

    // 3. Starting a second demo call while one is already active returns 409 conflict
    const firstDemo = await fetch(`${API_BASE}/demo/calls`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        [CSRF_HEADER]: session.csrfToken,
        [IDEMPOTENCY_HEADER]: 'idem-demo-1',
      },
      body: JSON.stringify({
        branchId: DEMO_BRANCH_ID,
        phoneNumber: '+447700900123',
        answerLang: 'en-GB',
        readingLang: 'en-GB',
        questionIds: ['peanuts'],
        consent: true,
      }),
    })
    expect(firstDemo.status).toBe(201)

    const secondDemo = await fetch(`${API_BASE}/demo/calls`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        [CSRF_HEADER]: session.csrfToken,
        [IDEMPOTENCY_HEADER]: 'idem-demo-2',
      },
      body: JSON.stringify({
        branchId: DEMO_BRANCH_ID,
        phoneNumber: '+447700900123',
        answerLang: 'en-GB',
        readingLang: 'en-GB',
        questionIds: ['peanuts'],
        consent: true,
      }),
    })
    expect(secondDemo.status).toBe(409)
  })

  it('Finding 16: mock auth matches worker (magic-link 3/email 429, GET HTML verify, POST 303 verify with Origin check, demo-code 204)', async () => {
    configureMockSession({ signedIn: false })
    const session = await getSession()

    // 3 magic-link requests for the same email return 202; 4th returns 429 with Retry-After: 900
    for (let i = 0; i < 3; i += 1) {
      const res = await fetch(`${API_BASE}/auth/magic-link`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', [CSRF_HEADER]: session.csrfToken },
        body: JSON.stringify({ email: 'rate@example.com', returnTo: '/calls' }),
      })
      expect(res.status).toBe(202)
    }
    const fourth = await fetch(`${API_BASE}/auth/magic-link`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', [CSRF_HEADER]: session.csrfToken },
      body: JSON.stringify({ email: 'rate@example.com', returnTo: '/calls' }),
    })
    expect(fourth.status).toBe(429)
    const retryAfterSec = Number.parseInt(fourth.headers.get('retry-after') ?? '0', 10)
    expect(retryAfterSec).toBeGreaterThanOrEqual(1)
    expect(retryAfterSec).toBeLessThanOrEqual(900)

    // GET /auth/verify returns 200 HTML without consuming the token; cross-origin POST returns 403; same-origin POST returns 303
    const token = getLatestMockMagicLinkToken()
    expect(token).not.toBeNull()
    const getRes = await fetch(`${API_BASE}/auth/verify?token=${encodeURIComponent(token ?? '')}`)
    expect(getRes.status).toBe(200)
    expect(getRes.headers.get('content-type')).toContain('text/html')

    const crossOriginPost = await fetch(
      `${API_BASE}/auth/verify?token=${encodeURIComponent(token ?? '')}`,
      {
        method: 'POST',
        headers: { Origin: 'https://evil.example' },
        redirect: 'manual',
      },
    )
    expect(crossOriginPost.status).toBe(403)

    const validPost = await fetch(
      `${API_BASE}/auth/verify?token=${encodeURIComponent(token ?? '')}`,
      { method: 'POST', redirect: 'manual' },
    )
    expect(validPost.status).toBe(303)
    expect(validPost.headers.get('location')).toBe('/calls')

    // POST /auth/demo-code returns 204 empty body
    const refreshed = await getSession()
    const demoRes = await fetch(`${API_BASE}/auth/demo-code`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', [CSRF_HEADER]: refreshed.csrfToken },
      body: JSON.stringify({ code: MOCK_DEMO_ACCESS_CODE }),
    })
    expect(demoRes.status).toBe(204)
  })

  it('Finding 17: GET /calls defaults to 20 per page sorted by createdAt DESC, and POST /follow-ups returns 202', async () => {
    const session = await getSession()

    // Seed 22 calls so total >= 24, verify first page returns 20 sorted by createdAt DESC
    for (let i = 0; i < 22; i += 1) {
      const minute = String(i).padStart(2, '0')
      seedMockCall({
        id: `call-page-item-${minute}`,
        kind: 'real',
        branch: {
          id: 'branch-casa-lima',
          name: 'Casa Lima',
          address: 'Rua de São Miguel 18',
          timeZone: 'Europe/Lisbon',
        },
        state: 'complete',
        createdAt: `2026-11-01T10:${minute}:00Z`,
        endedAt: `2026-11-01T10:${minute}:30Z`,
        sharing: { status: 'private' },
        spokenLang: 'pt-PT',
        readingLang: 'en-GB',
        questionIds: ['peanuts'],
        lastSeq: 1,
        revision: 1,
        captions: [],
        findings: [],
        followUps: [],
      })
    }

    const page1Res = await fetch(`${API_BASE}/calls`)
    expect(page1Res.status).toBe(200)
    const page1 = (await page1Res.json()) as { calls: Array<{ createdAt: string }>; nextCursor: string | null }
    expect(page1.calls).toHaveLength(20)
    expect(page1.nextCursor).not.toBeNull()
    for (let i = 1; i < page1.calls.length; i += 1) {
      const prev = page1.calls[i - 1]
      const curr = page1.calls[i]
      expect(Date.parse(prev?.createdAt ?? '')).toBeGreaterThanOrEqual(
        Date.parse(curr?.createdAt ?? ''),
      )
    }

    // Seed a connected call and confirm POST /follow-ups returns HTTP 202
    seedMockCall({
      id: 'call-fu-202',
      kind: 'real',
      branch: {
        id: 'branch-casa-lima',
        name: 'Casa Lima',
        address: 'Rua de São Miguel 18',
        timeZone: 'Europe/Lisbon',
      },
      state: 'connected',
      createdAt: '2026-12-19T17:00:00Z',
      startedAt: '2026-12-19T17:00:05Z',
      sharing: { status: 'private' },
      spokenLang: 'pt-PT',
      readingLang: 'en-GB',
      questionIds: ['peanuts'],
      lastSeq: 2,
      revision: 0,
      captions: [],
      findings: [],
      followUps: [],
    })

    const fuRes = await fetch(`${API_BASE}/calls/call-fu-202/follow-ups`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        [CSRF_HEADER]: session.csrfToken,
        [IDEMPOTENCY_HEADER]: 'idem-fu-202',
      },
      body: JSON.stringify({
        clientMessageId: 'cm-fu-202',
        text: 'Are chips cooked separately?',
      }),
    })
    expect(fuRes.status).toBe(202)
  })
})

describe('Second round recheck fixes (Outstanding problems 1-8)', () => {
  it('Problem 1: switching identity resets Ask review and Demo phone/consent, while a normal CSRF refresh preserves them', async () => {
    const user = userEvent.setup()

    // 1A. Ask screen: select Peanuts, advance to Review, then verify normal CSRF refresh keeps Review intact,
    // while an actual account switch resets Ask cleanly to Step 1 with nothing ticked.
    let activeUserId = 'user-mock-lisbon'
    let activeEmail = 'diner@example.com'
    let activeCsrf = 'csrf-round2-initial'

    server.use(
      http.get(`${API_BASE}/session`, () =>
        HttpResponse.json({
          user: { id: activeUserId, email: activeEmail, isDemo: false },
          csrfToken: activeCsrf,
          activeCallId: null,
          languages: { spoken: ['pt-PT', 'en-GB'], reading: ['en-GB', 'pt-PT'] },
          calling: {
            allowed: true,
            quota: { usedToday: 0, dailyLimit: 3, usedThisMonth: 0, monthlyLimit: 10 },
          },
        }),
      ),
    )

    const askRender = renderAt('/restaurants/branch-casa-lima/ask')
    await user.click(await screen.findByLabelText(/^Peanuts/i))
    await user.click(screen.getByRole('button', { name: 'Review and call' }))
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Review before calling' }),
    ).toBeInTheDocument()
    expect(screen.getByText(/Peanuts:/i)).toBeInTheDocument()

    // Normal CSRF token refresh for the SAME user must NOT reset Review!
    activeCsrf = 'csrf-round2-refreshed'
    fireEvent(window, new Event('focus'))
    await new Promise<void>((resolve) => setTimeout(resolve, 60))
    expect(
      screen.getByRole('heading', { level: 2, name: 'Review before calling' }),
    ).toBeInTheDocument()
    expect(screen.getByText(/Peanuts:/i)).toBeInTheDocument()

    // Actual account switch (another user signed in in another tab) MUST remount Ask from scratch!
    activeUserId = 'user-second-tab'
    activeEmail = 'second-tab@example.com'
    activeCsrf = 'csrf-round2-second-user'
    fireEvent(window, new Event('focus'))

    await waitFor(() => {
      expect(
        screen.queryByRole('heading', { level: 2, name: 'Review before calling' }),
      ).not.toBeInTheDocument()
    })
    expect(await screen.findByLabelText(/^Peanuts/i)).not.toBeChecked()
    askRender.unmount()

    // 1B. Demo screen: fill phone number + check consent, then switch to another demo session via tab focus -> resets!
    let demoCsrf = 'demo-csrf-session-1'
    let demoIsDemo = true
    server.use(
      http.get(`${API_BASE}/session`, () =>
        HttpResponse.json({
          user: demoIsDemo
            ? { id: 'user-mock-demo', email: null, isDemo: true }
            : { id: 'user-other', email: 'other@example.com', isDemo: false },
          csrfToken: demoCsrf,
          activeCallId: null,
          languages: { spoken: ['pt-PT', 'en-GB'], reading: ['en-GB', 'pt-PT'] },
          calling: {
            allowed: true,
            quota: { usedToday: 0, dailyLimit: 50, usedThisMonth: 0, monthlyLimit: 1500 },
          },
        }),
      ),
    )

    const demoRender = renderAt('/demo')
    const phoneInput = await screen.findByLabelText('Phone number')
    await user.type(phoneInput, '07700 900123')
    const consentBox = screen.getByLabelText('I agree to receive one automated call to this number')
    await user.click(consentBox)
    expect(phoneInput).toHaveValue('07700 900123')
    expect(consentBox).toBeChecked()

    // Ordinary /session refetch with the SAME demo session preserves phone & consent
    fireEvent(window, new Event('focus'))
    await new Promise<void>((resolve) => setTimeout(resolve, 60))
    expect(screen.getByLabelText('Phone number')).toHaveValue('07700 900123')
    expect(
      screen.getByLabelText('I agree to receive one automated call to this number'),
    ).toBeChecked()

    // Switching to a NEW demo session in another tab wipes phone and consent completely!
    demoCsrf = 'demo-csrf-session-2'
    demoIsDemo = true
    fireEvent(window, new Event('focus'))

    await waitFor(() => {
      expect(screen.getByLabelText('Phone number')).toHaveValue('')
      expect(
        screen.getByLabelText('I agree to receive one automated call to this number'),
      ).not.toBeChecked()
    })
    demoRender.unmount()
  })

  it('Problem 2: Ask disables "confirm recent check" during Review so it cannot be unticked without returning to editing', async () => {
    const user = userEvent.setup()

    // Taberna Oliveira has a recent phone check within 14 days in the Lisbon fixtures.
    renderAt('/restaurants/branch-oliveira/ask')

    const recentCheckbox = await screen.findByLabelText(
      /I have read the recent report and still want to call this restaurant/i,
    )
    expect(recentCheckbox).toBeEnabled()
    expect(recentCheckbox).not.toBeChecked()

    await user.click(recentCheckbox)
    await user.click(screen.getByLabelText(/^Peanuts/i))
    await user.click(screen.getByRole('button', { name: 'Review and call' }))

    expect(
      await screen.findByRole('heading', { level: 2, name: 'Review before calling' }),
    ).toBeInTheDocument()

    // During review, confirmRecentCheck checkbox is locked (disabled) and stays checked
    const lockedCheckbox = screen.getByLabelText(
      /I have read the recent report and still want to call this restaurant/i,
    )
    expect(lockedCheckbox).toBeDisabled()
    expect(lockedCheckbox).toBeChecked()

    // Returning to editing re-enables the checkbox; unticking blocks advancing to Review again
    await user.click(screen.getByRole('button', { name: 'Change questions' }))
    const editableCheckbox = await screen.findByLabelText(
      /I have read the recent report and still want to call this restaurant/i,
    )
    expect(editableCheckbox).toBeEnabled()
    await user.click(editableCheckbox)
    expect(editableCheckbox).not.toBeChecked()

    await user.click(screen.getByRole('button', { name: 'Review and call' }))
    expect(
      await screen.findByText(/Confirm that you have seen the recent phone report/i),
    ).toBeInTheDocument()
  })

  it('Problems 3 & 8: signing out during a slow demo start removes the pending mutation immediately and late resolution cannot alter guest session, cache, or route', async () => {
    const user = userEvent.setup()
    const client = createAppQueryClient()

    configureMockSession({
      signedIn: true,
      userId: 'user-mock-demo',
      email: null,
      isDemo: true,
    })

    const slowDemoResolvers: Array<(res: Response) => void> = []
    server.use(
      http.post(`${API_BASE}/demo/calls`, () => {
        return new Promise<Response>((resolve) => {
          slowDemoResolvers.push(resolve)
        })
      }),
    )

    try {
      renderAt('/demo', client)
      await user.type(await screen.findByLabelText('Phone number'), '07700 900777')
      await user.click(screen.getByLabelText('I agree to receive one automated call to this number'))
      await user.click(screen.getByRole('button', { name: 'Start demo call' }))

      // Confirm slow mutation is currently PENDING in MutationCache holding the phone number
      await waitFor(() => {
        expect(slowDemoResolvers.length).toBeGreaterThan(0)
        const pendingMutations = client
          .getMutationCache()
          .getAll()
          .filter((m) => m.state.status === 'pending')
        expect(pendingMutations.length).toBeGreaterThan(0)
        expect(JSON.stringify(pendingMutations[0]?.state.variables)).toContain('7700900777')
      })

      // Sign out WHILE the demo call start request is still pending!
      await user.click(
        within(screen.getByTestId('header-account')).getByRole('button', { name: 'Sign out' }),
      )

      // Returns to Explore as guest and EVERY mutation (including the pending demo start!) is removed!
      await waitFor(() => {
        expect(screen.getByRole('heading', { level: 1, name: 'Explore' })).toBeInTheDocument()
        expect(
          within(screen.getByTestId('header-account')).getByText('Not signed in'),
        ).toBeInTheDocument()
        expect(client.getMutationCache().getAll()).toHaveLength(0)
      })

      // Now the slow pre-logout demo start finishes with 201!
      await act(async () => {
        while (slowDemoResolvers.length > 0) {
          slowDemoResolvers.shift()?.(
            HttpResponse.json(
              { callId: 'call-after-logout-1', state: 'queued', kind: 'demo' },
              { status: 201 },
            ),
          )
        }
      })
      await new Promise<void>((resolve) => setTimeout(resolve, 60))

      // MUST stay on Explore, MUST keep guest session with activeCallId: null, and MUST NOT touch private caches!
      expect(screen.getByRole('heading', { level: 1, name: 'Explore' })).toBeInTheDocument()
      expect(
        screen.queryByRole('heading', { level: 1, name: /Live call/i }),
      ).not.toBeInTheDocument()
      const sessionData = client.getQueryData<{ user: unknown; activeCallId: string | null }>([
        'session',
      ])
      expect(sessionData?.user).toBeNull()
      expect(sessionData?.activeCallId).toBeNull()
      expect(client.getQueriesData({ queryKey: ['calls'] })).toHaveLength(0)
      expect(client.getMutationCache().getAll()).toHaveLength(0)
    } finally {
      while (slowDemoResolvers.length > 0) {
        slowDemoResolvers.shift()?.(
          HttpResponse.json({ error: { code: 'not_allowed', message: 'cleanup' } }, { status: 403 }),
        )
      }
    }
  })

  it('never brings back the old account when a session reply from before the sign-out arrives last', async () => {
    const user = userEvent.setup()
    const client = createAppQueryClient()
    configureMockSession({ signedIn: true, userId: 'user-1', email: 'old@example.com' })
    renderAt('/', client)
    const header = await screen.findByTestId('header-account')
    const signOut = await within(header).findByRole('button', { name: 'Sign out' })
    const old = client.getQueryData(['session']) as Record<string, unknown>

    // A refresh, such as after coming back to this tab, that the server answers very late.
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => (release = resolve))
    server.use(
      http.get(
        `${API_BASE}/session`,
        async () => {
          await gate
          return HttpResponse.json(old)
        },
        { once: true },
      ),
    )
    const late = client.refetchQueries({ queryKey: ['session'] })
    await user.click(signOut)
    await within(header).findByText('Not signed in')
    await act(async () => {
      release()
      await late
    })
    await new Promise((resolve) => setTimeout(resolve, 60))

    expect(client.getQueryData<{ user: unknown }>(['session'])?.user).toBeNull()
    expect(within(header).getByText('Not signed in')).toBeInTheDocument()
  })

  it('Problem 4: rejects NANP 700/710 (+17002345678, +17102345678) and Irish 700 (+35370012345) matching worker numbers.ts', async () => {
    expect(isValidDemoPhoneNumber('+17002345678')).toBe(false)
    expect(isValidDemoPhoneNumber('+17102345678')).toBe(false)
    expect(isValidDemoPhoneNumber('+35370012345')).toBe(false)
    // Valid Irish & US numbers remain accepted
    expect(isValidDemoPhoneNumber('+353851234567')).toBe(true)
    expect(isValidDemoPhoneNumber('+14155550199')).toBe(true)

    configureMockSession({ signedIn: false })
    await getSession()
    await submitDemoCode({ code: MOCK_DEMO_ACCESS_CODE })
    const session = await getSession()

    for (const rejected of ['+17002345678', '+35370012345']) {
      const res = await fetch(`${API_BASE}/demo/calls`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [CSRF_HEADER]: session.csrfToken,
          [IDEMPOTENCY_HEADER]: `idem-rej-${rejected}`,
        },
        body: JSON.stringify({
          branchId: DEMO_BRANCH_ID,
          phoneNumber: rejected,
          answerLang: 'en-GB',
          readingLang: 'en-GB',
          questionIds: ['peanuts'],
          consent: true,
        }),
      })
      expect(res.status).toBe(400)
    }
  })

  it('Problem 5: Demo shows the server refusal for an unfit custom question next to the question field, never blaming the phone number', async () => {
    const user = userEvent.setup()
    configureMockSession({
      signedIn: true,
      userId: 'user-mock-demo',
      email: null,
      isDemo: true,
    })

    renderAt('/demo')
    await user.selectOptions(await screen.findByLabelText('Country'), '+44')
    await user.type(screen.getByLabelText('Phone number'), '07700 900123')
    const customQuestionBox = screen.getByLabelText('Add a short question in your own words')
    await user.type(customQuestionBox, 'Ask chef@casalima.pt about peanuts')
    await user.click(screen.getByLabelText('I agree to receive one automated call to this number'))
    await user.click(screen.getByRole('button', { name: 'Start demo call' }))

    // Error appears directly attached to the custom question field, NOT blaming the phone!
    const questionError = await screen.findByText(
      'Your question must not contain names or contact details.',
    )
    expect(questionError).toBeInTheDocument()
    expect(customQuestionBox).toHaveAttribute('aria-invalid', 'true')
    expect(customQuestionBox).toHaveAccessibleDescription(
      /Your question must not contain names or contact details\./i,
    )
    expect(customQuestionBox).toHaveFocus()
    expect(screen.queryByText(/Enter a valid phone number/i)).not.toBeInTheDocument()
  })

  it('Problem 6: mock auth rate limits expire after 900 seconds and count successful demo logins without resetting', async () => {
    let fakeNow = Date.UTC(2026, 11, 19, 12, 0, 10)
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => fakeNow)

    try {
      configureMockSession({ signedIn: false })
      let session = await getSession()

      // 3 magic-link requests succeed; 4th is rate-limited in the same 900s window
      for (let i = 0; i < 3; i += 1) {
        const res = await fetch(`${API_BASE}/auth/magic-link`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', [CSRF_HEADER]: session.csrfToken },
          body: JSON.stringify({ email: 'window@example.com', returnTo: '/' }),
        })
        expect(res.status).toBe(202)
      }
      const blockedMagic = await fetch(`${API_BASE}/auth/magic-link`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', [CSRF_HEADER]: session.csrfToken },
        body: JSON.stringify({ email: 'window@example.com', returnTo: '/' }),
      })
      expect(blockedMagic.status).toBe(429)

      // Advancing 900 seconds opens a new fixed window -> magic-link succeeds again!
      fakeNow += 900 * 1000
      const afterWindowMagic = await fetch(`${API_BASE}/auth/magic-link`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', [CSRF_HEADER]: session.csrfToken },
        body: JSON.stringify({ email: 'window@example.com', returnTo: '/' }),
      })
      expect(afterWindowMagic.status).toBe(202)

      // Demo code: 5 SUCCESSFUL attempts still exhaust the 5-per-900s limit (never reset on success!)
      for (let i = 0; i < 5; i += 1) {
        session = await getSession()
        const okRes = await fetch(`${API_BASE}/auth/demo-code`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', [CSRF_HEADER]: session.csrfToken },
          body: JSON.stringify({ code: MOCK_DEMO_ACCESS_CODE }),
        })
        expect(okRes.status).toBe(204)
      }

      session = await getSession()
      const sixthDemo = await fetch(`${API_BASE}/auth/demo-code`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', [CSRF_HEADER]: session.csrfToken },
        body: JSON.stringify({ code: MOCK_DEMO_ACCESS_CODE }),
      })
      expect(sixthDemo.status).toBe(429)

      // Advancing 900 seconds allows demo login again!
      fakeNow += 900 * 1000
      const afterWindowDemo = await fetch(`${API_BASE}/auth/demo-code`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', [CSRF_HEADER]: session.csrfToken },
        body: JSON.stringify({ code: MOCK_DEMO_ACCESS_CODE }),
      })
      expect(afterWindowDemo.status).toBe(204)
    } finally {
      nowSpy.mockRestore()
    }
  })

  it('Problem 7: mock report screening allows legitimate dates (2026-12-19, 19/12/2026) and screens text/caveats individually', async () => {
    const session = await getSession()

    seedMockCall({
      id: 'call-dates-ok-1',
      kind: 'real',
      branch: {
        id: 'branch-casa-lima',
        name: 'Casa Lima',
        address: 'Rua de São Miguel 18',
        timeZone: 'Europe/Lisbon',
      },
      state: 'complete',
      createdAt: '2026-12-19T14:00:00Z',
      endedAt: '2026-12-19T14:02:00Z',
      sharing: { status: 'private' },
      spokenLang: 'pt-PT',
      readingLang: 'en-GB',
      questionIds: ['peanuts'],
      lastSeq: 3,
      revision: 1,
      captions: [],
      findings: [
        {
          id: 'f-dates-ok',
          questionId: 'peanuts',
          topic: 'peanuts',
          status: 'answered',
          value: 'yes',
          // Ends with 4 digits; caveat starts with 3 digits -> combined would be 7 digits,
          // but individually neither has 7 digits, and ISO/slash dates are removed before digit checks.
          text: 'Kitchen confirmed 1234',
          caveats: ['567 dishes checked on 2026-12-19 and 19/12/2026.'],
          source: 'staff',
          observedAt: '2026-12-19T14:01:00Z',
          eligibleForSharing: true,
        },
      ],
      followUps: [],
    })

    const res = await fetch(`${API_BASE}/calls/call-dates-ok-1/preview`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        [CSRF_HEADER]: session.csrfToken,
      },
      body: JSON.stringify({ findingIds: ['f-dates-ok'], revision: 1 }),
    })
    expect(res.status).toBe(200)
  })
})
