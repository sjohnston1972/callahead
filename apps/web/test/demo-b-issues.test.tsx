import {
  API_BASE,
  type BranchDetail,
  type CallSnapshot,
  type CallState,
  type SessionResponse,
} from '@callahead/contract'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it, vi } from 'vitest'
import { queryKeys, setCsrfToken } from '../src/api'
import { App, createAppQueryClient } from '../src/app/App'
import { seedMockCall } from '../src/mocks/callEngine'
import {
  DEMO_BRANCH_ID,
  DEMO_MOCK_USER_ID,
  DETAILS_MISSING_BRANCH_ID,
  MOCK_DEMO_ACCESS_CODE,
} from '../src/mocks/fixtures/lisbon'
import { configureMockSession } from '../src/mocks/handlers'
import { server } from '../src/mocks/server'

function renderAt(path: string, client = createAppQueryClient()) {
  return {
    client,
    ...render(<App queryClient={client} initialEntries={[path]} />),
  }
}

function makeDemoSnapshot(state: CallState, id = `call-demo-${state}`): CallSnapshot {
  return {
    id,
    kind: 'demo',
    branch: {
      id: DEMO_BRANCH_ID,
      name: 'Casa Lima (demo)',
      address: 'Rua de São Miguel 18, 1100-544 Lisboa',
      timeZone: 'Europe/Lisbon',
    },
    state,
    createdAt: '2026-12-20T12:00:00Z',
    startedAt: state === 'cancelled' ? undefined : '2026-12-20T12:00:05Z',
    endedAt: state === 'connected' ? undefined : '2026-12-20T12:01:05Z',
    sharing: { status: 'private' },
    spokenLang: 'en-GB',
    readingLang: 'en-GB',
    questionIds: ['peanuts', 'step_free_route'],
    lastSeq: 6,
    revision: 2,
    captionsExpireAt: '2027-01-19T12:01:05Z',
    summaryText:
      state === 'complete'
        ? 'Staff said peanuts are in one dessert and the entrance is step-free.'
        : undefined,
    captions: [
      {
        utteranceId: `utt-${state}-1`,
        final: true,
        speaker: 'staff',
        original: 'Casa Lima, hello.',
        originalLang: 'en-GB',
        translationStatus: 'not_needed',
      },
    ],
    findings:
      state === 'complete'
        ? [
            {
              id: `f-${state}-peanuts`,
              questionId: 'peanuts',
              topic: 'peanuts',
              status: 'answered',
              value: 'partial',
              text: 'Peanuts are in one dessert.',
              caveats: [],
              source: 'staff',
              observedAt: '2026-12-20T12:01:00Z',
              eligibleForSharing: false,
            },
          ]
        : [],
    followUps: [],
  }
}

function makeDetailsMissingBranch(overrides: Partial<BranchDetail> = {}): BranchDetail {
  const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000)
    .toISOString()
    .replace(/\.\d{3}Z$/, 'Z')

  return {
    id: 'branch-details-missing',
    name: 'Restaurant (name not available)',
    address: '',
    neighbourhood: null,
    cuisine: null,
    photo: null,
    websiteUrl: null,
    timeZone: 'Europe/Lisbon',
    defaultSpokenLang: 'pt-PT',
    isDemo: false,
    detailsMissing: true,
    calling: {
      available: false,
      reason: 'details_unavailable',
      lastPhoneCheckAt: twoDaysAgo,
    },
    website: {
      status: 'guide_found',
      checkedAt: twoDaysAgo,
      claims: [
        {
          id: 'claim-saved-peanuts',
          topic: 'peanuts',
          text: 'Peanuts are used in the house tart.',
          sourceUrl: 'https://saved-venue.example.com/allergens.pdf',
          pdfPage: 1,
          snippet: 'Tarte contém amendoim.',
          snippetLang: 'pt-PT',
        },
      ],
      pdfTexts: [
        {
          sourceUrl: 'https://saved-venue.example.com/allergens.pdf',
          lang: 'pt-PT',
          pages: [{ page: 1, text: 'Tarte contém amendoim.' }],
        },
      ],
    },
    googleListing: null,
    reports: [
      {
        id: 'rep-saved-1',
        branchId: 'branch-details-missing',
        source: 'staff',
        observedAt: twoDaysAgo,
        publishedAt: twoDaysAgo,
        findings: [
          {
            topic: 'step_free_route',
            status: 'answered',
            value: 'yes',
            text: 'Step-free route from the street to the dining room.',
            caveats: [],
          },
        ],
      },
    ],
    corrections: [
      {
        id: 'corr-saved-1',
        targetType: 'report',
        targetId: 'rep-saved-1',
        topic: 'step_free_route',
        text: 'Side door is also level.',
        createdAt: twoDaysAgo,
      },
    ],
    ...overrides,
  }
}

