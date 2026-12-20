import { API_BASE, SearchRequestSchema } from '@callahead/contract'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App, createAppQueryClient } from '../src/app/App'
import { server } from '../src/mocks/server'

const requests: unknown[] = []
beforeEach(() => {
  requests.length = 0
  server.events.on('request:start', ({ request }) => {
    if (request.url.endsWith(`${API_BASE}/restaurants/search`))
      void request
        .clone()
        .json()
        .then((body: unknown) => requests.push(body))
  })
})
afterEach(() => server.events.removeAllListeners())

function setGeolocation(getCurrentPosition: Geolocation['getCurrentPosition']) {
  Object.defineProperty(navigator, 'geolocation', {
    configurable: true,
    value: { getCurrentPosition },
  })
}

async function openWizard() {
  const user = userEvent.setup()
  render(<App queryClient={createAppQueryClient()} initialEntries={['/']} />)
  await screen.findByRole('link', { name: /Casa Lima/i })
  const button = screen.getByRole('button', { name: 'Find a restaurant' })
  await user.click(button)
  const dialog = screen.getByRole('dialog', { name: 'Find a restaurant' })
  const tap = (name: string | RegExp) => user.click(within(dialog).getByRole('button', { name }))
  return { user, button, dialog, tap }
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
    await waitFor(() => expect(requests).toHaveLength(2))
    expect(SearchRequestSchema.parse(requests[1])).toEqual({
      city: 'Lisbon',
      query: 'Seafood restaurants',
      topics: ['peanuts', 'accessible_toilet'],
    })

    for (const name of ['Remove Peanuts filter', 'Remove Accessible toilet filter'])
      expect(screen.getByRole('button', { name })).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Remove Seafood filter' }))
    expect(button).toHaveFocus()
    await waitFor(() => expect(requests).toHaveLength(3))
    expect(requests[2]).not.toHaveProperty('query')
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

  it('uses the location only after a tap, and offers the cities when it is refused', async () => {
    const getCurrentPosition = vi.fn((_ok: PositionCallback, fail?: PositionErrorCallback | null) =>
      fail?.({ code: 1, PERMISSION_DENIED: 1 } as GeolocationPositionError),
    )
    setGeolocation(getCurrentPosition)
    const { dialog, tap } = await openWizard()
    expect(getCurrentPosition).not.toHaveBeenCalled()
    await tap('Near me')
    expect(within(dialog).getByText(/Choose a city instead/)).toBeVisible()
    await tap('Lisbon')
    expect(within(dialog).getByRole('heading', { name: /Step 2 of 4/ })).toBeVisible()
  })

  it('moves on by itself when the location is found', async () => {
    setGeolocation((ok) =>
      ok({ coords: { latitude: 38.71, longitude: -9.13 } } as GeolocationPosition),
    )
    const { dialog, tap } = await openWizard()
    await tap('Near me')
    expect(within(dialog).getByRole('heading', { name: /Step 2 of 4/ })).toBeVisible()
    for (const name of ['Any food', 'Next', 'Show restaurants']) await tap(name)
    await waitFor(() => expect(requests).toHaveLength(2))
    expect(requests[1]).toEqual({ coordinates: { latitude: 38.71, longitude: -9.13 }, topics: [] })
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

    await waitFor(() => expect(requests).toHaveLength(3))
    expect(requests[2]).toEqual({ city: 'Lisbon', query: 'Oliveira', topics: [] })
    expect(await screen.findByRole('link', { name: /Taberna Oliveira/ })).toBeVisible()
    await waitFor(() =>
      expect(screen.queryByRole('link', { name: /Casa Lima/ })).not.toBeInTheDocument(),
    )
    expect(screen.queryByRole('button', { name: 'Remove Seafood filter' })).not.toBeInTheDocument()

    // The four steps replace the name again, and removing the tag shows everything.
    await user.click(screen.getByRole('button', { name: 'Remove Oliveira filter' }))
    expect(button).toHaveFocus()
    expect(await screen.findByRole('link', { name: /Casa Lima/ })).toBeVisible()
  })

  it('goes back from the name to the first step, and needs no city near me', async () => {
    setGeolocation((ok) =>
      ok({ coords: { latitude: 38.71, longitude: -9.13 } } as GeolocationPosition),
    )
    const { user, dialog, tap } = await openWizard()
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
    await waitFor(() => expect(requests).toHaveLength(2))
    expect(requests[1]).toEqual({
      coordinates: { latitude: 38.71, longitude: -9.13 },
      query: 'Tejo',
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
})
