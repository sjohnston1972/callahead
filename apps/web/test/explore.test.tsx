import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { App, createAppQueryClient } from '../src/app/App'

function renderAt(path = '/') {
  return render(<App queryClient={createAppQueryClient()} initialEntries={[path]} />)
}

describe('Explore screen', () => {
  it('loads Lisbon restaurants without requesting geolocation on mount', async () => {
    const getCurrentPosition = vi.fn()
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: { getCurrentPosition },
    })

    renderAt('/')

    expect(await screen.findByRole('link', { name: /Casa Lima/i })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Taberna Oliveira/i })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Marisqueira Tejo/i })).toBeInTheDocument()
    expect(getCurrentPosition).not.toHaveBeenCalled()

    // Distances are hidden when searching by city.
    expect(screen.queryByText(/\d+\s*m$/)).not.toBeInTheDocument()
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
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: { getCurrentPosition },
    })

    renderAt('/')
    await screen.findByRole('link', { name: /Casa Lima/i })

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

  it('filters by Peanuts topic, shows warning, separates unknown results, and supports chip removal', async () => {
    const user = userEvent.setup()
    renderAt('/')
    await screen.findByRole('link', { name: /Casa Lima/i })

    await user.click(screen.getByRole('button', { name: 'Choose topics' }))
    const dialog = screen.getByRole('dialog', { name: 'Choose topics of interest' })
    await user.click(within(dialog).getByLabelText('Peanuts'))
    await user.click(within(dialog).getByRole('button', { name: 'Apply' }))

    // Required SPEC section 13 warning when severe allergy topics are selected.
    expect(
      screen.getByText('If you carry emergency medication, keep it with you.'),
    ).toBeInTheDocument()

    // Matching group and unknown group are both clearly labelled.
    const matchingSection = await screen.findByRole('region', { name: 'Matching reports' })
    expect(within(matchingSection).getByRole('link', { name: /Taberna Oliveira/i })).toBeInTheDocument()

    const unknownSection = screen.getByRole('region', {
      name: 'Not yet checked for all selected topics',
    })
    expect(within(unknownSection).getByRole('link', { name: /Casa Lima/i })).toBeInTheDocument()

    // Removable chip removes the topic filter.
    await user.click(screen.getByRole('button', { name: 'Remove Peanuts filter' }))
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

    const searchInput = screen.getByLabelText('Find a restaurant')
    await user.type(searchInput, 'fail-once')

    const alert = await screen.findByRole('alert', {}, { timeout: 2000 })
    expect(alert).toHaveTextContent('Could not load restaurants')
    expect(screen.queryByText('No restaurants found')).not.toBeInTheDocument()

    // Retry succeeds on the second attempt for fail-once.
    await user.click(within(alert).getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('link', { name: /Casa Lima/i })).toBeInTheDocument()
  })
})
