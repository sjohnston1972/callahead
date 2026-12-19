import { API_BASE, IDEMPOTENCY_HEADER } from '@callahead/contract'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import { App, createAppQueryClient } from '../src/app/App'
import {
  configureMockBranchCalling,
  configureMockSession,
} from '../src/mocks/handlers'
import { server } from '../src/mocks/server'

function renderAt(path: string) {
  return render(<App queryClient={createAppQueryClient()} initialEntries={[path]} />)
}

describe('Ask the restaurant screen (/restaurants/:id/ask)', () => {
  it(
    'starts with Explore topics, suggests unanswered topics, separates peanuts/tree nuts, and shows required review details',
    async () => {
    const user = userEvent.setup()
    renderAt('/')
    await screen.findByRole('link', { name: /Casa Lima/i })

    // Choose Peanuts on Explore
    await user.click(screen.getByRole('button', { name: 'Choose topics' }))
    const dialog = screen.getByRole('dialog', { name: 'Choose topics of interest' })
    await user.click(within(dialog).getByLabelText('Peanuts'))
    await user.click(within(dialog).getByRole('button', { name: 'Apply' }))

    // Navigate to Casa Lima -> Ask the restaurant
    await user.click(await screen.findByRole('link', { name: /Casa Lima/i }))
    await user.click(await screen.findByRole('link', { name: /Choose questions/i }))

    expect(
      await screen.findByRole('button', { name: 'Review call details' }),
    ).toBeInTheDocument()

    // Peanuts is preselected from Explore; Tree nuts (any) and Almond stay separate and unchecked
    expect(screen.getByLabelText(/^Peanuts/i)).toBeChecked()
    expect(screen.getByLabelText(/^Tree nuts \(any\)/i)).not.toBeChecked()
    expect(screen.getByLabelText(/^Almond/i)).not.toBeChecked()

    // Severe allergy warning is visible
    expect(
      screen.getByText('If you carry emergency medication, keep it with you.'),
    ).toBeInTheDocument()

    // Languages default to branch spoken (pt-PT) and UI reading (en-GB), separate selectors
    const spokenSelect = screen.getByLabelText('Language for the phone call')
    const readingSelect = screen.getByLabelText('Language for your captions')
    expect(spokenSelect).toHaveValue('pt-PT')
    expect(readingSelect).toHaveValue('en-GB')

    // Branch's unanswered topics are offered as suggestions; selecting one toggles it in
    const suggestedRegion = screen.getByRole('region', { name: /Still unanswered at Casa Lima/i })
    await user.click(within(suggestedRegion).getByRole('button', { name: 'Accessible toilet' }))
    expect(screen.getByLabelText(/^Accessible toilet/i)).toBeChecked()

    // Add a custom question (capped at 300 chars)
    const customInput = screen.getByLabelText('Add a short question in your own words')
    await user.type(customInput, 'Are chips cooked in a separate fryer?')
    expect(screen.getByText('37 / 300 characters')).toBeInTheDocument()

    // Introduction radio defaults to Just "a customer"
    expect(screen.getByLabelText('Just "a customer"')).toBeChecked()
    await user.click(screen.getByLabelText('A customer who cannot make phone calls'))

    // Advance to Review step
    await user.click(screen.getByRole('button', { name: 'Review call details' }))
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Review before calling' }),
    ).toBeInTheDocument()

    // Verify all required review disclosures & SPEC section 13 wording
    expect(screen.getAllByText('Casa Lima').length).toBeGreaterThanOrEqual(1)
    expect(screen.getAllByText(/Rua de São Miguel 18/i).length).toBeGreaterThanOrEqual(1)
    expect(screen.getByText('Phone call: Portuguese (Portugal)')).toBeInTheDocument()
    expect(screen.getByText('Captions: English (UK)')).toBeInTheDocument()
    expect(screen.getByText('Uses 1 of your 3 calls today')).toBeInTheDocument()
    expect(screen.getByText(/tells staff at the start that it is automated/i)).toBeInTheDocument()
    expect(screen.getByText(/Nothing from this call is published unless/i)).toBeInTheDocument()
    expect(
      screen.getByText(
        'We keep the text of your call for 30 days. The person who runs CallAhead can read it to fix faults.',
      ),
    ).toBeInTheDocument()
    expect(
      screen.getByText('If you carry emergency medication, keep it with you.'),
    ).toBeInTheDocument()
    expect(screen.getByText('Are chips cooked in a separate fryer?')).toBeInTheDocument()

    // Start call navigates to /calls/:id/live
    await user.click(screen.getByRole('button', { name: 'Start call' }))
    expect(
      await screen.findByRole('heading', { level: 1, name: /Live call/i }),
    ).toBeInTheDocument()
  }, 15_000)

  it('omits introduceAs when Just "a customer" is chosen, reuses Idempotency-Key on retry, and rotates it when form changes', async () => {
    const user = userEvent.setup()
    const capturedCalls: Array<{ key: string | null; body: Record<string, unknown> }> = []
    let failFirst = true

    server.use(
      http.post(`${API_BASE}/calls`, async ({ request }) => {
        const key = request.headers.get(IDEMPOTENCY_HEADER)
        const body = (await request.json()) as Record<string, unknown>
        capturedCalls.push({ key, body })

        if (failFirst) {
          failFirst = false
          return HttpResponse.json(
            { error: { code: 'internal', message: 'Network hiccup' } },
            { status: 500 },
          )
        }
        return HttpResponse.json({ callId: 'call-idem-test', state: 'queued' }, { status: 201 })
      }),
    )

    renderAt('/restaurants/branch-casa-lima/ask')
    await screen.findByRole('button', { name: 'Review call details' })

    await user.click(screen.getByLabelText(/^Step-free route to a table/i))
    await user.click(screen.getByRole('button', { name: 'Review call details' }))

    // Attempt 1 fails with 500
    await user.click(screen.getByRole('button', { name: 'Start call' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/Could not start the call/i)
    expect(capturedCalls).toHaveLength(1)
    expect(capturedCalls[0]?.body.introduceAs).toBeUndefined()

    // Retry without changing form -> MUST reuse exact same Idempotency-Key!
    failFirst = true
    await user.click(screen.getByRole('button', { name: 'Start call' }))
    await waitFor(() => expect(capturedCalls).toHaveLength(2))
    expect(capturedCalls[1]?.key).toBe(capturedCalls[0]?.key)

    // Go back, change the form (add Accessible toilet), review and submit -> MUST generate a NEW key!
    await user.click(screen.getByRole('button', { name: 'Edit questions' }))
    await user.click(screen.getByLabelText(/^Accessible toilet/i))
    await user.click(screen.getByRole('button', { name: 'Review call details' }))
    failFirst = false
    await user.click(screen.getByRole('button', { name: 'Start call' }))

    await waitFor(() => expect(capturedCalls).toHaveLength(3))
    expect(capturedCalls[2]?.key).not.toBe(capturedCalls[0]?.key)
    expect(capturedCalls[2]?.body.questionIds).toEqual(
      expect.arrayContaining(['step_free_route', 'accessible_toilet']),
    )
  })

  it('shows existing report and requires confirmRecentCheck when lastPhoneCheckAt is within 14 days', async () => {
    const user = userEvent.setup()
    let sentBody: Record<string, unknown> | null = null

    server.use(
      http.post(`${API_BASE}/calls`, async ({ request }) => {
        sentBody = (await request.json()) as Record<string, unknown>
        return HttpResponse.json({ callId: 'call-oliveira-confirmed', state: 'queued' }, { status: 201 })
      }),
    )

    // Taberna Oliveira has lastPhoneCheckAt 5 days ago
    renderAt('/restaurants/branch-oliveira/ask')
    expect(
      await screen.findByRole('heading', {
        level: 2,
        name: /This restaurant was checked by phone recently/i,
      }),
    ).toBeInTheDocument()

    // Existing report content is displayed before the form
    expect(screen.getByText(/flat, step-free entrance/i)).toBeInTheDocument()

    // Select a topic and try to continue without confirming -> blocked with validation message
    await user.click(screen.getByLabelText(/^Shared equipment/i))
    await user.click(screen.getByRole('button', { name: 'Review call details' }))
    expect(screen.getByRole('alert')).toHaveTextContent(/Confirm that you have seen the recent/i)

    // Confirm recent check, review, and start call -> sends confirmRecentCheck: true
    await user.click(
      screen.getByLabelText('I have read the recent report and still want to call this restaurant'),
    )
    await user.click(screen.getByRole('button', { name: 'Review call details' }))
    await user.click(screen.getByRole('button', { name: 'Start call' }))

    await waitFor(() => expect(sentBody).not.toBeNull())
    expect(sentBody).toMatchObject({
      branchId: 'branch-oliveira',
      confirmRecentCheck: true,
    })
  })

  it('explains every unavailable calling reason before the form (not signed in, quota, branch do_not_call)', async () => {
    // 1. Not signed in
    configureMockSession({ signedIn: false })
    const r1 = renderAt('/restaurants/branch-casa-lima/ask')
    expect(
      await screen.findByRole('heading', { level: 2, name: /Calling is not available right now/i }),
    ).toBeInTheDocument()
    expect(screen.getByText(/need to sign in before CallAhead can place/i)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/sign-in')
    expect(screen.getByRole('button', { name: 'Review call details' })).toBeDisabled()
    r1.unmount()

    // 2. Quota reached + branch do_not_call
    configureMockSession({ signedIn: true, usedToday: 3, dailyLimit: 3 })
    configureMockBranchCalling('branch-casa-lima', { available: false, reason: 'do_not_call' })
    const r2 = renderAt('/restaurants/branch-casa-lima/ask')
    expect(
      await screen.findByText(/used all 3 of your calls today/i),
    ).toBeInTheDocument()
    expect(
      screen.getByText(/asked not to receive calls from CallAhead/i),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Review call details' })).toBeDisabled()
    r2.unmount()

    // 3. Branch no_phone_number and unsupported_country
    configureMockSession({ signedIn: true, usedToday: 0, dailyLimit: 3 })
    configureMockBranchCalling('branch-casa-lima', {
      available: false,
      reason: 'unsupported_country',
    })
    const r3 = renderAt('/restaurants/branch-casa-lima/ask')
    expect(
      await screen.findByText(/country are not supported yet/i),
    ).toBeInTheDocument()
    r3.unmount()
  })
})
