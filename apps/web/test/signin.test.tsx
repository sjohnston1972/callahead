import { API_BASE } from '@callahead/contract'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { buildSignInPath, getCsrfToken, parseReturnTo } from '../src/api'
import { App, createAppQueryClient } from '../src/app/App'
import {
  configureMockSession,
  getLatestMockMagicLinkToken,
} from '../src/mocks/handlers'

function renderAt(path: string, client = createAppQueryClient()) {
  return {
    client,
    ...render(<App queryClient={client} initialEntries={[path]} />),
  }
}

describe('Sign-in, returnTo validation, and header account state', () => {
  it('validates returnTo strictly with LocalPathSchema and rejects external or protocol-relative paths', () => {
    expect(parseReturnTo('/restaurants/branch-casa-lima/ask')).toBe(
      '/restaurants/branch-casa-lima/ask',
    )
    expect(parseReturnTo('//evil.example/steal')).toBe('/')
    expect(parseReturnTo('/\\evil.example')).toBe('/')
    expect(parseReturnTo('https://evil.example/phish')).toBe('/')
    expect(parseReturnTo('/sign-in')).toBe('/')
    expect(parseReturnTo(null)).toBe('/')
    expect(buildSignInPath('/calls')).toBe('/sign-in?returnTo=%2Fcalls')
    expect(buildSignInPath('/')).toBe('/sign-in')
  })

  it('shows signed-in user in the header and Sign out clears private caches, CSRF token, and returns to Explore', async () => {
    const user = userEvent.setup()
    const { client } = renderAt('/calls')

    // Signed in by default in mocks: header clearly displays who is signed in + Sign out.
    const accountBar = await screen.findByTestId('header-account')
    expect(within(accountBar).getByText('Signed in as diner@example.com')).toBeInTheDocument()
    const signOutBtn = within(accountBar).getByRole('button', { name: 'Sign out' })

    // Calls list loaded into private cache.
    expect(await screen.findByText('Casa Lima')).toBeInTheDocument()
    expect(getCsrfToken()).not.toBeNull()

    await user.click(signOutBtn)

    // Returns to Explore, shows guest state in header, and wipes private caches.
    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1, name: 'Explore' })).toBeInTheDocument()
    })
    await waitFor(() => {
      expect(within(screen.getByTestId('header-account')).getByText('Not signed in')).toBeInTheDocument()
    })
    expect(
      within(screen.getByTestId('header-account')).getByRole('link', { name: 'Sign in' }),
    ).toBeInTheDocument()
    expect(client.getQueriesData({ queryKey: ['calls'] })).toHaveLength(0)
    expect(client.getQueriesData({ queryKey: ['preferences'] })).toHaveLength(0)
  })

  it('sends magic link (202), never reveals account existence, enforces resend wait, and returns to returnTo on session check without auto-starting actions', async () => {
    const user = userEvent.setup()
    configureMockSession({ signedIn: false })

    renderAt('/sign-in?returnTo=%2Frestaurants%2Fbranch-casa-lima%2Fask')

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Sign in' }),
    ).toBeInTheDocument()

    // Invalid email validation
    await user.click(screen.getByRole('button', { name: 'Send sign-in link' }))
    expect(await screen.findByText('Enter a valid email address.')).toBeInTheDocument()

    // Valid email sends POST /auth/magic-link -> 202 -> Check your email screen
    await user.type(screen.getByLabelText('Email address'), 'new-diner@example.com')
    await user.click(screen.getByRole('button', { name: 'Send sign-in link' }))

    expect(
      await screen.findByRole('heading', { level: 2, name: 'Check your email' }),
    ).toBeInTheDocument()
    expect(
      screen.getByText(/If new-diner@example\.com can receive sign-in links/i),
    ).toBeInTheDocument()
    expect(screen.getByText(/works once and lasts for 15 minutes/i)).toBeInTheDocument()

    // Resend button is disabled briefly during cooldown, then becomes enabled
    const resendBtn = screen.getByRole('button', { name: /Send link again/i })
    expect(resendBtn).toBeDisabled()
    await waitFor(() => expect(resendBtn).toBeEnabled(), { timeout: 3000 })

    // Checking status before verifying stays on screen with clear note
    await user.click(screen.getByRole('button', { name: 'I have signed in' }))
    expect(await screen.findByText(/You are not signed in yet/i)).toBeInTheDocument()

    // Simulate server two-step magic link: GET renders HTML without consuming, POST consumes and redirects 303
    const token = getLatestMockMagicLinkToken()
    expect(token).not.toBeNull()
    const getVerifyRes = await fetch(
      `${API_BASE}/auth/verify?token=${encodeURIComponent(token ?? '')}`,
    )
    expect(getVerifyRes.status).toBe(200)
    expect(getVerifyRes.headers.get('content-type')).toContain('text/html')

    // GET alone must NOT sign the user in (mail scanners prefetch GET)
    await user.click(screen.getByRole('button', { name: 'I have signed in' }))
    expect(await screen.findByText(/You are not signed in yet/i)).toBeInTheDocument()

    // POST consumes the single-use token and returns 303 redirect to returnTo
    const postVerifyRes = await fetch(
      `${API_BASE}/auth/verify?token=${encodeURIComponent(token ?? '')}`,
      { method: 'POST', redirect: 'manual' },
    )
    expect(postVerifyRes.status).toBe(303)
    expect(postVerifyRes.headers.get('location')).toBe('/restaurants/branch-casa-lima/ask')

    // Reusing the same token must fail (single-use -> 403)
    const reuseRes = await fetch(
      `${API_BASE}/auth/verify?token=${encodeURIComponent(token ?? '')}`,
      { method: 'POST', redirect: 'manual' },
    )
    expect(reuseRes.status).toBe(403)

    // Now clicking "I have signed in" reads GET /session and returns to Ask WITHOUT starting a call
    await user.click(screen.getByRole('button', { name: 'I have signed in' }))
    // Lands on the loaded Ask form (Review call details), NOT Live call
    expect(await screen.findByRole('button', { name: 'Review call details' })).toBeEnabled()
    expect(
      screen.getByRole('heading', { level: 1, name: /Ask the restaurant/i }),
    ).toBeInTheDocument()
    expect(
      within(screen.getByTestId('header-account')).getByText('Signed in as new-diner@example.com'),
    ).toBeInTheDocument()
  })

  it('warns on Ask before leaving to sign in and preserves chosen topics in memory', async () => {
    const user = userEvent.setup()
    configureMockSession({ signedIn: false })

    // Start from Explore with Peanuts chosen, navigate to Casa Lima -> Ask
    renderAt('/')
    await screen.findByRole('link', { name: /Casa Lima/i })

    await user.click(screen.getByRole('button', { name: 'Choose topics' }))
    const dialog = screen.getByRole('dialog', { name: 'Choose topics of interest' })
    await user.click(within(dialog).getByLabelText('Peanuts'))
    await user.click(within(dialog).getByRole('button', { name: 'Apply' }))

    await user.click(await screen.findByRole('link', { name: /Casa Lima/i }))
    await user.click(await screen.findByRole('link', { name: /Choose questions/i }))

    expect(
      await screen.findByText(/may need to choose them again after signing in/i),
    ).toBeInTheDocument()
    const main = screen.getByRole('main')
    const signInLink = within(main).getByRole('link', { name: 'Sign in' })
    expect(signInLink).toHaveAttribute(
      'href',
      '/sign-in?returnTo=%2Frestaurants%2Fbranch-casa-lima%2Fask',
    )

    // Go to sign-in, sign in, and return to Ask: Peanuts is preserved in memory!
    await user.click(signInLink)
    await user.type(await screen.findByLabelText('Email address'), 'diner@example.com')
    await user.click(screen.getByRole('button', { name: 'Send sign-in link' }))
    await screen.findByRole('heading', { level: 2, name: 'Check your email' })

    const token = getLatestMockMagicLinkToken()
    await fetch(`${API_BASE}/auth/verify?token=${encodeURIComponent(token ?? '')}`, {
      method: 'POST',
      redirect: 'manual',
    })
    await user.click(screen.getByRole('button', { name: 'I have signed in' }))

    expect(
      await screen.findByRole('heading', { level: 1, name: /Ask the restaurant/i }),
    ).toBeInTheDocument()
    expect(screen.getByLabelText(/^Peanuts/i)).toBeChecked()
  })
})
