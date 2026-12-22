import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'

const VIEWPORTS = [
  { name: '320px', width: 320, height: 640 },
  { name: '390px', width: 390, height: 844 },
  { name: '768px', width: 768, height: 1024 },
  { name: '1440px', width: 1440, height: 900 },
] as const

const shouldCaptureScreenshots =
  (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env
    ?.CAPTURE_W2_SCREENSHOTS === 'true'

async function maybeCaptureScreenshot(
  page: Page,
  fileName: string,
  options: { fullPage?: boolean } = { fullPage: true },
) {
  if (!shouldCaptureScreenshots) return
  await page.screenshot({
    path: `../../.agent-reports/W2-screenshots/${fileName}`,
    fullPage: options.fullPage ?? true,
  })
}

async function enableFastMockCalls(page: Page) {
  await page.addInitScript(() => {
    ;(globalThis as { __CALLAHEAD_FAST_MOCKS__?: boolean }).__CALLAHEAD_FAST_MOCKS__ = true
  })
}

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => {
    return document.documentElement.scrollWidth - document.documentElement.clientWidth
  })
  expect(overflow).toBeLessThanOrEqual(1)
}

async function expectNoAxeViolations(page: Page) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze()
  expect(results.violations).toEqual([])
}

async function expectHeaderControlsDoNotOverlapOrClip(page: Page) {
  const result = await page.evaluate(() => {
    const header = document.querySelector('header')
    if (!header) return { ok: false, reason: 'missing header' }
    const vw = document.documentElement.clientWidth
    const interactive = Array.from(header.querySelectorAll<HTMLElement>('a, button')).filter(
      (el) => {
        const style = window.getComputedStyle(el)
        const rect = el.getBoundingClientRect()
        return (
          style.display !== 'none' &&
          style.visibility !== 'hidden' &&
          rect.width > 0 &&
          rect.height > 0
        )
      },
    )

    const rects = interactive.map((el) => {
      const r = el.getBoundingClientRect()
      return {
        label: el.textContent?.trim() || el.getAttribute('aria-label') || el.tagName,
        left: r.left,
        right: r.right,
        top: r.top,
        bottom: r.bottom,
      }
    })

    for (const r of rects) {
      if (r.left < -1 || r.right > vw + 1) {
        return {
          ok: false,
          reason: `Control "${r.label}" clips viewport (${r.left}..${r.right} vs ${vw})`,
        }
      }
    }

    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i]
        const b = rects[j]
        if (!a || !b) continue
        const overlapsX = a.left < b.right - 1 && b.left < a.right - 1
        const overlapsY = a.top < b.bottom - 1 && b.top < a.bottom - 1
        if (overlapsX && overlapsY) {
          return { ok: false, reason: `Controls "${a.label}" and "${b.label}" overlap` }
        }
      }
    }

    return { ok: true, reason: '' }
  })

  expect(result.ok, result.reason).toBe(true)
}

async function tabToLocator(
  page: Page,
  target: import('@playwright/test').Locator,
  maxTabs = 80,
) {
  for (let i = 0; i < maxTabs; i++) {
    const isFocused = await target.evaluate((el) => el === document.activeElement)
    if (isFocused) return
    await page.keyboard.press('Tab')
  }
  await expect(target).toBeFocused()
}

async function expectNoPrivateDataInBrowserSurfaces(
  page: Page,
  consoleMessages: string[],
  visitedUrls: string[],
  forbiddenTerms: string[],
) {
  const joinedConsole = consoleMessages.join('\n').toLowerCase()
  const joinedUrls = [...visitedUrls, page.url()].join('\n').toLowerCase()
  const browserSurfaces = await page.evaluate(() => ({
    localStorage: JSON.stringify(window.localStorage),
    sessionStorage: JSON.stringify(window.sessionStorage),
    historyState: JSON.stringify(window.history.state ?? null),
  }))

  for (const term of forbiddenTerms) {
    const lower = term.toLowerCase()
    expect(joinedConsole, `console leaked "${term}"`).not.toContain(lower)
    expect(joinedUrls, `URL history leaked "${term}"`).not.toContain(lower)
    expect(browserSurfaces.localStorage.toLowerCase(), `localStorage leaked "${term}"`).not.toContain(lower)
    expect(browserSurfaces.sessionStorage.toLowerCase(), `sessionStorage leaked "${term}"`).not.toContain(lower)
    expect(browserSurfaces.historyState.toLowerCase(), `history.state leaked "${term}"`).not.toContain(lower)
  }
}

