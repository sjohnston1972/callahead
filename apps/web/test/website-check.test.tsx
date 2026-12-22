import { API_BASE, type BranchDetail } from '@callahead/contract'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { delay, http, HttpResponse } from 'msw'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { App, createAppQueryClient } from '../src/app/App'
import { createInitialLisbonBranches } from '../src/mocks/fixtures/lisbon'
import { expireMockSession } from '../src/mocks/handlers'
import { server } from '../src/mocks/server'

function renderAt(path: string) {
  return render(<App queryClient={createAppQueryClient()} initialEntries={[path]} />)
}

afterEach(() => {
  vi.useRealTimers()
})

describe('Website check screen and app routes', () => {
  it('renders Casa Lima with warning, PDF lang markup, website-only unanswered notes, and evidence groups in order', async () => {
    const user = userEvent.setup()
    renderAt('/restaurants/branch-casa-lima')

    expect(await screen.findByText('Casa Lima')).toBeInTheDocument()
    expect(screen.getByText('Allergen guide found')).toBeInTheDocument()

    // Required SPEC section 13 warning word for word.
    expect(
      screen.getByText(
        'Information from phone calls and websites can be wrong or out of date, and staff may not know the full kitchen process. Confirm your allergy with staff before ordering.',
      ),
    ).toBeInTheDocument()

    // Evidence headings in required order: Website, Staff reports, Report an error (when no corrections), Google listing.
    const headings = screen.getAllByRole('heading', { level: 2 }).map((el) => el.textContent)
    const websiteIdx = headings.indexOf('What we could read')
    const staffIdx = headings.indexOf('Staff reports')
    const reportErrorIdx = headings.indexOf('Report an error')
    const googleIdx = headings.indexOf('Google listing')

    expect(websiteIdx).toBeGreaterThanOrEqual(0)
    expect(staffIdx).toBeGreaterThan(websiteIdx)
    expect(reportErrorIdx).toBeGreaterThan(staffIdx)
    expect(googleIdx).toBeGreaterThan(reportErrorIdx)
    expect(headings).not.toContain('Community corrections')
    expect(screen.queryByText(/No community corrections/i)).not.toBeInTheDocument()
    expect(
      screen.getByText('Reports go to the CallAhead team. They are not shown on this page.'),
    ).toBeInTheDocument()

    // Claim includes PDF page source link and Portuguese lang markup (Finding 19).
    expect(screen.getByRole('link', { name: /Page 2.*Peanuts.*opens the source/i })).toHaveAttribute(
      'href',
      'https://casalima.example.com/allergens.pdf',
    )
    await user.click(screen.getAllByText('Original words')[0] as HTMLElement)
    const ptSnippet = screen.getByText(/Tarte de amêndoa e amendoim/)
    expect(ptSnippet).toHaveAttribute('lang', 'pt-PT')

    // Website mentions do NOT remove Peanuts or Allergen menu from Still to check (Finding 3).
    const unansweredSection = screen.getByRole('region', { name: 'Still to check' })
    expect(within(unansweredSection).getByText('Tick what you want us to ask.')).toBeInTheDocument()
    const peanutsItem = within(unansweredSection)
      .getByText('Peanuts')
      .closest('label')
    expect(peanutsItem).not.toBeNull()
    expect(peanutsItem).toHaveTextContent('Mentioned on the website. Not confirmed by staff.')

    const menuItem = within(unansweredSection)
      .getByText('Allergen menu')
      .closest('label')
    expect(menuItem).not.toBeNull()
    expect(menuItem).toHaveTextContent('Mentioned on the website. Not confirmed by staff.')

    // Required Google listing disclaimer word for word.
    expect(
      screen.getByText('From the Google listing. Not checked by CallAhead.'),
    ).toBeInTheDocument()

    // Read as text opens accessible dialog with extracted pages and pt-PT lang attribute.
    await user.click(screen.getByRole('button', { name: /Read as text/i }))
    const dialog = screen.getByRole('dialog', { name: 'Text from the PDF' })
    expect(within(dialog).getByText('Page 2')).toBeInTheDocument()
    const pdfParagraph = within(dialog).getByText(/Tarte de amêndoa e amendoim/i)
    expect(pdfParagraph).toHaveAttribute('lang', 'pt-PT')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    // Report an error button opens the inline error report form.
    await user.click(screen.getByRole('button', { name: 'Report an error' }))
    expect(screen.getByRole('form', { name: 'Report an error' })).toBeInTheDocument()
    expect(
      screen.getByText(
        'We read every report. Reports are not shown on this page. Do not include names, phone numbers, email addresses or links.',
      ),
    ).toBeInTheDocument()

    // Call Ahead link points to ask route.
    expect(screen.getByRole('link', { name: /Call Ahead/ })).toHaveAttribute(
      'href',
      '/restaurants/branch-casa-lima/ask',
    )
  })

  it('scopes conflicting reports side by side with dates and caveats under Reports differ and keeps the topic unanswered', async () => {
    renderAt('/restaurants/branch-oliveira')

    expect(await screen.findByText('Taberna Oliveira')).toBeInTheDocument()
    expect(screen.getByText('Partly checked')).toBeInTheDocument()

    // Scope assertions strictly inside the conflict group and each dated finding (Weak test #5).
    const conflictRegion = screen.getByRole('region', {
      name: /Reports differ: Step-free route to a table/i,
    })
    const datedEntries = within(conflictRegion).getAllByRole('article')
    expect(datedEntries).toHaveLength(2)

    expect(datedEntries[0]).toHaveTextContent(/Staff report,/i)
    expect(datedEntries[0]).toHaveTextContent(/flat, step-free entrance/i)
    expect(datedEntries[0]).toHaveTextContent(
      /Outdoor tables have a small kerb from the pavement\./i,
    )

    expect(datedEntries[1]).toHaveTextContent(/Staff report,/i)
    expect(datedEntries[1]).toHaveTextContent(/4 cm lip/i)
    expect(datedEntries[1]).toHaveTextContent(
      /Ask a server at the entrance to place the portable ramp\./i,
    )

    // Disputed step-free route and yes-with-warning peanuts remain in Still to check, while clean yes allergen_menu does not.
    const unansweredSection = screen.getByRole('region', { name: 'Still to check' })
    expect(within(unansweredSection).getByText('Step-free route to a table')).toBeInTheDocument()
    expect(within(unansweredSection).getByText('Peanuts')).toBeInTheDocument()
    expect(within(unansweredSection).queryByText('Allergen menu')).not.toBeInTheDocument()
  })

  it('says which page of a PDF could not be read', async () => {
    const [casaLima] = createInitialLisbonBranches()
    if (!casaLima) throw new Error('Expected Casa Lima')
    const branch = casaLima.detail
    const sourceUrl = 'https://casalima.example.com/allergens.pdf'
    const pdfTexts = [{ sourceUrl, pages: [{ page: 1, text: 'Sopa: leite' }, { page: 2, text: '' }] }]
    server.use(
      http.get(`${API_BASE}/restaurants/branch-casa-lima`, () =>
        HttpResponse.json({ ...branch, website: { ...branch.website, pdfTexts } }),
      ),
    )
    renderAt('/restaurants/branch-casa-lima')
    await userEvent.setup().click(await screen.findByRole('button', { name: /Read as text/ }))
    expect(screen.getAllByText(/This page could not be read/)).toHaveLength(1)
  })

  it('says Partly checked when some of the website was read, and shows what was found', async () => {
    const [casaLima] = createInitialLisbonBranches()
    if (!casaLima) throw new Error('Expected Casa Lima')
    const branch = casaLima.detail
    server.use(
      http.get(`${API_BASE}/restaurants/branch-casa-lima`, () =>
        HttpResponse.json({ ...branch, website: { ...branch.website, status: 'partly_checked' } }),
      ),
    )
    renderAt('/restaurants/branch-casa-lima')

    expect(await screen.findByText('Partly checked')).toBeInTheDocument()
    expect(screen.getByText(/We could not read all of this website/)).toBeInTheDocument()
    expect(screen.queryByText("Couldn't check")).not.toBeInTheDocument()
    expect(screen.queryByText('Allergen guide found')).not.toBeInTheDocument()
    expect(screen.getAllByText('Original words').length).toBeGreaterThan(0)
  })

  it('shows May be out of date for >90-day reports, keeps them unanswered, and shows neutral illustration when no photo', async () => {
    renderAt('/restaurants/branch-tejo')

    expect(await screen.findByText('Marisqueira Tejo')).toBeInTheDocument()
    expect(screen.getByText("Couldn't check")).toBeInTheDocument()
    expect(screen.getByText('May be out of date')).toBeInTheDocument()
    expect(
      screen.queryByRole('img'),
    ).not.toBeInTheDocument()

    const unansweredSection = screen.getByRole('region', { name: 'Still to check' })
    expect(within(unansweredSection).getByText('Step-free route to a table')).toBeInTheDocument()
    expect(within(unansweredSection).getByText('Accessible toilet')).toBeInTheDocument()
  })

  it('keeps Call Ahead available when no website is listed, shows Staff unsure, and never auto-checks no_website', async () => {
    let checkCalls = 0
    server.use(
      http.post(`${API_BASE}/restaurants/branch-chiado/checks`, () => {
        checkCalls += 1
        return HttpResponse.json({ status: 'no_website' }, { status: 202 })
      }),
    )

    renderAt('/restaurants/branch-chiado')

    expect(await screen.findByText('Bistro Chiado')).toBeInTheDocument()
    expect(screen.getAllByText('No website listed').length).toBeGreaterThanOrEqual(1)
    expect(screen.getAllByText('Staff unsure').length).toBeGreaterThanOrEqual(1)
    expect(screen.getByRole('link', { name: /Call Ahead/ })).toBeInTheDocument()

    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(checkCalls).toBe(0)
  })

  it('automatically starts a website check once after session is ready for branches with no check in 30 days', async () => {
    let sessionReady = false
    let checkCalls = 0
    let checkCalledBeforeSession = false

    server.use(
      http.get(`${API_BASE}/session`, async () => {
        await delay(60)
        sessionReady = true
        return HttpResponse.json({
          user: null,
          csrfToken: 'auto-check-token',
          activeCallId: null,
          languages: {
            spoken: ['pt-PT', 'es-ES', 'fr-FR', 'en-GB'],
            reading: ['en-GB', 'pt-PT', 'es-ES', 'fr-FR'],
          },
          calling: { allowed: false, reason: 'sign_in_required', quota: null },
        })
      }),
      http.post(`${API_BASE}/restaurants/branch-principe/checks`, ({ request }) => {
        checkCalls += 1
        if (!sessionReady) checkCalledBeforeSession = true
        expect(request.headers.get('X-CSRF-Token')).toBe('auto-check-token')
        return HttpResponse.json({ status: 'checking' }, { status: 202 })
      }),
    )

    renderAt('/restaurants/branch-principe')

    expect(await screen.findByText('Cantina Príncipe')).toBeInTheDocument()
    expect(await screen.findByText('Checking website')).toBeInTheDocument()
    expect(checkCalledBeforeSession).toBe(false)
    expect(checkCalls).toBe(1)

    // Keep the check button mounted while checking (Finding 13).
    const checkButton = screen.getByRole('button', { name: 'Checking website...' })
    expect(checkButton).toHaveAttribute('aria-disabled', 'true')
  })

  it('enforces backoff timing, terminates on completion, stops perpetual checking at 45s, and recovers from poll failures', async () => {
    vi.useFakeTimers()

    const mouraria = createInitialLisbonBranches().find(
      (b) => b.detail.id === 'branch-mouraria',
    )?.detail
    if (!mouraria) throw new Error('Missing branch-mouraria fixture')

    const baseBranch: BranchDetail = {
      ...mouraria,
      website: {
        status: 'checking',
        checkedAt: null,
        claims: [],
        pdfTexts: [],
      },
    }

    let getCalls = 0
    let mode: 'perpetual' | 'resolve-on-4' | 'fail-on-2' = 'resolve-on-4'

    server.use(
      http.get(`${API_BASE}/restaurants/branch-mouraria`, () => {
        getCalls += 1
        if (mode === 'fail-on-2' && getCalls === 2) {
          return HttpResponse.json(
            { error: { code: 'internal', message: 'Temporary outage' } },
            { status: 500 },
          )
        }
        if (mode === 'resolve-on-4' && getCalls >= 4) {
          return HttpResponse.json({
            ...baseBranch,
            website: {
              status: 'guide_found',
              checkedAt: '2026-12-19T12:00:00Z',
              claims: [
                {
                  id: 'claim-m-1',
                  topic: 'peanuts',
                  text: 'Peanuts listed on online menu.',
                  sourceUrl: 'https://tascamouraria.example.com/allergens',
                  snippet: 'Contains peanuts.',
                  snippetLang: 'en-GB',
                },
              ],
              pdfTexts: [],
            },
          })
        }
        return HttpResponse.json(baseBranch)
      }),
    )

    const { unmount } = renderAt('/restaurants/branch-mouraria')

    // Flush initial load.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50)
    })
    expect(screen.getByText('Tasca Mouraria')).toBeInTheDocument()
    expect(getCalls).toBe(1)
    // The menu under the magnifying glass is only a picture: the words beside it say the same.
    expect(screen.getByTestId('website-reading')).toHaveAttribute('aria-hidden', 'true')
    expect(screen.getAllByText(/Looking for an allergen guide/).length).toBeGreaterThan(0)

    // Backoff step 1: 1000ms -> should NOT poll at 900ms, SHOULD poll at 1000ms.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(900)
    })
    expect(getCalls).toBe(1)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150)
    })
    expect(getCalls).toBe(2)

    // Backoff step 2: 2000ms -> should NOT poll after 1800ms, SHOULD poll after 2000ms.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1800)
    })
    expect(getCalls).toBe(2)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250)
    })
    expect(getCalls).toBe(3)

    // Backoff step 3: 4000ms -> resolves to Guide found on 4th GET.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4100)
    })
    expect(getCalls).toBe(4)
    expect(screen.getByText('Allergen guide found')).toBeInTheDocument()
    // Persistent polite status region announces completion (Finding 13).
    expect(screen.getByTestId('website-check-live-status')).toHaveTextContent(
      'Website check finished: Guide found.',
    )

    // Termination: advancing another 20s triggers zero extra polls.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000)
    })
    expect(getCalls).toBe(4)
    unmount()

    // Part 2: Perpetual checking stops at 45s and offers "Check again" (Finding 6).
    getCalls = 0
    mode = 'perpetual'
    const run2 = renderAt('/restaurants/branch-mouraria')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50)
    })
    expect(getCalls).toBe(1)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(45_100)
    })
    const callsAtTimeout = getCalls
    expect(callsAtTimeout).toBeGreaterThan(2)
    expect(screen.getByRole('button', { name: 'Check again' })).toBeInTheDocument()
    expect(screen.getByTestId('website-check-live-status')).toHaveTextContent(/taking longer/i)

    // No further polls occur after the 45-second timeout.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })
    expect(getCalls).toBe(callsAtTimeout)
    run2.unmount()

    // Part 3: Background poll failure preserves previously retrieved evidence & actions (Finding 7).
    getCalls = 0
    mode = 'fail-on-2'
    const run3 = renderAt('/restaurants/branch-mouraria')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50)
    })
    expect(screen.getByText('Rua da Mouraria 29, 1100-363 Lisboa')).toBeInTheDocument()

    // First poll at 1000ms fails with 500 -> branch details, warning, and Call Ahead stay visible!
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1100)
    })
    expect(screen.getByText('Rua da Mouraria 29, 1100-363 Lisboa')).toBeInTheDocument()
    expect(screen.getByText('Previously retrieved')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Call Ahead/ })).toBeInTheDocument()
    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent('Could not refresh the latest check')

    // Retry recovers cleanly.
    mode = 'resolve-on-4'
    getCalls = 3
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(screen.getByText('Allergen guide found')).toBeInTheDocument()
    run3.unmount()
  })

  it('refreshes expired session on POST /checks 403 without auto-replaying and handles 401 sign-in', async () => {
    const user = userEvent.setup()
    renderAt('/restaurants/branch-casa-lima')
    expect(await screen.findByText('Casa Lima')).toBeInTheDocument()

    // Wait for initial session to settle, then expire it on the mock server.
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Check again' })).toBeInTheDocument()
    })
    expireMockSession()

    const checkBtn = screen.getByRole('button', { name: 'Check again' })
    await user.click(checkBtn)

    // Must NOT auto-replay; shows refreshed-session notice so the user presses the button again.
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(/session expired and has been refreshed/i)
    expect(screen.getByText('Allergen guide found')).toBeInTheDocument()

    // Pressing again now succeeds with the refreshed token!
    await user.click(checkBtn)
    expect(await screen.findByText('Checking website')).toBeInTheDocument()
  })

  it('offers Sign in on 401 from POST /checks and auto-checks branches older than 30 days', async () => {
    const user = userEvent.setup()
    server.use(
      http.post(`${API_BASE}/restaurants/branch-casa-lima/checks`, () =>
        HttpResponse.json(
          { error: { code: 'sign_in_required', message: 'Sign in required' } },
          { status: 401 },
        ),
      ),
    )

    const first = renderAt('/restaurants/branch-casa-lima')
    expect(await screen.findByText('Casa Lima')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Check again' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(/Sign in to continue/i)
    expect(within(alert).getByRole('link', { name: 'Sign in' })).toHaveAttribute(
      'href',
      '/sign-in?returnTo=%2Frestaurants%2Fbranch-casa-lima',
    )
    first.unmount()

    // Branch checked 40 days ago triggers automatic website check once after session is ready.
    const casaLima = createInitialLisbonBranches().find(
      (b) => b.detail.id === 'branch-casa-lima',
    )?.detail
    if (!casaLima) throw new Error('Missing branch-casa-lima fixture')
    let staleCheckCalls = 0

    server.use(
      http.get(`${API_BASE}/restaurants/branch-casa-lima`, () =>
        HttpResponse.json({
          ...casaLima,
          website: {
            ...casaLima.website,
            status: 'no_guide_found',
            checkedAt: new Date(Date.now() - 40 * 24 * 60 * 60 * 1000)
              .toISOString()
              .replace(/\.\d{3}Z$/, 'Z'),
            claims: [],
            pdfTexts: [],
          },
        }),
      ),
      http.post(`${API_BASE}/restaurants/branch-casa-lima/checks`, () => {
        staleCheckCalls += 1
        return HttpResponse.json({ status: 'checking' }, { status: 202 })
      }),
    )

    renderAt('/restaurants/branch-casa-lima')
    expect(await screen.findByText('Checking website')).toBeInTheDocument()
    expect(staleCheckCalls).toBe(1)
  })

  it('updates cached Explore card badges when a website check starts and resolves (Finding 9)', async () => {
    const user = userEvent.setup()
    renderAt('/')

    // Cantina Príncipe starts as "Website not checked yet" on Explore.
    const principeLink = await screen.findByRole('link', { name: /Cantina Príncipe/i })
    const principeCard = principeLink.closest('article')
    if (!principeCard) throw new Error('Missing Cantina Príncipe card')
    expect(within(principeCard).getByText('Website not checked yet')).toBeInTheDocument()

    // Open Cantina Príncipe -> auto-check starts and resolves to Guide found.
    await user.click(principeLink)
    expect(await screen.findByText('Allergen guide found', {}, { timeout: 6000 })).toBeInTheDocument()

    // Navigate back to Explore immediately (within 30s staleTime).
    await user.click(screen.getByRole('link', { name: 'Explore' }))
    const updatedLink = await screen.findByRole('link', { name: /Cantina Príncipe/i })
    const updatedCard = updatedLink.closest('article')
    if (!updatedCard) throw new Error('Missing updated Cantina Príncipe card')
    expect(within(updatedCard).getByText('Allergen guide found')).toBeInTheDocument()
    expect(within(updatedCard).queryByText('Website not checked yet')).not.toBeInTheDocument()
  })

  it('moves focus to the final h1 even when branch loading takes longer than 3 seconds (Finding 11)', async () => {
    const user = userEvent.setup()
    const casaLima = createInitialLisbonBranches().find(
      (b) => b.detail.id === 'branch-casa-lima',
    )?.detail
    if (!casaLima) throw new Error('Missing branch-casa-lima fixture')

    let resolveBranch!: () => void
    const branchReady = new Promise<void>((resolve) => {
      resolveBranch = resolve
    })

    server.use(
      http.get(`${API_BASE}/restaurants/branch-casa-lima`, async () => {
        await branchReady
        return HttpResponse.json(casaLima)
      }),
    )

    renderAt('/')
    const casaLink = await screen.findByRole('link', { name: /Casa Lima/i })
    await user.click(casaLink)

    // Loading heading receives initial focus.
    const loadingHeading = await screen.findByRole('heading', { level: 1 })
    expect(loadingHeading).toHaveAttribute('data-route-loading', 'true')
    expect(loadingHeading).toHaveFocus()

    // Wait longer than the old 3-second MutationObserver cutoff, then resolve.
    await new Promise((resolve) => setTimeout(resolve, 3200))
    resolveBranch()

    await waitFor(() => {
      const heading = screen.getByRole('heading', { level: 1 })
      expect(heading).toHaveTextContent('Casa Lima')
      expect(heading).toHaveFocus()
    })
  })

  it('includes user-selected Explore topics in Still unanswered on the branch page (Finding 3)', async () => {
    const user = userEvent.setup()
    renderAt('/')
    await screen.findByRole('link', { name: /Casa Lima/i })

    await user.click(screen.getByRole('button', { name: 'Topics' }))
    const dialog = screen.getByRole('dialog', { name: 'Choose topics of interest' })
    await user.click(within(dialog).getByLabelText('Sesame'))
    await user.click(within(dialog).getByRole('button', { name: 'Apply' }))

    await user.click(await screen.findByRole('link', { name: /Casa Lima/i }))
    const unanswered = await screen.findByRole('region', { name: 'Still to check' })
    expect(within(unanswered).getByText('Sesame')).toBeInTheDocument()
  })

  it('navigates from Call Ahead to Ask the restaurant and opens Saved restaurants', async () => {
    const user = userEvent.setup()
    renderAt('/restaurants/branch-casa-lima')
    await screen.findByText('Casa Lima')

    await user.click(screen.getByRole('link', { name: /Call Ahead/ }))
    expect(
      await screen.findByRole('heading', { level: 1, name: /Ask the restaurant/i }),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Review and call' })).toBeInTheDocument()

    // Saved route is now implemented.
    await user.click(screen.getByRole('link', { name: 'Saved' }))
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Saved restaurants' }),
    ).toBeInTheDocument()
    expect(screen.getByText(/Saved restaurants are kept on this device only/i)).toBeInTheDocument()
  })

  it('carries the website checkboxes into Ask without adding the other suggestions', async () => {
    const user = userEvent.setup()
    renderAt('/restaurants/branch-casa-lima')
    const section = await screen.findByRole('region', { name: 'Still to check' })
    await user.click(within(section).getByLabelText(/^Peanuts/))
    await user.click(within(section).getByLabelText('Accessible toilet'))
    await user.click(screen.getByRole('link',{name:'Call Ahead'}))
    await screen.findByRole('button',{name:'Review and call'})
    expect(screen.getByLabelText('Peanuts')).toBeChecked()
    expect(screen.getByLabelText('Accessible toilet')).toBeChecked()
    expect(screen.getByLabelText('Shared equipment')).not.toBeChecked()
  })

  it('renders not-found screen for unknown paths', () => {
    renderAt('/no-such-route')
    expect(screen.getByRole('heading', { level: 1, name: 'Page not found' })).toBeInTheDocument()
  })
})
