import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import '../src/i18n'
import { Button, Dialog, ErrorNotice, EvidenceRow, SourceLink } from '../src/ui'

function DialogHarness() {
  const [open, setOpen] = useState(false)
  return (
    <div>
      <Button onClick={() => setOpen(true)}>Open dialog</Button>
      <Dialog open={open} title="Example dialog" onClose={() => setOpen(false)}>
        <p>Dialog body content</p>
      </Dialog>
    </div>
  )
}

describe('Shared UI components', () => {
  it('SourceLink renders HTTPS links and blocks non-HTTPS schemes', () => {
    const { rerender } = render(
      <SourceLink href="https://casalima.example.com/allergens.pdf" label="View PDF" />,
    )

    const link = screen.getByRole('link', { name: /View PDF/i })
    expect(link).toHaveAttribute('href', 'https://casalima.example.com/allergens.pdf')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')

    rerender(<SourceLink href="javascript:alert(1)" label="Unsafe link" />)
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
    expect(screen.getByText('Unsafe link')).toBeInTheDocument()
  })

  it('Dialog closes on Escape and restores focus to the trigger button', async () => {
    const user = userEvent.setup()
    render(<DialogHarness />)

    const trigger = screen.getByRole('button', { name: 'Open dialog' })
    await user.click(trigger)

    expect(screen.getByRole('dialog', { name: 'Example dialog' })).toBeInTheDocument()
    await user.keyboard('{Escape}')

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
  })

  it('ErrorNotice renders alert semantics and triggers retry callback', async () => {
    const user = userEvent.setup()
    const onRetry = vi.fn()
    render(
      <ErrorNotice title="Search failed" message="Directory unavailable" onRetry={onRetry} />,
    )

    expect(screen.getByRole('alert')).toHaveTextContent('Search failed')
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('EvidenceRow displays full text and every caveat', () => {
    render(
      <EvidenceRow
        topicLabel="Peanuts"
        text="Mains can be prepared without peanuts."
        caveats={['Confirm daily specials.', 'Desserts contain peanuts.']}
      />,
    )

    expect(screen.getByText('Mains can be prepared without peanuts.')).toBeInTheDocument()
    expect(screen.getByText('Confirm daily specials.')).toBeInTheDocument()
    expect(screen.getByText('Desserts contain peanuts.')).toBeInTheDocument()
  })
})