describe('#14 Demo call summary and demo journey', () => {
  it.each(['complete', 'failed', 'declined', 'no_answer', 'cancelled', 'busy'] as const)(
    'shows Try another demo call to /demo and hides Ask again, Back to restaurant, and sharing copy for demo call state "%s"',
    async (state) => {
      configureMockSession({
        signedIn: true,
        userId: DEMO_MOCK_USER_ID,
        email: null,
        isDemo: true,
      })
      const snapshot = makeDemoSnapshot(state)
      seedMockCall(snapshot, DEMO_MOCK_USER_ID, 'mock-browser-session-1')

      renderAt(`/calls/${snapshot.id}`)

      expect(await screen.findByText('Casa Lima (demo)')).toBeInTheDocument()

      const primaryLink = screen.getByRole('link', { name: 'Try another demo call' })
      expect(primaryLink).toHaveAttribute('href', '/demo')

      expect(screen.queryByRole('link', { name: 'Ask again' })).not.toBeInTheDocument()
      expect(screen.queryByRole('link', { name: 'Back to restaurant' })).not.toBeInTheDocument()
      expect(
        screen.queryByRole('link', { name: /Review before sharing/i }),
      ).not.toBeInTheDocument()
      expect(screen.queryByText(/Saved privately to your account/i)).not.toBeInTheDocument()
      expect(screen.queryByText(/can never be shared as public reports/i)).not.toBeInTheDocument()
      expect(screen.queryByText(/Sharing is unavailable/i)).not.toBeInTheDocument()
    },
  )

  it('lands directly on the demo form (not the code) when clicking Try another demo call while signed in to the demo', async () => {
    const user = userEvent.setup()
    configureMockSession({
      signedIn: true,
      userId: DEMO_MOCK_USER_ID,
      email: null,
      isDemo: true,
    })
    const snapshot = makeDemoSnapshot('complete', 'call-demo-return')
    seedMockCall(snapshot, DEMO_MOCK_USER_ID, 'mock-browser-session-1')

    renderAt('/calls/call-demo-return')
    await user.click(await screen.findByRole('link', { name: 'Try another demo call' }))

    expect(
      await screen.findByRole('heading', {
        level: 2,
        name: /Choose your number and questions/i,
      }),
    ).toBeInTheDocument()
    expect(screen.queryByLabelText('Demo access code')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Start demo call' })).toBeEnabled()
  })

  it('hides Back to restaurant on an active demo call summary while keeping Go to live call', async () => {
    configureMockSession({
      signedIn: true,
      userId: DEMO_MOCK_USER_ID,
      email: null,
      isDemo: true,
    })
    const snapshot = makeDemoSnapshot('connected', 'call-demo-active-sum')
    seedMockCall(snapshot, DEMO_MOCK_USER_ID, 'mock-browser-session-1')

    renderAt('/calls/call-demo-active-sum')
    expect(await screen.findByRole('link', { name: 'Go to live call' })).toHaveAttribute(
      'href',
      '/calls/call-demo-active-sum/live',
    )
    expect(screen.queryByRole('link', { name: 'Back to restaurant' })).not.toBeInTheDocument()
  })

  it('does not change real calls or test restaurant calls (casa-lima-test)', async () => {
    const testRestaurantCall: CallSnapshot = {
      id: 'call-test-restaurant-1',
      kind: 'real',
      branch: {
        id: 'casa-lima-test',
        name: 'Casa Lima (test)',
        address: 'Rua de São Miguel 18, 1100-544 Lisboa',
        timeZone: 'Europe/Lisbon',
      },
      state: 'complete',
      createdAt: '2026-12-20T12:00:00Z',
      startedAt: '2026-12-20T12:00:05Z',
      endedAt: '2026-12-20T12:01:05Z',
      sharing: { status: 'private' },
      spokenLang: 'pt-PT',
      readingLang: 'en-GB',
      questionIds: ['peanuts'],
      lastSeq: 4,
      revision: 1,
      captions: [],
      findings: [
        {
          id: 'f-test-peanuts',
          questionId: 'peanuts',
          topic: 'peanuts',
          status: 'answered',
          value: 'yes',
          text: 'Kitchen confirmed dishes can be prepared without peanuts.',
          caveats: [],
          source: 'staff',
          observedAt: '2026-12-20T12:01:00Z',
          eligibleForSharing: true,
        },
      ],
      followUps: [],
    }
    seedMockCall(testRestaurantCall)

    renderAt('/calls/call-test-restaurant-1')
    expect(await screen.findByText('Casa Lima (test)')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Review before sharing/i })).toHaveAttribute(
      'href',
      '/calls/call-test-restaurant-1/share',
    )
    expect(screen.getByRole('link', { name: 'Ask again' })).toHaveAttribute(
      'href',
      '/restaurants/casa-lima-test/ask',
    )
    expect(screen.getByRole('link', { name: 'Back to restaurant' })).toHaveAttribute(
      'href',
      '/restaurants/casa-lima-test',
    )
    expect(screen.getByText('Saved privately to your account.')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Try another demo call' })).not.toBeInTheDocument()
  })

  it('removes dead ends across Calls, Saved, Menus, and Restaurant pages for a demo session', async () => {
    configureMockSession({
      signedIn: true,
      userId: DEMO_MOCK_USER_ID,
      email: null,
      isDemo: true,
    })

    // 1. Menus expose Demo link for demo sessions
    const rCalls = renderAt('/calls')
    expect(await screen.findByText('No calls yet')).toBeInTheDocument()
    const primaryNav = screen.getByRole('navigation', { name: 'Primary navigation' })
    expect(within(primaryNav).getByRole('link', { name: 'Demo' })).toHaveAttribute('href', '/demo')
    const mobileNav = screen.getByRole('navigation', { name: 'Bottom navigation' })
    expect(within(mobileNav).getByRole('link', { name: 'Demo' })).toHaveAttribute('href', '/demo')
    // Empty Calls list links to /demo instead of Explore/Call Ahead
    expect(
      within(screen.getByRole('main')).getByRole('link', { name: 'Try a demo call' }),
    ).toHaveAttribute('href', '/demo')
    expect(screen.queryByText(/tap Call Ahead to ask staff/i)).not.toBeInTheDocument()
    rCalls.unmount()

    // 2. Saved screen gives a direct path to /demo when past summaries are empty
    const rSaved = renderAt('/saved')
    expect(await screen.findByRole('heading', { level: 1, name: 'Saved restaurants' })).toBeInTheDocument()
    expect(
      await within(screen.getByRole('main')).findByRole('link', { name: 'Try a demo call' }),
    ).toHaveAttribute('href', '/demo')
    rSaved.unmount()

    // 3. Restaurant page links a demo user straight to /demo instead of the blocked Ask screen
    const rBranch = renderAt('/restaurants/branch-casa-lima')
    expect(await screen.findByText('Casa Lima')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Try a demo call/i })).toHaveAttribute('href', '/demo')
    expect(screen.queryByRole('link', { name: /Call Ahead/i })).not.toBeInTheDocument()
    rBranch.unmount()

    // 4. Sign-in page while signed in as demo links back to /demo
    const rSignIn = renderAt('/sign-in')
    expect(await screen.findByRole('link', { name: 'Open Demo page' })).toHaveAttribute(
      'href',
      '/demo',
    )
    rSignIn.unmount()
  })
})

