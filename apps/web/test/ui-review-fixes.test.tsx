import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it } from 'vitest'
import { App, createAppQueryClient } from '../src/app/App'
import { QuestionSelector } from '../src/features/ask/QuestionSelector'
import type { SessionResponse } from '@callahead/contract'
import { act } from 'react'

function renderAt(path: string) {
  const queryClient = createAppQueryClient()
  render(<App queryClient={queryClient} initialEntries={[path]} />)
  return queryClient
}

function Selector({ showWording = false }: { showWording?: boolean }) {
  const [text, setText] = useState('')
  return (
    <QuestionSelector
      idPrefix="ask"
      featured={['peanuts']}
      showWording={showWording}
      selectedTopics={[]}
      customQuestion={text}
      onToggleTopic={() => {}}
      onCustomQuestionChange={setText}
    />
  )
}

describe('faults found in the review of the new screens', () => {
  it('keeps the own-question field open while the diner empties it to start again', async () => {
    const user = userEvent.setup()
    render(<Selector />)
    const title = screen.getByText('Add your own question')
    const details = title.closest('details')
    await user.click(title)
    const field = screen.getByLabelText('Add a short question in your own words')
    await user.type(field, 'Hi')
    await user.clear(field)
    expect(details).toHaveAttribute('open')
    expect(field).toHaveFocus()
  })

  it('shows the exact wording of the top questions on pages without a review step', () => {
    render(<Selector showWording />)
    expect(screen.getByText(/Which dishes contain peanuts\?/)).toBeVisible()
  })

  it('shows the drawing, with its own name, for a restaurant without a photo', async () => {
    renderAt('/')
    expect(
      await screen.findByRole('img', { name: 'Illustration for Marisqueira Tejo' }),
    ).toHaveAttribute('src', expect.stringContaining('no-photo'))
  })

  it('does not show one person\'s ticks to the next person on the same page', async () => {
    const user = userEvent.setup()
    const queryClient = renderAt('/restaurants/branch-casa-lima')
    const box = await screen.findByRole('checkbox', { name: /^Accessible toilet/ })
    await user.click(box)
    expect(box).toBeChecked()
    act(() => {
      queryClient.setQueryData<SessionResponse>(['session'], (old) =>
        old ? { ...old, user: { id: 'someone-else', email: 'other@example.com', isDemo: false } } : old,
      )
    })
    expect(await screen.findByRole('checkbox', { name: /^Accessible toilet/ })).not.toBeChecked()
  })
})