test.describe('W2 core user journeys', () => {
  test('full Casa Lima journey from Explore to Call summary with caveats, typed follow-up, Ask again, and full privacy checks across all storage surfaces', async ({
    page,
  }) => {
    await enableFastMockCalls(page)
    await page.setViewportSize({ width: 390, height: 844 })

    const consoleMessages: string[] = []
    const visitedUrls: string[] = []
    page.on('console', (msg) => {
      consoleMessages.push(msg.text())
    })
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) {
        visitedUrls.push(frame.url())
      }
    })

    // 1. Explore -> choose Peanuts topic -> open Casa Lima
    await page.goto('/')
    await expect(page.getByRole('link', { name: /Casa Lima/i })).toBeVisible()

    await page.getByRole('button', { name: 'Topics' }).click()
    const filterDialog = page.getByRole('dialog', { name: 'Choose topics of interest' })
    await filterDialog.locator('label[for="filter-topic-peanuts"]').click()
    await filterDialog.getByRole('button', { name: 'Apply' }).click()

    await page.getByRole('link', { name: /Casa Lima/i }).click()
    await expect(page.getByRole('heading', { level: 1, name: /Casa Lima/i })).toBeVisible()

    // 2. Website check -> Ask the restaurant
    await page.getByRole('link', { name: /Call Ahead/ }).click()
    await expect(
      page.getByRole('heading', { level: 1, name: /Ask the restaurant/i }),
    ).toBeVisible()

    // Peanuts preselected from Explore; select all suggested unanswered topics
    await expect(page.locator('#ask-topic-peanuts')).toBeChecked()
    await page.getByRole('button', { name: 'Select all suggested' }).click()
    await expect(page.locator('#ask-topic-cross_contact')).toBeChecked()
    await expect(page.locator('#ask-topic-allergen_menu')).toBeChecked()
    await expect(page.locator('#ask-topic-step_free_route')).toBeChecked()
    await expect(page.locator('#ask-topic-accessible_toilet')).toBeChecked()

    // Languages default to Portuguese (Portugal) and English (UK)
    await page.getByRole('button',{name:'Change',exact:true}).click()
    await expect(page.getByLabel('Language for the phone call')).toHaveValue('pt-PT')
    await expect(page.getByLabel('Language for your captions')).toHaveValue('en-GB')

    // Review step checks
    await page.getByRole('button', { name: 'Review and call' }).click()
    await expect(
      page.getByRole('heading', { level: 2, name: 'Review before calling' }),
    ).toBeVisible()
    await expect(page.getByText('Uses 1 of your 3 calls today')).toBeVisible()
    await expect(
      page.getByText(
        'We keep the word-for-word text of your call for 30 days, and the person who runs CallAhead can read it to fix faults. The answers and the summary stay until you delete the call.',
      ),
    ).toBeVisible()
    await expect(
      page.getByText('If you carry emergency medication, keep it with you.'),
    ).toBeVisible()

    // 3. Start call -> Live call
    await page.getByRole('button', { name: 'Start call' }).click()
    await expect(page.getByRole('heading', { level: 1, name: /Live call/i })).toBeVisible()
    await expect(page.getByText('Simulated call')).toBeVisible()

    // Wait until Connected and send a typed follow-up question
    await page.getByRole('button',{name:'Type a follow-up'}).click()
    const followUpInput = page.getByLabel('Ask a follow-up question')
    await expect(followUpInput).toBeEnabled({ timeout: 5000 })
    await followUpInput.fill('Do you use a separate fryer?')
    await page.getByRole('button', { name: 'Send' }).click()

    await page.locator('summary').filter({hasText:'Answers so far'}).click()
    // Finding 1: Live screen shows caveats next to answers and notes answers are not checked until call ends
    await expect(
      page.getByText('Confirm daily specials with kitchen staff before ordering.'),
    ).toBeVisible({ timeout: 8000 })
    await expect(page.getByText(/not checked until the call ends/i)).toBeVisible()

    // Follow-up becomes spoken on the call
    await expect(page.getByText('Spoken to staff')).toBeVisible({ timeout: 8000 })

    // Verify dual-language captions and uncertain translation label
    const captionsRegion = page.getByTestId('captions-scroll-region')
    await expect(captionsRegion.getByText('Casa Lima, good afternoon.')).toBeVisible({
      timeout: 8000,
    })
    await expect(captionsRegion.getByText('Casa Lima, boa tarde.')).toBeVisible()
    await expect(captionsRegion.getByText('Uncertain translation')).toBeVisible({ timeout: 8000 })

    // Wait for call to complete and navigate to Call summary
    const viewSummaryLink = page.getByRole('link', { name: 'View call summary' })
    await expect(viewSummaryLink).toBeVisible({ timeout: 15000 })
    await viewSummaryLink.click()

    // 4. Call summary verification
    await expect(page.getByRole('heading', { level: 1, name: /Call summary/i })).toBeVisible()
    await expect(page.getByRole('heading', { level: 2, name: 'Food allergies' })).toBeVisible()
    await expect(page.getByRole('heading', { level: 2, name: 'Access' })).toBeVisible()
    await expect(page.getByRole('heading', { level: 2, name: 'Your questions' })).toBeVisible()
    await expect(page.getByText('Staff unsure')).toBeVisible()
    await expect(
      page.getByText(/You asked: "Do you use a separate fryer\?"/i),
    ).toBeVisible()
    await page.locator("summary").filter({hasText:"Read the conversation"}).click()
    await expect(page.getByText(/Captions will be deleted on/i)).toBeVisible()
    await expect(
      page.getByText(
        'Information from phone calls and websites can be wrong or out of date, and staff may not know the full kitchen process. Confirm your allergy with staff before ordering.',
      ),
    ).toBeVisible()

    // Never use the word "safe" on Call summary
    const summaryTextContent = await page.locator('main').innerText()
    expect(summaryTextContent.toLowerCase()).not.toMatch(/\bsafe\b/)

    // Click "Ask again" to verify unresolved topic preselection stays strictly in memory (Finding 11)
    await page.getByRole('link', { name: 'Ask again' }).click()
    await expect(
      page.getByRole('heading', { level: 1, name: /Ask the restaurant/i }),
    ).toBeVisible()
    await expect(page.locator('#ask-topic-cross_contact')).toBeChecked()

    // Privacy check across localStorage, sessionStorage, history.state, console, and EVERY visited URL!
    await expectNoPrivateDataInBrowserSurfaces(page, consoleMessages, visitedUrls, [
      'separate fryer',
      'boa tarde',
      'peanuts',
      'cross_contact',
    ])

    // Go back to Call summary and verify simulated calls explain they cannot be shared
    await page.goBack()
    await expect(page.getByRole('heading', { level: 1, name: /Call summary/i })).toBeVisible()
    await expect(page.getByRole('link', { name: /Review before sharing/i })).toHaveCount(0)
    await expect(
      page.getByText('Simulated calls can never be shared as public reports.'),
    ).toBeVisible()

    await expectNoPrivateDataInBrowserSurfaces(page, consoleMessages, visitedUrls, [
      'separate fryer',
      'boa tarde',
      'peanuts',
      'cross_contact',
    ])
  })

  test('completes the Casa Lima journey by keyboard only', async ({ page }) => {
    await enableFastMockCalls(page)
    await page.setViewportSize({ width: 1440, height: 900 })

    await page.goto('/')
    const casaLink = page.getByRole('link', { name: /Casa Lima/i })
    await expect(casaLink).toBeVisible()

    // Tab to Casa Lima and press Enter
    await tabToLocator(page, casaLink)
    await page.keyboard.press('Enter')
    await expect(page.getByRole('heading', { level: 1, name: /Casa Lima/i })).toBeFocused()

    // Tab to Call Ahead and press Enter
    const callAhead = page.getByRole('link', { name: /Call Ahead/ })
    await tabToLocator(page, callAhead)
    await page.keyboard.press('Enter')
    await expect(page.getByRole('heading', { level: 1, name: /Ask the restaurant/i })).toBeFocused()

    // Tab to "Select all suggested" and activate with Enter
    const selectSuggested = page.getByRole('button', { name: 'Select all suggested' })
    await tabToLocator(page, selectSuggested)
    await page.keyboard.press('Enter')
    await expect(page.locator('#ask-topic-peanuts')).toBeChecked()

    // Tab to "Review and call" and press Enter
    const reviewBtn = page.getByRole('button', { name: 'Review and call' })
    await tabToLocator(page, reviewBtn, 100)
    await page.keyboard.press('Enter')
    await expect(
      page.getByRole('heading', { level: 2, name: 'Review before calling' }),
    ).toBeFocused()

    // Tab to "Start call" and press Enter
    const startBtn = page.getByRole('button', { name: 'Start call' })
    await tabToLocator(page, startBtn, 30)
    await page.keyboard.press('Enter')
    await expect(page.getByRole('heading', { level: 1, name: /Live call/i })).toBeFocused()

    // Reach the composer with the keyboard, then type and tab to Send.
    await tabToLocator(page, page.getByRole('button',{name:'Type a follow-up'}))
    await page.keyboard.press('Enter')
    const followUpInput = page.getByLabel('Ask a follow-up question')
    await expect(followUpInput).toBeEnabled({ timeout: 5000 })
    await tabToLocator(page, followUpInput, 30)
    await page.keyboard.type('Separate fryer?')

    const sendBtn = page.getByRole('button', { name: 'Send' })
    await tabToLocator(page, sendBtn, 10)
    await page.keyboard.press('Enter')
    await expect(page.getByText('Spoken to staff')).toBeVisible({ timeout: 8000 })

    // Wait for completion, Tab to View call summary and press Enter
    const summaryLink = page.getByRole('link', { name: 'View call summary' })
    await expect(summaryLink).toBeVisible({ timeout: 15000 })
    await page.keyboard.press('Home')
    await summaryLink.scrollIntoViewIfNeeded()
    const focusedViaShiftTab = async () => {
      for (let i = 0; i < 40; i++) {
        if (await summaryLink.evaluate((el) => el === document.activeElement)) return true
        await page.keyboard.press('Shift+Tab')
      }
      return false
    }
    const reached = await focusedViaShiftTab()
    expect(reached).toBe(true)

    await page.keyboard.press('Enter')
    const summaryHeading = page.getByRole('heading', { level: 1, name: /Call summary/i })
    await expect(summaryHeading).toBeVisible()
    await expect(summaryHeading).toBeFocused()
  })

  test('handles a dropped and resumed stream on Tasca Mouraria: shows disconnect warning and restores captions before completion', async ({
    page,
  }) => {
    await enableFastMockCalls(page)
    await page.setViewportSize({ width: 390, height: 844 })

    const sseResumedAfterValues: number[] = []
    page.on('response', (res) => {
      if (res.url().includes('/api/v1/calls/') && res.url().includes('/events')) {
        const header = res.headers()['x-resumed-after']
        if (header !== undefined) {
          sseResumedAfterValues.push(Number.parseInt(header, 10))
        }
      }
    })

    await page.goto('/restaurants/branch-mouraria/ask')
    await expect(
      page.getByRole('heading', { level: 1, name: /Ask the restaurant/i }),
    ).toBeVisible()

    await page.getByRole('button', { name: 'Select all suggested' }).click()
    await page.getByRole('button', { name: 'Review and call' }).click()
    await page.getByRole('button', { name: 'Start call' }).click()

    await expect(page.getByRole('heading', { level: 1, name: /Live call/i })).toBeVisible()

    // Assert disconnect warning appears BEFORE completion
    await expect(page.getByText('Reconnecting...', { exact: true })).toBeVisible({ timeout: 8000 })
    await expect(page.getByRole('link', { name: 'View call summary' })).not.toBeVisible()

    // Assert restored post-drop caption appears BEFORE completion (proving stream resumed, not just final snapshot)
    const captionsRegion = page.getByTestId('captions-scroll-region')
    await expect(
      captionsRegion.getByText(
        'Yes, the entrance is completely level from the street to the tables.',
      ),
    ).toBeVisible({ timeout: 8000 })
    await expect(page.getByRole('link', { name: 'View call summary' })).not.toBeVisible()

    // Wait for completion
    await expect(page.getByRole('link', { name: 'View call summary' })).toBeVisible({
      timeout: 15000,
    })

    // Confirm browser EventSource actually reconnected and the server resumed from cursor > 0
    expect(sseResumedAfterValues.length).toBeGreaterThanOrEqual(2)
    expect(sseResumedAfterValues.some((seq) => Number.isFinite(seq) && seq > 0)).toBe(true)

    // All 4 persisted captions present with zero duplicates
    await expect(captionsRegion.getByText('Tasca Mouraria, good afternoon.')).toBeVisible()
    await expect(
      captionsRegion.getByText('Unfortunately the toilet has a narrow doorway.'),
    ).toBeVisible()

    const utteranceIds = await page
      .locator('[data-utterance-id]')
      .evaluateAll((els) => els.map((el) => el.getAttribute('data-utterance-id')))
    expect(utteranceIds.length).toBe(4)
    expect(new Set(utteranceIds).size).toBe(4)

    // Summary has both recovered findings
    await page.getByRole('link', { name: 'View call summary' }).click()
    await expect(page.getByRole('heading', { level: 1, name: /Call summary/i })).toBeVisible()
    const accessRegion = page.getByRole('region', { name: 'Access' })
    await expect(
      accessRegion.getByText(/Step-free entrance directly from Rua da Mouraria/i),
    ).toBeVisible()
    await expect(accessRegion.getByText(/No wheelchair-accessible toilet on site/i)).toBeVisible()
  })
})

