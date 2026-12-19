import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { App, createAppQueryClient } from '../src/app/App'

function renderAt(path: string) {
  return render(<App queryClient={createAppQueryClient()} initialEntries={[path]} />)
}

describe('Website check screen and app routes', () => {
  it('renders Casa Lima with required warning, PDF source page, PDF text dialog, and evidence groups in order', async () => {
    const user = userEvent.setup()
    renderAt('/restaurants/branch-casa-lima')

    expect(await screen.findByText('Casa Lima')).toBeInTheDocument()
    expect(screen.getByText('Guide found')).toBeInTheDocument()

    // Required SPEC section 13 warning word for word.
    expect(
      screen.getByText(
        'Information from phone calls and websites can be wrong or out of date, and staff may not know the full kitchen process. Confirm your allergy with staff before ordering.',
      ),
    ).toBeInTheDocument()

    // Evidence headings in required order: Website, Staff reports, Community corrections, Google listing.
    const headings = screen.getAllByRole('heading', { level: 2 }).map((el) => el.textContent)
    const websiteIdx = headings.indexOf('Website')
    const staffIdx = headings.indexOf('Staff reports')
    const communityIdx = headings.indexOf('Community corrections')
    const googleIdx = headings.indexOf('Google listing')

    expect(websiteIdx).toBeGreaterThanOrEqual(0)
    expect(staffIdx).toBeGreaterThan(websiteIdx)
    expect(communityIdx).toBeGreaterThan(staffIdx)
    expect(googleIdx).toBeGreaterThan(communityIdx)

    // Claim includes PDF page source link.
    expect(screen.getByRole('link', { name: /View source \(Page 2\)/i })).toHaveAttribute(
      'href',
      'https://casalima.example.com/allergens.pdf',
    )

    // Required Google listing disclaimer word for word.
    expect(
      screen.getByText('From the Google listing. Not checked by CallAhead.'),
    ).toBeInTheDocument()

    // Read the PDF as text opens accessible dialog with extracted pages.
    await user.click(screen.getByRole('button', { name: /Read the PDF as text/i }))
    const dialog = screen.getByRole('dialog', { name: 'Allergen PDF text' })
    expect(within(dialog).getByText('Page 2')).toBeInTheDocument()
    expect(within(dialog).getByText(/Tarte de amendoa e amendoim/i)).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    // Report an error button announces coming soon.
    await user.click(screen.getByRole('button', { name: 'Report an error' }))
    expect(screen.getByText(/Reporting an error is coming soon/i)).toBeInTheDocument()

    // Choose questions link points to ask route.
    expect(screen.getByRole('link', { name: /Choose questions/i })).toHaveAttribute(
      'href',
      '/restaurants/branch-casa-lima/ask',
    )
  })

  it('shows conflicting reports side by side under Reports differ on Taberna Oliveira', async () => {
    renderAt('/restaurants/branch-oliveira')

    expect(await screen.findByText('Taberna Oliveira')).toBeInTheDocument()
    expect(screen.getByText('No guide found')).toBeInTheDocument()
    expect(
      screen.getByRole('heading', { name: /Reports differ: Step-free route to a table/i }),
    ).toBeInTheDocument()
    expect(screen.getByText(/flat, step-free entrance/i)).toBeInTheDocument()
    expect(screen.getByText(/4 cm lip/i)).toBeInTheDocument()
  })

  it('shows May be out of date for reports older than 90 days and neutral illustration when no photo', async () => {
    renderAt('/restaurants/branch-tejo')

    expect(await screen.findByText('Marisqueira Tejo')).toBeInTheDocument()
    expect(screen.getByText("Couldn't check")).toBeInTheDocument()
    expect(screen.getByText('May be out of date')).toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'Illustration for Marisqueira Tejo' })).toBeInTheDocument()
  })

  it('keeps Choose questions available when no website is listed and shows Staff unsure', async () => {
    renderAt('/restaurants/branch-chiado')

    expect(await screen.findByText('Bistro Chiado')).toBeInTheDocument()
    expect(screen.getAllByText('No website listed').length).toBeGreaterThanOrEqual(1)
    expect(screen.getByText('Staff unsure')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Choose questions/i })).toBeInTheDocument()
  })

  it('starts a website check (202) from not_checked and polls until resolved', async () => {
    const user = userEvent.setup()
    renderAt('/restaurants/branch-principe')

    expect(await screen.findByText('Cantina Principe')).toBeInTheDocument()
    expect(screen.getByText('Not checked yet')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Check website' }))
    expect(await screen.findByText('Checking website')).toBeInTheDocument()

    // Polling with increasing delay (1s -> 2s) resolves to Guide found with the claim.
    expect(await screen.findByText('Guide found', {}, { timeout: 6000 })).toBeInTheDocument()
    expect(screen.getByText(/Sesame tahini/i)).toBeInTheDocument()
  })

  it('moves focus to the new h1 on route change and renders placeholder and not-found routes', async () => {
    const user = userEvent.setup()
    renderAt('/')

    const casaLink = await screen.findByRole('link', { name: /Casa Lima/i })
    await user.click(casaLink)

    await waitFor(() => {
      const heading = screen.getByRole('heading', { level: 1 })
      expect(heading).toHaveTextContent('Casa Lima')
      expect(heading).toHaveFocus()
    })

    // Navigate to placeholder Ask route via Choose questions.
    await user.click(screen.getByRole('link', { name: /Choose questions/i }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Ask the restaurant' })).toBeInTheDocument()
    expect(screen.getByText('Not built yet.')).toBeInTheDocument()
  })

  it('renders not-found screen for unknown paths', () => {
    renderAt('/no-such-route')
    expect(screen.getByRole('heading', { level: 1, name: 'Page not found' })).toBeInTheDocument()
  })
})