describe('#B detailsMissing and calling.reason details_unavailable', () => {
  it('shows a calm notice on the restaurant page, omits missing Google parts without false negative claims, and keeps saved findings usable', async () => {
    const user = userEvent.setup()
    let checkCalls = 0
    server.use(
      http.get(`${API_BASE}/restaurants/branch-details-missing`, () =>
        HttpResponse.json(makeDetailsMissingBranch()),
      ),
      http.post(`${API_BASE}/restaurants/branch-details-missing/checks`, () => {
        checkCalls += 1
        return HttpResponse.json({ status: 'checking' }, { status: 202 })
      }),
    )

    renderAt('/restaurants/branch-details-missing')

    expect(
      await screen.findByText(/Some details can't be loaded right now\. What we have saved is below\./i),
    ).toBeInTheDocument()

    // Saved findings, PDF dialog, staff reports, and community corrections stay visible and usable
    expect(screen.getByText('Peanuts are used in the house tart.')).toBeInTheDocument()
    expect(
      screen.getByText('Step-free route from the street to the dining room.'),
    ).toBeInTheDocument()
    expect(screen.getByText('Side door is also level.')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /Read as text/i }))
    expect(screen.getByRole('dialog', { name: 'Text from the PDF' })).toBeInTheDocument()
    await user.keyboard('{Escape}')

    // Must NEVER claim no website, no phone number, or no Google listing
    expect(screen.queryByText(/No website listed/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/does not have a website/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/No wheelchair access details are listed on Google/i)).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { level: 2, name: 'Google listing' })).not.toBeInTheDocument()
    expect(screen.queryByText('Address')).not.toBeInTheDocument()
    expect(screen.queryByText('Official website')).not.toBeInTheDocument()
    expect(checkCalls).toBe(0)
  })

  it('never says No website listed even when detailsMissing is true and website.status is no_website', async () => {
    server.use(
      http.get(`${API_BASE}/restaurants/branch-details-missing`, () =>
        HttpResponse.json(
          makeDetailsMissingBranch({
            website: {
              status: 'no_website',
              checkedAt: null,
              claims: [],
              pdfTexts: [],
            },
          }),
        ),
      ),
    )

    renderAt('/restaurants/branch-details-missing')
    expect(
      await screen.findByText(/Some details can't be loaded right now/i),
    ).toBeInTheDocument()
    expect(screen.queryByText(/No website listed/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/does not have a website/i)).not.toBeInTheDocument()
    expect(
      screen.getByText('Step-free route from the street to the dining room.'),
    ).toBeInTheDocument()
  })

  it('explains details_unavailable plainly on Ask without claiming calls are disabled or no phone number, while keeping recent reports visible', async () => {
    server.use(
      http.get(`${API_BASE}/restaurants/branch-details-missing`, () =>
        HttpResponse.json(makeDetailsMissingBranch()),
      ),
    )

    renderAt('/restaurants/branch-details-missing/ask')
    expect(
      await screen.findByText(/We can't call this restaurant right now\. Try again later\./i),
    ).toBeInTheDocument()
    expect(screen.queryByText(/Calls to real restaurants are switched off for now/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/does not have a phone number/i)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Review and call' })).toBeDisabled()
    // Saved recent report stays visible
    expect(
      screen.getByText('Step-free route from the street to the dining room.'),
    ).toBeInTheDocument()
  })

  it('handles detailsMissing cleanly on Saved without showing No website listed or empty address', async () => {
    window.localStorage.setItem(
      'callahead.savedBranches.v1',
      JSON.stringify([DETAILS_MISSING_BRANCH_ID]),
    )
    server.use(
      http.get(`${API_BASE}/restaurants/${DETAILS_MISSING_BRANCH_ID}`, () =>
        HttpResponse.json(
          makeDetailsMissingBranch({
            website: {
              status: 'no_website',
              checkedAt: null,
              claims: [],
              pdfTexts: [],
            },
          }),
        ),
      ),
    )

    renderAt('/saved')
    const cardLink = await screen.findByRole('link', { name: 'Restaurant (name not available)' })
    expect(cardLink).toHaveAttribute('href', `/restaurants/${DETAILS_MISSING_BRANCH_ID}`)
    expect(screen.getByText(/Some details can't be loaded right now\./i)).toBeInTheDocument()
    expect(screen.queryByText(/No website listed/i)).not.toBeInTheDocument()
  })

  it('keeps Share report fully usable when the branch has missing details / empty address', async () => {
    const user = userEvent.setup()
    const snapshot: CallSnapshot = {
      id: 'call-missing-details-share',
      kind: 'real',
      branch: {
        id: DETAILS_MISSING_BRANCH_ID,
        name: 'Restaurant (name not available)',
        address: '',
        timeZone: 'Europe/Lisbon',
      },
      state: 'complete',
      createdAt: '2026-12-20T12:00:00Z',
      startedAt: '2026-12-20T12:00:05Z',
      endedAt: '2026-12-20T12:01:05Z',
      sharing: { status: 'private' },
      spokenLang: 'pt-PT',
      readingLang: 'en-GB',
      questionIds: ['step_free_route'],
      lastSeq: 4,
      revision: 1,
      captions: [],
      findings: [
        {
          id: 'f-missing-route',
          questionId: 'step_free_route',
          topic: 'step_free_route',
          status: 'answered',
          value: 'yes',
          text: 'Step-free route from the street to the dining room.',
          caveats: [],
          source: 'staff',
          observedAt: '2026-12-20T12:01:00Z',
          eligibleForSharing: true,
        },
      ],
      followUps: [],
    }
    seedMockCall(snapshot)

    renderAt('/calls/call-missing-details-share/share')
    expect(await screen.findByRole('button', { name: 'Preview report' })).toBeInTheDocument()
    await user.click(screen.getByLabelText(/Step-free route to a table/i))
    await user.click(screen.getByRole('button', { name: 'Preview report' }))
    const preview = await screen.findByTestId('public-report-preview')
    expect(within(preview).getByText('Restaurant (name not available)')).toBeInTheDocument()
    expect(
      within(preview).getByText('Step-free route from the street to the dining room.'),
    ).toBeInTheDocument()
  })
})

describe('#A do_not_call (403) on Demo and Ask', () => {
  it('shows the do_not_call message at the phone number field with focus on Demo using the built-in mock number without treating it as a session expiry', async () => {
    const user = userEvent.setup()
    configureMockSession({ signedIn: false })

    renderAt('/demo')
    await user.type(await screen.findByLabelText('Demo access code'), MOCK_DEMO_ACCESS_CODE)
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    const phoneInput = await screen.findByLabelText('Phone number')
    await user.selectOptions(screen.getByLabelText('Country'), '+44')
    await user.type(phoneInput, '07700 900999')
    await user.click(screen.getByLabelText('I agree to receive one automated call to this number'))
    await user.click(screen.getByRole('button', { name: 'Start demo call' }))

    const expectedMessage =
      "This number asked us never to ring it again, so we can't call it. Use another number."
    expect(await screen.findByText(expectedMessage)).toBeInTheDocument()
    expect(phoneInput).toHaveAttribute('aria-invalid', 'true')
    expect(phoneInput).toHaveAccessibleDescription(expectedMessage)
    await waitFor(() => expect(phoneInput).toHaveFocus())
    expect(screen.queryByText(/session expired/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/Demo calls are not allowed/i)).not.toBeInTheDocument()

    // Changing the number clears the error and allows calling another number
    await user.clear(phoneInput)
    await user.type(phoneInput, '07700 900123')
    expect(screen.queryByText(expectedMessage)).not.toBeInTheDocument()
    expect(phoneInput).not.toHaveAttribute('aria-invalid', 'true')

    // Client-side invalid number error also shows at the phone field with focus
    await user.clear(phoneInput)
    await user.type(phoneInput, '123')
    await user.click(screen.getByLabelText('I agree to receive one automated call to this number'))
    await user.click(screen.getByRole('button', { name: 'Start demo call' }))
    expect(
      await screen.findByText('Enter a valid phone number with its country code.'),
    ).toBeInTheDocument()
    expect(phoneInput).toHaveAttribute('aria-invalid', 'true')
    await waitFor(() => expect(phoneInput).toHaveFocus())
  })

  it('shows the do_not_call message on Ask when starting a real call returns 403 do_not_call', async () => {
    const user = userEvent.setup()

    server.use(
      http.post(`${API_BASE}/calls`, () =>
        HttpResponse.json(
          {
            error: {
              code: 'do_not_call',
              message: 'Restaurant is on do-not-call list.',
            },
          },
          { status: 403 },
        ),
      ),
    )

    renderAt('/restaurants/branch-casa-lima/ask')
    await screen.findByRole('button', { name: 'Review and call' })
    await user.click(screen.getByLabelText(/^Step-free route to a table/i))
    await user.click(screen.getByRole('button', { name: 'Review and call' }))
    await user.click(screen.getByRole('button', { name: 'Start call' }))

    expect(
      await screen.findByText('This restaurant asked us never to ring again.'),
    ).toBeInTheDocument()
    expect(screen.queryByText(/This action is not allowed right now/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/session expired/i)).not.toBeInTheDocument()
  })
})

function makeSession(overrides: Partial<SessionResponse> = {}): SessionResponse {
  return {
    user: null,
    csrfToken: 'csrf-guest-1',
    activeCallId: null,
    languages: {
      spoken: ['pt-PT', 'es-ES', 'fr-FR', 'en-GB'],
      reading: ['en-GB', 'pt-PT', 'es-ES', 'fr-FR'],
    },
    calling: {
      allowed: false,
      reason: 'sign_in_required',
      quota: null,
      bookings: true,
    },
    ...overrides,
  }
}

describe('Review fixes (items 1-7)', () => {
  it('item 1a: detailsMissing + no_website + empty claims still shows saved PDF link and Read as text with real allergen words, never No website listed', async () => {
    const user = userEvent.setup()
    const base = makeDetailsMissingBranch()
    server.use(
      http.get(`${API_BASE}/restaurants/branch-details-missing`, () =>
        HttpResponse.json({
          ...base,
          website: {
            ...base.website,
            status: 'no_website',
            claims: [],
          },
        }),
      ),
    )

    renderAt('/restaurants/branch-details-missing')
    expect(
      await screen.findByText(/Some details can't be loaded right now/i),
    ).toBeInTheDocument()
    expect(screen.queryByText(/No website listed/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/does not have a website/i)).not.toBeInTheDocument()

    const pdfLink = screen.getByRole('link', { name: /View PDF/i })
    expect(pdfLink).toHaveAttribute('href', 'https://saved-venue.example.com/allergens.pdf')
    await user.click(screen.getByRole('button', { name: /Read as text/i }))
    const dialog = screen.getByRole('dialog', { name: 'Text from the PDF' })
    expect(within(dialog).getByText('Tarte contém amendoim.')).toBeInTheDocument()
  })

  it('item 1b: detailsMissing + no_website + saved claims & PDF shows claims and PDF text without saying No website listed', async () => {
    const user = userEvent.setup()
    const base = makeDetailsMissingBranch()
    server.use(
      http.get(`${API_BASE}/restaurants/branch-details-missing`, () =>
        HttpResponse.json({
          ...base,
          website: {
            ...base.website,
            status: 'no_website',
          },
        }),
      ),
    )

    renderAt('/restaurants/branch-details-missing')
    expect(await screen.findByText('Peanuts are used in the house tart.')).toBeInTheDocument()
    expect(screen.queryByText(/No website listed/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/does not have a website/i)).not.toBeInTheDocument()

    expect(screen.getByRole('link', { name: /View PDF/i })).toHaveAttribute(
      'href',
      'https://saved-venue.example.com/allergens.pdf',
    )
    await user.click(screen.getByRole('button', { name: /Read as text/i }))
    const dialog = screen.getByRole('dialog', { name: 'Text from the PDF' })
    expect(within(dialog).getByText('Tarte contém amendoim.')).toBeInTheDocument()
  })

  it('item 1c: detailsMissing + no_website keeps background refresh failure warning and retry visible', async () => {
    const user = userEvent.setup()
    const client = createAppQueryClient()
    const cachedBranch = makeDetailsMissingBranch({
      website: {
        status: 'no_website',
        checkedAt: null,
        claims: [],
        pdfTexts: [],
      },
    })
    client.setQueryData(queryKeys.restaurantDetail('en-GB', 'branch-details-missing'), cachedBranch)

    let attempts = 0
    server.use(
      http.get(`${API_BASE}/restaurants/branch-details-missing`, () => {
        attempts += 1
        if (attempts === 1) {
          return HttpResponse.json(
            { error: { code: 'internal', message: 'Temporary failure' } },
            { status: 500 },
          )
        }
        return HttpResponse.json(cachedBranch)
      }),
    )

    renderAt('/restaurants/branch-details-missing', client)
    expect(await screen.findByText('Could not refresh the latest check')).toBeInTheDocument()
    expect(screen.getByText('Previously retrieved')).toBeInTheDocument()
    expect(screen.queryByText(/No website listed/i)).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => {
      expect(screen.queryByText('Could not refresh the latest check')).not.toBeInTheDocument()
    })
  })

  it('item 2a: delayed guest GET /session resolving AFTER demo code exchange does not undo Step 2, wipe input, or move focus', async () => {
    const user = userEvent.setup()
    const client = createAppQueryClient()
    const guestSession = makeSession({ csrfToken: 'csrf-guest-initial' })
    const demoSession = makeSession({
      user: { id: DEMO_MOCK_USER_ID, email: null, isDemo: true },
      csrfToken: 'csrf-demo-judge-1',
      calling: {
        allowed: true,
        bookings: true,
        quota: { usedToday: 0, dailyLimit: 3, usedThisMonth: 0, monthlyLimit: 10 },
      },
    })
    client.setQueryData(queryKeys.session(), guestSession)
    setCsrfToken(guestSession.csrfToken)

    let sessionGetCount = 0
    let releaseGuestGet!: () => void
    const guestGetGate = new Promise<void>((resolve) => {
      releaseGuestGet = resolve
    })
    let guestGetStarted = false

    server.use(
      http.get(`${API_BASE}/session`, async () => {
        sessionGetCount += 1
        if (sessionGetCount === 1) {
          guestGetStarted = true
          await guestGetGate
          return HttpResponse.json(guestSession)
        }
        return HttpResponse.json(demoSession)
      }),
      http.post(`${API_BASE}/auth/demo-code`, () => new HttpResponse(null, { status: 204 })),
    )

    renderAt('/demo', client)
    const codeInput = await screen.findByLabelText('Demo access code')
    // Opening /demo with a cached guest (no active call) must not fire an extra GET /session.
    expect(sessionGetCount).toBe(0)

    // Simulate a background session revalidation (e.g. tab focus) that returns a delayed guest response.
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    await waitFor(() => expect(guestGetStarted).toBe(true))

    await user.type(codeInput, MOCK_DEMO_ACCESS_CODE)
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    const phoneInput = await screen.findByLabelText('Phone number')
    await user.click(phoneInput)
    await user.type(phoneInput, '07700 900123')
    expect(phoneInput).toHaveFocus()
    expect(phoneInput).toHaveValue('07700 900123')

    // Release the delayed guest GET /session after the judge is already typing on Step 2.
    releaseGuestGet()
    await new Promise((r) => setTimeout(r, 40))

    expect(screen.queryByLabelText('Demo access code')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Phone number')).toHaveValue('07700 900123')
    expect(screen.getByLabelText('Phone number')).toHaveFocus()
  })

  it('item 2b: delayed guest GET /session resolving AFTER code exchange succeeds and BEFORE demo GET /session resolves does not overwrite demo sign-in', async () => {
    const user = userEvent.setup()
    const client = createAppQueryClient()
    const guestSession = makeSession({ csrfToken: 'csrf-guest-order2' })
    const demoSession = makeSession({
      user: { id: DEMO_MOCK_USER_ID, email: null, isDemo: true },
      csrfToken: 'csrf-demo-order2',
      calling: {
        allowed: true,
        bookings: true,
        quota: { usedToday: 0, dailyLimit: 3, usedThisMonth: 0, monthlyLimit: 10 },
      },
    })
    client.setQueryData(queryKeys.session(), guestSession)
    setCsrfToken(guestSession.csrfToken)

    let releaseGuestGet!: () => void
    const guestGetGate = new Promise<void>((resolve) => {
      releaseGuestGet = resolve
    })
    let releaseDemoGet!: () => void
    const demoGetGate = new Promise<void>((resolve) => {
      releaseDemoGet = resolve
    })

    let sessionGetCount = 0
    let demoGetStarted = false
    let guestGetStarted = false

    server.use(
      http.get(`${API_BASE}/session`, async () => {
        sessionGetCount += 1
        if (sessionGetCount === 1) {
          guestGetStarted = true
          await guestGetGate
          return HttpResponse.json(guestSession)
        }
        demoGetStarted = true
        await demoGetGate
        return HttpResponse.json(demoSession)
      }),
      http.post(`${API_BASE}/auth/demo-code`, () => new HttpResponse(null, { status: 204 })),
    )

    renderAt('/demo', client)
    const codeInput = await screen.findByLabelText('Demo access code')

    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    await waitFor(() => expect(guestGetStarted).toBe(true))

    await user.type(codeInput, MOCK_DEMO_ACCESS_CODE)
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    await waitFor(() => expect(demoGetStarted).toBe(true))

    // Release guest FIRST, while demo GET is still in flight; then release demo.
    releaseGuestGet()
    await new Promise((r) => setTimeout(r, 20))
    releaseDemoGet()

    const step2Heading = await screen.findByRole('heading', {
      level: 2,
      name: /Choose your number and questions/i,
    })
    expect(step2Heading).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Start demo call' })).toBeEnabled()
  })

  it('item 2d: an old refresh that is still waiting cannot block a newer one', async () => {
    const { fetchSession, refreshSession, bumpAuthEpoch } = await import('../src/api/client')
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let reads = 0
    server.use(
      http.get(`${API_BASE}/session`, async () => {
        reads += 1
        if (reads === 1) await gate
        return undefined
      }),
    )
    const old = refreshSession()
    await fetchSession()
    release()
    const done = await Promise.race([
      old.then(() => 'done'),
      new Promise((resolve) => setTimeout(() => resolve('stuck'), 1500)),
    ])
    expect(done).toBe('done')
    bumpAuthEpoch()
    await expect(refreshSession()).resolves.toHaveProperty('csrfToken')
  })

  it('item 2c: keeps one judge isolated from another judge when the demo session token changes', async () => {
    const user = userEvent.setup()
    const client = createAppQueryClient()
    const judgeASession = makeSession({
      user: { id: DEMO_MOCK_USER_ID, email: null, isDemo: true },
      csrfToken: 'csrf-judge-a',
      calling: {
        allowed: true,
        bookings: true,
        quota: { usedToday: 0, dailyLimit: 3, usedThisMonth: 0, monthlyLimit: 10 },
      },
    })
    const judgeBSession = makeSession({
      user: { id: DEMO_MOCK_USER_ID, email: null, isDemo: true },
      csrfToken: 'csrf-judge-b',
      calling: {
        allowed: true,
        bookings: true,
        quota: { usedToday: 0, dailyLimit: 3, usedThisMonth: 0, monthlyLimit: 10 },
      },
    })
    client.setQueryData(queryKeys.session(), judgeASession)
    setCsrfToken(judgeASession.csrfToken)

    server.use(http.get(`${API_BASE}/session`, () => HttpResponse.json(judgeBSession)))

    renderAt('/demo', client)
    const phoneInput = await screen.findByLabelText('Phone number')
    await user.type(phoneInput, '07700 900111')
    expect(phoneInput).toHaveValue('07700 900111')

    // Session switches to Judge B (e.g. tab focus refresh sees Judge B's cookie/CSRF token).
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })

    await waitFor(() => {
      expect(screen.getByLabelText('Phone number')).toHaveValue('')
    })
  })

  it('item 3a: finished demo summary clears the matching activeCallId immediately even when GET /session is slow', async () => {
    const user = userEvent.setup()
    const client = createAppQueryClient()
    const snapshot = makeDemoSnapshot('complete', 'call-demo-done-fast')
    seedMockCall(snapshot, DEMO_MOCK_USER_ID, 'mock-browser-session-1')
    configureMockSession({
      signedIn: true,
      userId: DEMO_MOCK_USER_ID,
      email: null,
      isDemo: true,
    })

    const cachedDemo = makeSession({
      user: { id: DEMO_MOCK_USER_ID, email: null, isDemo: true },
      csrfToken: 'csrf-demo-done-fast',
      activeCallId: 'call-demo-done-fast',
      calling: {
        allowed: true,
        bookings: true,
        quota: { usedToday: 0, dailyLimit: 3, usedThisMonth: 0, monthlyLimit: 10 },
      },
    })
    client.setQueryData(queryKeys.session(), cachedDemo)
    setCsrfToken(cachedDemo.csrfToken)

    // Hold GET /session so the summary must clear the matching activeCallId synchronously from cache.
    server.use(http.get(`${API_BASE}/session`, () => new Promise(() => {})))

    renderAt('/calls/call-demo-done-fast', client)
    await user.click(await screen.findByRole('link', { name: 'Try another demo call' }))

    expect(
      await screen.findByRole('heading', { level: 2, name: /Choose your number and questions/i }),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Start demo call' })).toBeEnabled()
    expect(screen.queryByText(/A call is already in progress/i)).not.toBeInTheDocument()
  })

  it('item 3b: finished real call summary clears the matching activeCallId immediately even when GET /session is slow', async () => {
    const client = createAppQueryClient()
    const realSnapshot: CallSnapshot = {
      id: 'call-real-done-fast',
      kind: 'real',
      branch: {
        id: 'branch-casa-lima',
        name: 'Casa Lima',
        address: 'Rua de São Miguel 18, 1100-544 Lisboa',
        timeZone: 'Europe/Lisbon',
      },
      state: 'complete',
      createdAt: '2026-12-20T12:00:00Z',
      startedAt: '2026-12-20T12:00:05Z',
      endedAt: '2026-12-20T12:01:05Z',
      sharing: { status: 'private' },
      spokenLang: 'pt-PT',
      readingLang: 'en-GB',
      questionIds: ['peanuts'],
      lastSeq: 4,
      revision: 1,
      captions: [],
      findings: [],
      followUps: [],
    }
    seedMockCall(realSnapshot)

    const cachedReal = makeSession({
      user: { id: 'user-mock-lisbon', email: 'diner@example.com', isDemo: false },
      csrfToken: 'csrf-real-done-fast',
      activeCallId: 'call-real-done-fast',
      calling: {
        allowed: true,
        bookings: true,
        quota: { usedToday: 1, dailyLimit: 3, usedThisMonth: 1, monthlyLimit: 10 },
      },
    })
    client.setQueryData(queryKeys.session(), cachedReal)
    setCsrfToken(cachedReal.csrfToken)

    server.use(http.get(`${API_BASE}/session`, () => new Promise(() => {})))

    renderAt('/calls/call-real-done-fast', client)
    expect(await screen.findByText('Casa Lima')).toBeInTheDocument()
    await waitFor(() => {
      const updated = client.getQueryData<SessionResponse>(queryKeys.session())
      expect(updated?.activeCallId).toBeNull()
    })
  })

  it('item 3c: finished summary keeps a DIFFERENT active call protected', async () => {
    const user = userEvent.setup()
    const client = createAppQueryClient()
    const finishedSnapshot = makeDemoSnapshot('complete', 'call-demo-old')
    seedMockCall(finishedSnapshot, DEMO_MOCK_USER_ID, 'mock-browser-session-1')
    configureMockSession({
      signedIn: true,
      userId: DEMO_MOCK_USER_ID,
      email: null,
      isDemo: true,
    })

    const cachedDemo = makeSession({
      user: { id: DEMO_MOCK_USER_ID, email: null, isDemo: true },
      csrfToken: 'csrf-demo-other-live',
      activeCallId: 'call-demo-still-live',
      calling: {
        allowed: true,
        bookings: true,
        quota: { usedToday: 0, dailyLimit: 3, usedThisMonth: 0, monthlyLimit: 10 },
      },
    })
    client.setQueryData(queryKeys.session(), cachedDemo)
    setCsrfToken(cachedDemo.csrfToken)

    server.use(http.get(`${API_BASE}/session`, () => new Promise(() => {})))

    renderAt('/calls/call-demo-old', client)
    await user.click(await screen.findByRole('link', { name: 'Try another demo call' }))

    expect(await screen.findByText(/A call is already in progress/i)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Open live call' })).toHaveAttribute(
      'href',
      '/calls/call-demo-still-live/live',
    )
    expect(screen.getByRole('button', { name: 'Start demo call' })).toBeDisabled()
  })

  it('item 3d: failed session refresh on /demo with a stale activeCallId exposes Try again on the form and unlocks Start when retry succeeds', async () => {
    const user = userEvent.setup()
    const client = createAppQueryClient()
    const staleDemo = makeSession({
      user: { id: DEMO_MOCK_USER_ID, email: null, isDemo: true },
      csrfToken: 'csrf-demo-stale',
      activeCallId: 'call-demo-stale',
      calling: {
        allowed: true,
        bookings: true,
        quota: { usedToday: 0, dailyLimit: 3, usedThisMonth: 0, monthlyLimit: 10 },
      },
    })
    const clearDemo: SessionResponse = { ...staleDemo, activeCallId: null }
    client.setQueryData(queryKeys.session(), staleDemo)
    setCsrfToken(staleDemo.csrfToken)

    let attempts = 0
    server.use(
      http.get(`${API_BASE}/session`, () => {
        attempts += 1
        if (attempts === 1) {
          return HttpResponse.json(
            { error: { code: 'internal', message: 'Session unavailable' } },
            { status: 500 },
          )
        }
        return HttpResponse.json(clearDemo)
      }),
    )

    renderAt('/demo', client)
    expect(await screen.findByText(/A call is already in progress/i)).toBeInTheDocument()
    const retryBtn = await screen.findByRole('button', { name: 'Try again' })
    expect(screen.getByRole('button', { name: 'Start demo call' })).toBeDisabled()

    await user.click(retryBtn)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start demo call' })).toBeEnabled()
    })
    expect(screen.queryByText(/A call is already in progress/i)).not.toBeInTheDocument()
  })

  it('item 4: restaurant page for demo visitors shows plain-text unanswered topics with a short Casa Lima demo note, and demo copy does not unconditionally promise the phone will ring', async () => {
    configureMockSession({
      signedIn: true,
      userId: DEMO_MOCK_USER_ID,
      email: null,
      isDemo: true,
    })

    const rBranch = renderAt('/restaurants/branch-casa-lima')
    expect(await screen.findByText('Casa Lima')).toBeInTheDocument()

    const unansweredSection = screen
      .getByRole('heading', { level: 2, name: 'Still to check' })
      .closest('section')
    expect(unansweredSection).not.toBeNull()
    if (!unansweredSection) throw new Error('Expected Still to check section')
    // Unanswered topics must be plain text (no checkboxes) for demo visitors.
    expect(within(unansweredSection).queryAllByRole('checkbox')).toHaveLength(0)
    expect(within(unansweredSection).getByText('Peanuts')).toBeInTheDocument()
    expect(within(unansweredSection).getByText(/Casa Lima/i)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Try a demo call/i })).toHaveAttribute('href', '/demo')
    rBranch.unmount()

    // Also verify /demo copy qualifies "Your phone will ring in a few seconds"
    const rDemo = renderAt('/demo')
    expect(
      await screen.findByText(/When a demo call starts, your phone will ring in a few seconds\./i),
    ).toBeInTheDocument()
    expect(screen.queryByText(/^Your phone will ring in a few seconds\./i)).not.toBeInTheDocument()
    rDemo.unmount()
  })

  it('item 4b: website check timeout on a restaurant page for demo visitors does not mention Call Ahead', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      configureMockSession({
        signedIn: true,
        userId: DEMO_MOCK_USER_ID,
        email: null,
        isDemo: true,
      })
      server.use(
        http.get(`${API_BASE}/restaurants/branch-casa-lima`, () =>
          HttpResponse.json({
            id: 'branch-casa-lima',
            name: 'Casa Lima',
            address: 'Rua de São Miguel 18, 1100-544 Lisboa',
            neighbourhood: 'Alfama',
            cuisine: 'Portuguese',
            photo: null,
            websiteUrl: 'https://casalima.example.com',
            timeZone: 'Europe/Lisbon',
            defaultSpokenLang: 'pt-PT',
            isDemo: false,
            calling: { available: true, lastPhoneCheckAt: null },
            website: { status: 'checking', checkedAt: null, claims: [], pdfTexts: [] },
            googleListing: null,
            reports: [],
            corrections: [],
          }),
        ),
      )

      renderAt('/restaurants/branch-casa-lima')
      expect(await screen.findByText('Casa Lima')).toBeInTheDocument()

      await act(async () => {
        await vi.advanceTimersByTimeAsync(46_000)
      })

      expect(
        screen.getAllByText(
          'The website check is taking longer than expected. You can check again now.',
        ).length,
      ).toBeGreaterThan(0)
      expect(screen.queryByText(/tap Call Ahead/i)).not.toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('item 5: medication reminder on the restaurant page stays visible when a saved severe allergy is already answered by staff', async () => {
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000)
      .toISOString()
      .replace(/\.\d{3}Z$/, 'Z')

    server.use(
      http.get(`${API_BASE}/preferences`, () =>
        HttpResponse.json({
          needs: ['peanuts'],
          spokenLang: null,
          readingLang: 'en-GB',
          textSize: 'standard',
          contrast: 'standard',
        }),
      ),
      http.get(`${API_BASE}/restaurants/branch-details-missing`, () =>
        HttpResponse.json(
          makeDetailsMissingBranch({
            reports: [
              {
                id: 'rep-peanuts-answered',
                branchId: 'branch-details-missing',
                source: 'staff',
                observedAt: twoDaysAgo,
                publishedAt: twoDaysAgo,
                findings: [
                  {
                    topic: 'peanuts',
                    status: 'answered',
                    value: 'no',
                    text: 'Peanuts are used across the menu.',
                    caveats: [],
                  },
                ],
              },
            ],
          }),
        ),
      ),
    )

    renderAt('/restaurants/branch-details-missing')
    expect(await screen.findByText('Peanuts are used across the menu.')).toBeInTheDocument()
    // Peanuts is answered so it is no longer an unanswered checkbox, yet the medication reminder MUST stay!
    expect(
      await screen.findByText(/If you carry emergency medication, keep it with you\./i),
    ).toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: /Peanuts/i })).not.toBeInTheDocument()
  })

  it('item 6: Ask with detailsMissing uses the shorter line, does not promise an absent report, and links to the restaurant page', async () => {
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000)
      .toISOString()
      .replace(/\.\d{3}Z$/, 'Z')

    // Case A: only saved website evidence, no recent phone check, no reports
    server.use(
      http.get(`${API_BASE}/restaurants/branch-details-missing`, () =>
        HttpResponse.json(
          makeDetailsMissingBranch({
            calling: {
              available: false,
              reason: 'details_unavailable',
              lastPhoneCheckAt: null,
            },
            reports: [],
          }),
        ),
      ),
    )

    const rNoReports = renderAt('/restaurants/branch-details-missing/ask')
    expect(
      await screen.findByText("Some details can't be loaded right now."),
    ).toBeInTheDocument()
    expect(screen.queryByText(/What we have saved is below/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/Review the existing report below/i)).not.toBeInTheDocument()
    const savedLink = screen.getByRole('link', {
      name: /See saved details on the restaurant page/i,
    })
    expect(savedLink).toHaveAttribute('href', '/restaurants/branch-details-missing')
    rNoReports.unmount()

    // Case B: recent phone check timestamp set, but reports array is empty
    server.use(
      http.get(`${API_BASE}/restaurants/branch-details-missing`, () =>
        HttpResponse.json(
          makeDetailsMissingBranch({
            calling: {
              available: false,
              reason: 'details_unavailable',
              lastPhoneCheckAt: twoDaysAgo,
            },
            reports: [],
          }),
        ),
      ),
    )

    renderAt('/restaurants/branch-details-missing/ask')
    expect(
      await screen.findByText("Some details can't be loaded right now."),
    ).toBeInTheDocument()
    expect(screen.queryByText(/Review the existing report below/i)).not.toBeInTheDocument()
  })

  it('item 7a: phone errors announce via one path and focus moves once without reverting to a previously corrected booking field', async () => {
    const user = userEvent.setup()
    configureMockSession({
      signedIn: true,
      userId: DEMO_MOCK_USER_ID,
      email: null,
      isDemo: true,
      bookings: true,
    })

    renderAt('/demo')
    const phoneInput = await screen.findByLabelText('Phone number')
    await user.selectOptions(screen.getByLabelText('Country'), '+44')
    await user.type(phoneInput, '07700 900999')

    // Enable booking and trigger a booking validation error first (past date).
    await user.click(screen.getByLabelText(/Book a table if this goes well/i))
    const dateInput = screen.getByLabelText('Date')
    await user.clear(dateInput)
    await user.type(dateInput, '2020-01-01')
    await user.click(screen.getByLabelText('I agree to receive one automated call to this number'))
    await user.click(screen.getByRole('button', { name: 'Start demo call' }))
    await waitFor(() => expect(dateInput).toHaveFocus())

    // Correct the booking date to a valid future date, then submit the blocked (do_not_call) number.
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
    await user.clear(dateInput)
    await user.type(dateInput, tomorrow)
    const phoneFocusSpy = vi.spyOn(phoneInput, 'focus')
    await user.click(screen.getByRole('button', { name: 'Start demo call' }))

    const dncMessage =
      "This number asked us never to ring it again, so we can't call it. Use another number."
    const errorEl = await screen.findByText(dncMessage)
    // Focus moved to phone input ONCE (not stolen back by booking effect) and error is NOT a duplicate role="alert".
    await waitFor(() => expect(phoneInput).toHaveFocus())
    expect(errorEl).not.toHaveAttribute('role', 'alert')
    expect(phoneInput).toHaveAccessibleDescription(dncMessage)
    expect(phoneFocusSpy).toHaveBeenCalledTimes(1)
    expect(dateInput).not.toHaveFocus()

    // When focus is ALREADY in the phone input and user presses Enter with an invalid number,
    // use the single role="alert" path since focus does not move.
    await user.clear(phoneInput)
    await user.type(phoneInput, '123')
    expect(phoneInput).toHaveFocus()
    await user.keyboard('{Enter}')
    const invalidEl = await screen.findByText('Enter a valid phone number with its country code.')
    expect(invalidEl).toHaveAttribute('role', 'alert')
    expect(phoneInput).toHaveFocus()

    // The same mistake again is a new message, so a screen reader says it again.
    await user.keyboard('{Enter}')
    const again = await screen.findByText('Enter a valid phone number with its country code.')
    expect(again).toHaveAttribute('role', 'alert')
    expect(again).not.toBe(invalidEl)
  })

  it('item 7b: locks country and phone number while the demo call is starting', async () => {
    const user = userEvent.setup()
    configureMockSession({
      signedIn: true,
      userId: DEMO_MOCK_USER_ID,
      email: null,
      isDemo: true,
    })

    let releaseStart!: () => void
    const startGate = new Promise<void>((resolve) => {
      releaseStart = resolve
    })
    server.use(
      http.post(`${API_BASE}/demo/calls`, async () => {
        await startGate
        return HttpResponse.json(
          { error: { code: 'do_not_call', message: 'Number is on do-not-call list.' } },
          { status: 403 },
        )
      }),
    )

    renderAt('/demo')
    const countrySelect = await screen.findByLabelText('Country')
    const phoneInput = screen.getByLabelText('Phone number')
    await user.selectOptions(countrySelect, '+44')
    await user.type(phoneInput, '07700 900999')
    await user.click(screen.getByLabelText('I agree to receive one automated call to this number'))
    await user.click(screen.getByRole('button', { name: 'Start demo call' }))

    await waitFor(() => {
      expect(countrySelect).toBeDisabled()
      expect(phoneInput).toBeDisabled()
    })

    releaseStart()
    expect(
      await screen.findByText(
        "This number asked us never to ring it again, so we can't call it. Use another number.",
      ),
    ).toBeInTheDocument()
    expect(countrySelect).toBeEnabled()
    expect(phoneInput).toBeEnabled()
    await waitFor(() => expect(phoneInput).toHaveFocus())
  })

  it('item 7c: a server invalid_request error about the phone number never lands at the custom question', async () => {
    const user = userEvent.setup()
    configureMockSession({
      signedIn: true,
      userId: DEMO_MOCK_USER_ID,
      email: null,
      isDemo: true,
    })

    server.use(
      http.post(`${API_BASE}/demo/calls`, () =>
        HttpResponse.json(
          {
            error: {
              code: 'invalid_request',
              message: 'Unsupported phone number for this country.',
            },
          },
          { status: 400 },
        ),
      ),
    )

    renderAt('/demo')
    const phoneInput = await screen.findByLabelText('Phone number')
    await user.selectOptions(screen.getByLabelText('Country'), '+44')
    await user.type(phoneInput, '07700 900123')
    const customInput = screen.getByLabelText(/Add a short question in your own words/i)
    await user.type(customInput, 'Are the chips cooked in a separate fryer?')
    await user.click(screen.getByLabelText('I agree to receive one automated call to this number'))
    await user.click(screen.getByRole('button', { name: 'Start demo call' }))

    expect(
      await screen.findByText('Enter a valid phone number with its country code.'),
    ).toBeInTheDocument()
    expect(phoneInput).toHaveAttribute('aria-invalid', 'true')
    await waitFor(() => expect(phoneInput).toHaveFocus())
    expect(customInput).not.toHaveAttribute('aria-invalid', 'true')
    expect(screen.queryByText('Unsupported phone number for this country.')).not.toBeInTheDocument()
  })
})
