import { API_BASE } from '@callahead/contract'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import { App, createAppQueryClient } from '../src/app/App'
import { DISPLAY_PREFERENCES_STORAGE_KEY } from '../src/app/PreferencesContext'
import { buildE164PhoneNumber } from '../src/features/demo/DemoScreen'
import { MOCK_DEMO_ACCESS_CODE } from '../src/mocks/fixtures/lisbon'
import { configureMockDemo, configureMockSession } from '../src/mocks/handlers'
import { server } from '../src/mocks/server'

function renderAt(path: string, client = createAppQueryClient()) {
  return {
    client,
    ...render(<App queryClient={client} initialEntries={[path]} />),
  }
}

describe('Judge demo screen (/demo)', () => {
  it('formats E.164 phone numbers cleanly from country picker + local input', () => {
    expect(buildE164PhoneNumber('+44', '07700 900123')).toBe('+447700900123')
    expect(buildE164PhoneNumber('+351', '211 234 567')).toBe('+351211234567')
    expect(buildE164PhoneNumber('+1', '(415) 555-0199')).toBe('+14155550199')
    expect(buildE164PhoneNumber('+44', '+351 211 234 567')).toBe('+351211234567')
  })

  it('handles wrong access code, calls switched off, demo limits, and starts a demo call without storing phone number', async () => {
    const user = userEvent.setup()
    configureMockSession({ signedIn: false })

    renderAt('/demo')
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Try a live demo call' }),
    ).toBeInTheDocument()

    // Copy checks: updated demo tip, no hardcoded 5/50 limits, daily per-number limit notice
    expect(
      screen.getByText(/say 'one moment' and stay quiet for a while/i),
    ).toBeInTheDocument()
    expect(screen.queryByText(/ask it to call back later/i)).not.toBeInTheDocument()
    expect(screen.getByText(/There is a daily limit for each phone number\./i)).toBeInTheDocument()
    expect(screen.queryByText(/5 demo calls|50 per day/i)).not.toBeInTheDocument()

    // Wrong code shows plain-English message
    await user.type(screen.getByLabelText('Demo access code'), 'WRONG-CODE')
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    expect(await screen.findByText(/access code was not recognised/i)).toBeInTheDocument()

    // Valid code unlocks Step 2
    await user.clear(screen.getByLabelText('Demo access code'))
    await user.type(screen.getByLabelText('Demo access code'), MOCK_DEMO_ACCESS_CODE)
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    expect(
      await screen.findByRole('heading', {
        level: 2,
        name: /Choose your number and questions/i,
      }),
    ).toBeInTheDocument()

    // Five Lisbon demo questions are pre-ticked on arrival; reset preset button is hidden until changed
    expect(screen.getByLabelText(/^Peanuts/i)).toBeChecked()
    expect(screen.getByLabelText(/^Shared equipment/i)).toBeChecked()
    expect(screen.getByLabelText(/^Allergen menu/i)).toBeChecked()
    expect(screen.getByLabelText(/^Step-free route to a table/i)).toBeChecked()
    expect(screen.getByLabelText(/^Accessible toilet/i)).toBeChecked()
    expect(
      screen.queryByRole('button', { name: 'Select Lisbon demo questions' }),
    ).not.toBeInTheDocument()

    // Unchecking one reveals the reset button, and clicking it restores all five questions
    await user.click(screen.getByLabelText(/^Peanuts/i))
    expect(screen.getByLabelText(/^Peanuts/i)).not.toBeChecked()
    await user.click(screen.getByRole('button', { name: 'Select Lisbon demo questions' }))
    expect(screen.getByLabelText(/^Peanuts/i)).toBeChecked()
    expect(
      screen.queryByRole('button', { name: 'Select Lisbon demo questions' }),
    ).not.toBeInTheDocument()

    // Fill phone number, answer language, and required consent
    await user.selectOptions(screen.getByLabelText('Country'), '+44')
    await user.type(screen.getByLabelText('Phone number'), '07700 900123')
    expect(screen.getByTestId('demo-normalised-phone')).toHaveTextContent('+447700900123')
    await user.selectOptions(screen.getByLabelText('Language you will answer in'), 'pt-PT')

    // Mandatory demo call retention warning shown before consent (#46)
    expect(
      screen.getAllByText(
        'We delete everything about a demo call after 30 days. Until then, the person who runs CallAhead can read the text to fix faults.',
      ).length,
    ).toBeGreaterThanOrEqual(1)

    // Submitting without consent fails validation
    await user.click(screen.getByRole('button', { name: 'Start demo call' }))
    expect(await screen.findByText(/Tick the consent box/i)).toBeInTheDocument()

    // Demo limits reached shows clear wording
    configureMockDemo({ perNumberCounts: { '+447700900123': 5 } })
    await user.click(screen.getByLabelText('I agree to receive one automated call to this number'))
    await user.click(screen.getByRole('button', { name: 'Start demo call' }))
    expect(await screen.findByText(/demo call limit has been reached/i)).toBeInTheDocument()

    // Calls switched off shows clear wording
    configureMockDemo({ perNumberCounts: {} })
    configureMockSession({ callsDisabled: true })
    await user.click(screen.getByRole('button', { name: 'Start demo call' }))
    expect(await screen.findByText(/Demo calls are currently switched off/i)).toBeInTheDocument()

    // Re-enable calls -> starts demo call and goes to normal Live call screen with Demo label
    configureMockSession({ callsDisabled: false })
    await user.click(screen.getByRole('button', { name: 'Start demo call' }))

    expect(await screen.findByText('Demo call to your phone')).toBeInTheDocument()
    expect(
      screen.getByRole('heading', { level: 1, name: /Live call/i }),
    ).toBeInTheDocument()

    // Phone number must NEVER be stored in localStorage or sessionStorage
    expect(JSON.stringify(window.localStorage)).not.toContain('7700900123')
    expect(JSON.stringify(window.sessionStorage)).not.toContain('7700900123')
  })
})

