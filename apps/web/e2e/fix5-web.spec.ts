import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'

async function expectNoAxeViolations(page: Page) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze()
  expect(results.violations).toEqual([])
}

function makeSession(overrides: {
  id?: string
  email?: string | null
  isDemo?: boolean
  csrfToken?: string
  activeCallId?: string | null
} = {}) {
  return {
    user: {
      id: overrides.id ?? 'user-alice',
      email: overrides.email === undefined ? 'alice@example.com' : overrides.email,
      isDemo: overrides.isDemo ?? false,
    },
    csrfToken: overrides.csrfToken ?? 'csrf-fix5-e2e',
    activeCallId: overrides.activeCallId ?? null,
    languages: { spoken: ['pt-PT', 'en-GB'], reading: ['en-GB', 'pt-PT'] },
    calling: {
      allowed: true,
      bookings: true,
      quota: { usedToday: 0, dailyLimit: 3, usedThisMonth: 0, monthlyLimit: 10 },
    },
  }
}

test.describe('Fix5 Playwright tests (#40, #41, #42, #43, #45)', () => {
  test.describe('#40 Delete-account dialog closes on cross-tab account change and re-checks session before deleting', () => {
    test.use({ serviceWorkers: 'block' })

    test('names account email, closes when another tab switches account, and refuses to delete if session changed just before confirm', async ({
      context,
    }) => {
      await context.addInitScript(() => {
        ;(globalThis as { __CALLAHEAD_DISABLE_MSW__?: boolean }).__CALLAHEAD_DISABLE_MSW__ = true
      })

      let currentSession = makeSession({
        id: 'user-alice',
        email: 'alice@example.com',
        csrfToken: 'csrf-alice',
      })
      let deleteAccountCount = 0

      await context.route('**/api/v1/session', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(currentSession),
        })
      })

      await context.route('**/api/v1/preferences', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            needs: [],
            spokenLang: null,
            readingLang: 'en-GB',
            textSize: 'standard',
            contrast: 'standard',
          }),
        })
      })

      await context.route('**/api/v1/account', async (route) => {
        if (route.request().method() === 'DELETE') {
          deleteAccountCount += 1
          await route.fulfill({ status: 204 })
          return
        }
        await route.continue()
      })

      // Tab 1: signed in as Alice, opens "Delete my account"
      const tab1 = await context.newPage()
      await tab1.goto('/preferences')
      await expect(tab1.getByTestId('header-account')).toContainText('Signed in as alice@example.com')
      await tab1.getByRole('button', { name: 'Delete my account' }).click()

      const dialog = tab1.getByRole('dialog', { name: 'Delete your account?' })
      await expect(dialog).toBeVisible()
      await expect(dialog).toContainText('Account: alice@example.com')
      await expect(dialog).toContainText(
        'This does not cancel any table that is booked. Ring the restaurant to cancel.',
      )
      await expectNoAxeViolations(tab1)

      // Tab 2: opens fresh already signed in as Bob (e.g. from a magic link)
      currentSession = makeSession({
        id: 'user-bob',
        email: 'bob@example.com',
        csrfToken: 'csrf-bob',
      })
      const tab2 = await context.newPage()
      await tab2.goto('/preferences')
      await expect(tab2.getByTestId('header-account')).toContainText('Signed in as bob@example.com')

      // Without firing any synthetic focus event on Tab 1, Tab 2's BroadcastChannel message
      // closes Tab 1's delete dialog and shows + announces the "not deleted" notice.
      await expect(dialog).toHaveCount(0)
      await tab1.bringToFront()
      await expect(tab1.getByTestId('header-account')).toContainText('Signed in as bob@example.com')
      await expect(tab1.getByRole('alert')).toContainText(
        'Another account is now signed in. Your account was not deleted.',
      )
      expect(deleteAccountCount).toBe(0)

      // Race check: open dialog as Bob, then server session switches to Charlie right before Confirm
      await tab1.getByRole('button', { name: 'Delete my account' }).click()
      const bobDialog = tab1.getByRole('dialog', { name: 'Delete your account?' })
      await expect(bobDialog).toContainText('Account: bob@example.com')

      currentSession = makeSession({
        id: 'user-charlie',
        email: 'charlie@example.com',
        csrfToken: 'csrf-charlie',
      })
      await bobDialog.getByRole('button', { name: 'Delete my account' }).click()

      await expect(bobDialog).toHaveCount(0)
      await expect(
        tab1.getByText('Another account is now signed in. Your account was not deleted.'),
      ).toBeVisible()
      expect(deleteAccountCount).toBe(0)
    })
  })

  test.describe('#41 EventSource reconnects after readyState CLOSED (2) from last event id', () => {
    test('reopens after 500 closes EventSource permanently, resumes from last seq, announces loss and return once', async ({
      page,
    }) => {
      await page.addInitScript(() => {
        ;(globalThis as { __CALLAHEAD_FAST_MOCKS__?: boolean }).__CALLAHEAD_FAST_MOCKS__ = true
        const log: string[] = []
        ;(globalThis as { __stateAnnouncements?: string[] }).__stateAnnouncements = log
        let lastSeen = ''
        const record = () => {
          const el = document.querySelector('[data-testid="live-state-announcements"]')
          const text = el?.textContent?.trim() ?? ''
          if (text && text !== lastSeen) {
            lastSeen = text
            log.push(text)
          }
        }
        window.addEventListener('DOMContentLoaded', () => {
          record()
          new MutationObserver(record).observe(document.body, {
            childList: true,
            subtree: true,
            characterData: true,
          })
        })
      })

      const sseResponses: Array<{ status: number; after: string; resumedAfter: string }> = []
      page.on('response', (res) => {
        if (/\/api\/v1\/calls\/[^/]+\/events/.test(res.url())) {
          const u = new URL(res.url())
          sseResponses.push({
            status: res.status(),
            after: u.searchParams.get('after') ?? '',
            resumedAfter: res.headers()['x-resumed-after'] ?? '',
          })
        }
      })

      // Tasca Mouraria drops the SSE stream mid-call; [sse-500-twice] makes the next two reconnects return 500,
      // forcing Chromium's EventSource into readyState === 2 (CLOSED for good).
      await page.goto('/restaurants/branch-mouraria/ask')
      await page.getByLabel(/^Step-free route to a table/i).check()
      await page.getByLabel(/^Accessible toilet/i).check()
      await page.getByText('Add your own question').click()
      await page.getByLabel(/^Add a short question in your own words/i).fill('[sse-500-twice] Step free?')
      await page.getByRole('button', { name: 'Review and call' }).click()
      await page.getByRole('button', { name: 'Start call' }).click()
      await expect(page).toHaveURL(/\/calls\/[^/]+\/live$/)

      const captionsRegion = page.getByTestId('captions-scroll-region')
      await expect(captionsRegion).toContainText('Tasca Mouraria, good afternoon.', {
        timeout: 10_000,
      })

      // Recover after two HTTP 500 CLOSED states (1s + 2s backoff) and receive post-drop captions + completion
      await expect(captionsRegion).toContainText(
        'Unfortunately the toilet has a narrow doorway.',
        { timeout: 15_000 },
      )
      await expect(page.getByRole('link', { name: 'View call summary' })).toBeVisible({
        timeout: 15_000,
      })

      // Verify two 500 responses occurred and the reopened stream resumed from seq > 0
      const failedAttempts = sseResponses.filter((r) => r.status === 500)
      const succeededAfterFail = sseResponses.filter(
        (r) => r.status === 200 && Number(r.after) > 0,
      )
      expect(failedAttempts).toHaveLength(2)
      expect(succeededAfterFail.length).toBeGreaterThanOrEqual(1)

      // Loss and return announced ONCE each, not on every retry
      const announcements = await page.evaluate(
        () => (globalThis as { __stateAnnouncements?: string[] }).__stateAnnouncements ?? [],
      )
      const diag = JSON.stringify({ announcements, sseResponses })
      expect(announcements.filter((a) => /Connection lost/i.test(a)), diag).toHaveLength(1)
      expect(announcements.filter((a) => a === 'Connection restored.'), diag).toHaveLength(1)

      // Once call has ended, no further reconnect attempts happen
      const countAtEnd = sseResponses.length
      await page.waitForTimeout(1500)
      expect(sseResponses.length).toBe(countAtEnd)
    })
  })

  test.describe('#42 Offline requests fail at once and recover on Try again', () => {
    test.use({ serviceWorkers: 'block' })

    test('shows offline message with Try again when opening a restaurant or searching offline, then loads when back online', async ({
      context,
      page,
    }) => {
      await page.addInitScript(() => {
        ;(globalThis as { __CALLAHEAD_DISABLE_MSW__?: boolean }).__CALLAHEAD_DISABLE_MSW__ = true
      })

      await context.route('**/api/v1/session', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(makeSession()),
        })
      })

      await context.route('**/api/v1/restaurants/search', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            results: [
              {
                id: 'branch-casa-lima',
                name: 'Casa Lima',
                neighbourhood: 'Alfama',
                cuisine: 'Portuguese',
                photo: null,
                websiteStatus: 'no_guide_found',
                filterResult: 'not_filtered',
              },
              {
                id: 'branch-oliveira',
                name: 'Taberna Oliveira',
                neighbourhood: 'Baixa',
                cuisine: 'Portuguese',
                photo: null,
                websiteStatus: 'no_website',
                filterResult: 'not_filtered',
              },
            ],
            nextCursor: null,
          }),
        })
      })

      await context.route('**/api/v1/restaurants/branch-casa-lima', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            id: 'branch-casa-lima',
            name: 'Casa Lima',
            address: 'Rua de São Miguel 18, 1100-544 Lisboa',
            neighbourhood: 'Alfama',
            cuisine: 'Portuguese',
            photo: null,
            websiteUrl: null,
            timeZone: 'Europe/Lisbon',
            defaultSpokenLang: 'pt-PT',
            isDemo: false,
            calling: { available: true, lastPhoneCheckAt: null },
            website: { status: 'no_website', checkedAt: null, claims: [], pdfTexts: [] },
            googleListing: null,
            reports: [],
            corrections: [],
          }),
        })
      })

      await context.route('**/api/v1/restaurants/branch-oliveira', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            id: 'branch-oliveira',
            name: 'Taberna Oliveira',
            address: 'Rua da Oliveira 4, Lisboa',
            neighbourhood: 'Baixa',
            cuisine: 'Portuguese',
            photo: null,
            websiteUrl: null,
            timeZone: 'Europe/Lisbon',
            defaultSpokenLang: 'pt-PT',
            isDemo: false,
            calling: { available: true, lastPhoneCheckAt: null },
            website: { status: 'no_website', checkedAt: null, claims: [], pdfTexts: [] },
            googleListing: null,
            reports: [],
            corrections: [],
          }),
        })
      })

      // 1. Unloaded route while offline: fails at once with offline message + Try again, then loads when back online
      await page.goto('/')
      await expect(page.getByRole('link', { name: /Casa Lima/i })).toBeVisible()

      await context.setOffline(true)
      await page.getByRole('link', { name: /Casa Lima/i }).click()

      await expect(
        page.getByText('You appear to be offline. Check your internet connection and try again.'),
      ).toBeVisible({ timeout: 5_000 })
      const retryBtn = page.getByRole('button', { name: 'Try again' })
      await expect(retryBtn).toBeVisible()

      await context.setOffline(false)
      // Coming back online updates the offline notice by itself before pressing Try again
      await expect(
        page.getByText('You are back online. Try again to load this page.'),
      ).toBeVisible({ timeout: 5_000 })
      await expect(
        page.getByText('You appear to be offline. Check your internet connection and try again.'),
      ).toHaveCount(0)

      await retryBtn.click()
      const casaLimaHeading = page.getByRole('heading', { level: 1, name: /Casa Lima/i })
      await expect(casaLimaHeading).toBeVisible()
      await expect(casaLimaHeading).toBeFocused()

      // 2. Already-loaded route fetching restaurant details offline: fails at once (no endless "Loading restaurant details..."), recovers on Try again
      await page.getByRole('link', { name: 'Back to Explore' }).click()
      await expect(page.getByRole('link', { name: /Taberna Oliveira/i })).toBeVisible()
      await context.setOffline(true)
      await page.getByRole('link', { name: /Taberna Oliveira/i }).click()

      await expect(
        page.getByText('You appear to be offline. Check your internet connection and try again.'),
      ).toBeVisible({ timeout: 5_000 })
      await expect(page.getByText('Loading restaurant details...')).toHaveCount(0)
      const retryBtn2 = page.getByRole('button', { name: 'Try again' })
      await expect(retryBtn2).toBeVisible()

      await context.setOffline(false)
      await retryBtn2.click()
      await expect(
        page.getByRole('heading', { level: 1, name: /Taberna Oliveira/i }),
      ).toBeVisible()
      await expectNoAxeViolations(page)
    })

    test('missing lazy page file (404 once) reloads automatically once and loads the page', async ({
      context,
      page,
    }) => {
      await page.addInitScript(() => {
        ;(globalThis as { __CALLAHEAD_DISABLE_MSW__?: boolean }).__CALLAHEAD_DISABLE_MSW__ = true
      })
      await context.route('**/api/v1/session', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(makeSession()),
        })
      })
      await context.route('**/api/v1/restaurants/search', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ results: [], nextCursor: null }),
        })
      })
      await context.route('**/api/v1/calls*', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ calls: [], nextCursor: null }),
        })
      })

      let chunkRequests = 0
      await page.route(/SavedScreen\.(tsx|js)(\?|$)/, async (route) => {
        chunkRequests += 1
        if (chunkRequests === 1) {
          await route.fulfill({ status: 404, contentType: 'text/plain', body: 'Not found' })
          return
        }
        await route.continue()
      })

      await page.goto('/')
      await expect(page.getByRole('heading', { level: 1, name: 'Explore' })).toBeVisible()

      await page
        .getByRole('navigation', { name: 'Primary navigation' })
        .getByRole('link', { name: 'Saved' })
        .click()

      await expect(
        page.getByRole('heading', { level: 1, name: 'Saved restaurants' }),
      ).toBeVisible({ timeout: 10_000 })
      expect(chunkRequests).toBe(2)
      await expectNoAxeViolations(page)
    })

    test('missing lazy page file (404 forever) reloads once without looping and shows Try again and Reload the page', async ({
      context,
      page,
    }) => {
      await page.addInitScript(() => {
        ;(globalThis as { __CALLAHEAD_DISABLE_MSW__?: boolean }).__CALLAHEAD_DISABLE_MSW__ = true
      })
      await context.route('**/api/v1/session', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(makeSession()),
        })
      })
      await context.route('**/api/v1/restaurants/search', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ results: [], nextCursor: null }),
        })
      })

      let chunkRequests = 0
      await page.route(/SavedScreen\.(tsx|js)(\?|$)/, async (route) => {
        chunkRequests += 1
        await route.fulfill({ status: 404, contentType: 'text/plain', body: 'Not found' })
      })

      await page.goto('/')
      await expect(page.getByRole('heading', { level: 1, name: 'Explore' })).toBeVisible()

      await page
        .getByRole('navigation', { name: 'Primary navigation' })
        .getByRole('link', { name: 'Saved' })
        .click()

      await expect(
        page.getByText(
          'This page could not be loaded. There may be a new version of CallAhead, so please reload the page.',
        ),
      ).toBeVisible({ timeout: 10_000 })
      await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible()
      await expect(page.getByRole('button', { name: 'Reload the page' })).toBeVisible()

      // Verify it reloaded exactly once (initial 404 + 1 reload 404) and does not loop
      await page.waitForTimeout(1000)
      expect(chunkRequests).toBe(2)
      await expectNoAxeViolations(page)
    })
  })

  test.describe('#43 Browser Back asks the leave question only during a call with an unsettled table', () => {
    test('browser Back warns during unsettled booking, stays on Stay, leaves in one press on Leave anyway, and works normally on other pages', async ({
      page,
    }) => {
      await page.addInitScript(() => {
        const g = globalThis as {
          __CALLAHEAD_FAST_MOCKS__?: boolean
          __CALLAHEAD_MOCK_BOOKING_SCENARIO__?: string
          __CALLAHEAD_MOCK_BOOKINGS_ENABLED__?: boolean
        }
        g.__CALLAHEAD_FAST_MOCKS__ = true
        g.__CALLAHEAD_MOCK_BOOKING_SCENARIO__ = 'not_all_met_booked'
        g.__CALLAHEAD_MOCK_BOOKINGS_ENABLED__ = true
      })

      // First verify normal Back works without warning on non-booking pages
      await page.goto('/')
      await expect(page.getByRole('link', { name: /Casa Lima/i })).toBeVisible()
      await page.getByRole('link', { name: /Casa Lima/i }).click()
      await expect(page).toHaveURL(/\/restaurants\/branch-casa-lima$/)
      await page.goBack()
      await expect(page).toHaveURL(/\/$/)
      await expect(page.getByRole('dialog')).toHaveCount(0)

      // Now start a live call with a table booking
      await page.goto('/restaurants/branch-casa-lima/ask')
      await page.getByLabel(/^Peanuts/i).check()
      await page.getByLabel(/^Book a table if this goes well/i).check()
      await page.getByLabel('First name').fill('Elena')
      await page.getByLabel('Last name').fill('Ribeiro')
      await page.getByLabel('Country').selectOption('+44')
      await page.getByLabel('Phone number').fill('07700 900777')
      await page.getByRole('button', { name: 'Review and call' }).click()
      await page.getByRole('button', { name: 'Start call' }).click()

      await expect(page).toHaveURL(/\/calls\/[^/]+\/live$/)
      const liveUrl = page.url()
      // Wait for unsettled booking panel so we know the call is connected with an active booking
      await expect(page.getByTestId('booking-offer-panel')).toBeVisible({ timeout: 10_000 })

      // Press browser Back -> leave dialog appears, URL stays on live call
      await page.goBack()
      const dialog = page.getByRole('dialog', { name: 'Leave this call?' })
      await expect(dialog).toBeVisible()
      await expect(dialog).toContainText(
        'We can only book your table while this page stays open. If you leave now, we will not book a table.',
      )
      await expect(page).toHaveURL(liveUrl)
      await expectNoAxeViolations(page)

      // Choose Stay -> remains on live call
      await dialog.getByRole('button', { name: 'Stay on live call' }).click()
      await expect(dialog).toHaveCount(0)
      await expect(page).toHaveURL(liveUrl)

      // Press browser Back again -> choose Leave anyway -> leaves with ONE press!
      await page.goBack()
      await expect(dialog).toBeVisible()
      await dialog.getByRole('button', { name: 'Leave anyway' }).click()
      await expect(page).not.toHaveURL(liveUrl)
    })
  })

  test.describe('#45 Follow-up box keeps focus while sending and preserves words when call ends', () => {
    test.use({ serviceWorkers: 'block' })

    test('keeps textarea enabled and focused while sending, then preserves unsent words and focuses View call summary on call end', async ({
      page,
    }) => {
      await page.addInitScript(() => {
        ;(globalThis as { __CALLAHEAD_DISABLE_MSW__?: boolean }).__CALLAHEAD_DISABLE_MSW__ = true
      })

      const callId = 'call-e2e-45'
      let callEnded = false
      const firstFollowUpGate: { release: (() => void) | null } = { release: null }
      let followUpCalls = 0
      let sseCount = 0

      await page.route('**/api/v1/session', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(makeSession({ activeCallId: callEnded ? null : callId })),
        })
      })

      await page.route(`**/api/v1/calls/${callId}`, async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            id: callId,
            kind: 'real',
            branch: {
              id: 'branch-casa-lima',
              name: 'Casa Lima',
              address: 'Rua de São Miguel 18, 1100-544 Lisboa',
              timeZone: 'Europe/Lisbon',
            },
            state: callEnded ? 'complete' : 'connected',
            createdAt: '2026-12-20T14:00:00Z',
            startedAt: '2026-12-20T14:00:05Z',
            ...(callEnded ? { endedAt: '2026-12-20T14:01:00Z' } : {}),
            sharing: { status: 'private' },
            spokenLang: 'pt-PT',
            readingLang: 'en-GB',
            questionIds: ['peanuts'],
            lastSeq: callEnded ? 6 : 2,
            revision: 1,
            captions: [],
            findings: [],
            followUps: [],
          }),
        })
      })

      await page.route(`**/api/v1/calls/${callId}/events*`, async (route) => {
        sseCount += 1
        if (!callEnded) {
          // Keep stream idle on first open, then send complete when polled/reconnected after callEnded flips
          await route.fulfill({
            status: 200,
            headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
            body: `retry: 300\n: connected-${sseCount}\n\n`,
          })
          return
        }
        const doneEvent = {
          callId,
          seq: 6,
          at: '2026-12-20T14:01:00Z',
          type: 'state',
          state: 'complete',
        }
        await route.fulfill({
          status: 200,
          headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
          body: `id: 6\nevent: state\ndata: ${JSON.stringify(doneEvent)}\n\n`,
        })
      })

      await page.route(`**/api/v1/calls/${callId}/follow-ups`, async (route) => {
        followUpCalls += 1
        await new Promise<void>((resolve) => {
          firstFollowUpGate.release = resolve
        })
        await route.fulfill({
          status: 202,
          contentType: 'application/json',
          body: JSON.stringify({ messageId: 'm-e2e-1', status: 'accepted' }),
        })
      })

      await page.goto(`/calls/${callId}/live`)
      await expect(page.getByText('Casa Lima')).toBeVisible()

      await page.getByRole('button', { name: 'Type a follow-up' }).click()
      const textarea = page.getByLabel('Ask a follow-up question')
      await expect(textarea).toBeFocused()
      await textarea.fill('Is the fryer separate?')
      await page.getByRole('button', { name: 'Send' }).click()

      // While request is in flight: textarea stays enabled & focused, Send button is disabled
      await expect(textarea).toBeEnabled()
      await expect(textarea).toBeFocused()
      await expect(page.getByRole('button', { name: 'Sending...' })).toBeDisabled()
      expect(followUpCalls).toBe(1)

      // Keep typing a new question while the first is still in flight
      await page.keyboard.type(' What about dessert?')
      await expect(textarea).toHaveValue('Is the fryer separate? What about dessert?')

      // Release response -> sent question is removed from the start and ONLY the new words stay, with focus kept
      firstFollowUpGate.release?.()
      await expect(textarea).toHaveValue('What about dessert?')
      await expect(textarea).toBeFocused()

      // Now call ends while the diner has unsent text in the box
      callEnded = true
      const unsentNotice = page.getByTestId('live-unsent-on-end')
      await expect(unsentNotice).toBeVisible({ timeout: 10_000 })
      await expect(unsentNotice).toContainText(
        'Your question was not sent, because the call has ended.',
      )
      await expect(unsentNotice).toContainText('What about dessert?')
      await expect(page.getByRole('link', { name: 'View call summary' })).toBeFocused()
      await expectNoAxeViolations(page)
    })
  })
})
