import { API_BASE, type CallSnapshot } from '@callahead/contract'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import { App, createAppQueryClient } from '../src/app/App'
import { bumpMockCallRevision, seedMockCall } from '../src/mocks/callEngine'
import {
  SEEDED_OTHER_USER_CALL_ID,
  SEEDED_SHAREABLE_CALL_ID,
} from '../src/mocks/fixtures/lisbon'
import { expireAllMockPreviews } from '../src/mocks/handlers'
import { server } from '../src/mocks/server'

function renderAt(path: string, client = createAppQueryClient()) {
  return {
    client,
    ...render(<App queryClient={client} initialEntries={[path]} />),
  }
}

describe('Share report screen (/calls/:id/share)', () => {
  it('defaults to private with nothing ticked, lists ineligible findings with reasons, locks caveats, and Keep private makes zero requests', async () => {
    const user = userEvent.setup()
    let previewRequests = 0
    let publishRequests = 0

    server.use(
      http.post(`${API_BASE}/calls/:id/preview`, () => {
        previewRequests += 1
        return HttpResponse.json({ error: { code: 'internal', message: 'unexpected' } }, { status: 500 })
      }),
      http.post(`${API_BASE}/reports`, () => {
        publishRequests += 1
        return HttpResponse.json({ error: { code: 'internal', message: 'unexpected' } }, { status: 500 })
      }),
    )

    renderAt(`/calls/${SEEDED_SHAREABLE_CALL_ID}/share`)

    expect(
      await screen.findByRole('button', { name: 'Preview public report' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('heading', { level: 1, name: /Share report/i }),
    ).toBeInTheDocument()

    // Nothing ticked at first
    const checkboxes = screen.getAllByRole('checkbox')
    expect(checkboxes.length).toBeGreaterThan(0)
    for (const cb of checkboxes) {
      expect(cb).not.toBeChecked()
    }

    // Caveats are shown and locked (no checkbox on caveats)
    expect(
      screen.getByText('Confirm daily specials with kitchen staff before ordering.'),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Narrow cobblestone pavement outside the front door.'),
    ).toBeInTheDocument()

    // Ineligible findings listed with clear reasons in words
    const ineligibleSection = screen.getByRole('region', { name: 'Cannot be shared' })
    expect(
      within(ineligibleSection).getByText(/Your own questions and follow-ups cannot be shared/i),
    ).toBeInTheDocument()
    expect(
      within(ineligibleSection).getByText(/Not asked on this call/i),
    ).toBeInTheDocument()

    // Keep private makes zero preview or publish requests and returns to Call summary
    await user.click(screen.getByRole('button', { name: 'Keep private' }))
    expect(
      await screen.findByRole('heading', { level: 1, name: /Call summary/i }),
    ).toBeInTheDocument()
    expect(previewRequests).toBe(0)
    expect(publishRequests).toBe(0)
  })

  it('previews exact public report with caveats and section 13 warning, reuses Idempotency-Key on retry, and publishes once', async () => {
    const user = userEvent.setup()
    const sentIdempotencyKeys: string[] = []
    let failFirstPublish = true

    server.use(
      http.post(`${API_BASE}/reports`, async ({ request }) => {
        sentIdempotencyKeys.push(request.headers.get('Idempotency-Key') ?? '')
        if (failFirstPublish) {
          failFirstPublish = false
          return HttpResponse.json(
            { error: { code: 'internal', message: 'Temporary failure' } },
            { status: 500 },
          )
        }
        return HttpResponse.json({ reportId: 'rep-retry-ok-1' }, { status: 201 })
      }),
    )

    renderAt(`/calls/${SEEDED_SHAREABLE_CALL_ID}/share`)
    expect(
      await screen.findByRole('button', { name: 'Preview public report' }),
    ).toBeInTheDocument()

    // Trying to preview with nothing ticked shows validation error
    await user.click(screen.getByRole('button', { name: 'Preview public report' }))
    expect(
      await screen.findByText(/Tick at least one answer before previewing/i),
    ).toBeInTheDocument()

    // Tick access findings only
    await user.click(screen.getByLabelText(/Step-free route to a table/i))
    await user.click(screen.getByLabelText(/Accessible toilet/i))
    await user.click(screen.getByRole('button', { name: 'Preview public report' }))

    // Preview shows exact public report: branch, date, Staff report, selected findings, caveats, section 13 warning
    const previewCard = await screen.findByTestId('public-report-preview')
    expect(within(previewCard).getByText('Casa Lima')).toBeInTheDocument()
    expect(within(previewCard).getByText('Staff report')).toBeInTheDocument()
    expect(
      within(previewCard).getByText(/Step-free route from the street directly to ground-floor/i),
    ).toBeInTheDocument()
    expect(
      within(previewCard).getByText('Narrow cobblestone pavement outside the front door.'),
    ).toBeInTheDocument()
    expect(
      within(previewCard).getByText('No wheelchair-accessible toilet on site.'),
    ).toBeInTheDocument()
    expect(
      within(previewCard).getByText(
        'Information from phone calls and websites can be wrong or out of date, and staff may not know the full kitchen process. Confirm your allergy with staff before ordering.',
      ),
    ).toBeInTheDocument()
    // Must not include unticked or private content
    expect(within(previewCard).queryByText(/Peanuts/i)).not.toBeInTheDocument()
    expect(within(previewCard).queryByText(/separate fryer/i)).not.toBeInTheDocument()

    // Requires explicit confirmation checkbox
    await user.click(screen.getByRole('button', { name: 'Publish report' }))
    expect(
      await screen.findByText(/Tick the confirmation box above before publishing/i),
    ).toBeInTheDocument()
    expect(sentIdempotencyKeys).toHaveLength(0)

    // Tick confirmation and attempt publish -> first attempt fails with 500, retry reuses EXACT same Idempotency-Key
    await user.click(screen.getByLabelText(/I have read this preview and want to publish/i))
    await user.click(screen.getByRole('button', { name: 'Publish report' }))
    expect(await screen.findByText(/Could not publish the report right now/i)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Publish report' }))
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Report published' }),
    ).toBeInTheDocument()

    expect(sentIdempotencyKeys).toHaveLength(2)
    expect(sentIdempotencyKeys[0]).not.toBe('')
    expect(sentIdempotencyKeys[1]).toBe(sentIdempotencyKeys[0])
  })

  it('handles stale_preview (expired preview or changed revision) by explaining why, making a fresh preview, and requiring re-confirmation', async () => {
    const user = userEvent.setup()

    renderAt(`/calls/${SEEDED_SHAREABLE_CALL_ID}/share`)
    expect(
      await screen.findByRole('button', { name: 'Preview public report' }),
    ).toBeInTheDocument()

    await user.click(screen.getByLabelText(/Step-free route to a table/i))
    await user.click(screen.getByRole('button', { name: 'Preview public report' }))
    await screen.findByTestId('public-report-preview')

    // Simulate server preview expiry + revision bump before user publishes!
    expireAllMockPreviews()
    bumpMockCallRevision(SEEDED_SHAREABLE_CALL_ID)

    await user.click(screen.getByLabelText(/I have read this preview and want to publish/i))
    await user.click(screen.getByRole('button', { name: 'Publish report' }))

    // Never publishes something unseen: explains why, creates a fresh preview, and resets confirmation!
    expect(
      await screen.findByText(/previous preview expired or the call summary changed/i),
    ).toBeInTheDocument()
    expect(await screen.findByTestId('public-report-preview')).toBeInTheDocument()
    expect(screen.getByLabelText(/I have read this preview and want to publish/i)).not.toBeChecked()

    // Now confirm and publish the fresh preview -> succeeds!
    await user.click(screen.getByLabelText(/I have read this preview and want to publish/i))
    await user.click(screen.getByRole('button', { name: 'Publish report' }))
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Report published' }),
    ).toBeInTheDocument()
  })

  it('blocks sharing for demo and simulated calls and returns 404 for another user call', async () => {
    const base: Omit<CallSnapshot, 'id' | 'kind'> = {
      branch: {
        id: 'branch-casa-lima',
        name: 'Casa Lima',
        address: 'Rua de São Miguel 18',
        timeZone: 'Europe/Lisbon',
      },
      state: 'complete',
      createdAt: '2026-12-19T14:00:00Z',
      endedAt: '2026-12-19T14:02:00Z',
      sharing: { status: 'private' },
      spokenLang: 'pt-PT',
      readingLang: 'en-GB',
      questionIds: ['peanuts'],
      lastSeq: 4,
      revision: 1,
      captions: [],
      findings: [
        {
          id: 'f-1',
          questionId: 'peanuts',
          topic: 'peanuts',
          status: 'answered',
          value: 'yes',
          text: 'Dishes can be made without peanuts.',
          caveats: [],
          source: 'staff',
          observedAt: '2026-12-19T14:01:00Z',
          eligibleForSharing: true,
        },
      ],
      followUps: [],
    }

    // 1. Demo call
    seedMockCall({ ...base, id: 'call-demo-block', kind: 'demo' })
    const rDemo = renderAt('/calls/call-demo-block/share')
    expect(
      await screen.findByText(/Demo calls are for trying CallAhead and can never be shared/i),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Preview public report' })).not.toBeInTheDocument()
    rDemo.unmount()

    // 2. Simulated call
    seedMockCall({ ...base, id: 'call-sim-block', kind: 'simulated' })
    const rSim = renderAt('/calls/call-sim-block/share')
    expect(
      await screen.findByText(/Simulated calls can never be shared as public reports/i),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Preview public report' })).not.toBeInTheDocument()
    rSim.unmount()

    // 3. Ownership check: somebody else's call returns 404
    const rOther = renderAt(`/calls/${SEEDED_OTHER_USER_CALL_ID}/share`)
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Call not found' }),
    ).toBeInTheDocument()
    rOther.unmount()
  })

  it('enforces one published report per call and updates the branch page after publishing', async () => {
    const user = userEvent.setup()
    const client = createAppQueryClient()

    renderAt(`/calls/${SEEDED_SHAREABLE_CALL_ID}/share`, client)
    await screen.findByRole('button', { name: 'Preview public report' })

    await user.click(screen.getByLabelText(/Step-free route to a table/i))
    await user.click(screen.getByRole('button', { name: 'Preview public report' }))
    await screen.findByTestId('public-report-preview')
    await user.click(screen.getByLabelText(/I have read this preview and want to publish/i))
    await user.click(screen.getByRole('button', { name: 'Publish report' }))

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Report published' }),
    ).toBeInTheDocument()

    // Navigate to branch page and verify published finding is displayed
    await user.click(screen.getByRole('link', { name: 'View restaurant page' }))
    await waitFor(() => {
      expect(
        screen.getByText(/Step-free route from the street directly to ground-floor/i),
      ).toBeInTheDocument()
    })

    // Revisiting share route for the same call shows "Report already published"
    const rSecond = renderAt(`/calls/${SEEDED_SHAREABLE_CALL_ID}/share`, createAppQueryClient())
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Report already published' }),
    ).toBeInTheDocument()
    rSecond.unmount()
  })
})
