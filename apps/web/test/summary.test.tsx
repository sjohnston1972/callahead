import type { CallSnapshot } from '@callahead/contract'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { App, createAppQueryClient } from '../src/app/App'
import { seedMockCall } from '../src/mocks/callEngine'

function makeSummarySnapshot(overrides: Partial<CallSnapshot> = {}): CallSnapshot {
  return {
    id: 'call-summary-1',
    kind: 'simulated',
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
    questionIds: [
      'peanuts',
      'cross_contact',
      'allergen_menu',
      'step_free_route',
      'accessible_toilet',
    ],
    customQuestion: 'Are chips cooked in a separate fryer?',
    lastSeq: 18,
    revision: 5,
    captionsExpireAt: '2027-01-18T14:01:10Z',
    summaryText:
      'Staff reported peanuts are used in desserts, were unsure about shared equipment, confirmed an allergen menu and step-free route, and said there is no accessible toilet.',
    captions: [
      {
        utteranceId: 'u-s1',
        final: true,
        speaker: 'staff',
        original: 'Casa Lima, boa tarde.',
        originalLang: 'pt-PT',
        translated: 'Casa Lima, good afternoon.',
        translationStatus: 'ok',
      },
      {
        utteranceId: 'u-s2',
        final: true,
        speaker: 'staff',
        original: 'Não tenho a certeza sobre a fritadeira.',
        originalLang: 'pt-PT',
        translated: 'I am not sure about the fryer.',
        translationStatus: 'uncertain',
      },
    ],
    findings: [
      {
        id: 'f-peanuts',
        questionId: 'peanuts',
        topic: 'peanuts',
        status: 'answered',
        value: 'partial',
        text: 'Peanuts are used in desserts; grilled mains can be prepared without peanuts.',
        caveats: ['Confirm daily specials with kitchen staff.'],
        source: 'staff',
        observedAt: '2026-12-19T14:00:30Z',
        eligibleForSharing: true,
      },
      {
        id: 'f-cross',
        questionId: 'cross_contact',
        topic: 'cross_contact',
        status: 'unsure',
        value: 'unknown',
        text: 'Staff were unsure whether utensils and frying oil are kept separate.',
        caveats: ['Speak to the chef on arrival.'],
        source: 'staff',
        observedAt: '2026-12-19T14:00:40Z',
        eligibleForSharing: true,
      },
      {
        id: 'f-route',
        questionId: 'step_free_route',
        topic: 'step_free_route',
        status: 'no_answer',
        value: 'unknown',
        text: 'Staff did not finish answering this question.',
        caveats: [],
        source: 'staff',
        observedAt: '2026-12-19T14:00:50Z',
        eligibleForSharing: false,
      },
      {
        id: 'f-toilet',
        questionId: 'accessible_toilet',
        topic: 'accessible_toilet',
        status: 'not_asked',
        value: 'unknown',
        text: 'This question was not reached during the call.',
        caveats: [],
        source: 'staff',
        observedAt: '2026-12-19T14:00:55Z',
        eligibleForSharing: false,
      },
      {
        id: 'f-custom',
        questionId: 'custom',
        topic: 'custom',
        status: 'answered',
        value: 'no',
        text: 'Chips and starters share the same fryer.',
        caveats: ['Grilled dishes use a separate grill.'],
        source: 'staff',
        observedAt: '2026-12-19T14:01:00Z',
        eligibleForSharing: false,
      },
    ],
    followUps: [
      {
        messageId: 'm-1',
        clientMessageId: 'cm-1',
        text: 'Are chips cooked in a separate fryer?',
        status: 'spoken',
      },
    ],
    ...overrides,
  }
}

