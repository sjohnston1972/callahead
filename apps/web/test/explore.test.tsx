import { API_BASE } from '@callahead/contract'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { delay, http, HttpResponse } from 'msw'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { App, createAppQueryClient } from '../src/app/App'
import { expireMockSession } from '../src/mocks/handlers'
import { server } from '../src/mocks/server'

function renderAt(path = '/') {
  return render(<App queryClient={createAppQueryClient()} initialEntries={[path]} />)
}

async function searchCity(user: ReturnType<typeof userEvent.setup>, city: string) {
  await user.click(screen.getByRole('button', { name: /^Location:/ }))
  const field = screen.getByLabelText('City')
  await user.clear(field)
  await user.type(field, city)
  await user.click(screen.getByRole('button', { name: 'Search this city' }))
}

afterEach(() => void Reflect.deleteProperty(navigator, 'geolocation'))

describe('Explore screen', () => {
  it('waits for delayed /session before searching and provides retry when session initialization fails', async () => {
    const user = userEvent.setup()
    let searchCount = 0
    let sessionAttempts = 0

    server.use(
      http.get(`${API_BASE}/session`, async () => {
        sessionAttempts += 1
        await delay(80)
        if (sessionAttempts === 1) {
          return HttpResponse.json(
            { error: { code: 'internal', message: 'Session unavailable' } },
            { status: 500 },
          )
        }
        return HttpResponse.json({
          user: null,
          csrfToken: 'delayed-token-1',
          activeCallId: null,
          languages: {
            spoken: ['pt-PT', 'es-ES', 'fr-FR', 'en-GB'],
            reading: ['en-GB', 'pt-PT', 'es-ES', 'fr-FR'],
          },
          calling: { allowed: false, reason: 'sign_in_required', quota: null },
        })
      }),
      http.post(`${API_BASE}/restaurants/search`, ({ request }) => {
        searchCount += 1
        expect(request.headers.get('X-CSRF-Token')).toBe('delayed-token-1')
        return HttpResponse.json({ results: [], nextCursor: null })
      }),
    )

    renderAt('/')

    // Initial session fails -> search must NOT have been sent.
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Could not load restaurants')
    expect(searchCount).toBe(0)

    // Retry recovers session and then executes search with the CSRF token.
    await user.click(within(alert).getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('No restaurants found')).toBeInTheDocument()
    expect(searchCount).toBe(1)
  })

  it('recovers automatically when session expires before a search, and explains persistent 403 and 401', async () => {
    const user = userEvent.setup()
    renderAt('/')
    await screen.findByRole('link', { name: /Casa Lima/i })

    // Simulate server-side session expiry before the user searches.
    expireMockSession()
    await searchCity(user, 'Coimbra')

    // Search automatically refreshes /session and retries once -> succeeds.
    expect(await screen.findByRole('link', { name: /Casa Lima/i })).toBeInTheDocument()
    await waitFor(() => {
      expect(screen.queryByRole('link', { name: /Marisqueira Tejo/i })).not.toBeInTheDocument()
    })

    // Persistent 403 explains unavailable action instead of looping.
    server.use(
      http.post(`${API_BASE}/restaurants/search`, () =>
        HttpResponse.json(
          { error: { code: 'not_allowed', message: 'Forbidden' } },
          { status: 403 },
        ),
      ),
    )
    await searchCity(user, 'Porto')
    const forbiddenAlert = await screen.findByRole('alert', {}, { timeout: 2000 })
    expect(forbiddenAlert).toHaveTextContent(/not allowed right now/i)

    // 401 offers a Sign in link.
    server.use(
      http.post(`${API_BASE}/restaurants/search`, () =>
        HttpResponse.json(
          { error: { code: 'sign_in_required', message: 'Sign in required' } },
          { status: 401 },
        ),
      ),
    )
    await user.click(within(forbiddenAlert).getByRole('button', { name: 'Try again' }))
    const signInAlert = await screen.findByRole('alert')
    expect(signInAlert).toHaveTextContent(/Sign in to continue/i)
    expect(within(signInAlert).getByRole('link', { name: 'Sign in' })).toHaveAttribute(
      'href',
      '/sign-in',
    )
  })

  it('loads Lisbon restaurants when the device has no location', async () => {
    renderAt('/')

    expect(await screen.findByRole('link', { name: /Casa Lima/i })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Taberna Oliveira/i })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Marisqueira Tejo/i })).toBeInTheDocument()

    // Distances are hidden when searching by city.
    expect(screen.queryByText(/\d+\s*m$/)).not.toBeInTheDocument()

    // Persistent polite status region announces result count.
    expect(screen.getByTestId('explore-live-status')).toHaveTextContent('6 restaurants found')
  })

  it('ignores late geolocation callbacks after manual city submission or dialog dismissal', async () => {
    const user = userEvent.setup()
    let pendingSuccess: PositionCallback | null = null

    const getCurrentPosition = vi.fn((success: PositionCallback) => {
      pendingSuccess = success
    })

    renderAt('/')
    await screen.findByRole('link', { name: /Casa Lima/i })
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: { getCurrentPosition },
    })

    await user.click(screen.getByRole('button', { name: /Location: Lisbon/i }))
    await user.click(screen.getByRole('button', { name: /Use my location/i }))
    expect(pendingSuccess).not.toBeNull()

    // While geolocation is pending, user enters Porto and submits.
    const cityInput = screen.getByLabelText('City')
    await user.clear(cityInput)
    await user.type(cityInput, 'Porto')
    await user.click(screen.getByRole('button', { name: 'Search this city' }))

    expect(await screen.findByText('No restaurants found')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Location: Porto/i })).toBeInTheDocument()

    // Late geolocation callback fires after manual city submission -> must be ignored!
    const invokePendingSuccess = pendingSuccess as PositionCallback | null
    if (!invokePendingSuccess) throw new Error('Expected geolocation callback')
    invokePendingSuccess({
      coords: {
        latitude: 38.7117,
        longitude: -9.1303,
        accuracy: 20,
        altitude: null,
        altitudeAccuracy: null,
        heading: null,
        speed: null,
        toJSON: () => ({}),
      },
      timestamp: Date.now(),
      toJSON: () => ({}),
    })

    // Location stays Porto and never switches to Near me.
    expect(screen.getByRole('button', { name: /Location: Porto/i })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Near me/i })).not.toBeInTheDocument()
    // Persistent live status announces empty outcome.
    expect(screen.getByTestId('explore-live-status')).toHaveTextContent('No restaurants found.')
  })

  it('handles geolocation refusal cleanly while keeping manual city search working', async () => {
    const user = userEvent.setup()
    const getCurrentPosition = vi.fn(
      (_success: PositionCallback, error?: PositionErrorCallback) => {
        error?.({
          code: 1,
          PERMISSION_DENIED: 1,
          POSITION_UNAVAILABLE: 2,
          TIMEOUT: 3,
          message: 'Denied',
        } as GeolocationPositionError)
      },
    )

    renderAt('/')
    await screen.findByRole('link', { name: /Casa Lima/i })
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: { getCurrentPosition },
    })

    await user.click(screen.getByRole('button', { name: /Location: Lisbon/i }))
    await user.click(screen.getByRole('button', { name: /Use my location/i }))

    expect(getCurrentPosition).toHaveBeenCalledTimes(1)
    expect(screen.getByText(/Location access was not granted/i)).toBeInTheDocument()

    // Manual city entry still works after denial.
    const cityInput = screen.getByLabelText('City')
    await user.clear(cityInput)
    await user.type(cityInput, 'Porto')
    await user.click(screen.getByRole('button', { name: 'Search this city' }))

    expect(await screen.findByText('No restaurants found')).toBeInTheDocument()
  })

  it('auto-fetches empty pages with a cursor (up to 3 in a row) and provides Show more restaurants', async () => {
    const user = userEvent.setup()
    renderAt('/')
    await screen.findByRole('link', { name: /Casa Lima/i })

    // Switch to Coimbra: empty first page with nextCursor -> auto-fetches page 2 -> Show more loads page 3.
    await user.click(screen.getByRole('button', { name: /Location: Lisbon/i }))
    const cityInput = screen.getByLabelText('City')
    await user.clear(cityInput)
    await user.type(cityInput, 'Coimbra')
    await user.click(screen.getByRole('button', { name: 'Search this city' }))

    expect(await screen.findByRole('link', { name: /Casa Lima/i })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Taberna Oliveira/i })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Marisqueira Tejo/i })).not.toBeInTheDocument()
    expect(screen.queryByText('No restaurants found')).not.toBeInTheDocument()

    const showMore = screen.getByRole('button', { name: 'Show more restaurants' })
    await user.click(showMore)

    expect(await screen.findByRole('link', { name: /Marisqueira Tejo/i })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Show more restaurants' })).not.toBeInTheDocument()
  })

  it('stops auto-fetching empty pages after 3 pages in a row and offers Show more restaurants', async () => {
    const user = userEvent.setup()
    renderAt('/')
    await screen.findByRole('link', { name: /Casa Lima/i })

    await searchCity(user, 'many-empty-pages')

    // After 1 initial empty page + 3 auto-fetched empty pages, stops and offers Show more restaurants
    // without declaring "No restaurants found".
    const showMore = await screen.findByRole(
      'button',
      { name: 'Show more restaurants' },
      { timeout: 3000 },
    )
    expect(screen.queryByText('No restaurants found')).not.toBeInTheDocument()

    // Clicking Show more fetches page 5 which contains Casa Lima.
    await user.click(showMore)
    expect(await screen.findByRole('link', { name: /Casa Lima/i })).toBeInTheDocument()
  })

  it('filters by Peanuts, restores focus when removing chips, and separates unknowns', async () => {
    const user = userEvent.setup()
    renderAt('/')
    await screen.findByRole('link', { name: /Casa Lima/i })

    // Select two topics: Peanuts and Sesame.
    await user.click(screen.getByRole('button', { name: 'Topics' }))
    const dialog = screen.getByRole('dialog', { name: 'Choose topics of interest' })
    await user.click(within(dialog).getByLabelText('Peanuts'))
    await user.click(within(dialog).getByLabelText('Sesame'))
    await user.click(within(dialog).getByRole('button', { name: 'Apply' }))

    // Required SPEC section 13 warning when severe allergy topics are selected.
    expect(
      screen.getByText('If you carry emergency medication, keep it with you.'),
    ).toBeInTheDocument()

    // Removing first chip moves focus to the next chip remove button (Finding 12).
    await user.click(screen.getByRole('button', { name: 'Remove Peanuts filter' }))
    expect(screen.getByRole('button', { name: 'Remove Sesame filter' })).toHaveFocus()

    // Removing the last remaining chip returns focus to Choose topics (Finding 12).
    await user.click(screen.getByRole('button', { name: 'Remove Sesame filter' }))
    expect(screen.getByRole('button', { name: 'Topics' })).toHaveFocus()

    // Verify Peanuts filter separates Matching reports and Not yet checked groups.
    await user.click(screen.getByRole('button', { name: 'Topics' }))
    const dialog2 = screen.getByRole('dialog', { name: 'Choose topics of interest' })
    await user.click(within(dialog2).getByLabelText('Peanuts'))
    await user.click(within(dialog2).getByRole('button', { name: 'Apply' }))

    const matchingSection = await screen.findByRole('region', { name: 'Matching reports' })
    expect(
      within(matchingSection).getByRole('link', { name: /Taberna Oliveira/i }),
    ).toBeInTheDocument()

    const unknownSection = screen.getByRole('region', {
      name: 'Not yet checked for all selected topics',
    })
    expect(within(unknownSection).getByRole('link', { name: /Casa Lima/i })).toBeInTheDocument()

    // Clear filters returns focus to Choose topics.
    await user.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(screen.getByRole('button', { name: 'Topics' })).toHaveFocus()
    await waitFor(() => {
      expect(
        screen.queryByRole('region', { name: 'Not yet checked for all selected topics' }),
      ).not.toBeInTheDocument()
    })
  })

  it('keeps the save button outside the restaurant link and toggles local saved state', async () => {
    const user = userEvent.setup()
    renderAt('/')

    const casaLink = await screen.findByRole('link', { name: /Casa Lima/i })
    const saveButton = screen.getByRole('button', { name: 'Save Casa Lima' })

    expect(casaLink.contains(saveButton)).toBe(false)
    expect(saveButton).toHaveAttribute('aria-pressed', 'false')

    await user.click(saveButton)
    expect(screen.getByRole('button', { name: 'Remove Casa Lima from saved' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
  })

  it('distinguishes failed search with retry from zero results', async () => {
    const user = userEvent.setup()
    renderAt('/')
    await screen.findByRole('link', { name: /Casa Lima/i })

    await searchCity(user, 'fail-once')

    const alert = await screen.findByRole('alert', {}, { timeout: 2000 })
    expect(alert).toHaveTextContent('Could not load restaurants')
    expect(screen.queryByText('No restaurants found')).not.toBeInTheDocument()

    // Retry succeeds on the second attempt for fail-once.
    await user.click(within(alert).getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('link', { name: /Casa Lima/i })).toBeInTheDocument()
  })

  it('says in plain words how long to wait when the search limit is reached', async () => {
    server.use(
      http.post(`${API_BASE}/restaurants/search`, () =>
        HttpResponse.json(
          { error: { code: 'rate_limited', message: 'Too many requests', retryAfterSeconds: 42024 } },
          { status: 429 },
        ),
      ),
    )
    render(<App queryClient={createAppQueryClient()} initialEntries={['/']} />)
    expect((await screen.findAllByText(/Please try again in about 12 hours\./))[0]).toBeVisible()
  })

  it('does not search again when the diner comes back to Explore within 15 minutes', async () => {
    let searches = 0
    server.events.on('request:start', ({ request }) => {
      if (request.url.endsWith('/restaurants/search')) searches += 1
    })
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const user = userEvent.setup()
      render(<App queryClient={createAppQueryClient()} initialEntries={['/']} />)
      await user.click(await screen.findByRole('link', { name: /Casa Lima/ }))
      await screen.findByRole('link', { name: 'Call Ahead' })
      vi.setSystemTime(Date.now() + 14 * 60_000)
      await user.click(screen.getAllByRole('link', { name: /Back|Explore/ })[0] as HTMLElement)
      expect(await screen.findByRole('link', { name: /Casa Lima/ })).toBeVisible()
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(searches).toBe(1)
    } finally {
      vi.useRealTimers()
      server.events.removeAllListeners()
    }
  })
})
