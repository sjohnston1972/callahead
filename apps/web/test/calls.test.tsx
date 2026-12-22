import { API_BASE, type CallSnapshot } from '@callahead/contract'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import { App, createAppQueryClient } from '../src/app/App'
import { seedMockCall, setMockCallsPageSize } from '../src/mocks/callEngine'
import { SEEDED_SHAREABLE_CALL_ID } from '../src/mocks/fixtures/lisbon'
import { configureMockSession } from '../src/mocks/handlers'
import { server } from '../src/mocks/server'

function renderAt(path: string, client = createAppQueryClient()) {
  return {
    client,
    ...render(<App queryClient={client} initialEntries={[path]} />),
  }
}

describe('Calls list screen (/calls)', () => {
  it('shows a guest sign-in state without fetching GET /calls', async () => {
    configureMockSession({ signedIn: false })
    let callsRequested = 0
    server.use(
      http.get(`${API_BASE}/calls`, () => {
        callsRequested += 1
        return HttpResponse.json({ calls: [], nextCursor: null })
      }),
    )

    renderAt('/calls')
    expect(await screen.findByText('Sign in to view your calls')).toBeInTheDocument()
    const main = screen.getByRole('main')
    expect(within(main).getByRole('link', { name: 'Sign in' })).toHaveAttribute(
      'href',
      '/sign-in?returnTo=%2Fcalls',
    )
    expect(callsRequested).toBe(0)
  })

  it('orders active calls before past calls, cancels a scheduled call with confirmation, and paginates with Load more', async () => {
    const user = userEvent.setup()

    const scheduledIso = '2026-12-20T15:00:00Z'
    const scheduledCall: CallSnapshot = {
      id: 'call-scheduled-1',
      kind: 'real',
      branch: {
        id: 'branch-oliveira',
        name: 'Taberna Oliveira',
        address: 'Rua da Prata 94, 1100-420 Lisboa',
        timeZone: 'Europe/Lisbon',
      },
      state: 'queued',
      statusDetail: 'Scheduled outside busy lunch hours',
      scheduledFor: scheduledIso,
      // Now, because the calls beside it are a few days old, and the newest comes first.
      createdAt: new Date().toISOString(),
      sharing: { status: 'private' },
      spokenLang: 'pt-PT',
      readingLang: 'en-GB',
      questionIds: ['peanuts'],
      lastSeq: 1,
      revision: 0,
      captions: [],
      findings: [],
      followUps: [],
    }
    seedMockCall(scheduledCall)
    // Force page size 2 so Load more pagination is exercised with 3 calls
    setMockCallsPageSize(2)

    renderAt('/calls')

    const activeSection = await screen.findByRole('region', { name: 'Active calls' })
    const pastSection = await screen.findByRole('region', { name: 'Past calls' })

    // Active section appears before past section
    expect(
      activeSection.compareDocumentPosition(pastSection) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()

    // Scheduled call shows local time, Return to live call, and Cancel
    expect(within(activeSection).getByText('Taberna Oliveira')).toBeInTheDocument()
    expect(
      within(activeSection).getByText(/Scheduled for 20 Dec 2026, 15:00/i),
    ).toBeInTheDocument()
    expect(
      within(activeSection).getByRole('link', { name: 'Return to live call' }),
    ).toHaveAttribute('href', '/calls/call-scheduled-1/live')

    // Load more loads the remaining past call (Marisqueira Tejo withdrawn)
    await user.click(screen.getByRole('button', { name: 'Load more' }))
    expect(await screen.findByText('Marisqueira Tejo')).toBeInTheDocument()
    expect(screen.getByText('Withdrawn')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument()

    // Cancel scheduled call opens confirmation dialog and reports pending cancellation accurately (state: 'ending')
    await user.click(within(activeSection).getByRole('button', { name: 'Cancel' }))
    const dialog = screen.getByRole('dialog', { name: 'Cancel scheduled call?' })
    await user.click(within(dialog).getByRole('button', { name: 'Cancel call' }))

    expect(
      await screen.findByText(/Cancellation requested for Taberna Oliveira/i),
    ).toBeInTheDocument()
  })

  it('withdraws a published report with confirmation and updates visibility to Withdrawn', async () => {
    const user = userEvent.setup()
    const client = createAppQueryClient()

    // First publish the seeded Casa Lima call via Share report
    renderAt(`/calls/${SEEDED_SHAREABLE_CALL_ID}/share`, client)
    await screen.findByRole('button', { name: 'Preview report' })
    await user.click(screen.getByLabelText(/Step-free route to a table/i))
    await user.click(screen.getByRole('button', { name: 'Preview report' }))
    await screen.findByTestId('public-report-preview')
    await user.click(screen.getByLabelText(/I have read this preview and want to publish/i))
    await user.click(screen.getByRole('button', { name: 'Publish report' }))
    await screen.findByRole('heading', { level: 1, name: 'Report published' })

    // Navigate to Calls list
    await user.click(screen.getByRole('link', { name: 'View your calls' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Calls' })).toBeInTheDocument()

    const casaCard = screen.getByText('Casa Lima').closest('article')
    expect(casaCard).not.toBeNull()
    expect(within(casaCard as HTMLElement).getByText('Published')).toBeInTheDocument()

    // Click Withdraw -> confirm -> updates to Withdrawn
    await user.click(within(casaCard as HTMLElement).getByRole('button', { name: 'Withdraw' }))
    const dialog = screen.getByRole('dialog', { name: 'Withdraw published report?' })
    await user.click(within(dialog).getByRole('button', { name: 'Withdraw report' }))

    expect(
      await screen.findByText(/Published report withdrawn from Casa Lima/i),
    ).toBeInTheDocument()
    await waitFor(() => {
      const updatedCard = screen.getByText('Casa Lima').closest('article')
      expect(within(updatedCard as HTMLElement).getByText('Withdrawn')).toBeInTheDocument()
      expect(
        within(updatedCard as HTMLElement).queryByRole('button', { name: 'Withdraw' }),
      ).not.toBeInTheDocument()
    })
  })

  it('shows an empty state when the signed-in user has no calls', async () => {
    configureMockSession({
      signedIn: true,
      userId: 'user-brand-new',
      email: 'fresh@example.com',
    })
    renderAt('/calls')
    expect(await screen.findByText('No calls yet')).toBeInTheDocument()
  })
})