test.describe('W2 safety regressions with out-of-page server fixtures (surviving reload & delayed/failing responses)', () => {
  // Block MSW Service Worker and disable MSW boot so Playwright page.route acts as a real out-of-page backend that survives page.reload().
  test.use({ serviceWorkers: 'block' })

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      ;(globalThis as { __CALLAHEAD_DISABLE_MSW__?: boolean }).__CALLAHEAD_DISABLE_MSW__ = true
    })
  })

  const CASA_LIMA_BRANCH = {
    id: 'branch-casa-lima',
    name: 'Casa Lima',
    address: 'Rua de São Miguel 18, 1100-544 Lisboa',
    neighbourhood: 'Alfama',
    cuisine: 'Portuguese',
    photo: null,
    websiteUrl: 'https://casalima.example.com',
    timeZone: 'Europe/Lisbon',
    defaultSpokenLang: 'pt-PT',
    isDemo: false,
    calling: { available: true, lastPhoneCheckAt: null },
    website: { status: 'no_guide_found', checkedAt: null, claims: [], pdfTexts: [] },
    googleListing: null,
    reports: [],
    corrections: [],
  }

  test('double-tapping Start call against a delayed response sends only one request and creates one call', async ({
    page,
  }) => {
    let startRequests = 0
    let createdCallId: string | null = null

    await page.route('**/api/v1/session', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          user: { id: 'u-1', email: 'diner@example.com', isDemo: false },
          csrfToken: 'csrf-e2e-double-tap',
          activeCallId: createdCallId,
          languages: { spoken: ['pt-PT', 'en-GB'], reading: ['en-GB', 'pt-PT'] },
          calling: {
            allowed: true,
            quota: { usedToday: 0, dailyLimit: 3, usedThisMonth: 0, monthlyLimit: 10 },
          },
        }),
      })
    })

    await page.route('**/api/v1/restaurants/branch-casa-lima', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(CASA_LIMA_BRANCH),
      })
    })

    await page.route('**/api/v1/calls', async (route) => {
      if (route.request().method() !== 'POST') {
        await route.continue()
        return
      }
      startRequests += 1
      await new Promise((r) => setTimeout(r, 300))
      createdCallId = 'call-single-start-1'
      await route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({ callId: createdCallId, state: 'connected' }),
      })
    })

    await page.route('**/api/v1/calls/call-single-start-1', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 'call-single-start-1',
          kind: 'simulated',
          branch: {
            id: CASA_LIMA_BRANCH.id,
            name: CASA_LIMA_BRANCH.name,
            address: CASA_LIMA_BRANCH.address,
            timeZone: CASA_LIMA_BRANCH.timeZone,
          },
          state: 'connected',
          createdAt: '2026-12-19T14:00:00Z',
          startedAt: '2026-12-19T14:00:05Z',
          sharing: { status: 'private' },
          spokenLang: 'pt-PT',
          readingLang: 'en-GB',
          questionIds: ['peanuts'],
          lastSeq: 1,
          revision: 0,
          captions: [],
          findings: [],
          followUps: [],
        }),
      })
    })

    await page.route('**/api/v1/calls/call-single-start-1/events*', async (route) => {
      await route.fulfill({
        status: 200,
        headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
        body: ': connected\n\n',
      })
    })

    await page.goto('/restaurants/branch-casa-lima/ask')
    await expect(
      page.getByRole('heading', { level: 1, name: /Ask the restaurant/i }),
    ).toBeVisible()
    await page.getByRole('button', { name: 'Select all suggested' }).click()
    await page.getByRole('button', { name: 'Review and call' }).click()

    const startBtn = page.getByRole('button', { name: 'Start call' })
    await startBtn.dblclick()

    await expect(page.getByRole('heading', { level: 1, name: /Live call/i })).toBeVisible()
    expect(startRequests).toBe(1)
  })

  test('most important regression: favourable provisional answer downgraded during summarising + failed terminal snapshot leaves ZERO favourable answers on the page', async ({
    page,
  }) => {
    let phase: 'active' | 'terminal_fail' | 'terminal_ok' = 'active'

    const activeSnapshot = {
      id: 'call-downgrade-e2e',
      kind: 'simulated',
      branch: {
        id: CASA_LIMA_BRANCH.id,
        name: CASA_LIMA_BRANCH.name,
        address: CASA_LIMA_BRANCH.address,
        timeZone: CASA_LIMA_BRANCH.timeZone,
      },
      state: 'connected',
      createdAt: '2026-12-19T14:00:00Z',
      startedAt: '2026-12-19T14:00:05Z',
      sharing: { status: 'private' },
      spokenLang: 'pt-PT',
      readingLang: 'en-GB',
      questionIds: ['cross_contact'],
      lastSeq: 2,
      revision: 1,
      captions: [],
      findings: [
        {
          id: 'f-cross-1',
          questionId: 'cross_contact',
          topic: 'cross_contact',
          status: 'answered',
          value: 'yes',
          text: 'Provisional favourable answer: utensils are kept separate from peanuts.',
          caveats: ['Kitchen check still pending.'],
          source: 'staff',
          observedAt: '2026-12-19T14:00:20Z',
          eligibleForSharing: true,
        },
      ],
      followUps: [],
    }

    const terminalSnapshot = {
      ...activeSnapshot,
      state: 'complete',
      endedAt: '2026-12-19T14:01:00Z',
      lastSeq: 6,
      revision: 2,
      findings: [
        {
          id: 'f-cross-1',
          questionId: 'cross_contact',
          topic: 'cross_contact',
          status: 'unsure',
          value: 'unknown',
          text: 'Staff were unsure whether utensils and frying oil are kept separate.',
          caveats: ['Speak to the chef before ordering.'],
          source: 'staff',
          observedAt: '2026-12-19T14:00:55Z',
          eligibleForSharing: true,
        },
      ],
    }

    await page.route('**/api/v1/session', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          user: { id: 'u-1', email: 'diner@example.com', isDemo: false },
          csrfToken: 'csrf-e2e-downgrade',
          activeCallId: null,
          languages: { spoken: ['pt-PT', 'en-GB'], reading: ['en-GB', 'pt-PT'] },
          calling: {
            allowed: true,
            quota: { usedToday: 1, dailyLimit: 3, usedThisMonth: 1, monthlyLimit: 10 },
          },
        }),
      })
    })

    await page.route('**/api/v1/calls/call-downgrade-e2e', async (route) => {
      if (phase === 'active') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(activeSnapshot),
        })
        return
      }
      if (phase === 'terminal_fail') {
        await route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({
            error: { code: 'internal', message: 'Final snapshot unavailable' },
          }),
        })
        return
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(terminalSnapshot),
      })
    })

    await page.route('**/api/v1/calls/call-downgrade-e2e/events*', async (route) => {
      // Once the live stream emits summarising -> complete, fail the subsequent terminal snapshot reload!
      phase = 'terminal_fail'
      const events = [
        {
          callId: 'call-downgrade-e2e',
          seq: 4,
          at: '2026-12-19T14:00:45Z',
          type: 'state',
          state: 'summarising',
        },
        {
          callId: 'call-downgrade-e2e',
          seq: 6,
          at: '2026-12-19T14:01:00Z',
          type: 'state',
          state: 'complete',
        },
      ]
      const sseBody = events.map((e) => `id: ${e.seq}\ndata: ${JSON.stringify(e)}\n\n`).join('')
      await route.fulfill({
        status: 200,
        headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
        body: sseBody,
      })
    })

    await page.goto('/calls/call-downgrade-e2e/live')

    // Terminal event arrives and final snapshot reload fails -> NO favourable provisional answer may be on the page!
    await expect(
      page.getByRole('heading', { name: 'Could not load the final checked answers' }),
    ).toBeVisible({ timeout: 8000 })
    await expect(
      page.getByText(/Provisional favourable answer/i),
    ).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible()

    // Server recovers -> Try again loads authoritative downgraded finding
    phase = 'terminal_ok'
    await page.getByRole('button', { name: 'Try again' }).click()

    await expect(
      page.getByText('Staff were unsure whether utensils and frying oil are kept separate.'),
    ).toBeVisible()
    await expect(page.getByText('Staff unsure')).toBeVisible()
    await expect(page.getByText(/Provisional favourable answer/i)).toHaveCount(0)
  })

  test('survives an actual browser reload without storing private call content in browser storage', async ({
    page,
  }) => {
    let failSnapshot = false
    let endCallCount = 0

    await page.route('**/api/v1/session', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          user: { id: 'u-1', email: 'diner@example.com', isDemo: false },
          csrfToken: 'csrf-e2e-reload',
          activeCallId: 'call-reload-live-1',
          languages: { spoken: ['pt-PT', 'en-GB'], reading: ['en-GB', 'pt-PT'] },
          calling: {
            allowed: true,
            quota: { usedToday: 1, dailyLimit: 3, usedThisMonth: 1, monthlyLimit: 10 },
          },
        }),
      })
    })

    await page.route('**/api/v1/restaurants/branch-casa-lima', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(CASA_LIMA_BRANCH),
      })
    })

    await page.route('**/api/v1/calls/call-reload-live-1', async (route) => {
      if (failSnapshot) {
        await route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ error: { code: 'internal', message: 'Temporary error' } }),
        })
        return
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 'call-reload-live-1',
          kind: 'simulated',
          branch: {
            id: CASA_LIMA_BRANCH.id,
            name: CASA_LIMA_BRANCH.name,
            address: CASA_LIMA_BRANCH.address,
            timeZone: CASA_LIMA_BRANCH.timeZone,
          },
          state: 'connected',
          createdAt: '2026-12-19T14:00:00Z',
          startedAt: '2026-12-19T14:00:05Z',
          sharing: { status: 'private' },
          spokenLang: 'pt-PT',
          readingLang: 'en-GB',
          questionIds: ['peanuts'],
          lastSeq: 1,
          revision: 0,
          captions: [
            {
              utteranceId: 'u-reload-1',
              final: true,
              speaker: 'staff',
              original: 'Casa Lima, boa tarde.',
              originalLang: 'pt-PT',
              translated: 'Casa Lima, good afternoon.',
              translationStatus: 'ok',
            },
          ],
          findings: [],
          followUps: [],
        }),
      })
    })

    await page.route('**/api/v1/calls/call-reload-live-1/events*', async (route) => {
      await route.fulfill({
        status: 200,
        headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
        body: ': connected\n\n',
      })
    })

    await page.route('**/api/v1/calls/call-reload-live-1/end', async (route) => {
      endCallCount += 1
      await route.fulfill({
        status: 202,
        contentType: 'application/json',
        body: JSON.stringify({ state: 'ending' }),
      })
    })

    // 1. Open active call, then reload while snapshot fails -> recovery screen still offers End call (Finding 12)!
    await page.goto('/calls/call-reload-live-1/live')
    await expect(
      page.getByTestId('captions-scroll-region').getByText('Casa Lima, good afternoon.'),
    ).toBeVisible()

    failSnapshot = true
    await page.reload()

    await expect(page.getByText('Connection lost. The call may still be active.')).toBeVisible()
    await page.getByRole('button', { name: 'End call' }).click()
    await page.getByRole('button', { name: 'End call now' }).click()
    expect(endCallCount).toBe(1)

    // 2. Navigate to Ask after reload -> session.activeCallId blocks a second call and offers Open live call (Finding 4)!
    await page.goto('/restaurants/branch-casa-lima/ask')
    await expect(page.getByRole('link', { name: 'Open live call' })).toHaveAttribute(
      'href',
      '/calls/call-reload-live-1/live',
    )
    await expect(page.getByRole('button', { name: 'Review and call' })).toBeDisabled()

    // Confirm ZERO private call data in localStorage, sessionStorage, or history.state
    await expectNoPrivateDataInBrowserSurfaces(page, [], [], ['boa tarde', 'peanuts'])
  })
})

