import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { App, createAppQueryClient } from '../src/app/App'

const open = (path = '/') =>
  render(<App queryClient={createAppQueryClient()} initialEntries={[path]} />)

beforeEach(() => window.localStorage.clear())
afterEach(() => void Reflect.deleteProperty(navigator, 'geolocation'))

it('explains the app on the first visit, and only then asks for the location', async () => {
  const getCurrentPosition = vi.fn()
  Object.defineProperty(navigator, 'geolocation', {
    configurable: true,
    value: { getCurrentPosition },
  })
  const user = userEvent.setup()
  const first = open()
  const dialog = within(await screen.findByRole('dialog', { name: 'Welcome to CallAhead' }))
  expect(dialog.getByText(/Always tell staff about your allergy/)).toBeVisible()
  expect(getCurrentPosition).not.toHaveBeenCalled()

  await user.click(dialog.getByRole('button', { name: 'Get started' }))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(getCurrentPosition).toHaveBeenCalledTimes(1)
  first.unmount()

  open()
  expect(await screen.findByRole('button', { name: 'Find a restaurant' })).toBeVisible()
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

it('stays closed for this visit when the browser blocks storage', async () => {
  const blocked = () => {
    throw new DOMException('Blocked', 'SecurityError')
  }
  const read = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(blocked)
  const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked)
  try {
    const user = userEvent.setup()
    const first = open()
    await user.click(await screen.findByRole('button', { name: 'Get started' }))
    first.unmount()
    open()
    expect(await screen.findByRole('button', { name: 'Find a restaurant' })).toBeVisible()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  } finally {
    read.mockRestore()
    write.mockRestore()
  }
})

it('can be opened again with How it works, and gives the focus back', async () => {
  window.localStorage.setItem('callahead.introSeen.v1', '1')
  const user = userEvent.setup()
  open()
  const button = await screen.findByRole('button', { name: 'How it works' })
  await user.click(button)
  expect(screen.getByRole('dialog', { name: 'Welcome to CallAhead' })).toBeVisible()
  await user.keyboard('{Escape}')
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(button).toHaveFocus()
})

it('does not stand in the way of a link to one restaurant', async () => {
  open('/restaurants/branch-casa-lima')
  expect(await screen.findByRole('link', { name: 'Call Ahead' })).toBeVisible()
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})
