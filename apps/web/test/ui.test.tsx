import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import '../src/i18n'
import { Button, CheckboxRow, Dialog, ErrorNotice, EvidenceRow, SourceLink } from '../src/ui'

function DialogHarness() {
  const [open, setOpen] = useState(false)
  const [tick, setTick] = useState(0)
  return (
    <div>
      <Button onClick={() => setOpen(true)}>Open dialog</Button>
      <Dialog open={open} title="Example dialog" onClose={() => setOpen(false)}>
        <p>Dialog body content ({tick})</p>
        <Button onClick={() => setTick((n) => n + 1)}>Trigger unrelated update</Button>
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

  it('Dialog closes on Escape, restores focus to trigger, and does not steal focus on unrelated re-renders', async () => {
    const user = userEvent.setup()
    render(<DialogHarness />)

    const trigger = screen.getByRole('button', { name: 'Open dialog' })
    await user.click(trigger)

    expect(screen.getByRole('dialog', { name: 'Example dialog' })).toBeInTheDocument()

    // Move focus to an inner button and cause a parent re-render with a new inline onClose callback.
    const innerButton = screen.getByRole('button', { name: 'Trigger unrelated update' })
    await user.click(innerButton)
    expect(screen.getByText('Dialog body content (1)')).toBeInTheDocument()
    expect(innerButton).toHaveFocus()

    await user.keyboard('{Escape}')

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
  })

  it('CheckboxRow omits the checkmark icon when unchecked so forced-colours mode stays unambiguous', () => {
    const onChange = vi.fn()
    const { container, rerender } = render(
      <CheckboxRow id="cb-peanuts" label="Peanuts" checked={false} onChange={onChange} />,
    )
    expect(container.querySelector('svg')).toBeNull()

    rerender(<CheckboxRow id="cb-peanuts" label="Peanuts" checked={true} onChange={onChange} />)
    expect(container.querySelector('svg')).not.toBeNull()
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

  it('EvidenceRow displays full text, caveats, and sets lang on original-language snippets', () => {
    render(
      <EvidenceRow
        topicLabel="Peanuts"
        text="Mains can be prepared without peanuts."
        caveats={['Confirm daily specials.', 'Desserts contain peanuts.']}
        snippet="Sobremesas: Tarte de amêndoa e amendoim."
        snippetLang="pt-PT"
      />,
    )

    expect(screen.getByText('Mains can be prepared without peanuts.')).toBeInTheDocument()
    expect(screen.getByText('Confirm daily specials.')).toBeInTheDocument()
    expect(screen.getByText('Desserts contain peanuts.')).toBeInTheDocument()

    const snippetEl = screen.getByText(/Tarte de amêndoa e amendoim/)
    expect(snippetEl).toHaveAttribute('lang', 'pt-PT')
  })
})
