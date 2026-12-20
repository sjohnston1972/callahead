import { API_BASE, type SessionResponse, type Topic } from '@callahead/contract'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_PREFERENCES } from '../src/api/account'
import { queryKeys } from '../src/api'
import { App, createAppQueryClient } from '../src/app/App'
import { server } from '../src/mocks/server'

// Counted at once, so that one request too many is never missed. The body follows a moment later.
const requests: unknown[] = []
beforeEach(() => {
  requests.length = 0
  server.events.on('request:start', ({ request }) => {
    if (!request.url.endsWith(`${API_BASE}/restaurants/search`)) return
    const index = requests.push(undefined) - 1
    void request
      .clone()
      .json()
      .then((body: unknown) => (requests[index] = body))
  })
})
afterEach(() => {
  server.events.removeAllListeners()
  Reflect.deleteProperty(navigator, 'geolocation')
})

/** The body of search number `count`, which must also be the last one. */
async function searchBody(count: number) {
  await waitFor(() => expect(requests[count - 1]).toBeDefined())
  expect(requests).toHaveLength(count)
  return requests[count - 1]
}

/** Saved needs that arrive only when the test says so. */
function slowPreferences(needs: Topic[]) {
  let send = () => {}
  const wait = new Promise<void>((resolve) => (send = resolve))
  server.use(
    http.get(`${API_BASE}/preferences`, async () => {
      await wait
      return HttpResponse.json({ ...DEFAULT_PREFERENCES, needs })
    }),
  )
  return () => send()
}

function slowGeolocation() {
  let found: PositionCallback | undefined
  setGeolocation((ok) => (found = ok))
  return () =>
    act(() => found?.({ coords: { latitude: 38.71, longitude: -9.13 } } as GeolocationPosition))
}

function setGeolocation(getCurrentPosition: Geolocation['getCurrentPosition']) {
  Object.defineProperty(navigator, 'geolocation', {
    configurable: true,
    value: { getCurrentPosition },
  })
}

async function openWizard() {
  const user = userEvent.setup()
  const queryClient = createAppQueryClient()
  render(<App queryClient={queryClient} initialEntries={['/']} />)
  await screen.findByRole('link', { name: /Casa Lima/i })
  const button = screen.getByRole('button', { name: 'Find a restaurant' })
  await user.click(button)
  const dialog = screen.getByRole('dialog', { name: 'Find a restaurant' })
  const tap = (name: string | RegExp) => user.click(within(dialog).getByRole('button', { name }))
  return { user, button, dialog, tap, queryClient }
}