describe('Call summary screen (/calls/:id)', () => {
  it('groups findings under Food allergies, Access and Your questions, shows distinct non-answer statuses, warnings, captions, expiry, and share link', async () => {
    const user = userEvent.setup()
    seedMockCall(makeSummarySnapshot())

    const { container } = render(
      <App queryClient={createAppQueryClient()} initialEntries={['/calls/call-summary-1']} />,
    )

    expect(await screen.findByText('Casa Lima')).toBeInTheDocument()
    expect(
      screen.getByRole('heading', { level: 1, name: /Call summary/i }),
    ).toBeInTheDocument()
    expect(screen.getByText('Simulated call')).toBeInTheDocument()

    // Required SPEC section 13 warning word for word
    expect(
      screen.getByText(
        'Information from phone calls and websites can be wrong or out of date, and staff may not know the full kitchen process. Confirm your allergy with staff before ordering.',
      ),
    ).toBeInTheDocument()

    // Never uses the word "safe" anywhere on the Call summary screen
    expect(container.textContent?.toLowerCase()).not.toMatch(/\bsafe\b/)

    // Summary text displayed
    expect(
      screen.getByText(/Staff reported peanuts are used in desserts/i),
    ).toBeInTheDocument()

    // Findings grouped into Food allergies, Access, and Your questions
    const foodRegion = screen.getByRole('region', { name: 'Food allergies' })
    expect(within(foodRegion).getByText('Peanuts')).toBeInTheDocument()
    expect(
      within(foodRegion).getByText('Confirm daily specials with kitchen staff.'),
    ).toBeInTheDocument()
    expect(within(foodRegion).getByText('Shared equipment')).toBeInTheDocument()
    expect(within(foodRegion).getByText('Staff unsure')).toBeInTheDocument()

    const accessRegion = screen.getByRole('region', { name: 'Access' })
    expect(within(accessRegion).getByText('Step-free route to a table')).toBeInTheDocument()
    expect(within(accessRegion).getByText('No answer')).toBeInTheDocument()
    expect(within(accessRegion).getByText('Accessible toilet')).toBeInTheDocument()
    expect(within(accessRegion).getByText('Not asked')).toBeInTheDocument()

    const customRegion = screen.getByRole('region', { name: 'Your questions' })
    expect(
      within(customRegion).getByText('Chips and starters share the same fryer.'),
    ).toBeInTheDocument()
    expect(
      within(customRegion).getByText('Grilled dishes use a separate grill.'),
    ).toBeInTheDocument()

    // Captions show both languages with proper lang attributes and 30-day expiry date
    expect(screen.getByText(/Captions will be deleted on 18 Jan 2027/i)).toBeInTheDocument()
    expect(screen.getByText('Casa Lima, good afternoon.')).toHaveAttribute('lang', 'en-GB')
    expect(screen.getByText(/Casa Lima, boa tarde\./)).toHaveAttribute('lang', 'pt-PT')
    expect(screen.getByText('Uncertain translation')).toBeInTheDocument()

    // Review before sharing button is shown and navigates to W3 placeholder
    const shareLink = screen.getByRole('link', { name: /Review before sharing/i })
    expect(shareLink).toHaveAttribute('href', '/calls/call-summary-1/share')

    // Ask again preselects unresolved topics (cross_contact, allergen_menu, step_free_route, accessible_toilet)
    await user.click(screen.getByRole('link', { name: 'Ask again' }))
    expect(
      await screen.findByRole('button', { name: 'Review call details' }),
    ).toBeInTheDocument()
    expect(screen.getByLabelText(/^Shared equipment/i)).toBeChecked()
    expect(screen.getByLabelText(/^Accessible toilet/i)).toBeChecked()
    expect(screen.getByLabelText(/^Peanuts/i)).not.toBeChecked()
  })

  it('hides Review before sharing when no findings are eligibleForSharing and shows deleted captions message when expired', async () => {
    seedMockCall(
      makeSummarySnapshot({
        id: 'call-summary-deleted',
        kind: 'real',
        captions: [],
        captionsExpireAt: '2026-01-01T12:00:00Z',
        findings: [
          {
            id: 'f-custom-only',
            questionId: 'custom',
            topic: 'custom',
            status: 'answered',
            value: 'yes',
            text: 'Kitchen confirmed custom request.',
            caveats: [],
            source: 'staff',
            observedAt: '2026-12-19T14:01:00Z',
            eligibleForSharing: false,
          },
        ],
        followUps: [
          {
            messageId: 'm-deleted',
            clientMessageId: 'cm-deleted',
            text: null,
            status: 'spoken',
          },
        ],
      }),
    )

    render(
      <App queryClient={createAppQueryClient()} initialEntries={['/calls/call-summary-deleted']} />,
    )

    expect(
      await screen.findByText('The captions for this call have been deleted.'),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('heading', { level: 1, name: /Call summary/i }),
    ).toBeInTheDocument()

    // Real call has no demo/simulated label
    expect(screen.queryByText('Simulated call')).not.toBeInTheDocument()
    expect(screen.queryByText('Demo call to your phone')).not.toBeInTheDocument()

    // Deleted follow-up text message shown
    expect(screen.getByText('Follow-up text deleted after 30 days.')).toBeInTheDocument()

    // Review before sharing hidden with clear explanation
    expect(screen.queryByRole('link', { name: /Review before sharing/i })).not.toBeInTheDocument()
    expect(screen.getByText(/Sharing is unavailable/i)).toBeInTheDocument()
  })

  it('Finding 2 (summary): hides all answers and sharing button until the call is in a final state', async () => {
    seedMockCall(
      makeSummarySnapshot({
        id: 'call-summary-active',
        state: 'summarising',
        endedAt: undefined,
      }),
    )

    render(
      <App queryClient={createAppQueryClient()} initialEntries={['/calls/call-summary-active']} />,
    )

    expect(await screen.findByText('This call is still in progress.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Go to live call' })).toHaveAttribute(
      'href',
      '/calls/call-summary-active/live',
    )

    // NO provisional answers, NO summary overview, and NO Review before sharing link!
    expect(
      screen.queryByText(/Peanuts are used in desserts/i),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('link', { name: /Review before sharing/i }),
    ).not.toBeInTheDocument()
  })

  it('Findings 9, 10, 16, and 17: shows 90-day warning, neutral Your question label without misattribution, neutral Question label on not_asked, and accurate sharing visibility notice', async () => {
    const oldDate = new Date(Date.now() - 120 * 24 * 60 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z')

    seedMockCall(
      makeSummarySnapshot({
        id: 'call-summary-meta',
        sharing: { status: 'published', reportId: 'rep-pub-1' },
        customQuestion: 'Do you use sesame oil in sauces?',
        findings: [
          {
            id: 'f-old-peanuts',
            questionId: 'peanuts',
            topic: 'peanuts',
            status: 'answered',
            value: 'partial',
            text: 'Peanuts are used in desserts.',
            caveats: [],
            source: 'staff',
            observedAt: oldDate,
            eligibleForSharing: true,
          },
          {
            id: 'f-not-asked',
            questionId: 'accessible_toilet',
            topic: 'accessible_toilet',
            status: 'not_asked',
            value: 'unknown',
            text: 'This question was not reached.',
            caveats: [],
            source: 'staff',
            observedAt: '2026-12-19T14:01:00Z',
            eligibleForSharing: false,
          },
          {
            id: 'f-custom-1',
            questionId: 'custom',
            topic: 'custom',
            status: 'answered',
            value: 'yes',
            text: 'You asked: "Do you use sesame oil in sauces?" Staff said sauces use olive oil.',
            caveats: [],
            source: 'staff',
            observedAt: '2026-12-19T14:01:00Z',
            eligibleForSharing: false,
          },
          {
            id: 'f-custom-2',
            questionId: 'custom',
            topic: 'custom',
            status: 'answered',
            value: 'no',
            text: 'You asked: "Do you use a separate fryer?" Staff said there is only one fryer.',
            caveats: [],
            source: 'staff',
            observedAt: '2026-12-19T14:01:05Z',
            eligibleForSharing: false,
          },
        ],
      }),
    )

    render(
      <App queryClient={createAppQueryClient()} initialEntries={['/calls/call-summary-meta']} />,
    )

    expect(await screen.findByText('Casa Lima')).toBeInTheDocument()

    // Finding 9: 90-day warning on old finding
    expect(screen.getByText('May be out of date')).toBeInTheDocument()

    // Finding 10: fryer follow-up card MUST NOT display the initial customQuestion ("Do you use sesame oil in sauces?")
    const customRegion = screen.getByRole('region', { name: 'Your questions' })
    const fryerCard = within(customRegion)
      .getByText(/You asked: "Do you use a separate fryer\?"/i)
      .closest('article')
    expect(fryerCard).not.toBeNull()
    expect(fryerCard?.textContent).not.toContain('Do you use sesame oil in sauces?')
    expect(within(fryerCard as HTMLElement).getByRole('heading', { name: 'Your question' })).toBeInTheDocument()

    // Finding 16: not_asked card does NOT say "Question asked"
    expect(screen.queryByText(/Question asked:/i)).not.toBeInTheDocument()

    // Finding 17: published visibility notice instead of "Saved privately to your account."
    expect(screen.queryByText('Saved privately to your account.')).not.toBeInTheDocument()
    expect(screen.getByText(/published/i)).toBeInTheDocument()
  })

  it('Finding 17 (withdrawn): shows withdrawn visibility notice when sharing.status is withdrawn', async () => {
    seedMockCall(
      makeSummarySnapshot({
        id: 'call-summary-withdrawn',
        sharing: { status: 'withdrawn', reportId: 'rep-w-1' },
      }),
    )

    render(
      <App queryClient={createAppQueryClient()} initialEntries={['/calls/call-summary-withdrawn']} />,
    )

    expect(await screen.findByText(/withdrawn/i)).toBeInTheDocument()
    expect(screen.queryByText('Saved privately to your account.')).not.toBeInTheDocument()
  })

  it('Finding 11: Ask again transfers unresolved topics in memory only, not in browser history state', async () => {
    const user = userEvent.setup()
    seedMockCall(makeSummarySnapshot({ id: 'call-summary-mem' }))

    // Use BrowserRouter (no initialEntries) by navigating window history to /calls/call-summary-mem
    window.history.replaceState(null, '', '/calls/call-summary-mem')
    render(<App queryClient={createAppQueryClient()} />)

    expect(await screen.findByText('Casa Lima')).toBeInTheDocument()
    await user.click(screen.getByRole('link', { name: 'Ask again' }))

    expect(
      await screen.findByRole('button', { name: 'Review call details' }),
    ).toBeInTheDocument()
    expect(screen.getByLabelText(/^Shared equipment/i)).toBeChecked()

    // Browser history.state MUST NOT contain allergy topics!
    const historyDump = JSON.stringify(window.history.state ?? {}).toLowerCase()
    expect(historyDump).not.toContain('cross_contact')
    expect(historyDump).not.toContain('peanuts')
    expect(historyDump).not.toContain('accessible_toilet')
    window.history.replaceState(null, '', '/')
  })
})