test.describe('W2 accessibility, layout, screenshots, and 200% text across viewports', () => {
  for (const vp of VIEWPORTS) {
    test(`Ask, Live, and Summary screens have no axe violations and no sideways scroll at ${vp.name}`, async ({
      page,
    }) => {
      await enableFastMockCalls(page)
      await page.setViewportSize({ width: vp.width, height: vp.height })

      // 1. Ask the restaurant
      await page.goto('/restaurants/branch-casa-lima/ask')
      await expect(
        page.getByRole('heading', { level: 1, name: /Ask the restaurant/i }),
      ).toBeVisible()
      await page.getByRole('button', { name: 'Select all suggested' }).click()
      await page.evaluate(() => window.scrollTo(0, 0))

      await expectNoHorizontalScroll(page)
      await expectHeaderControlsDoNotOverlapOrClip(page)
      // At the end of the page, so that no row lies half under the docked button while axe measures.
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
      await expectNoAxeViolations(page)
      if (vp.width === 390 || vp.width === 1440) {
        await maybeCaptureScreenshot(page, `ask-${vp.width}.png`)
      }

      // 2. Advance through Review to Live call
      await page.getByRole('button', { name: 'Review and call' }).click()
      await expect(
        page.getByRole('heading', { level: 2, name: 'Review before calling' }),
      ).toBeVisible()
      await expectNoHorizontalScroll(page)
      await expectNoAxeViolations(page)

      await page.getByRole('button', { name: 'Start call' }).click()
      await expect(page.getByRole('heading', { level: 1, name: /Live call/i })).toBeVisible()
      // Wait until late in the call (multiple captions + answers including uncertain translation & step-free route)
      const captionsRegion = page.getByTestId('captions-scroll-region')
      await expect(captionsRegion.getByText('Casa Lima, good afternoon.')).toBeVisible({
        timeout: 8000,
      })
      await expect(captionsRegion.getByText('Uncertain translation')).toBeVisible({ timeout: 8000 })
      await expect(
        captionsRegion.getByText(/entrance from the street into the dining room is completely step-free/i),
      ).toBeVisible({ timeout: 10000 })
      if (vp.width === 1440) {
        // Long captions scroll inside their box. They must not leave empty space under the page.
        const spare = await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight)
        expect(spare).toBeLessThan(200)
      }
      if (vp.width === 390 || vp.width === 1440) {
        await page.evaluate(() => window.scrollTo(0, 0))
        // Viewport-size screenshot (not full page) taken late in the active call
        await maybeCaptureScreenshot(page, `live-${vp.width}.png`, { fullPage: false })
      }

      await expectNoHorizontalScroll(page)
      await expectHeaderControlsDoNotOverlapOrClip(page)
      await expectNoAxeViolations(page)

      // 3. Complete and check Call summary
      const summaryLink = page.getByRole('link', { name: 'View call summary' })
      await expect(summaryLink).toBeVisible({ timeout: 15000 })
      await summaryLink.click()

      await expect(page.getByRole('heading', { level: 1, name: /Call summary/i })).toBeVisible()
      await expect(page.getByRole('heading', { level: 2, name: 'Food allergies' })).toBeVisible()

      await expectNoHorizontalScroll(page)
      await expectHeaderControlsDoNotOverlapOrClip(page)
      await expectNoAxeViolations(page)
      if (vp.width === 390 || vp.width === 1440) {
        await maybeCaptureScreenshot(page, `summary-${vp.width}.png`)
      }
    })
  }

  test('Ask, Live, and Summary screens do not overflow horizontally or clip header controls at 200% text on 320px', async ({
    page,
  }) => {
    await enableFastMockCalls(page)
    await page.setViewportSize({ width: 320, height: 640 })

    // 1. Ask screen at 200% text
    await page.goto('/restaurants/branch-casa-lima/ask')
    await expect(
      page.getByRole('heading', { level: 1, name: /Ask the restaurant/i }),
    ).toBeVisible()
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%'
    })
    await expectHeaderControlsDoNotOverlapOrClip(page)
    await expectNoHorizontalScroll(page)

    // Select suggested topics, review, and start call
    await page.getByRole('button', { name: 'Select all suggested' }).click()
    await page.getByRole('button', { name: 'Review and call' }).click()
    await expect(
      page.getByRole('heading', { level: 2, name: 'Review before calling' }),
    ).toBeVisible()
    await expectNoHorizontalScroll(page)

    await page.getByRole('button', { name: 'Start call' }).click()
    await expect(page.getByRole('heading', { level: 1, name: /Live call/i })).toBeVisible()
    await expect(
      page.getByTestId('captions-scroll-region').getByText('Casa Lima, good afternoon.'),
    ).toBeVisible({ timeout: 8000 })
    await expectHeaderControlsDoNotOverlapOrClip(page)
    await expectNoHorizontalScroll(page)

    const summaryLink = page.getByRole('link', { name: 'View call summary' })
    await expect(summaryLink).toBeVisible({ timeout: 15000 })
    await summaryLink.click()

    await expect(page.getByRole('heading', { level: 1, name: /Call summary/i })).toBeVisible()
    await expectHeaderControlsDoNotOverlapOrClip(page)
    await expectNoHorizontalScroll(page)
  })
})

