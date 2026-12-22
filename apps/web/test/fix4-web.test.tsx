import { API_BASE } from '@callahead/contract'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import { App, createAppQueryClient } from '../src/app/App'
import { enGB } from '../src/i18n/en-GB'
import { DEMO_MOCK_USER_ID } from '../src/mocks/fixtures/lisbon'
import { configureMockBranchCalling, configureMockSession } from '../src/mocks/handlers'
import { server } from '../src/mocks/server'

function renderAt(path: string) {
  return render(<App queryClient={createAppQueryClient()} initialEntries={[path]} />)
}

describe('#32 Demo discoverability across navigation, Explore, Ask, Website check, and Demo', () => {
  it('shows Demo in desktop and mobile navigation for guests, signed-in users, and demo sessions', async () => {
    // 1. Guest
    configureMockSession({ signedIn: false })
    const guestRun = renderAt('/')
    expect(await screen.findByRole('link', { name: /Casa Lima/i })).toBeInTheDocument()
    const guestDesktopNav = screen.getByRole('navigation', { name: 'Primary navigation' })
    expect(within(guestDesktopNav).getByRole('link', { name: 'Demo' })).toHaveAttribute(
      'href',
      '/demo',
    )
    const guestMobileNav = screen.getByRole('navigation', { name: 'Bottom navigation' })
    expect(within(guestMobileNav).getAllByRole('link')).toHaveLength(4)
    expect(within(guestMobileNav).getByRole('link', { name: 'Demo' })).toHaveAttribute(
      'href',
      '/demo',
    )
    guestRun.unmount()

    // 2. Signed-in regular user
    configureMockSession({ signedIn: true, isDemo: false, email: 'diner@example.com' })
    const userRun = renderAt('/')
    expect(await screen.findByRole('link', { name: /Casa Lima/i })).toBeInTheDocument()
    const userDesktopNav = screen.getByRole('navigation', { name: 'Primary navigation' })
    expect(within(userDesktopNav).getByRole('link', { name: 'Demo' })).toHaveAttribute(
      'href',
      '/demo',
    )
    const userMobileNav = screen.getByRole('navigation', { name: 'Bottom navigation' })
    expect(within(userMobileNav).getAllByRole('link')).toHaveLength(4)
    expect(within(userMobileNav).getByRole('link', { name: 'Demo' })).toHaveAttribute(
      'href',
      '/demo',
    )
    userRun.unmount()

    // 3. Demo session
    configureMockSession({ signedIn: true, userId: DEMO_MOCK_USER_ID, email: null, isDemo: true })
    const demoRun = renderAt('/')
    expect(await screen.findByRole('link', { name: /Casa Lima/i })).toBeInTheDocument()
    expect(
      within(screen.getByRole('navigation', { name: 'Primary navigation' })).getByRole('link', {
        name: 'Demo',
      }),
    ).toHaveAttribute('href', '/demo')
    expect(
      within(screen.getByRole('navigation', { name: 'Bottom navigation' })).getByRole('link', {
        name: 'Demo',
      }),
    ).toHaveAttribute('href', '/demo')
    demoRun.unmount()
  })

  it('shows the Explore demo callout with a /demo link for guests and demo sessions, and hides it for signed-in users', async () => {
    const expectedText =
      'Judging or just curious? Try a demo call: CallAhead rings your phone and you play the restaurant.'

    // Guest sees it
    configureMockSession({ signedIn: false })
    const guestRun = renderAt('/')
    const guestCallout = await screen.findByTestId('explore-demo-callout')
    expect(guestCallout).toHaveTextContent(expectedText)
    expect(within(guestCallout).getByRole('link', { name: 'Try a demo call' })).toHaveAttribute(
      'href',
      '/demo',
    )
    guestRun.unmount()

    // Demo session sees it
    configureMockSession({ signedIn: true, userId: DEMO_MOCK_USER_ID, email: null, isDemo: true })
    const demoRun = renderAt('/')
    const demoCallout = await screen.findByTestId('explore-demo-callout')
    expect(demoCallout).toHaveTextContent(expectedText)
    expect(within(demoCallout).getByRole('link', { name: 'Try a demo call' })).toHaveAttribute(
      'href',
      '/demo',
    )
    demoRun.unmount()

    // Signed-in regular user does NOT see it
    configureMockSession({ signedIn: true, isDemo: false, email: 'diner@example.com' })
    const userRun = renderAt('/')
    expect(await screen.findByRole('link', { name: /Casa Lima/i })).toBeInTheDocument()
    expect(screen.queryByTestId('explore-demo-callout')).not.toBeInTheDocument()
    userRun.unmount()
  })

  it('shows calls disabled with Try a demo call and hides Sign in on Ask when guest visits a calls_disabled branch', async () => {
    configureMockSession({ signedIn: false })
    configureMockBranchCalling('branch-casa-lima', {
      available: false,
      reason: 'calls_disabled',
    })

    renderAt('/restaurants/branch-casa-lima/ask')

    const blocker = await screen.findByRole('region', { name: 'Calling is not available right now' })
    expect(within(blocker).getByText('Calls to real restaurants are switched off for now.')).toBeInTheDocument()
    expect(within(blocker).getByRole('link', { name: 'Try a demo call' })).toHaveAttribute(
      'href',
      '/demo',
    )
    // Signing in does not help when calls are disabled, so Sign in must NOT be shown.
    expect(within(blocker).queryByRole('link', { name: 'Sign in' })).not.toBeInTheDocument()
    expect(within(blocker).queryByText(/need to sign in/i)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Review and call' })).toBeDisabled()
  })

  it('shows Try a demo call in the Ask blocking box when session or branch reports calls_disabled for a signed-in user', async () => {
    // 1. Session calls_disabled
    configureMockSession({ signedIn: true, callsDisabled: true })
    const r1 = renderAt('/restaurants/branch-casa-lima/ask')
    const blocker1 = await screen.findByRole('region', { name: 'Calling is not available right now' })
    expect(within(blocker1).getByText('Calls to real restaurants are switched off for now.')).toBeInTheDocument()
    expect(within(blocker1).getByRole('link', { name: 'Try a demo call' })).toHaveAttribute(
      'href',
      '/demo',
    )
    r1.unmount()

    // 2. Branch calls_disabled
    configureMockSession({ signedIn: true, callsDisabled: false })
    configureMockBranchCalling('branch-casa-lima', {
      available: false,
      reason: 'calls_disabled',
    })
    const r2 = renderAt('/restaurants/branch-casa-lima/ask')
    const blocker2 = await screen.findByRole('region', { name: 'Calling is not available right now' })
    expect(within(blocker2).getByText('Calls to real restaurants are switched off for now.')).toBeInTheDocument()
    expect(within(blocker2).getByRole('link', { name: 'Try a demo call' })).toHaveAttribute(
      'href',
      '/demo',
    )
    r2.unmount()

    // 3. Submit-time 503 calls_disabled also offers Try a demo call
    const user = userEvent.setup()
    configureMockSession({ signedIn: true, callsDisabled: false })
    configureMockBranchCalling('branch-casa-lima', { available: true, reason: undefined })
    server.use(
      http.post(`${API_BASE}/calls`, () =>
        HttpResponse.json(
          { error: { code: 'calls_disabled', message: 'Calling is currently disabled.' } },
          { status: 503 },
        ),
      ),
    )
    const r3 = renderAt('/restaurants/branch-casa-lima/ask')
    await screen.findByRole('button', { name: 'Review and call' })
    await user.click(screen.getByLabelText(/^Peanuts/i))
    await user.click(screen.getByRole('button', { name: 'Review and call' }))
    await user.click(screen.getByRole('button', { name: 'Start call' }))
    const alert = await screen.findByRole('alert')
    expect(within(alert).getByRole('link', { name: 'Try a demo call' })).toHaveAttribute(
      'href',
      '/demo',
    )
    r3.unmount()
  })

  it('shows calls disabled notice with Try a demo call on WebsiteCheckScreen when calls are disabled', async () => {
    configureMockSession({ signedIn: false })
    configureMockBranchCalling('branch-casa-lima', {
      available: false,
      reason: 'calls_disabled',
    })

    const r1 = renderAt('/restaurants/branch-casa-lima')
    const notice1 = await screen.findByTestId('restaurant-calls-disabled-notice')
    expect(notice1).toHaveTextContent('Calls to real restaurants are switched off for now.')
    expect(within(notice1).getByRole('link', { name: 'Try a demo call' })).toHaveAttribute(
      'href',
      '/demo',
    )
    r1.unmount()

    // Also when session reports calls_disabled
    configureMockBranchCalling('branch-casa-lima', { available: true, reason: undefined })
    configureMockSession({ signedIn: true, callsDisabled: true })
    const r2 = renderAt('/restaurants/branch-casa-lima')
    const notice2 = await screen.findByTestId('restaurant-calls-disabled-notice')
    expect(notice2).toHaveTextContent('Calls to real restaurants are switched off for now.')
    expect(within(notice2).getByRole('link', { name: 'Try a demo call' })).toHaveAttribute(
      'href',
      '/demo',
    )
    r2.unmount()

    // Not shown when calls are available
    configureMockSession({ signedIn: true, callsDisabled: false })
    const r3 = renderAt('/restaurants/branch-casa-lima')
    expect(await screen.findByText('Casa Lima')).toBeInTheDocument()
    expect(screen.queryByTestId('restaurant-calls-disabled-notice')).not.toBeInTheDocument()
    r3.unmount()
  })

  it('helps visitors without a code on /demo jump to the visible phone-in block with tel: links', async () => {
    const user = userEvent.setup()
    configureMockSession({ signedIn: false })

    renderAt('/demo')
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Try a live demo call' }),
    ).toBeInTheDocument()

    // Phone-in block is visible BEFORE entering any code and shows tel: links
    const phoneInSection = screen.getByRole('region', {
      name: 'Or ring us and play the restaurant.',
    })
    expect(
      within(phoneInSection).getByRole('link', { name: '+44 141 673 6572 (UK)' }),
    ).toHaveAttribute('href', 'tel:+441416736572')
    expect(
      within(phoneInSection).getByRole('link', { name: '+1 656 219 4594 (US)' }),
    ).toHaveAttribute('href', 'tel:+16562194594')

    // Under the code field, visitor without a code sees the plain-English note and jump link
    const codeSection = screen.getByRole('region', { name: 'Step 1: Enter the demo access code' })
    expect(
      within(codeSection).getByText(
        'No code? You can ring us instead and play the restaurant. No code needed.',
      ),
    ).toBeInTheDocument()

    const jumpLink = within(codeSection).getByRole('link', { name: 'See our phone numbers' })
    expect(jumpLink).toHaveAttribute('href', '#demo-phone-in-heading')

    await user.click(jumpLink)
    expect(
      screen.getByRole('heading', { level: 2, name: 'Or ring us and play the restaurant.' }),
    ).toHaveFocus()
  })
})