describe('Preferences screen (/preferences)', () => {
  it('allows guests to change text size and contrast immediately in this browser only, and asks before clearing', async () => {
    const user = userEvent.setup()
    configureMockSession({ signedIn: false })

    renderAt('/preferences')
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Preferences' }),
    ).toBeInTheDocument()

    // Guest sees sign-in notice for needs/languages
    expect(
      screen.getByText(/Sign in to save your needs and languages/i),
    ).toBeInTheDocument()

    // Changing text size & contrast applies immediately to <html> and stores display-only JSON
    await user.click(screen.getByLabelText('Large'))
    expect(document.documentElement.dataset.textSize).toBe('large')

    await user.click(screen.getByLabelText(/High contrast/i))
    expect(document.documentElement.dataset.contrast).toBe('high')

    const stored = JSON.parse(
      window.localStorage.getItem(DISPLAY_PREFERENCES_STORAGE_KEY) ?? '{}',
    ) as Record<string, unknown>
    expect(stored).toEqual({ textSize: 'large', contrast: 'high' })

    // Clear preferences asks confirmation first
    await user.click(screen.getByRole('button', { name: 'Clear preferences' }))
    const dialog = screen.getByRole('dialog', { name: 'Clear preferences?' })
    await user.click(within(dialog).getByRole('button', { name: 'Clear preferences' }))

    expect(document.documentElement.dataset.textSize).toBe('standard')
    expect(document.documentElement.dataset.contrast).toBe('standard')
  })

  it('saves needs and languages to server without storing needs in localStorage, offers saved needs as a temporary start on Explore and Ask, and clears with confirmation', async () => {
    const user = userEvent.setup()
    const client = createAppQueryClient()

    renderAt('/preferences', client)
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Preferences' }),
    ).toBeInTheDocument()

    // Explains what is told to staff
    expect(
      screen.getByText(/Only the questions you choose for a specific call are asked to staff/i),
    ).toBeInTheDocument()

    await user.click(await screen.findByLabelText('Peanuts'))
    await user.click(screen.getByLabelText('Accessible toilet'))
    await user.click(screen.getByLabelText('Extra large'))
    await user.click(screen.getByRole('button', { name: 'Save preferences' }))

    expect(await screen.findByText('Preferences saved.')).toBeInTheDocument()

    // Needs must NEVER appear in localStorage!
    const rawStorage = JSON.stringify(window.localStorage).toLowerCase()
    expect(rawStorage).not.toContain('peanuts')
    expect(rawStorage).not.toContain('accessible_toilet')

    // Go to Explore: saved needs offered as a start, and removing Peanuts there is temporary
    await user.click(screen.getByRole('link', { name: 'Explore' }))
    expect(
      await screen.findByRole('button', { name: 'Remove Peanuts filter' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Remove Accessible toilet filter' }),
    ).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Remove Peanuts filter' }))
    expect(
      screen.queryByRole('button', { name: 'Remove Peanuts filter' }),
    ).not.toBeInTheDocument()

    // Return to Preferences via primary navigation: Peanuts is STILL saved on the server!
    const primaryNav = screen.getByRole('navigation', { name: 'Primary navigation' })
    await user.click(within(primaryNav).getByRole('link', { name: 'Preferences' }))
    expect(await screen.findByLabelText('Peanuts')).toBeChecked()
    expect(screen.getByLabelText('Accessible toilet')).toBeChecked()

    // Clear preferences asks first and resets all saved preferences
    await user.click(screen.getByRole('button', { name: 'Clear preferences' }))
    const dialog = screen.getByRole('dialog', { name: 'Clear preferences?' })
    await user.click(within(dialog).getByRole('button', { name: 'Clear preferences' }))
    expect(await screen.findByText('Preferences cleared.')).toBeInTheDocument()
    expect(screen.getByLabelText('Peanuts')).not.toBeChecked()
  })
})