async function expectElementInViewportAndUncovered(
  page: Page,
  locator: import('@playwright/test').Locator,
  label: string,
) {
  const result = await locator.evaluate((el) => {
    const rect = el.getBoundingClientRect()
    const vw = window.innerWidth
    const vh = window.innerHeight
    const fullyInside =
      rect.width > 0 &&
      rect.height > 0 &&
      rect.left >= -1 &&
      rect.top >= -1 &&
      rect.right <= vw + 1 &&
      rect.bottom <= vh + 1

    const cx = rect.left + rect.width / 2
    const cy = rect.top + rect.height / 2
    const topEl = document.elementFromPoint(cx, cy)
    const uncovered = topEl !== null && (topEl === el || el.contains(topEl))

    return {
      fullyInside,
      uncovered,
      rect: {
        left: Math.round(rect.left),
        top: Math.round(rect.top),
        right: Math.round(rect.right),
        bottom: Math.round(rect.bottom),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      },
      viewport: { vw, vh },
      topTag: topEl?.tagName ?? null,
      topText: topEl?.textContent?.trim().slice(0, 40) ?? null,
    }
  })

  expect(
    result.fullyInside,
    `${label} is outside viewport ${result.viewport.vw}x${result.viewport.vh}: rect=${JSON.stringify(result.rect)}`,
  ).toBe(true)
  expect(
    result.uncovered,
    `${label} is covered at center by <${result.topTag}> "${result.topText}": rect=${JSON.stringify(result.rect)}`,
  ).toBe(true)
}