describe('Find a restaurant', () => {
  it('is a button, and four steps of taps set every filter with one search', async () => {
    const { user, button, dialog, tap } = await openWizard()
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument()
    expect(within(dialog).queryByRole('textbox')).not.toBeInTheDocument()
    await waitFor(() => expect(requests).toHaveLength(1))

    expect(within(dialog).getByRole('button', { name: 'Lisbon' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await tap('Lisbon')
    expect(
      within(dialog).getByRole('heading', { name: /Step 2 of 4.*What kind of food/ }),
    ).toHaveFocus()
    await tap('Seafood')
    await user.click(within(dialog).getByRole('checkbox', { name: 'Peanuts' }))
    expect(within(dialog).getByText(/emergency medication/)).toBeVisible()
    await tap('Next')
    await user.click(within(dialog).getByRole('checkbox', { name: 'Accessible toilet' }))
    expect(requests).toHaveLength(1)
    await tap('Show restaurants')

    expect(dialog).not.toBeInTheDocument()
    expect(button).toHaveFocus()
    expect(await searchBody(2)).toEqual({
      city: 'Lisbon',
      query: 'Seafood restaurants',
      topics: ['peanuts', 'accessible_toilet'],
    })

    for (const name of ['Remove Peanuts filter', 'Remove Accessible toilet filter'])
      expect(screen.getByRole('button', { name })).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Remove Seafood filter' }))
    expect(button).toHaveFocus()
    expect(await searchBody(3)).not.toHaveProperty('query')
  })

  it('goes back without losing answers, and closing changes nothing', async () => {
    const { user, dialog, tap } = await openWizard()
    await tap('Porto')
    await tap('Italian')
    await tap('Back')
    expect(within(dialog).getByRole('button', { name: 'Italian' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await tap('Back')
    expect(within(dialog).getByRole('button', { name: 'Porto' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await user.keyboard('{Escape}')
    expect(screen.getByRole('button', { name: 'Location: Lisbon' })).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Remove Italian filter' })).not.toBeInTheDocument()
    expect(requests).toHaveLength(1)
  })

  it('offers the cities when the location is refused', async () => {
    const getCurrentPosition = vi.fn((_ok: PositionCallback, fail?: PositionErrorCallback | null) =>
      fail?.({ code: 1, PERMISSION_DENIED: 1 } as GeolocationPositionError),
    )
    const { dialog, tap } = await openWizard()
    setGeolocation(getCurrentPosition)
    await tap('Near me')
    expect(within(dialog).getByText(/Choose a city instead/)).toBeVisible()
    await tap('Lisbon')
    expect(within(dialog).getByRole('heading', { name: /Step 2 of 4/ })).toBeVisible()
  })

  it('moves on by itself when the location is found', async () => {
    const { dialog, tap } = await openWizard()
    setGeolocation((ok) =>
      ok({ coords: { latitude: 38.71, longitude: -9.13 } } as GeolocationPosition),
    )
    await tap('Near me')
    expect(within(dialog).getByRole('heading', { name: /Step 2 of 4/ })).toBeVisible()
    for (const name of ['Any food', 'Next', 'Show restaurants']) await tap(name)
    expect(await searchBody(2)).toEqual({ coordinates: { latitude: 38.71, longitude: -9.13 }, topics: [] })
  })

  it('allows another city, and asks for one when the field is empty', async () => {
    const { user, dialog, tap } = await openWizard()
    await tap('Another city')
    const field = within(dialog).getByLabelText('City')
    expect(field).toHaveFocus()
    await tap('Use this city')
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Enter a city name')
    await user.type(field, 'Faro{Enter}')
    expect(within(dialog).getByRole('heading', { name: /Step 2 of 4/ })).toBeVisible()
    await tap('Back')
    expect(within(dialog).getByRole('button', { name: 'Faro' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
  })

  it('looks beyond restaurants for informal eats', async () => {
    const { dialog, tap } = await openWizard()
    await tap('Lisbon')
    const informal = within(dialog).getByRole('button', { name: /^Informal eats/ })
    expect(informal).toHaveTextContent('Cafés, bars, pubs, bakeries')
    await userEvent.setup().click(informal)
    for (const name of ['Next', 'Show restaurants']) await tap(name)
    expect(await searchBody(2)).toEqual({
      city: 'Lisbon',
      query: 'Cafes, bars, pubs and bakeries',
      places: 'all',
      topics: [],
    })
    expect(screen.getByRole('button', { name: 'Remove Informal eats filter' })).toBeVisible()
  })

  it('finds one restaurant by name, without filters that could hide it', async () => {
    const { user, button, dialog, tap } = await openWizard()
    // Filters from an earlier search must not stay behind.
    for (const name of ['Lisbon', 'Seafood']) await tap(name)
    await user.click(within(dialog).getByRole('checkbox', { name: 'Peanuts' }))
    for (const name of ['Next', 'Show restaurants']) await tap(name)
    await waitFor(() => expect(requests).toHaveLength(2))

    await user.click(button)
    const again = within(screen.getByRole('dialog', { name: 'Find a restaurant' }))
    await user.click(again.getByRole('button', { name: 'I know the name' }))
    const field = again.getByLabelText('Restaurant name')
    expect(field).toHaveFocus()
    expect(again.getByLabelText('City')).toHaveValue('Lisbon')
    await user.click(again.getByRole('button', { name: 'Find it' }))
    expect(again.getByRole('alert')).toHaveTextContent('Enter the name')
    expect(requests).toHaveLength(2)
    await user.type(field, 'Oliveira')
    await user.click(again.getByRole('button', { name: 'Find it' }))

    expect(await searchBody(3)).toEqual({
      city: 'Lisbon',
      query: 'Oliveira',
      places: 'all',
      topics: [],
    })
    expect(await screen.findByRole('link', { name: /Taberna Oliveira/ })).toBeVisible()
    await waitFor(() =>
      expect(screen.queryByRole('link', { name: /Casa Lima/ })).not.toBeInTheDocument(),
    )
    expect(screen.queryByRole('button', { name: 'Remove Seafood filter' })).not.toBeInTheDocument()

    // The four steps replace the name again.
    await user.click(button)
    const third = within(screen.getByRole('dialog', { name: 'Find a restaurant' }))
    for (const name of ['Lisbon', 'Seafood', 'Next', 'Show restaurants'])
      await user.click(third.getByRole('button', { name }))
    expect(await searchBody(4)).toEqual({
      city: 'Lisbon',
      query: 'Seafood restaurants',
      topics: [],
    })
    expect(screen.queryByRole('button', { name: 'Remove Oliveira filter' })).not.toBeInTheDocument()
  })

  it('goes back from the name to the first step, and needs no city near me', async () => {
    const { user, dialog, tap } = await openWizard()
    setGeolocation((ok) =>
      ok({ coords: { latitude: 38.71, longitude: -9.13 } } as GeolocationPosition),
    )
    await tap('I know the name')
    await user.clear(within(dialog).getByLabelText('City'))
    await user.type(within(dialog).getByLabelText('Restaurant name'), 'Tejo')
    await tap('Find it')
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Enter a city name')
    await tap('Back')
    expect(within(dialog).getByRole('heading', { name: /Step 1 of 4/ })).toHaveFocus()
    await tap('Near me')
    await tap('Back')
    await tap('I know the name')
    expect(within(dialog).getByText('Leave this empty to look near you.')).toBeVisible()
    await tap('Find it')
    expect(await searchBody(2)).toEqual({
      coordinates: { latitude: 38.71, longitude: -9.13 },
      query: 'Tejo',
      places: 'all',
      topics: [],
    })
  })

  it('shows the rarer allergies only when asked', async () => {
    const { dialog, tap } = await openWizard()
    await tap('Next')
    await tap('Next')
    expect(within(dialog).queryByRole('checkbox', { name: 'Pistachio' })).not.toBeInTheDocument()
    await tap(/Show more allergies/)
    expect(within(dialog).getByRole('checkbox', { name: 'Pistachio' })).toBeVisible()
    expect(within(dialog).getByRole('checkbox', { name: 'Sesame' })).toHaveFocus()
  })

  it('follows saved needs that arrive while it is open, and leaves them alone', async () => {
    const send = slowPreferences(['peanuts', 'pistachio'])
    const { dialog, tap } = await openWizard()
    for (const name of ['Lisbon', 'Any food']) await tap(name)
    const peanuts = within(dialog).getByRole('checkbox', { name: 'Peanuts' })
    expect(peanuts).not.toBeChecked()
    send()
    await waitFor(() => expect(peanuts).toBeChecked())
    // A rarer one is shown at once when it is ticked.
    expect(within(dialog).getByRole('checkbox', { name: 'Pistachio' })).toBeChecked()
    for (const name of ['Next', 'Show restaurants']) await tap(name)
    expect(screen.getByRole('button', { name: 'Remove Peanuts filter' })).toBeVisible()
    expect(screen.getByText(/Started from your saved needs/)).toBeVisible()
  })

  it('does not call saved needs changed after unticking and ticking again', async () => {
    slowPreferences(['peanuts', 'milk'])()
    const { user, dialog, tap } = await openWizard()
    for (const name of ['Lisbon', 'Any food']) await tap(name)
    const peanuts = within(dialog).getByRole('checkbox', { name: 'Peanuts' })
    await waitFor(() => expect(peanuts).toBeChecked())
    await user.click(peanuts)
    await user.click(peanuts)
    for (const name of ['Next', 'Show restaurants']) await tap(name)
    expect(screen.getByText(/Started from your saved needs/)).toBeVisible()
  })

  it('keeps late saved needs away from a search by name', async () => {
    const send = slowPreferences(['peanuts'])
    const { user, dialog, tap, queryClient } = await openWizard()
    await tap('I know the name')
    await user.type(within(dialog).getByLabelText('Restaurant name'), 'Casa Lima')
    await tap('Find it')
    expect(await searchBody(2)).toEqual({
      city: 'Lisbon',
      query: 'Casa Lima',
      places: 'all',
      topics: [],
    })
    send()
    await waitFor(() => expect(queryClient.isFetching({ queryKey: ['preferences'] })).toBe(0))
    expect(await screen.findByRole('button', { name: 'Reset to saved needs' })).toBeVisible()
    expect(requests).toHaveLength(2)
  })

  it('closes with everything in it when another person signs in', async () => {
    const { user, button, dialog, tap, queryClient } = await openWizard()
    for (const name of ['Porto', 'Italian']) await tap(name)
    await user.click(within(dialog).getByRole('checkbox', { name: 'Peanuts' }))
    act(() => {
      queryClient.setQueryData<SessionResponse>(['session'], (old) =>
        old
          ? { ...old, user: { id: 'someone-else', email: 'other@example.com', isDemo: false } }
          : old,
      )
    })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await user.click(button)
    const again = within(screen.getByRole('dialog', { name: 'Find a restaurant' }))
    expect(again.getByRole('button', { name: 'Lisbon' })).toHaveAttribute('aria-pressed', 'true')
    for (const name of ['Next', 'Next']) await user.click(again.getByRole('button', { name }))
    expect(again.getByRole('checkbox', { name: 'Peanuts' })).not.toBeChecked()
  })

  it('uses a typed city when Next is tapped, and ignores a late location', async () => {
    const { user, dialog, tap } = await openWizard()
    const answer = slowGeolocation()
    await tap('Near me')
    const locating = within(dialog).getByRole('button', { name: /Finding your location/ })
    expect(locating).toHaveFocus()
    await tap('Another city')
    await user.type(within(dialog).getByLabelText('City'), 'Faro')
    answer()
    expect(within(dialog).getByLabelText('City')).toHaveValue('Faro')
    await tap('Next')
    await tap('Back')
    expect(within(dialog).getByRole('button', { name: 'Faro' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
  })

  it.each(['Lisbon', 'Next', 'I know the name', 'Close'])(
    'ignores a late location after %s',
    async (name) => {
      const { user, button, tap } = await openWizard()
      const answer = slowGeolocation()
      await tap('Near me')
      await tap(name)
      answer()
      if (name !== 'Close') await user.keyboard('{Escape}')
      await user.click(button)
      expect(screen.getByRole('button', { name: 'Lisbon' })).toHaveAttribute('aria-pressed', 'true')
      expect(screen.getByRole('button', { name: 'Near me' })).toHaveAttribute(
        'aria-pressed',
        'false',
      )
      expect(requests).toHaveLength(1)
    },
  )

  it('keeps ticks when going back, and forgets them when closed', async () => {
    const { user, button, dialog, tap } = await openWizard()
    for (const name of ['Next', 'Next']) await tap(name)
    await user.click(within(dialog).getByRole('checkbox', { name: 'Milk' }))
    await tap('Next')
    await user.click(within(dialog).getByRole('checkbox', { name: 'Accessible toilet' }))
    await tap('Back')
    expect(within(dialog).getByRole('checkbox', { name: 'Milk' })).toBeChecked()
    await tap('Next')
    expect(within(dialog).getByRole('checkbox', { name: 'Accessible toilet' })).toBeChecked()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('button', { name: 'Remove Milk filter' })).not.toBeInTheDocument()
    await user.click(button)
    const again = within(screen.getByRole('dialog', { name: 'Find a restaurant' }))
    for (const name of ['Next', 'Next']) await user.click(again.getByRole('button', { name }))
    expect(again.getByRole('checkbox', { name: 'Milk' })).not.toBeChecked()
    expect(requests).toHaveLength(1)
  })

  it('puts the nearest first near me, also after Show more, and says so', async () => {
    const card = (name: string, distanceMetres?: number) => ({
      id: name,
      name,
      neighbourhood: null,
      cuisine: null,
      photo: null,
      websiteStatus: 'not_checked',
      distanceMetres,
      filterResult: 'not_filtered',
    })
    const { user, tap } = await openWizard()
    setGeolocation((ok) =>
      ok({ coords: { latitude: 38.71, longitude: -9.13 } } as GeolocationPosition),
    )
    server.use(
      http.post(`${API_BASE}/restaurants/search`, async ({ request }) =>
        HttpResponse.json(
          ((await request.json()) as { cursor?: string }).cursor
            ? { results: [card('Third', 300), card('Second', 200)], nextCursor: null }
            : {
                results: [card('Unknown'), card('Fourth', 1400), card('First', 100)],
                nextCursor: 'more',
              },
        ),
      ),
    )
    for (const name of ['Near me', 'Any food', 'Next', 'Show restaurants']) await tap(name)
    const names = () =>
      within(screen.getByRole('main'))
        .getAllByRole('heading', { level: 3 })
        .map((item) => item.textContent)
    await screen.findByRole('heading', { name: 'First' })
    expect(names()).toEqual(['First', 'Fourth', 'Unknown'])
    await user.click(screen.getByRole('button', { name: 'Show more restaurants' }))
    await screen.findByRole('heading', { name: 'Second' })
    expect(names()).toEqual(['First', 'Second', 'Third', 'Fourth', 'Unknown'])
    expect(screen.getAllByText('5 restaurants found, nearest first')[0]).toBeInTheDocument()

    // With a name, the best match stays on top, however far away it is.
    await user.click(screen.getByRole('button', { name: 'Find a restaurant' }))
    const dialog = within(screen.getByRole('dialog'))
    await user.click(dialog.getByRole('button', { name: 'I know the name' }))
    await user.type(dialog.getByLabelText('Restaurant name'), 'Fourth')
    await user.click(dialog.getByRole('button', { name: 'Find it' }))
    expect((await screen.findAllByText('3 restaurants found'))[0]).toBeInTheDocument()
    expect(names()).toEqual(['Unknown', 'Fourth', 'First'])
  })
})

describe('where Explore starts', () => {
  const here = { coordinates: { latitude: 38.71, longitude: -9.13 }, topics: [] }
  const open = () => {
    const client = createAppQueryClient()
    render(<App queryClient={client} initialEntries={['/']} />)
    return client
  }
  // A search also waits for the session, so let that finish first.
  const sessionReady = async (client: ReturnType<typeof createAppQueryClient>) => {
    await waitFor(() => expect(client.getQueryState(queryKeys.session())?.status).toBe('success'))
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)))
  }

  it('starts near the diner, with one search and no city first', async () => {
    const answer = slowGeolocation()
    const client = open()
    await sessionReady(client)
    expect(screen.getAllByText('Finding your location...')[0]).toBeInTheDocument()
    expect(requests).toHaveLength(0)
    answer()
    expect(await searchBody(1)).toEqual(here)
    expect(await screen.findByRole('button', { name: 'Location: Near me' })).toBeVisible()
  })

  it('starts with Lisbon when the diner says no', async () => {
    setGeolocation((_ok, fail) =>
      fail?.({ code: 1, PERMISSION_DENIED: 1 } as GeolocationPositionError),
    )
    open()
    expect(await searchBody(1)).toEqual({ city: 'Lisbon', topics: [] })
    expect(screen.getByRole('button', { name: 'Location: Lisbon' })).toBeVisible()
  })

  it('shows Lisbon after four seconds, and moves when the answer still comes', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const answer = slowGeolocation()
      const client = open()
      await sessionReady(client)
      await act(() => vi.advanceTimersByTimeAsync(3000))
      expect(requests).toHaveLength(0)
      await act(() => vi.advanceTimersByTimeAsync(1100))
      expect(await searchBody(1)).toEqual({ city: 'Lisbon', topics: [] })
      answer()
      expect(await searchBody(2)).toEqual(here)
    } finally {
      vi.useRealTimers()
    }
  })

  it('never replaces a city that the diner picked while it was waiting', async () => {
    const answer = slowGeolocation()
    const user = userEvent.setup()
    open()
    await user.click(await screen.findByRole('button', { name: 'Find a restaurant' }))
    const dialog = within(screen.getByRole('dialog'))
    for (const name of ['Porto', 'Any food', 'Next', 'Show restaurants'])
      await user.click(dialog.getByRole('button', { name }))
    expect(await searchBody(1)).toEqual({ city: 'Porto', topics: [] })
    answer()
    expect(screen.getByRole('button', { name: 'Location: Porto' })).toBeVisible()
    expect(requests).toHaveLength(1)
  })

  it('keeps a location that arrives while the steps are open', async () => {
    const answer = slowGeolocation()
    const user = userEvent.setup()
    open()
    await user.click(await screen.findByRole('button', { name: 'Find a restaurant' }))
    const dialog = within(screen.getByRole('dialog'))
    answer()
    expect(dialog.getByRole('button', { name: 'Near me' })).toHaveAttribute('aria-pressed', 'true')
    for (const name of ['Next', 'Any food', 'Next', 'Show restaurants'])
      await user.click(dialog.getByRole('button', { name }))
    expect(screen.getByRole('button', { name: 'Location: Near me' })).toBeVisible()
    expect(await searchBody(1)).toEqual(here)
  })

  it('shows no city as chosen while waiting, and keeps a confirmed Lisbon', async () => {
    const answer = slowGeolocation()
    const user = userEvent.setup()
    open()
    await user.click(await screen.findByRole('button', { name: 'Find a restaurant' }))
    const dialog = within(screen.getByRole('dialog'))
    expect(dialog.getByRole('button', { name: 'Lisbon' })).toHaveAttribute('aria-pressed', 'false')
    await waitFor(
      () =>
        expect(dialog.getByRole('button', { name: 'Lisbon' })).toHaveAttribute(
          'aria-pressed',
          'true',
        ),
      { timeout: 6000 },
    )
    await user.click(dialog.getByRole('button', { name: 'Next' }))
    answer()
    for (const name of ['Any food', 'Next', 'Show restaurants'])
      await user.click(dialog.getByRole('button', { name }))
    expect(screen.getByRole('button', { name: 'Location: Lisbon' })).toBeVisible()
  }, 15_000)

  it('does not wipe a city that is being typed when the location arrives', async () => {
    const answer = slowGeolocation()
    const user = userEvent.setup()
    open()
    await user.click(await screen.findByRole('button', { name: 'Location: Locating' }))
    const field = within(screen.getByRole('dialog')).getByLabelText('City')
    await user.clear(field)
    await user.type(field, 'Por')
    answer()
    await screen.findByRole('button', { name: 'Location: Near me' })
    expect(field).toHaveValue('Por')
  })
})