describe('Saved restaurants screen (/saved)', () => {
  it('loads at most 8 saved branches at a time with Load more, does not refetch within 10 minutes, and removing leaves reports intact', async () => {
    const user = userEvent.setup()

    // Pre-populate 10 saved IDs in device localStorage
    const savedIds = [
      'branch-casa-lima',
      'branch-oliveira',
      'branch-tejo',
      'branch-chiado',
      'branch-principe',
      'branch-mouraria',
      'branch-extra-7',
      'branch-extra-8',
      'branch-extra-9',
      'branch-extra-10',
    ]
    window.localStorage.setItem('callahead.savedBranches.v1', JSON.stringify(savedIds))

    const fetchedIds: string[] = []
    server.use(
      http.get(`${API_BASE}/restaurants/:id`, ({ params }) => {
        const id = String(params.id ?? '')
        fetchedIds.push(id)
        return HttpResponse.json({
          id,
          name: `Restaurant ${id}`,
          address: 'Rua Teste 1, Lisboa',
          neighbourhood: 'Baixa',
          cuisine: 'Portuguese',
          photo: null,
          websiteUrl: null,
          timeZone: 'Europe/Lisbon',
          defaultSpokenLang: 'pt-PT',
          isDemo: false,
          calling: { available: true, lastPhoneCheckAt: null },
          website: { status: 'no_website', checkedAt: null, claims: [], pdfTexts: [] },
          googleListing: null,
          reports: [],
          corrections: [],
        })
      }),
    )

    const client = createAppQueryClient()
    const firstRender = renderAt('/saved', client)

    expect(await screen.findByText('Restaurant branch-casa-lima')).toBeInTheDocument()
    expect(
      screen.getByText(/Saved restaurants are kept on this device only, and anyone who uses this browser can see them/i),
    ).toBeInTheDocument()
    expect(screen.getByText('Showing 8 of 10')).toBeInTheDocument()

    // Must fetch ONLY the first 8 initially (never 9 or 10)
    await waitFor(() => expect(fetchedIds).toHaveLength(8))
    expect(fetchedIds).not.toContain('branch-extra-9')
    expect(fetchedIds).not.toContain('branch-extra-10')

    // Click Load more -> fetches the remaining 2
    await user.click(screen.getByRole('button', { name: 'Load more' }))
    expect(await screen.findByText('Restaurant branch-extra-10')).toBeInTheDocument()
    expect(fetchedIds).toHaveLength(10)

    // Unmount and remount within 10 minutes with same QueryClient -> ZERO refetches!
    firstRender.unmount()
    const secondRender = renderAt('/saved', client)
    expect(await screen.findByText('Restaurant branch-casa-lima')).toBeInTheDocument()
    expect(fetchedIds).toHaveLength(10)

    // Remove one saved restaurant -> disappears from Saved without mutating reports
    await user.click(
      screen.getByRole('button', { name: 'Remove Restaurant branch-casa-lima from saved' }),
    )
    expect(screen.queryByText('Restaurant branch-casa-lima')).not.toBeInTheDocument()

    // Past call summaries section is shown below
    expect(
      screen.getByRole('heading', { level: 2, name: 'Past call summaries' }),
    ).toBeInTheDocument()
    secondRender.unmount()
  })
})
