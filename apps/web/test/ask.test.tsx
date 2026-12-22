import { API_BASE, IDEMPOTENCY_HEADER } from '@callahead/contract'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import { App, createAppQueryClient } from '../src/app/App'
import {
  configureMockBranchCalling,
  configureMockSession,
} from '../src/mocks/handlers'
import { server } from '../src/mocks/server'

function renderAt(path: string) {
  return render(<App queryClient={createAppQueryClient()} initialEntries={[path]} />)
}

describe('Ask the restaurant screen (/restaurants/:id/ask)', () => {
  it(
    'starts with Explore topics, suggests unanswered topics, separates peanuts/tree nuts, and shows required review details',
    async () => {
    const user = userEvent.setup()
    renderAt('/')
    await screen.findByRole('link', { name: /Casa Lima/i }, { timeout: 5000 })

    // Choose Peanuts on Explore
    await user.click(screen.getByRole('button', { name: 'Topics' }))
    const dialog = screen.getByRole('dialog', { name: 'Choose topics of interest' })
    await user.click(within(dialog).getByLabelText('Peanuts'))
    await user.click(within(dialog).getByRole('button', { name: 'Apply' }))

    // Navigate to Casa Lima -> Ask the restaurant
    await user.click(await screen.findByRole('link', { name: /Casa Lima/i }))
    await user.click(await screen.findByRole('link', { name: /Call Ahead/ }))

    expect(
      await screen.findByRole('button', { name: 'Review and call' }),
    ).toBeInTheDocument()

    // Peanuts is preselected from Explore; Tree nuts (any) and Almond stay separate and unchecked
    expect(screen.getByLabelText(/^Peanuts/i)).toBeChecked()
    expect(screen.getByLabelText(/^Tree nuts \(any\)/i)).not.toBeChecked()
    expect(screen.getByLabelText(/^Almond/i)).not.toBeChecked()

    // Severe allergy warning is visible
    expect(
      screen.getByText('If you carry emergency medication, keep it with you.'),
    ).toBeInTheDocument()

    // Languages default to branch spoken (pt-PT) and UI reading (en-GB), separate selectors
    await user.click(screen.getByRole('button',{name:'Change'}))
    const spokenSelect = screen.getByLabelText('Language for the phone call')
    const readingSelect = screen.getByLabelText('Language for your captions')
    expect(spokenSelect).toHaveValue('pt-PT')
    expect(readingSelect).toHaveValue('en-GB')

    // Branch's unanswered topics are offered as suggestions; selecting one toggles it in
    await user.click(screen.getByRole('checkbox', { name: 'Accessible toilet' }))
    expect(screen.getByLabelText(/^Accessible toilet/i)).toBeChecked()

    // Add a custom question (capped at 300 chars)
    await user.click(screen.getByText('Add your own question'))
    const customInput = screen.getByLabelText('Add a short question in your own words')
    await user.type(customInput, 'Are chips cooked in a separate fryer?')
    expect(screen.getByText('37 / 300 characters')).toBeInTheDocument()

    await user.click(screen.getByText('How we introduce you'))
    // Introduction radio defaults to Just "a customer"
    expect(screen.getByLabelText('Just "a customer"')).toBeChecked()
    await user.click(screen.getByLabelText('A customer who cannot make phone calls'))

    // Advance to Review step
    await user.click(screen.getByRole('button', { name: 'Review and call' }))
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Review before calling' }),
    ).toBeInTheDocument()

    // Verify all required review disclosures & SPEC section 13 wording
    expect(screen.getAllByText('Casa Lima').length).toBeGreaterThanOrEqual(1)
    expect(screen.getAllByText(/Rua de São Miguel 18/i).length).toBeGreaterThanOrEqual(1)
    expect(screen.getByText('Phone call: Portuguese (Portugal)')).toBeInTheDocument()
    expect(screen.getByText('Captions: English (UK)')).toBeInTheDocument()
    expect(screen.getByText('Uses 1 of your 3 calls today')).toBeInTheDocument()
    expect(screen.getByText(/tells staff at the start that it is automated/i)).toBeInTheDocument()
    expect(screen.getByText(/Nothing from this call is published unless/i)).toBeInTheDocument()
    expect(
      screen.getByText(
        'We keep the word-for-word text of your call for 30 days, and the person who runs CallAhead can read it to fix faults. The answers and the summary stay until you delete the call.',
      ),
    ).toBeInTheDocument()
    expect(
      screen.getByText('If you carry emergency medication, keep it with you.'),
    ).toBeInTheDocument()
    expect(screen.getByText('Are chips cooked in a separate fryer?')).toBeInTheDocument()

    // Start call navigates to /calls/:id/live
    await user.click(screen.getByRole('button', { name: 'Start call' }))
    expect(
      await screen.findByRole('heading', { level: 1, name: /Live call/i }),
    ).toBeInTheDocument()
  }, 15_000)

  it('omits introduceAs when Just "a customer" is chosen, reuses Idempotency-Key on retry, and rotates it when form changes after a definite rejection', async () => {
    const user = userEvent.setup()
    const capturedCalls: Array<{ key: string | null; body: Record<string, unknown> }> = []
    let failMode: 'rate_limited' | 'ok' = 'rate_limited'

    server.use(
      http.post(`${API_BASE}/calls`, async ({ request }) => {
        const key = request.headers.get(IDEMPOTENCY_HEADER)
        const body = (await request.json()) as Record<string, unknown>
        capturedCalls.push({ key, body })

        if (failMode === 'rate_limited') {
          return HttpResponse.json(
            {
              error: {
                code: 'rate_limited',
                message: 'Too many requests',
                retryAfterSeconds: 5,
              },
            },
            { status: 429 },
          )
        }
        return HttpResponse.json({ callId: 'call-idem-test', state: 'queued' }, { status: 201 })
      }),
    )

    renderAt('/restaurants/branch-casa-lima/ask')
    await screen.findByRole('button', { name: 'Review and call' })

    await user.click(screen.getByLabelText(/^Step-free route to a table/i))
    await user.click(screen.getByRole('button', { name: 'Review and call' }))

    // Attempt 1 fails with definite 429 rate_limited
    await user.click(screen.getByRole('button', { name: 'Start call' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/Too many call requests/i)
    expect(capturedCalls).toHaveLength(1)
    expect(capturedCalls[0]?.body.introduceAs).toBeUndefined()

    // Retry without changing form -> MUST reuse exact same Idempotency-Key!
    await user.click(screen.getByRole('button', { name: 'Start call' }))
    await waitFor(() => expect(capturedCalls).toHaveLength(2))
    expect(capturedCalls[1]?.key).toBe(capturedCalls[0]?.key)

    // Go back, change the form (add Accessible toilet), review and submit -> MUST generate a NEW key!
    await user.click(screen.getByRole('button', { name: 'Change questions' }))
    await user.click(screen.getByLabelText(/^Accessible toilet/i))
    await user.click(screen.getByRole('button', { name: 'Review and call' }))
    failMode = 'ok'
    await user.click(screen.getByRole('button', { name: 'Start call' }))

    await waitFor(() => expect(capturedCalls).toHaveLength(3))
    expect(capturedCalls[2]?.key).not.toBe(capturedCalls[0]?.key)
    expect(capturedCalls[2]?.body.questionIds).toEqual(
      expect.arrayContaining(['step_free_route', 'accessible_toilet']),
    )
  })

  it('Finding 4 (ambiguous 500 without active call): locks editing until reconciled, reuses exact same key on Try same request again, and blocks double-taps', async () => {
    const user = userEvent.setup()
    const keys: Array<string | null> = []
    let failFirst = true
    const delayedHolder: { resolve: ((res: Response) => void) | null } = { resolve: null }

    server.use(
      http.post(`${API_BASE}/calls`, ({ request }) => {
        keys.push(request.headers.get(IDEMPOTENCY_HEADER))
        if (failFirst) {
          failFirst = false
          return HttpResponse.json(
            { error: { code: 'internal', message: 'Upstream timeout' } },
            { status: 500 },
          )
        }
        return new Promise<Response>((resolve) => {
          delayedHolder.resolve = resolve
        })
      }),
    )

    renderAt('/restaurants/branch-casa-lima/ask')
    await screen.findByRole('button', { name: 'Review and call' })
    await user.click(screen.getByLabelText(/^Step-free route to a table/i))
    await user.click(screen.getByRole('button', { name: 'Review and call' }))

    // Attempt 1 fails ambiguously (500) -> locks Change questions and shows reconciliation panel
    await user.click(screen.getByRole('button', { name: 'Start call' }))
    expect(
      await screen.findByRole('heading', { name: /We are not sure whether the call started/i }),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Change questions' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Start call' })).toBeDisabled()

    // Double-tap "Try same request again" while delayed -> sends only ONE request with the exact same key!
    const retryBtn = screen.getByRole('button', { name: 'Try same request again' })
    await user.dblClick(retryBtn)
    expect(keys).toHaveLength(2)
    expect(keys[1]).toBe(keys[0])

    delayedHolder.resolve?.(
      HttpResponse.json({ callId: 'call-reconciled-1', state: 'queued' }, { status: 201 }),
    )
    expect(
      await screen.findByRole('heading', { level: 1, name: /Live call/i }),
    ).toBeInTheDocument()
  })

  it('shows existing report and requires confirmRecentCheck when lastPhoneCheckAt is within 14 days', async () => {
    const user = userEvent.setup()
    let sentBody: Record<string, unknown> | null = null

    server.use(
      http.post(`${API_BASE}/calls`, async ({ request }) => {
        sentBody = (await request.json()) as Record<string, unknown>
        return HttpResponse.json({ callId: 'call-oliveira-confirmed', state: 'queued' }, { status: 201 })
      }),
    )

    // Taberna Oliveira has lastPhoneCheckAt 5 days ago
    renderAt('/restaurants/branch-oliveira/ask')
    expect(
      await screen.findByRole('heading', {
        level: 2,
        name: /This restaurant was checked by phone recently/i,
      }),
    ).toBeInTheDocument()

    // Existing report content is displayed before the form
    expect(screen.getByText(/flat, step-free entrance/i)).toBeInTheDocument()

    // Select a topic and try to continue without confirming -> blocked with validation message
    await user.click(screen.getByLabelText(/^Shared equipment/i))
    await user.click(screen.getByRole('button', { name: 'Review and call' }))
    expect(screen.getByRole('alert')).toHaveTextContent(/Confirm that you have seen the recent/i)

    // Confirm recent check, review, and start call -> sends confirmRecentCheck: true
    await user.click(
      screen.getByLabelText('I have read the recent report and still want to call this restaurant'),
    )
    await user.click(screen.getByRole('button', { name: 'Review and call' }))
    await user.click(screen.getByRole('button', { name: 'Start call' }))

    await waitFor(() => expect(sentBody).not.toBeNull())
    expect(sentBody).toMatchObject({
      branchId: 'branch-oliveira',
      confirmRecentCheck: true,
    })
  })

  it('explains every unavailable calling reason before the form (not signed in, quota, branch do_not_call)', async () => {
    // 1. Not signed in
    configureMockSession({ signedIn: false })
    const r1 = renderAt('/restaurants/branch-casa-lima/ask')
    expect(
      await screen.findByRole('heading', { level: 2, name: /Calling is not available right now/i }),
    ).toBeInTheDocument()
    expect(screen.getByText(/need to sign in before CallAhead can place/i)).toBeInTheDocument()
    const main = screen.getByRole('main')
    expect(within(main).getByRole('link', { name: 'Sign in' })).toHaveAttribute(
      'href',
      '/sign-in?returnTo=%2Frestaurants%2Fbranch-casa-lima%2Fask',
    )
    expect(screen.getByRole('button', { name: 'Review and call' })).toBeDisabled()
    r1.unmount()

    // 2. Quota reached + branch do_not_call
    configureMockSession({ signedIn: true, usedToday: 3, dailyLimit: 3 })
    configureMockBranchCalling('branch-casa-lima', { available: false, reason: 'do_not_call' })
    const r2 = renderAt('/restaurants/branch-casa-lima/ask')
    expect(
      await screen.findByText(/used all 3 of your calls today/i),
    ).toBeInTheDocument()
    expect(
      screen.getByText(/asked not to receive calls from CallAhead/i),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Review and call' })).toBeDisabled()
    r2.unmount()

    // 3. Branch no_phone_number and unsupported_country
    configureMockSession({ signedIn: true, usedToday: 0, dailyLimit: 3 })
    configureMockBranchCalling('branch-casa-lima', {
      available: false,
      reason: 'unsupported_country',
    })
    const r3 = renderAt('/restaurants/branch-casa-lima/ask')
    expect(
      await screen.findByText(/country are not supported yet/i),
    ).toBeInTheDocument()
    r3.unmount()
  })

  it('Finding 4: treats an ambiguous start failure as unresolved, checks session for an active call, blocks duplicate starts, and never stores questions in browser storage', async () => {
    const user = userEvent.setup()
    let activeCallIdOnServer: string | null = null
    let postCount = 0

    server.use(
      http.get(`${API_BASE}/session`, () =>
        HttpResponse.json({
          user: { id: 'u-1', email: 'diner@example.com', isDemo: false },
          csrfToken: 'csrf-ambig',
          activeCallId: activeCallIdOnServer,
          languages: { spoken: ['pt-PT', 'en-GB'], reading: ['en-GB', 'pt-PT'] },
          calling: {
            allowed: true,
            quota: { usedToday: 0, dailyLimit: 3, usedThisMonth: 0, monthlyLimit: 10 },
          },
        }),
      ),
      http.post(`${API_BASE}/calls`, () => {
        postCount += 1
        // Simulate server creating the call, then connection dropping before the reply arrives!
        activeCallIdOnServer = 'call-created-despite-drop'
        return HttpResponse.error()
      }),
    )

    renderAt('/restaurants/branch-casa-lima/ask')
    await screen.findByRole('button', { name: 'Review and call' })
    await user.click(screen.getByLabelText(/^Peanuts/i))
    await user.type(
      screen.getByLabelText('Add a short question in your own words'),
      'Secret allergy detail',
    )
    await user.click(screen.getByRole('button', { name: 'Review and call' }))
    await user.click(screen.getByRole('button', { name: 'Start call' }))

    // Ask screen checks /session, discovers the active call, blocks starting another, and offers to open it!
    expect(postCount).toBe(1)
    const openLink = await screen.findByRole('link', { name: /Open live call/i })
    expect(openLink).toHaveAttribute('href', '/calls/call-created-despite-drop/live')
    expect(screen.getByRole('button', { name: 'Start call' })).toBeDisabled()

    // Questions MUST NOT be stored in localStorage or sessionStorage
    expect(JSON.stringify(window.localStorage)).not.toContain('Secret allergy detail')
    expect(JSON.stringify(window.sessionStorage)).not.toContain('Secret allergy detail')
  })

  it('Finding 5: rejects offline call starts immediately and never auto-starts when connectivity returns', async () => {
    const user = userEvent.setup()
    let postCount = 0

    server.use(
      http.post(`${API_BASE}/calls`, () => {
        postCount += 1
        return HttpResponse.json({ callId: 'call-should-not-start', state: 'queued' }, { status: 201 })
      }),
    )

    renderAt('/restaurants/branch-casa-lima/ask')
    await screen.findByRole('button', { name: 'Review and call' })
    await user.click(screen.getByLabelText(/^Peanuts/i))
    await user.click(screen.getByRole('button', { name: 'Review and call' }))

    // Go offline right before pressing Start call
    const originalOnLine = navigator.onLine
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false })
    window.dispatchEvent(new Event('offline'))

    try {
      await user.click(screen.getByRole('button', { name: 'Start call' }))
      expect(await screen.findByRole('alert')).toHaveTextContent(/offline/i)
      expect(postCount).toBe(0)

      // Connection returns later -> MUST NOT auto-start!
      Object.defineProperty(navigator, 'onLine', { configurable: true, value: true })
      window.dispatchEvent(new Event('online'))

      await new Promise((r) => setTimeout(r, 150))
      expect(postCount).toBe(0)
    } finally {
      Object.defineProperty(navigator, 'onLine', { configurable: true, value: originalOnLine })
    }
  })

  it('Findings 7 and 9: shows Staff unsure badge and 90-day May be out of date warning in the recent-check panel', async () => {
    const oldDate = new Date(Date.now() - 120 * 24 * 60 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z')
    const recentDate = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z')

    server.use(
      http.get(`${API_BASE}/restaurants/branch-oliveira`, () =>
        HttpResponse.json({
          id: 'branch-oliveira',
          name: 'Taberna Oliveira',
          address: 'Rua da Prata 94, Lisboa',
          neighbourhood: 'Baixa',
          cuisine: 'Portuguese',
          photo: null,
          websiteUrl: null,
          timeZone: 'Europe/Lisbon',
          defaultSpokenLang: 'pt-PT',
          isDemo: false,
          calling: { available: true, lastPhoneCheckAt: recentDate },
          website: { status: 'no_website', checkedAt: null, claims: [], pdfTexts: [] },
          googleListing: null,
          reports: [
            {
              id: 'rep-unsure',
              branchId: 'branch-oliveira',
              source: 'staff',
              observedAt: recentDate,
              publishedAt: recentDate,
              findings: [
                {
                  topic: 'peanuts',
                  status: 'unsure',
                  value: 'unknown',
                  text: 'Kitchen handles nuts in some sauces.',
                  caveats: ['Check with the chef.'],
                },
              ],
            },
            {
              id: 'rep-old',
              branchId: 'branch-oliveira',
              source: 'staff',
              observedAt: oldDate,
              publishedAt: oldDate,
              findings: [
                {
                  topic: 'step_free_route',
                  status: 'answered',
                  value: 'yes',
                  text: 'Flat entrance from street.',
                  caveats: [],
                },
              ],
            },
          ],
          corrections: [],
        }),
      ),
    )

    renderAt('/restaurants/branch-oliveira/ask')
    expect(
      await screen.findByText('Kitchen handles nuts in some sauces.'),
    ).toBeInTheDocument()
    expect(screen.getByText('Staff unsure')).toBeInTheDocument()
    expect(screen.getByText('May be out of date')).toBeInTheDocument()
  })

  it('Finding 15: focuses the validation alert on the first failed submission', async () => {
    const user = userEvent.setup()
    renderAt('/restaurants/branch-casa-lima/ask')
    await screen.findByRole('button', { name: 'Review and call' })

    // Submit with no topics selected
    await user.click(screen.getByRole('button', { name: 'Review and call' }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveFocus()
  })

  it('Issue #2 (review new finding 2): scopes unresolved start to one restaurant, names and links to it from another restaurant page, and never sends its request from there', async () => {
    const user = userEvent.setup()
    const postedRequests: Array<{ branchId: string; key: string | null }> = []
    let failFirstPost = true

    server.use(
      http.post(`${API_BASE}/calls`, async ({ request }) => {
        const body = (await request.json()) as { branchId: string }
        postedRequests.push({
          branchId: body.branchId,
          key: request.headers.get(IDEMPOTENCY_HEADER),
        })
        if (failFirstPost) {
          failFirstPost = false
          return HttpResponse.error()
        }
        return HttpResponse.json({ callId: 'call-casa-lima-retried', state: 'queued' }, { status: 201 })
      }),
    )

    // 1. Start a call on Casa Lima -> connection drops before reply (unresolved start for Casa Lima)
    renderAt('/restaurants/branch-casa-lima/ask')
    await screen.findByRole('button', { name: 'Review and call' })
    await user.click(screen.getByLabelText(/^Peanuts/i))
    await user.click(screen.getByRole('button', { name: 'Review and call' }))
    await user.click(screen.getByRole('button', { name: 'Start call' }))

    expect(
      await screen.findByRole('button', { name: 'Try same request again' }),
    ).toBeInTheDocument()
    expect(postedRequests).toHaveLength(1)
    expect(postedRequests[0]?.branchId).toBe('branch-casa-lima')

    // 2. Navigate via Explore to another restaurant's Ask screen (Marisqueira Tejo)
    await user.click(screen.getByRole('link', { name: 'CallAhead' }))
    await user.click(
      await screen.findByRole('link', { name: /Marisqueira Tejo/i }, { timeout: 5000 }),
    )
    await user.click(await screen.findByRole('link', { name: /Call Ahead/ }))

    expect(await screen.findByText('Marisqueira Tejo')).toBeInTheDocument()

    // On Marisqueira Tejo's Ask screen:
    // - MUST name Casa Lima
    // - MUST link back to Casa Lima's Ask screen
    // - MUST NOT offer "Try same request again" (cannot send Casa Lima's request from Tejo's page!)
    const unresolvedAlert = screen.getByRole('alert')
    expect(unresolvedAlert).toHaveTextContent(/Casa Lima/i)
    expect(screen.queryByRole('button', { name: 'Try same request again' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Review and call' })).toBeDisabled()

    const linkToFirst = within(unresolvedAlert).getByRole('link', { name: /Casa Lima/i })
    expect(linkToFirst).toHaveAttribute('href', '/restaurants/branch-casa-lima/ask')
    expect(postedRequests).toHaveLength(1)

    // 3. Follow the link back to Casa Lima -> now "Try same request again" is shown and sends Casa Lima's original request with the same Idempotency-Key
    await user.click(linkToFirst)
    const retryBtn = await screen.findByRole('button', { name: 'Try same request again' })
    await user.click(retryBtn)

    await waitFor(() => {
      expect(postedRequests).toHaveLength(2)
    })
    expect(postedRequests[1]?.branchId).toBe('branch-casa-lima')
    expect(postedRequests[1]?.key).toBe(postedRequests[0]?.key)
  })
})