test.describe('Issues #1 and #5: Live call sticky bottom bar, laptop side-by-side layout, and 320px/200% text usability', () => {
  const LIVE_CHECK_VIEWPORTS = [
    { name: '390x844 phone', width: 390, height: 844 },
    { name: '768x1024 tablet', width: 768, height: 1024 },
    { name: '1280x720 laptop', width: 1280, height: 720 },
  ] as const

  for (const vp of LIVE_CHECK_VIEWPORTS) {
    test(`keeps follow-up input, Send, and End call inside viewport and uncovered throughout Casa Lima call at ${vp.name}`, async ({
      page,
    }) => {
      await enableFastMockCalls(page)
      await page.setViewportSize({ width: vp.width, height: vp.height })

      await page.goto('/restaurants/branch-casa-lima/ask')
      await expect(
        page.getByRole('heading', { level: 1, name: /Ask the restaurant/i }),
      ).toBeVisible()
      await page.getByRole('button', { name: 'Select all suggested' }).click()
      await page.getByRole('button', { name: 'Review and call' }).click()
      await page.getByRole('button', { name: 'Start call' }).click()

      await expect(page.getByRole('heading', { level: 1, name: /Live call/i })).toBeVisible()
      await page.getByRole('button',{name:'Type a follow-up'}).click()
      await expect(page.getByLabel('Ask a follow-up question')).toBeVisible()

      const captionsRegion = page.getByTestId('captions-scroll-region')

      // Atomic browser check so fast-mode completion cannot race between separate element RPCs
      const checkControls = async (stage: string) => {
        const audit = await page.evaluate(
          ({ checkPhoneHeight }) => {
            const vw = window.innerWidth
            const vh = window.innerHeight

            const inspect = (el: HTMLElement | null, name: string) => {
              if (!el) return { name, ok: false, reason: 'missing from DOM' }
              const rect = el.getBoundingClientRect()
              const fullyInside =
                rect.width > 0 &&
                rect.height > 0 &&
                rect.left >= -1 &&
                rect.top >= -1 &&
                rect.right <= vw + 1 &&
                rect.bottom <= vh + 1
              if (!fullyInside) {
                return {
                  name,
                  ok: false,
                  reason: `outside ${vw}x${vh}: rect=${JSON.stringify({
                    left: Math.round(rect.left),
                    top: Math.round(rect.top),
                    right: Math.round(rect.right),
                    bottom: Math.round(rect.bottom),
                  })}`,
                }
              }
              const cx = rect.left + rect.width / 2
              const cy = rect.top + rect.height / 2
              const topEl = document.elementFromPoint(cx, cy)
              const uncovered = topEl !== null && (topEl === el || el.contains(topEl))
              if (!uncovered) {
                return {
                  name,
                  ok: false,
                  reason: `covered at center by <${topEl?.tagName ?? 'null'}> "${topEl?.textContent?.trim().slice(0, 40) ?? ''}"`,
                }
              }
              return { name, ok: true, reason: '', rect }
            }

            const inputEl = document.getElementById('follow-up-input')
            const barEl = document.querySelector<HTMLElement>('[data-testid="live-bottom-bar"]')
            // The question field is its own part directly above the two buttons.
            const fieldEl = document.querySelector<HTMLElement>('.actions-above')
            const buttons = Array.from(
              document.querySelectorAll<HTMLButtonElement>('.actions-above button, .actions button'),
            )
            const sendEl = buttons.find((b) => /Send|Sending/i.test(b.textContent ?? '')) ?? null
            const endEl = buttons.find((b) => /End call|Ending/i.test(b.textContent ?? '')) ?? null

            const checks = [
              inspect(inputEl, 'input'),
              inspect(sendEl, 'Send'),
              inspect(endEl, 'End call'),
            ]

            let captionsHeight = 0
            let captionsBottom = 0
            let barTop = 0
            if (checkPhoneHeight) {
              const capEl = document.querySelector<HTMLElement>(
                '[data-testid="captions-scroll-region"]',
              )
              if (capEl && barEl) {
                const capRect = capEl.getBoundingClientRect()
                const barRect = (fieldEl ?? barEl).getBoundingClientRect()
                captionsHeight = capRect.height
                captionsBottom = capRect.bottom
                barTop = barRect.top
              }
            }

            return { checks, captionsHeight, captionsBottom, barTop }
          },
          { checkPhoneHeight: vp.width === 390 && vp.height === 844 },
        )

        for (const item of audit.checks) {
          expect(item.ok, `${stage} ${item.name}: ${item.reason}`).toBe(true)
        }

        if (vp.width === 390 && vp.height === 844) {
          // Captions must keep at least half of the height on 390x844 (>= 422px)
          expect(
            audit.captionsHeight,
            `${stage} captions height on 390x844 should be >= 422px`,
          ).toBeGreaterThanOrEqual(422)
          // The bottom bar must not cover captions
          expect(
            audit.captionsBottom,
            `${stage} captions bottom should sit above sticky bottom bar`,
          ).toBeLessThanOrEqual(audit.barTop + 1)
        }
      }

      // Check immediately upon entering Live call (queued/ringing/connected)
      await checkControls('initial')

      // Check after every few captions as Casa Lima plays out (2, 5, 8, and 10+ captions)
      for (const minCaptions of [2, 5, 8, 10]) {
        await page.waitForFunction(
          (count) => document.querySelectorAll('[data-utterance-id]').length >= count,
          minCaptions,
          { timeout: 10000 },
        )
        await checkControls(`after-${minCaptions}-captions`)

        if (minCaptions === 10 && vp.width === 1280) {
          // Capture late-call viewport-size screenshot on 1280x720 laptop
          await maybeCaptureScreenshot(page, 'live-1280.png', { fullPage: false })
        }
      }

      // On 1280x720 (1100px+ laptop), verify Issue #5: captions and "Answers so far" are side by side
      if (vp.width >= 1100) {
        const answersHeading = page.getByRole('heading', { name: 'Answers so far' })
        await expect(answersHeading).toBeVisible()
        const captionsBox = await captionsRegion.boundingBox()
        const answersBox = await answersHeading.boundingBox()
        expect(captionsBox).not.toBeNull()
        expect(answersBox).not.toBeNull()
        if (!captionsBox || !answersBox) {
          throw new Error('Missing bounding box for captions or answers')
        }
        expect(
          answersBox.x,
          'Answers so far should be positioned to the right of captions on 1100px+ laptop',
        ).toBeGreaterThanOrEqual(captionsBox.x + captionsBox.width - 2)
        expect(
          Math.abs(answersBox.y - captionsBox.y),
          'Answers so far and captions should be aligned side by side vertically',
        ).toBeLessThan(120)
      }

      // Wait for call to finish cleanly
      await expect(page.getByRole('link', { name: 'View call summary' })).toBeVisible({
        timeout: 15000,
      })
    })
  }

  test('on a phone with the keyboard open, a three-line question stays in view with Send and End call', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/restaurants/branch-casa-lima/ask')
    await page.getByRole('button', { name: 'Select all suggested' }).click()
    await page.getByRole('button', { name: 'Review and call' }).click()
    await page.getByRole('button', { name: 'Start call' }).click()

    await page.getByRole('button',{name:'Type a follow-up'}).click()
    const input = page.getByLabel('Ask a follow-up question')
    await expect(input).toBeEnabled({ timeout: 20_000 })
    await input.click()
    // What is left of the screen above a phone's keyboard.
    await page.setViewportSize({ width: 390, height: 350 })
    await input.pressSequentially(
      'Is the oil in the fryer used for anything with nuts in it, and could you please ask the chef about the sauce too?',
    )
    await expect(input).toBeFocused()
    await expectElementInViewportAndUncovered(page, input, 'keyboard open: question')
    await expectElementInViewportAndUncovered(page, page.getByRole('button', { name: 'Send' }), 'keyboard open: Send')
    await expectElementInViewportAndUncovered(page, page.getByRole('button', { name: 'End call' }), 'keyboard open: End call')
  })

  test('at 320px wide and 200% text, stops sticking full composer when > 40% height and keeps End call and Type a follow-up in view', async ({
    page,
  }) => {
    await enableFastMockCalls(page)
    await page.setViewportSize({ width: 320, height: 640 })

    await page.goto('/restaurants/branch-casa-lima/ask')
    await expect(
      page.getByRole('heading', { level: 1, name: /Ask the restaurant/i }),
    ).toBeVisible()
    await page.getByRole('button', { name: 'Select all suggested' }).click()
    await page.getByRole('button', { name: 'Review and call' }).click()
    await page.getByRole('button', { name: 'Start call' }).click()

    await expect(page.getByRole('heading', { level: 1, name: /Live call/i })).toBeVisible()
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%'
    })
    await expect(
      page.getByTestId('captions-scroll-region').getByText('Casa Lima, good afternoon.'),
    ).toBeVisible({ timeout: 8000 })

    // Sticky bar height must stay <= 40% of 640px (256px) and keep End call + "Type a follow-up" in view
    const typeQuestionBtn = page.getByRole('button', { name: 'Type a follow-up' })
    const endBtn = page.getByRole('button', { name: 'End call' })
    await expect(typeQuestionBtn).toBeVisible()
    await expect(endBtn).toBeVisible()

    await expectElementInViewportAndUncovered(page, typeQuestionBtn, '320px/200% Type a follow-up')
    await expectElementInViewportAndUncovered(page, endBtn, '320px/200% End call')

    const stickyBarBox = await page.getByTestId('live-bottom-bar').boundingBox()
    expect(stickyBarBox).not.toBeNull()
    if (!stickyBarBox) {
      throw new Error('Missing bounding box for live-bottom-bar')
    }
    expect(stickyBarBox.height).toBeLessThanOrEqual(640 * 0.4)

    await expectNoHorizontalScroll(page)

    // Clicking "Type a follow-up" brings the follow-up input into view and focuses it
    await typeQuestionBtn.click()
    const input = page.getByLabel('Ask a follow-up question')
    await expect(input).toBeFocused()
    await expectElementInViewportAndUncovered(page, input, '320px/200% focused follow-up input')
    // With the question field open, End call must stay in reach, also after reading further up.
    await expectElementInViewportAndUncovered(page, endBtn, '320px/200% End call, field open')
    await page.evaluate(() => scrollTo(0, 0))
    await expectElementInViewportAndUncovered(page, endBtn, '320px/200% End call, scrolled up')
  })
})
