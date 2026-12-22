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
  it('shows Demo in desktop and mobile navigation with a different icon from Calls, and keeps the tab bar on /demo', async () => {
    // 1. Guest on Explore
    configureMockSession({ signedIn: false })
    const guestRun = renderAt('/')
    expect(await screen.findByRole('link', { name: /Casa Lima/i })).toBeInTheDocument()
    const guestDesktopNav = screen.getByRole('navigation', { name: 'Primary navigation' })
    const desktopCallsLink = within(guestDesktopNav).getByRole('link', { name: 'Calls' })
    const desktopDemoLink = within(guestDesktopNav).getByRole('link', { name: 'Demo' })
    expect(desktopDemoLink).toHaveAttribute('href', '/demo')
    expect(desktopDemoLink.querySelector('svg')?.innerHTML).toBeTruthy()
    expect(desktopDemoLink.querySelector('svg')?.innerHTML).not.toBe(
      desktopCallsLink.querySelector('svg')?.innerHTML,
    )

    const guestMobileNav = screen.getByRole('navigation', { name: 'Bottom navigation' })
    expect(within(guestMobileNav).getAllByRole('link')).toHaveLength(4)
    const mobileCallsLink = within(guestMobileNav).getByRole('link', { name: 'Calls' })
    const mobileDemoLink = within(guestMobileNav).getByRole('link', { name: 'Demo' })
    expect(mobileDemoLink).toHaveAttribute('href', '/demo')
    expect(mobileDemoLink.querySelector('svg')?.innerHTML).toBeTruthy()
    expect(mobileDemoLink.querySelector('svg')?.innerHTML).not.toBe(
      mobileCallsLink.querySelector('svg')?.innerHTML,
    )
    guestRun.unmount()

    // 2. Signed-in regular user
    configureMockSession({ signedIn: true, isDemo: false, email: 'diner@example.com' })
    const userRun = renderAt('/')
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

    // 4. Tab bar stays visible on /demo itself (top-level path)
    configureMockSession({ signedIn: false })
    const onDemoRun = renderAt('/demo')
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Try a live demo call' }),
    ).toBeInTheDocument()
    const demoPageMobileNav = screen.getByRole('navigation', { name: 'Bottom navigation' })
    expect(within(demoPageMobileNav).getAllByRole('link')).toHaveLength(4)
    expect(within(demoPageMobileNav).getByRole('link', { name: 'Demo' })).toHaveAttribute(
      'aria-current',
      'page',
    )
    onDemoRun.unmount()
  })

  it('shows the Explore demo sentence below Find a restaurant as a text link for guests and demo sessions, and hides it for signed-in users', async () => {
    const expectedText = 'Try a demo call and play the restaurant on your own phone.'

    // Guest sees it below #find-restaurant, as a plain paragraph with an inline text link (not a box/button)
    configureMockSession({ signedIn: false })
    const guestRun = renderAt('/')
    const guestCallout = await screen.findByTestId('explore-demo-callout')
    const findButton = screen.getByRole('button', { name: 'Find a restaurant' })
    expect(
      Boolean(findButton.compareDocumentPosition(guestCallout) & Node.DOCUMENT_POSITION_FOLLOWING),
    ).toBe(true)
    expect(guestCallout.tagName).toBe('P')
    expect(guestCallout).not.toHaveClass('ca-card')
    expect(guestCallout).toHaveTextContent(expectedText)
    const guestLink = within(guestCallout).getByRole('link', { name: 'Try a demo call' })
    expect(guestLink).toHaveAttribute('href', '/demo')
    expect(guestLink).not.toHaveClass('bg-surface')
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
    expect(
      within(blocker).getByText('Calls to real restaurants are switched off for now.'),
    ).toBeInTheDocument()
    expect(within(blocker).getByRole('link', { name: 'Try a demo call' })).toHaveAttribute(
      'href',
      '/demo',
    )
    // Signing in does not help when calls are disabled, so Sign in must NOT be shown.
    expect(within(blocker).queryByRole('link', { name: 'Sign in' })).not.toBeInTheDocument()
    expect(within(blocker).queryByText(/need to sign in/i)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Review and call' })).toBeDisabled()
  })

  it.each([
    {
      reason: 'do_not_call' as const,
      expectedMessage: 'This restaurant has asked not to receive calls from CallAhead.',
      expectDemoLink: true,
    },
    {
      reason: 'unsupported_country' as const,
      expectedMessage: 'Calls to restaurants in this country are not supported yet.',
      expectDemoLink: true,
    },
    {
      reason: 'no_phone_number' as const,
      expectedMessage: 'This restaurant does not have a phone number listed.',
      expectDemoLink: true,
    },
    {
      reason: 'details_unavailable' as const,
      expectedMessage: "We can't call this restaurant right now. Try again later.",
      expectDemoLink: false,
    },
  ])(
    'never sends a guest to sign in on Ask when branch calling reason is $reason',
    async ({ reason, expectedMessage, expectDemoLink }) => {
      configureMockSession({ signedIn: false })
      configureMockBranchCalling('branch-casa-lima', {
        available: false,
        reason,
      })

      renderAt('/restaurants/branch-casa-lima/ask')

      const blocker = await screen.findByRole('region', {
        name: 'Calling is not available right now',
      })
      expect(within(blocker).getByText(expectedMessage)).toBeInTheDocument()
      expect(within(blocker).queryByRole('link', { name: 'Sign in' })).not.toBeInTheDocument()
      expect(within(blocker).queryByText(/need to sign in/i)).not.toBeInTheDocument()

      if (expectDemoLink) {
        expect(within(blocker).getByRole('link', { name: 'Try a demo call' })).toHaveAttribute(
          'href',
          '/demo',
        )
      } else {
        expect(
          within(blocker).queryByRole('link', { name: 'Try a demo call' }),
        ).not.toBeInTheDocument()
      }
      expect(screen.getByRole('button', { name: 'Review and call' })).toBeDisabled()
    },
  )

  it('keeps demo-session Ask text and button wording aligned whether calls are on or off', async () => {
    configureMockSession({ signedIn: true, userId: DEMO_MOCK_USER_ID, email: null, isDemo: true })

    // Calls off
    configureMockBranchCalling('branch-casa-lima', { available: false, reason: 'calls_disabled' })
    const r1 = renderAt('/restaurants/branch-casa-lima/ask')
    const blocker1 = await screen.findByRole('region', {
      name: 'Calling is not available right now',
    })
    expect(blocker1).toHaveTextContent(/Try a demo call/i)
    expect(blocker1).not.toHaveTextContent(/open the Demo page/i)
    expect(within(blocker1).getAllByRole('link', { name: 'Try a demo call' })).toHaveLength(1)
    expect(within(blocker1).queryByRole('link', { name: 'Open Demo page' })).not.toBeInTheDocument()
    r1.unmount()

    // Calls on
    configureMockBranchCalling('branch-casa-lima', { available: true, reason: undefined })
    const r2 = renderAt('/restaurants/branch-casa-lima/ask')
    const blocker2 = await screen.findByRole('region', {
      name: 'Calling is not available right now',
    })
    expect(blocker2).toHaveTextContent(/Try a demo call/i)
    expect(blocker2).not.toHaveTextContent(/open the Demo page/i)
    expect(within(blocker2).getByRole('link', { name: 'Try a demo call' })).toHaveAttribute(
      'href',
      '/demo',
    )
    expect(within(blocker2).queryByRole('link', { name: 'Open Demo page' })).not.toBeInTheDocument()
    r2.unmount()
  })

  it('shows Try a demo call and updated copy on Ask when session, branch, or submit reports calls_disabled', async () => {
    // 1. Session calls_disabled
    configureMockSession({ signedIn: true, callsDisabled: true })
    const r1 = renderAt('/restaurants/branch-casa-lima/ask')
    const blocker1 = await screen.findByRole('region', { name: 'Calling is not available right now' })
    expect(
      within(blocker1).getByText('Calls to real restaurants are switched off for now.'),
    ).toBeInTheDocument()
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
    expect(
      within(blocker2).getByText('Calls to real restaurants are switched off for now.'),
    ).toBeInTheDocument()
    expect(within(blocker2).getByRole('link', { name: 'Try a demo call' })).toHaveAttribute(
      'href',
      '/demo',
    )
    r2.unmount()

    // 3. Submit-time 503 calls_disabled shows updated startCallsDisabled copy and Try a demo call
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
    expect(
      within(alert).getByText('Calls to real restaurants are switched off for now.'),
    ).toBeInTheDocument()
    expect(within(alert).getByRole('link', { name: 'Try a demo call' })).toHaveAttribute(
      'href',
      '/demo',
    )
    r3.unmount()
  })

  it('replaces Call Ahead with Try a demo call and one plain secondary line on WebsiteCheckScreen when calls are off (no amber box, one primary button)', async () => {
    configureMockSession({ signedIn: false })
    configureMockBranchCalling('branch-casa-lima', {
      available: false,
      reason: 'calls_disabled',
    })

    const r1 = renderAt('/restaurants/branch-casa-lima')
    const note1 = await screen.findByTestId('restaurant-calls-disabled-note')
    expect(note1).toHaveTextContent('Calls to real restaurants are switched off for now.')
    expect(note1).not.toHaveClass('bg-unknown')
    expect(note1).not.toHaveClass('border')
    expect(note1).not.toHaveClass('border-2')
    expect(screen.queryByTestId('restaurant-calls-disabled-notice')).not.toBeInTheDocument()

    // Sticky button becomes Try a demo call -> /demo, and Call Ahead is absent (one primary button on page)
    const demoLinks1 = screen.getAllByRole('link', { name: /Try a demo call/i })
    expect(demoLinks1).toHaveLength(1)
    expect(demoLinks1[0]).toHaveAttribute('href', '/demo')
    expect(screen.queryByRole('link', { name: /Call Ahead/i })).not.toBeInTheDocument()
    const main1 = screen.getByRole('main')
    expect(main1.querySelectorAll('a.bg-action, button.bg-action')).toHaveLength(1)
    r1.unmount()

    // Also when session reports calls_disabled
    configureMockBranchCalling('branch-casa-lima', { available: true, reason: undefined })
    configureMockSession({ signedIn: true, callsDisabled: true })
    const r2 = renderAt('/restaurants/branch-casa-lima')
    const note2 = await screen.findByTestId('restaurant-calls-disabled-note')
    expect(note2).toHaveTextContent('Calls to real restaurants are switched off for now.')
    expect(screen.getByRole('link', { name: /Try a demo call/i })).toHaveAttribute('href', '/demo')
    expect(screen.queryByRole('link', { name: /Call Ahead/i })).not.toBeInTheDocument()
    r2.unmount()

    // Restores Call Ahead and hides note when calls are available
    configureMockSession({ signedIn: true, callsDisabled: false })
    const r3 = renderAt('/restaurants/branch-casa-lima')
    expect(await screen.findByText('Casa Lima')).toBeInTheDocument()
    expect(screen.queryByTestId('restaurant-calls-disabled-note')).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Call Ahead/i })).toHaveAttribute(
      'href',
      '/restaurants/branch-casa-lima/ask',
    )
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
    const phoneInSection = await screen.findByRole('region', {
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

describe('#33 Restaurant page never claims nobody has reported a problem and uses accurate report copy', () => {
  it('uses Report an error heading, omits any empty claim, and uses the no-corrections sentence when branch.corrections is empty', async () => {
    const user = userEvent.setup()
    renderAt('/restaurants/branch-casa-lima')

    expect(await screen.findByText('Casa Lima')).toBeInTheDocument()
    expect(
      screen.getByText('No phone answers have been shared for this restaurant yet.'),
    ).toBeInTheDocument()

    const reportSection = screen.getByRole('region', { name: 'Report an error' })
    expect(
      within(reportSection).getByRole('heading', { level: 2, name: 'Report an error' }),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('heading', { level: 2, name: 'Community corrections' }),
    ).not.toBeInTheDocument()
    expect(
      within(reportSection).getByText(
        'Reports go to the CallAhead team. They are not shown on this page.',
      ),
    ).toBeInTheDocument()
    expect(
      within(reportSection).queryByText(/We only show a report here after we have checked it/i),
    ).not.toBeInTheDocument()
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

  it('keeps Community corrections heading and uses the checked-reports sentence when branch.corrections is not empty', async () => {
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
        'New reports go to the CallAhead team. We only show a report here after we have checked it.',
      ),
    ).toBeInTheDocument()
    expect(
      within(communitySection).queryByText(/They are not shown on this page/i),
    ).not.toBeInTheDocument()
    expect(
      within(communitySection).getByRole('button', { name: 'Report an error' }),
    ).toBeInTheDocument()
  })

  it('keeps required en-GB copy exact and contains no em-dashes', () => {
    expect('evidenceCommunityEmpty' in enGB.restaurant).toBe(false)
    expect(enGB.ask.startCallsDisabled).toBe('Calls to real restaurants are switched off for now.')
    expect(enGB.restaurant.evidenceStaffEmpty).toBe(
      'No phone answers have been shared for this restaurant yet.',
    )
    expect(enGB.restaurant.reportErrorTeamNote).toBe(
      'Reports go to the CallAhead team. They are not shown on this page.',
    )
    expect(enGB.restaurant.reportErrorTeamNoteWithCorrections).toBe(
      'New reports go to the CallAhead team. We only show a report here after we have checked it.',
    )
    const allCopy = JSON.stringify(enGB)
    expect(allCopy).not.toContain('\u2014')
    expect(allCopy).not.toMatch(/No community corrections/i)
  })
})