describe('#33 Restaurant page never claims nobody has reported a problem', () => {
  it('uses Report an error heading, omits any empty claim, and keeps form working when branch.corrections is empty', async () => {
    const user = userEvent.setup()
    renderAt('/restaurants/branch-casa-lima')

    expect(await screen.findByText('Casa Lima')).toBeInTheDocument()

    const reportSection = screen.getByRole('region', { name: 'Report an error' })
    expect(within(reportSection).getByRole('heading', { level: 2, name: 'Report an error' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { level: 2, name: 'Community corrections' })).not.toBeInTheDocument()
    expect(
      within(reportSection).getByText(
        'Reports go to the CallAhead team. They are not shown on this page.',
      ),
    ).toBeInTheDocument()
    expect(screen.queryByText(/No community corrections/i)).not.toBeInTheDocument()
    expect(within(reportSection).queryByRole('list')).not.toBeInTheDocument()

    // Submit a report and verify confirmation does not claim it will appear on the page
    await user.click(within(reportSection).getByRole('button', { name: 'Report an error' }))
    const form = within(reportSection).getByRole('form', { name: 'Report an error' })
    await user.type(within(form).getByLabelText('What is wrong?'), 'Entrance step is now gone.')
    await user.click(within(form).getByRole('button', { name: 'Send report' }))

    const confirmation = await within(reportSection).findByText(
      'Thank you. We will read your report.',
    )
    expect(confirmation).toBeInTheDocument()
    expect(confirmation.textContent?.toLowerCase()).not.toMatch(/appear|shown|listed|published/)
    expect(screen.queryByText('Entrance step is now gone.')).not.toBeInTheDocument()
  })

  it('keeps Community corrections heading and list with the team note when branch.corrections is not empty', async () => {
    renderAt('/restaurants/branch-oliveira')

    expect(await screen.findByText('Taberna Oliveira')).toBeInTheDocument()

    const communitySection = screen.getByRole('region', { name: 'Community corrections' })
    expect(
      within(communitySection).getByRole('heading', { level: 2, name: 'Community corrections' }),
    ).toBeInTheDocument()
    expect(
      within(communitySection).getByText(/portable ramp was quickly placed/i),
    ).toBeInTheDocument()
    expect(
      within(communitySection).getByText(
        'Reports go to the CallAhead team. They are not shown on this page.',
      ),
    ).toBeInTheDocument()
    expect(
      within(communitySection).getByRole('button', { name: 'Report an error' }),
    ).toBeInTheDocument()
  })

  it('removes evidenceCommunityEmpty and contains no em-dashes in en-GB copy', () => {
    expect('evidenceCommunityEmpty' in enGB.restaurant).toBe(false)
    const allCopy = JSON.stringify(enGB)
    expect(allCopy).not.toContain('\u2014')
    expect(allCopy).not.toMatch(/No community corrections/i)
  })
})
