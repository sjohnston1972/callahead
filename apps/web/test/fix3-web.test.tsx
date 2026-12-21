import {
  API_BASE,
  CSRF_HEADER,
  type BranchDetail,
  type CallListResponse,
  type CallSnapshot,
} from '@callahead/contract'
import type { InfiniteData } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import type { InitialEntry } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  deleteAccount,
  deleteCall,
  getCallSnapshot,
  getSession,
  queryKeys,
  submitCorrection,
} from '../src/api'
import { App, createAppQueryClient } from '../src/app/App'
import { seedMockCall } from '../src/mocks/callEngine'
import { createInitialLisbonBranches } from '../src/mocks/fixtures/lisbon'
import { configureMockBranch, configureMockSession } from '../src/mocks/handlers'
import { server } from '../src/mocks/server'

function renderAt(entry: InitialEntry, client = createAppQueryClient()) {
  return {
    client,
    ...render(<App queryClient={client} initialEntries={[entry]} />),
  }
}

function makeSnapshot(overrides: Partial<CallSnapshot> = {}): CallSnapshot {
  return {
    id: 'call-fix3-ended',
    kind: 'real',
    branch: {
      id: 'branch-casa-lima',
      name: 'Casa Lima',
      address: 'Rua de São Miguel 18, 1100-544 Lisboa',
      timeZone: 'Europe/Lisbon',
    },
    state: 'complete',
    createdAt: '2026-12-19T14:00:00Z',
    startedAt: '2026-12-19T14:00:10Z',
    endedAt: '2026-12-19T14:01:10Z',
    sharing: { status: 'private' },
    spokenLang: 'pt-PT',
    readingLang: 'en-GB',
    questionIds: ['peanuts'],
    lastSeq: 10,
    revision: 2,
    captions: [],
    findings: [
      {
        id: 'f-peanuts-1',
        questionId: 'peanuts',
        topic: 'peanuts',
        status: 'answered',
        value: 'partial',
        text: 'Peanuts are in desserts only.',
        caveats: [],
        source: 'staff',
        observedAt: '2026-12-19T14:00:30Z',
        eligibleForSharing: true,
      },
    ],
    followUps: [],
    summaryText: 'Peanuts are used in desserts only.',
    ...overrides,
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('#12 Delete call and Delete my account', () => {
  it('shows Delete this call only for ended calls, focuses Cancel first, sends CSRF DELETE, and goes to /calls with "Call deleted."', async () => {
    const user = userEvent.setup()
    seedMockCall(makeSnapshot({ id: 'call-fix3-active', state: 'connected', endedAt: undefined }))
    seedMockCall(makeSnapshot({ id: 'call-fix3-ended', state: 'complete' }))

    // Active call must NOT show Delete this call
    const activeRun = renderAt('/calls/call-fix3-active')
    expect(await screen.findByText('This call is still in progress.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Delete this call' })).not.toBeInTheDocument()
    activeRun.unmount()

    // Ended call shows Delete this call
    let seenCsrf: string | null = null
    let deleteCount = 0
    server.use(
      http.delete(`${API_BASE}/calls/:id`, ({ request, params }) => {
        seenCsrf = request.headers.get(CSRF_HEADER)
        deleteCount += 1
        expect(params.id).toBe('call-fix3-ended')
        return new HttpResponse(null, { status: 204 })
      }),
    )

    renderAt('/calls/call-fix3-ended')
    const trigger = await screen.findByRole('button', { name: 'Delete this call' })
    await user.click(trigger)

    const dialog = screen.getByRole('dialog', { name: 'Delete this call?' })
    expect(dialog).toHaveTextContent(/answers, summary, captions, follow-up questions, call log/i)
    expect(dialog).toHaveTextContent(/cannot be undone/i)

    const cancelBtn = within(dialog).getByRole('button', { name: 'Cancel' })
    const confirmBtn = within(dialog).getByRole('button', { name: 'Delete this call' })
    expect(cancelBtn).toHaveFocus()
    expect(confirmBtn.className).toContain('bg-destructive')

    // Cancelling closes dialog and sends no request
    await user.click(cancelBtn)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(deleteCount).toBe(0)
    expect(trigger).toHaveFocus()

    // Confirming deletes the call and redirects to /calls with "Call deleted."
    await user.click(trigger)
    const dialog2 = screen.getByRole('dialog', { name: 'Delete this call?' })
    expect(within(dialog2).getByRole('button', { name: 'Cancel' })).toHaveFocus()
    await user.click(within(dialog2).getByRole('button', { name: 'Delete this call' }))

    expect(await screen.findByRole('heading', { level: 1, name: 'Calls' })).toBeInTheDocument()
    const statusRegion = screen.getByTestId('calls-live-status')
    await waitFor(() => {
      expect(statusRegion).toHaveTextContent('Call deleted.')
    })
    expect(deleteCount).toBe(1)
    expect(seenCsrf).toBeTruthy()
  })

  it('treats 404 on DELETE /calls/:id as deleted, removes it from cached calls list pages before going to /calls, and keeps it gone if reload fails', async () => {
    const user = userEvent.setup()
    seedMockCall(
      makeSnapshot({
        id: 'call-fix3-already-gone',
        branch: {
          id: 'branch-casa-lima',
          name: 'Casa Lima Deleted Test',
          address: 'Rua de São Miguel 18, 1100-544 Lisboa',
          timeZone: 'Europe/Lisbon',
        },
      }),
    )

    const client = createAppQueryClient()
    // Pre-populate /calls cache first by visiting /calls
    const { unmount } = renderAt('/calls', client)
    expect(await screen.findByText('Casa Lima Deleted Test')).toBeInTheDocument()
    unmount()

    // Make DELETE return 404 and make subsequent GET /calls fail with 500
    server.use(
      http.delete(`${API_BASE}/calls/call-fix3-already-gone`, () =>
        HttpResponse.json(
          { error: { code: 'not_found', message: 'RAW_SERVER_404_SHOULD_NOT_APPEAR' } },
          { status: 404 },
        ),
      ),
      http.get(`${API_BASE}/calls`, () =>
        HttpResponse.json(
          { error: { code: 'internal', message: 'Reload failed' } },
          { status: 500 },
        ),
      ),
    )

    renderAt('/calls/call-fix3-already-gone', client)
    await user.click(await screen.findByRole('button', { name: 'Delete this call' }))
    const dialog = screen.getByRole('dialog', { name: 'Delete this call?' })
    await user.click(within(dialog).getByRole('button', { name: 'Delete this call' }))

    expect(await screen.findByRole('heading', { level: 1, name: 'Calls' })).toBeInTheDocument()
    await waitFor(() => {
      expect(screen.getByTestId('calls-live-status')).toHaveTextContent('Call deleted.')
    })
    expect(screen.queryByText('Casa Lima Deleted Test')).not.toBeInTheDocument()
    expect(screen.queryByText(/RAW_SERVER_404_SHOULD_NOT_APPEAR/)).not.toBeInTheDocument()

    // Verify cached calls list pages had the deleted call stripped before reload
    const cachedPages = client.getQueriesData<InfiniteData<CallListResponse>>({
      queryKey: ['calls', 'list'],
    })
    expect(cachedPages.length).toBeGreaterThan(0)
    for (const [, data] of cachedPages) {
      if (!data || !('pages' in data)) continue
      for (const page of data.pages) {
        expect(page.calls.some((c) => c.id === 'call-fix3-already-gone')).toBe(false)
      }
    }
  })

  it('shows our own messages (never raw server text) and restores focus to Delete this call after failed delete (409 and 500)', async () => {
    const user = userEvent.setup()
    seedMockCall(makeSnapshot({ id: 'call-fix3-err' }))

    let statusToReturn: 409 | 500 = 409
    server.use(
      http.delete(`${API_BASE}/calls/call-fix3-err`, () =>
        statusToReturn === 409
          ? HttpResponse.json(
              { error: { code: 'conflict', message: 'RAW_CALL_409_DETAIL' } },
              { status: 409 },
            )
          : HttpResponse.json(
              { error: { code: 'internal', message: 'RAW_CALL_500_STACK' } },
              { status: 500 },
            ),
      ),
    )

    renderAt('/calls/call-fix3-err')
    const trigger = await screen.findByRole('button', { name: 'Delete this call' })
    await user.click(trigger)
    const dialog = screen.getByRole('dialog', { name: 'Delete this call?' })
    await user.click(within(dialog).getByRole('button', { name: 'Delete this call' }))

    const alert409 = await screen.findByRole('alert')
    expect(alert409).toHaveTextContent('Could not delete this call')
    expect(alert409).toHaveTextContent('This call has not ended yet and cannot be deleted.')
    expect(alert409).not.toHaveTextContent('RAW_CALL_409_DETAIL')
    expect(trigger).toHaveFocus()

    // Now test 500 raw error text is never shown and focus returns to trigger
    statusToReturn = 500
    await user.click(trigger)
    const dialog2 = screen.getByRole('dialog', { name: 'Delete this call?' })
    await user.click(within(dialog2).getByRole('button', { name: 'Delete this call' }))

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Could not delete this call right now. Please try again.',
      )
    })
    expect(screen.getByRole('alert')).not.toHaveTextContent('RAW_CALL_500_STACK')
    expect(trigger).toHaveFocus()
  })

  it('keeps the Calls live status region mounted empty before "Call deleted." arrives', async () => {
    const client = createAppQueryClient()
    // Pre-seed session so CallsListScreen renders signed-in immediately
    const session = await getSession()
    client.setQueryData(queryKeys.session(), session)

    renderAt({ pathname: '/calls', state: { flashNotice: 'call_deleted' } }, client)

    // Region MUST exist and be empty BEFORE the text arrives
    const region = screen.getByTestId('calls-live-status')
    expect(region).toHaveAttribute('role', 'status')
    expect(region).toHaveAttribute('aria-live', 'polite')
    expect(region).toHaveTextContent('')

    await waitFor(() => {
      expect(region).toHaveTextContent('Call deleted.')
    })
    // Same DOM node received the text; focus is left where it was, so it is read once.
    expect(screen.getByTestId('calls-live-status')).toBe(region)
    expect(region).not.toHaveFocus()
  })

  it('keeps the Explore account-deleted live region mounted empty before "Your account has been deleted." arrives', async () => {
    renderAt({ pathname: '/', state: { flashNotice: 'account_deleted' } })

    const region = screen.getByTestId('account-deleted-status')
    expect(region).toHaveAttribute('role', 'status')
    expect(region).toHaveAttribute('aria-live', 'polite')
    expect(region).toHaveTextContent('')

    await waitFor(() => {
      expect(region).toHaveTextContent('Your account has been deleted.')
    })
    expect(screen.getByTestId('account-deleted-status')).toBe(region)
    expect(region).not.toHaveFocus()
  })

  it('shows Delete my account only for signed-in non-demo users, focuses Cancel first, deletes account, refreshes session, and goes home as guest', async () => {
    const user = userEvent.setup()

    // Guest must NOT see Delete my account
    configureMockSession({ signedIn: false })
    const guestRun = renderAt('/preferences')
    expect(await screen.findByRole('heading', { level: 1, name: 'Preferences' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Delete my account' })).not.toBeInTheDocument()
    guestRun.unmount()

    // Demo session must NOT see Delete my account
    configureMockSession({ signedIn: true, isDemo: true, email: null })
    const demoRun = renderAt('/preferences')
    expect(await screen.findByRole('heading', { level: 1, name: 'Preferences' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Delete my account' })).not.toBeInTheDocument()
    demoRun.unmount()

    // Regular signed-in user sees Delete my account
    configureMockSession({ signedIn: true, isDemo: false, email: 'diner@example.com' })
    let sessionFetches = 0
    server.events.on('request:start', ({ request }) => {
      if (new URL(request.url).pathname === `${API_BASE}/session`) {
        sessionFetches += 1
      }
    })

    const client = createAppQueryClient()
    renderAt('/preferences', client)
    const trigger = await screen.findByRole('button', { name: 'Delete my account' })
    const fetchesBeforeDelete = sessionFetches

    await user.click(trigger)
    const dialog = screen.getByRole('dialog', { name: 'Delete your account?' })
    expect(dialog).toHaveTextContent(/saved preferences, all of your calls/i)
    expect(dialog).toHaveTextContent(/cannot be undone/i)

    const cancelBtn = within(dialog).getByRole('button', { name: 'Cancel' })
    const confirmBtn = within(dialog).getByRole('button', { name: 'Delete my account' })
    expect(cancelBtn).toHaveFocus()
    expect(confirmBtn.className).toContain('bg-destructive')

    await user.click(confirmBtn)

    // Navigates to Explore as a guest and shows "Your account has been deleted."
    expect(await screen.findByText('Your account has been deleted.')).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1, name: 'Explore' })).toBeInTheDocument()
    await waitFor(() => {
      expect(sessionFetches).toBeGreaterThan(fetchesBeforeDelete)
    })
    expect(screen.getByTestId('header-account')).toHaveTextContent('Not signed in')
  })

  it('shows 409 conflict message when deleting account with an active call, never shows raw server text, and restores focus after failed account delete', async () => {
    const user = userEvent.setup()
    seedMockCall(makeSnapshot({ id: 'call-fix3-waiting', state: 'queued', endedAt: undefined }))

    renderAt('/preferences')
    const trigger = await screen.findByRole('button', { name: 'Delete my account' })

    // MSW itself returns 409 when user has a call that has not ended
    await user.click(trigger)
    const dialog = screen.getByRole('dialog', { name: 'Delete your account?' })
    await user.click(within(dialog).getByRole('button', { name: 'Delete my account' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Could not delete your account')
    expect(alert).toHaveTextContent(
      'You have a call that is waiting or running. Delete your account after it ends.',
    )
    expect(alert).not.toHaveTextContent('Cannot delete account while a call is active.')
    expect(trigger).toHaveFocus()

    // Account and active call must NOT have been deleted
    const sessionAfter = await getSession()
    expect(sessionAfter.user).not.toBeNull()
    expect(await getCallSnapshot('call-fix3-waiting')).toMatchObject({ id: 'call-fix3-waiting' })

    // 500 raw server error text must never be shown, and focus must return to trigger
    server.use(
      http.delete(`${API_BASE}/account`, () =>
        HttpResponse.json(
          { error: { code: 'internal', message: 'RAW_ACCOUNT_500_FAILURE' } },
          { status: 500 },
        ),
      ),
    )

    await user.click(trigger)
    const dialog2 = screen.getByRole('dialog', { name: 'Delete your account?' })
    await user.click(within(dialog2).getByRole('button', { name: 'Delete my account' }))

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Could not delete your account right now. Please try again.',
      )
    })
    expect(screen.getByRole('alert')).not.toHaveTextContent('RAW_ACCOUNT_500_FAILURE')
    expect(trigger).toHaveFocus()
  })

  it('enforces MSW handlers for DELETE /calls/:id and DELETE /account (including 409 while call is active)', async () => {
    seedMockCall(makeSnapshot({ id: 'call-msw-ended', state: 'complete' }))
    seedMockCall(makeSnapshot({ id: 'call-msw-active', state: 'ringing', endedAt: undefined }))

    // Without CSRF -> 403
    await expect(deleteCall('call-msw-ended')).rejects.toMatchObject({ status: 403 })
    await expect(deleteAccount()).rejects.toMatchObject({ status: 403 })

    await getSession()

    // Active call -> 409 conflict on both DELETE /calls/:id and DELETE /account
    await expect(deleteCall('call-msw-active')).rejects.toMatchObject({
      status: 409,
      code: 'conflict',
    })
    await expect(deleteAccount()).rejects.toMatchObject({
      status: 409,
      code: 'conflict',
    })
    // Account is still signed in and call still exists
    expect((await getSession()).user).not.toBeNull()
    expect(await getCallSnapshot('call-msw-active')).toMatchObject({ id: 'call-msw-active' })

    // Ended call -> 204, then second delete -> 404
    await expect(deleteCall('call-msw-ended')).resolves.toBeUndefined()
    await expect(deleteCall('call-msw-ended')).rejects.toMatchObject({
      status: 404,
      code: 'not_found',
    })

    // Demo account cannot delete account -> 403
    configureMockSession({ signedIn: true, isDemo: true, email: null })
    await expect(deleteAccount()).rejects.toMatchObject({ status: 403, code: 'not_allowed' })

    // Once no active calls exist, regular account -> 204 and signs out
    seedMockCall(makeSnapshot({ id: 'call-msw-active', state: 'complete' }))
    configureMockSession({ signedIn: true, isDemo: false, email: 'diner@example.com' })
    await expect(deleteAccount()).resolves.toBeUndefined()
    const afterSession = await getSession()
    expect(afterSession.user).toBeNull()
  })
})

describe('#25 Report an error form on restaurant page', () => {
  it('sends exact request bodies for branch, google_listing, and website_claim, and handles 400 and 429', async () => {
    const user = userEvent.setup()
    const casaLima = createInitialLisbonBranches().find(
      (b) => b.detail.id === 'branch-casa-lima',
    )?.detail
    if (!casaLima) throw new Error('Missing branch-casa-lima fixture')
    const firstClaim = casaLima.website.claims[0]
    if (!firstClaim) throw new Error('Expected at least one claim on Casa Lima')

    const recordedBodies: unknown[] = []
    server.events.on('request:start', async ({ request }) => {
      if (
        request.method === 'POST' &&
        new URL(request.url).pathname === `${API_BASE}/restaurants/branch-casa-lima/corrections`
      ) {
        const cloned = request.clone()
        recordedBodies.push(await cloned.json())
      }
    })

    renderAt('/restaurants/branch-casa-lima')
    expect(await screen.findByText('Casa Lima')).toBeInTheDocument()

    // 1. Target: branch (no targetId)
    await user.click(screen.getByRole('button', { name: 'Report an error' }))
    const form = screen.getByRole('form', { name: 'Report an error' })

    expect(
      within(form).getByText(
        'We read every report. Reports are not shown on this page. Do not include names, phone numbers, email addresses or links.',
      ),
    ).toBeInTheDocument()

    const targetSelect = within(form).getByLabelText('What is this about?')
    expect(within(targetSelect).getByRole('option', { name: 'The restaurant in general' })).toBeInTheDocument()
    expect(within(targetSelect).getByRole('option', { name: 'The Google listing' })).toBeInTheDocument()

    const textarea = within(form).getByLabelText('What is wrong?')
    expect(textarea).toHaveAttribute('maxLength', '500')
    expect(within(form).getByText('0 / 500 characters')).toBeInTheDocument()

    // Empty submit validates client-side
    await user.click(within(form).getByRole('button', { name: 'Send report' }))
    expect(within(form).getByRole('alert')).toHaveTextContent(/Write what is wrong/i)

    // 400 when text includes contact info / link
    await user.type(textarea, 'Email me at test@example.com about this menu')
    expect(within(form).getByText('44 / 500 characters')).toBeInTheDocument()
    await user.click(within(form).getByRole('button', { name: 'Send report' }))
    expect(await within(form).findByRole('alert')).toHaveTextContent(
      /contact details or a link/i,
    )
    expect(textarea).toHaveValue('Email me at test@example.com about this menu')

    // Valid branch report (no targetId, no topic)
    await user.clear(textarea)
    await user.type(textarea, 'This branch moved around the corner.')
    await user.click(within(form).getByRole('button', { name: 'Send report' }))
    expect(await screen.findByText('Thank you. We will read your report.')).toBeInTheDocument()
    expect(screen.queryByRole('form', { name: 'Report an error' })).not.toBeInTheDocument()
    expect(screen.queryByText('This branch moved around the corner.')).not.toBeInTheDocument()

    // 2. Target: google_listing (no targetId, optional topic included)
    await user.click(screen.getByRole('button', { name: 'Report an error' }))
    const formGoogle = screen.getByRole('form', { name: 'Report an error' })
    await user.selectOptions(within(formGoogle).getByLabelText('What is this about?'), 'google_listing')
    await user.selectOptions(within(formGoogle).getByLabelText('Topic (optional)'), 'accessible_toilet')
    await user.type(
      within(formGoogle).getByLabelText('What is wrong?'),
      'Google says step-free toilet, but there are two steps.',
    )
    await user.click(within(formGoogle).getByRole('button', { name: 'Send report' }))
    expect(await screen.findByText('Thank you. We will read your report.')).toBeInTheDocument()

    // 3. Target: website_claim (exact claim id)
    await user.click(screen.getByRole('button', { name: 'Report an error' }))
    const formClaim = screen.getByRole('form', { name: 'Report an error' })
    await user.selectOptions(
      within(formClaim).getByLabelText('What is this about?'),
      `website_claim:${firstClaim.id}`,
    )
    await user.selectOptions(within(formClaim).getByLabelText('Topic (optional)'), 'peanuts')
    await user.type(
      within(formClaim).getByLabelText('What is wrong?'),
      'The allergen menu has been updated to list tree nuts too.',
    )
    await user.click(within(formClaim).getByRole('button', { name: 'Send report' }))
    expect(await screen.findByText('Thank you. We will read your report.')).toBeInTheDocument()

    await waitFor(() => {
      expect(recordedBodies).toHaveLength(4)
    })

    // Exact payload assertions for each target type (branch & google_listing have no targetId)
    expect(recordedBodies[1]).toEqual({
      targetType: 'branch',
      text: 'This branch moved around the corner.',
    })
    expect('targetId' in (recordedBodies[1] as Record<string, unknown>)).toBe(false)

    expect(recordedBodies[2]).toEqual({
      targetType: 'google_listing',
      topic: 'accessible_toilet',
      text: 'Google says step-free toilet, but there are two steps.',
    })
    expect('targetId' in (recordedBodies[2] as Record<string, unknown>)).toBe(false)

    expect(recordedBodies[3]).toEqual({
      targetType: 'website_claim',
      targetId: firstClaim.id,
      topic: 'peanuts',
      text: 'The allergen menu has been updated to list tree nuts too.',
    })

    // 429 rate limit shows when to try again
    server.use(
      http.post(`${API_BASE}/restaurants/branch-casa-lima/corrections`, () =>
        HttpResponse.json(
          {
            error: {
              code: 'rate_limited',
              message: 'Too many reports',
              retryAfterSeconds: 180,
            },
          },
          { status: 429, headers: { 'Retry-After': '180' } },
        ),
      ),
    )

    await user.click(screen.getByRole('button', { name: 'Report an error' }))
    const form2 = screen.getByRole('form', { name: 'Report an error' })
    await user.type(within(form2).getByLabelText('What is wrong?'), 'Entrance now has a ramp.')
    await user.click(within(form2).getByRole('button', { name: 'Send report' }))
    expect(await within(form2).findByRole('alert')).toHaveTextContent(
      /try again in 3 minutes/i,
    )
  })

  it('resets selected website finding when claims change and does not blame contact details on 400 when a finding was removed', async () => {
    const user = userEvent.setup()
    const casaLima = createInitialLisbonBranches().find(
      (b) => b.detail.id === 'branch-casa-lima',
    )?.detail
    if (!casaLima) throw new Error('Missing branch-casa-lima fixture')
    const firstClaim = casaLima.website.claims[0]
    if (!firstClaim) throw new Error('Expected at least one claim on Casa Lima')

    const client = createAppQueryClient()
    renderAt('/restaurants/branch-casa-lima', client)
    expect(await screen.findByText('Casa Lima')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Report an error' }))
    const form = screen.getByRole('form', { name: 'Report an error' })
    const targetSelect = within(form).getByLabelText('What is this about?')

    // Select the first website claim, then remove it on the server BEFORE submitting
    await user.selectOptions(targetSelect, `website_claim:${firstClaim.id}`)
    expect(targetSelect).toHaveValue(`website_claim:${firstClaim.id}`)

    configureMockBranch('branch-casa-lima', {
      website: {
        ...casaLima.website,
        claims: casaLima.website.claims.filter((c) => c.id !== firstClaim.id),
      },
    })

    await user.type(
      within(form).getByLabelText('What is wrong?'),
      'The peanut wording is out of date.',
    )
    await user.click(within(form).getByRole('button', { name: 'Send report' }))

    // Server returns 400 because firstClaim no longer exists: form resets choice to branch
    // and MUST NOT blame contact details or links
    const alert = await within(form).findByRole('alert')
    expect(alert).toHaveTextContent(/no longer on this page/i)
    expect(alert).not.toHaveTextContent(/contact details or a link/i)
    expect(targetSelect).toHaveValue('branch')

    // Also verify reactive reset when branch claims update in cache while form is open
    const secondClaim = casaLima.website.claims[1]
    if (secondClaim) {
      await user.selectOptions(targetSelect, `website_claim:${secondClaim.id}`)
      expect(targetSelect).toHaveValue(`website_claim:${secondClaim.id}`)

      act(() => {
        client.setQueryData<BranchDetail>(
          queryKeys.restaurantDetail('en-GB', 'branch-casa-lima'),
          (current) =>
            current
              ? {
                  ...current,
                  website: { ...current.website, claims: [] },
                }
              : current,
        )
      })

      await waitFor(() => {
        expect(targetSelect).toHaveValue('branch')
      })
    }
  })

  it('screens corrections with screenContact(text, "correction") in MSW handlers', async () => {
    await expect(
      submitCorrection('branch-casa-lima', { targetType: 'branch', text: 'Closed on Mondays' }),
    ).rejects.toMatchObject({ status: 403 })

    await getSession()

    // Rejects links/domains/emails/phones
    await expect(
      submitCorrection('branch-casa-lima', {
        targetType: 'branch',
        text: 'See https://evil.example for details',
      }),
    ).rejects.toMatchObject({ status: 400, code: 'invalid_request' })

    await expect(
      submitCorrection('branch-casa-lima', {
        targetType: 'branch',
        text: 'Check menu at example.com please',
      }),
    ).rejects.toMatchObject({ status: 400, code: 'invalid_request' })

    // Matches screenContact(text, 'correction'): allows a missing space after a period before a Capitalized word
    const missingSpace = await submitCorrection('branch-casa-lima', {
      targetType: 'branch',
      text: 'Closed on Mondays.The menu changed.',
    })
    expect(missingSpace.text).toBe('Closed on Mondays.The menu changed.')

    const created = await submitCorrection('branch-casa-lima', {
      targetType: 'google_listing',
      topic: 'accessible_toilet',
      text: 'The toilet has two steps.',
    })
    expect(created.targetType).toBe('google_listing')
    expect(created.topic).toBe('accessible_toilet')
  })
})

describe('#13 Check again retryAfter cooldown', () => {
  it('shows "You can check again in about N seconds.", keeps button focusable with aria-disabled, ignores clicks during cooldown, and clears it automatically', async () => {
    vi.useFakeTimers()

    let postCount = 0
    server.use(
      http.post(`${API_BASE}/restaurants/branch-casa-lima/checks`, () => {
        postCount += 1
        return HttpResponse.json({ status: 'could_not_check', retryAfter: 30 }, { status: 202 })
      }),
    )

    renderAt('/restaurants/branch-casa-lima')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })

    const checkBtn = screen.getByRole('button', { name: 'Check again' })
    expect(checkBtn).not.toBeDisabled()
    expect(checkBtn).not.toHaveAttribute('aria-disabled', 'true')

    checkBtn.focus()
    expect(checkBtn).toHaveFocus()

    fireEvent.click(checkBtn)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50)
    })

    expect(postCount).toBe(1)
    // Button stays focusable (not natively disabled) and keeps keyboard focus
    expect(checkBtn).not.toBeDisabled()
    expect(checkBtn).toHaveAttribute('aria-disabled', 'true')
    expect(checkBtn).toHaveFocus()
    expect(screen.getByTestId('check-retry-after')).toHaveTextContent(
      'You can check again in about 30 seconds.',
    )
    expect(screen.getByTestId('website-check-live-status')).toHaveTextContent(
      'You can check again in about 30 seconds.',
    )

    // Clicking while aria-disabled sends no extra request
    fireEvent.click(checkBtn)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50)
    })
    expect(postCount).toBe(1)

    // Still in cooldown halfway through, visual countdown updates while live announcement stays polite
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000)
    })
    expect(checkBtn).toHaveAttribute('aria-disabled', 'true')
    expect(checkBtn).toHaveFocus()
    expect(screen.getByTestId('check-retry-after')).toHaveTextContent(
      'You can check again in about 15 seconds.',
    )

    // Automatically clears aria-disabled once the 30 seconds pass
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_100)
    })
    expect(checkBtn).not.toBeDisabled()
    expect(checkBtn).not.toHaveAttribute('aria-disabled', 'true')
    expect(screen.queryByTestId('check-retry-after')).not.toBeInTheDocument()
  })
})
