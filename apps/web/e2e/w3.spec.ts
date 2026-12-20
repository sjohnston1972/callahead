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
    ?.CAPTURE_W3_SCREENSHOTS === 'true'

async function maybeCaptureScreenshot(
  page: Page,
  fileName: string,
  options: { fullPage?: boolean } = { fullPage: true },
) {
  if (!shouldCaptureScreenshots) return
  await page.screenshot({
    path: `../../.agent-reports/W3-screenshots/${fileName}`,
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

async function signOutViaHeader(page: Page) {
  const phone=(page.viewportSize()?.width??0)<768
  if(phone) await page.getByRole('link',{name:'Preferences'}).click()
  const account = page.getByTestId(/^(header|mobile)-account$/).filter({visible:true})
  await expect(account).toBeVisible()
  const signOutBtn = account.getByRole('button', { name: 'Sign out' })
  if (await signOutBtn.isVisible()) {
    await signOutBtn.click()

    await expect(page).toHaveURL(/\/$/)
    // The address changes just before the page does. Until then, "Sign in" still leads back to the old page.
    await expect(page.getByRole('heading', { level: 1, name: 'Explore' })).toBeVisible()
    if(phone) await page.getByRole('link',{name:'Preferences'}).click()
    await expect(account.getByText('Not signed in')).toBeVisible()
    await expect(account.getByRole('link', { name: 'Sign in' })).not.toHaveAttribute('href', /calls/)
  }
}

async function signInWithMockMagicLink(page: Page, email: string) {
  await expect(page.getByLabel('Email address')).toBeVisible()
  await page.getByLabel('Email address').fill(email)
  await page.getByRole('button', { name: 'Send sign-in link' }).click()
  await expect(page.getByRole('heading', { level: 2, name: 'Check your email' })).toBeVisible()
  await page.getByRole('button', { name: 'Open mock sign-in link' }).click()
  // Wide screens show the account in the header. Phones show it at the top of Preferences.
  const account = page.getByTestId('header-account').getByText(`Signed in as ${email}`)
  if ((page.viewportSize()?.width ?? 1280) >= 768) await expect(account).toBeVisible()
  else await expect(account).toBeAttached()
}

test.describe('Frontend.md Acceptance Tests 1 to 4 on mocks', () => {
  test('Acceptance 1 (Lisbon fixture): deny location, search Lisbon, open Casa Lima PDF, select 5 topics, confirm PT/EN, double-tap Start -> one simulated call', async ({
    page,
  }) => {
    await enableFastMockCalls(page)
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'geolocation', {
        configurable: true,
        value: {
          getCurrentPosition: (_ok: unknown, err?: (e: unknown) => void) => {
            err?.({ code: 1, PERMISSION_DENIED: 1, message: 'Permission denied' })
          },
        },
      })
    })

    let startCallRequests = 0
    page.on('request', (req) => {
      if (req.url().endsWith('/api/v1/calls') && req.method() === 'POST') {
        startCallRequests += 1
      }
    })

    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/')
    await expect(page.getByRole('link', { name: /Casa Lima/i })).toBeVisible()

    // Deny geolocation and type Lisbon manually
    await page.getByRole('button', { name: /Location: Lisbon/i }).click()
    await page.getByRole('button', { name: /Use my location/i }).click()
    await expect(page.getByText(/Location access was not granted/i)).toBeVisible()
    await page.getByLabel('City').fill('Lisbon')
    await page.getByRole('button', { name: 'Search this city' }).click()

    // Open Casa Lima and open the allergen PDF text
    await page.getByRole('link', { name: /Casa Lima/i }).click()
    await expect(page.getByRole('heading', { level: 1, name: /Casa Lima/i })).toBeVisible()
    await page.getByRole('button', { name: /Read as text/i }).click()
    const pdfDialog = page.getByRole('dialog', { name: 'Allergen PDF text' })
    await expect(pdfDialog.getByText(/Tarte de amêndoa e amendoim/i)).toBeVisible()
    await page.keyboard.press('Escape')

    // Go to Ask, select peanuts, shared equipment, allergen menu, step-free entrance, and toilet
    await page.getByRole('link', { name: /Choose questions/i }).click()
    await expect(page.getByRole('button', { name: 'Review and call' })).toBeEnabled()

    await page.locator('label[for="ask-topic-peanuts"]').click()
    await page.locator('label[for="ask-topic-cross_contact"]').click()
    await page.locator('label[for="ask-topic-allergen_menu"]').click()
    await page.locator('label[for="ask-topic-step_free_route"]').click()
    await page.locator('label[for="ask-topic-accessible_toilet"]').click()

    // Confirm Portuguese speech with English captions
    await page.getByRole('button',{name:'Change',exact:true}).click()
    await expect(page.getByLabel('Language for the phone call')).toHaveValue('pt-PT')
    await expect(page.getByLabel('Language for your captions')).toHaveValue('en-GB')

    await page.getByRole('button', { name: 'Review and call' }).click()
    await expect(page.getByText(/Phone call: Portuguese \(Portugal\)/i)).toBeVisible()
    await expect(page.getByText(/Captions: English \(UK\)/i)).toBeVisible()

    // Double-tap Start call -> expect ONE simulated call
    await page.getByRole('button', { name: 'Start call' }).dblclick()
    await expect(page.getByText('Simulated call')).toBeVisible()
    await expect(page.getByRole('link', { name: 'View call summary' })).toBeVisible({
      timeout: 15_000,
    })
    expect(startCallRequests).toBe(1)
  })

  test('Acceptance 3 (Evidence): shows Casa Lima findings, preserves uncertainty in Share preview, and produces no negative claims for missing website or unanswered call', async ({
    page,
  }) => {
    await enableFastMockCalls(page)
    await page.setViewportSize({ width: 1280, height: 800 })

    // 1. Casa Lima summary shows peanuts in desserts, Staff unsure for shared equipment,
    // allergen menu on request, step-free entrance, and no accessible toilet.
    await page.goto('/calls/call-casa-lima-shareable')
    await expect(page.getByRole('heading', { level: 1, name: /Call summary/i })).toBeVisible()
    const foodRegion = page.getByRole('region', { name: 'Food allergies' })
    const accessRegion = page.getByRole('region', { name: 'Access' })
    await expect(foodRegion.getByText(/Peanuts are in desserts/i)).toBeVisible()
    await expect(foodRegion.getByText('Staff unsure')).toBeVisible()
    await expect(foodRegion.getByText(/allergen menu is available on request/i)).toBeVisible()
    await expect(
      accessRegion.getByText(/Step-free route from the street directly to ground-floor dining tables/i),
    ).toBeVisible()
    await expect(accessRegion.getByText(/No wheelchair-accessible toilet on site/i)).toBeVisible()

    // 2. Uncertainty is preserved in Share report preview
    await page.getByRole('link', { name: /Review before sharing/i }).click()
    await expect(page.getByRole('button', { name: 'Preview report' })).toBeVisible()
    await page.getByLabel(/Shared equipment/i).click()
    await page.getByRole('button', { name: 'Preview report' }).click()

    const preview = page.getByTestId('public-report-preview')
    await expect(preview).toBeVisible()
    await expect(preview.getByText('Staff unsure')).toBeVisible()
    await expect(preview.getByText(/Ask to speak to the chef on arrival/i)).toBeVisible()

    // 3. Missing website (Bistro Chiado) produces no negative food claims
    await page.goto('/restaurants/branch-chiado')
    await expect(page.getByRole('heading', { level: 1, name: /Bistro Chiado/i })).toBeVisible()
    await expect(page.getByText('This restaurant does not have a website listed.')).toBeVisible()
    await expect(page.getByText(/peanut-free|allergen-free/i)).toHaveCount(0)

    // 4. Unanswered call (Marisqueira Tejo -> no_answer) produces no negative food/access claims
    await page.goto('/restaurants/branch-tejo/ask')
    await expect(page.getByRole('button', { name: 'Review and call' })).toBeEnabled()
    await page.locator('label[for="ask-topic-peanuts"]').click()
    await page.getByRole('button', { name: 'Review and call' }).click()
    await page.getByRole('button', { name: 'Start call' }).click()

    await expect(page.getByRole('link', { name: 'View call summary' })).toBeVisible({
      timeout: 15_000,
    })
    await page.getByRole('link', { name: 'View call summary' }).click()
    await expect(page.getByRole('heading', { level: 1, name: /Call summary/i })).toBeVisible()
    await expect(
      page.getByText('No answer. Nobody picked up the phone.', { exact: true }),
    ).toBeVisible()
    await expect(page.getByText('No answers were recorded on this call.')).toBeVisible()
    const mainText = (await page.locator('main').innerText()).toLowerCase()
    expect(mainText).not.toMatch(/peanut-free|contains peanuts|no peanuts|step-free/)
  })

  test('Acceptance 4 (Sharing): Keep private sends no publish request, select access findings only, check as second user, withdraw and confirm removal', async ({
    page,
  }) => {
    await enableFastMockCalls(page)
    await page.setViewportSize({ width: 1280, height: 840 })

    let publishRequests = 0
    page.on('request', (req) => {
      if (req.url().endsWith('/api/v1/reports') && req.method() === 'POST') {
        publishRequests += 1
      }
    })

    // 1. Keep private sends ZERO publish requests
    await page.goto('/calls/call-casa-lima-shareable/share')
    await expect(page.getByRole('button', { name: 'Preview report' })).toBeVisible()
    await page.getByRole('button', { name: 'Keep private' }).click()
    await expect(page.getByRole('heading', { level: 1, name: /Call summary/i })).toBeVisible()
    expect(publishRequests).toBe(0)

    // 2. Return to Share report and select ACCESS findings only
    await page.getByRole('link', { name: /Review before sharing/i }).click()
    await expect(page.getByRole('button', { name: 'Preview report' })).toBeVisible()
    await page.getByLabel(/Step-free route to a table/i).click()
    await page.getByLabel(/Accessible toilet/i).click()
    await page.getByRole('button', { name: 'Preview report' }).click()

    const preview = page.getByTestId('public-report-preview')
    await expect(preview).toBeVisible()
    await expect(preview.getByText(/Step-free route from the street/i)).toBeVisible()
    await expect(preview.getByText(/Narrow cobblestone pavement/i)).toBeVisible()
    await expect(preview.getByText(/No wheelchair-accessible toilet on site/i)).toBeVisible()
    await expect(preview.getByText(/Peanuts/i)).toHaveCount(0)
    await expect(preview.getByText(/separate fryer/i)).toHaveCount(0)

    await page.getByLabel(/I have read this preview and want to publish/i).click()
    await page.getByRole('button', { name: 'Publish report' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Report published' })).toBeVisible()
    expect(publishRequests).toBe(1)

    // 3. Sign out and sign in as a SECOND user (via SPA navigation so mock server state stays intact),
    // then inspect BOTH the public branch API response and DOM as the second user (Finding 19)
    await signOutViaHeader(page)
    await page.getByTestId(/^(header|mobile)-account$/).filter({visible:true}).getByRole('link', { name: 'Sign in' }).click()
    await signInWithMockMagicLink(page, 'second-diner@example.com')

    const branchResponsePromise = page.waitForResponse(
      (res) => res.url().endsWith('/api/v1/restaurants/branch-casa-lima') && res.status() === 200,
    )
    await page.getByRole('link', { name: /Casa Lima/i }).click()
    const branchResponse = await branchResponsePromise
    const branchJson = (await branchResponse.json()) as {
      reports: Array<{
        id: string
        branchId: string
        source: string
        observedAt: string
        publishedAt: string
        findings: Array<{
          topic: string
          status: string
          value: string
          text: string
          caveats: string[]
        }>
      }>
    }
    expect(branchJson.reports).toHaveLength(1)
    const publishedReport = branchJson.reports[0]
    expect(publishedReport).toBeDefined()
    expect(Object.keys(publishedReport ?? {}).sort()).toEqual([
      'branchId',
      'findings',
      'id',
      'observedAt',
      'publishedAt',
      'source',
    ])
    expect(publishedReport?.branchId).toBe('branch-casa-lima')
    expect(publishedReport?.source).toBe('staff')
    expect(publishedReport?.findings).toEqual([
      {
        topic: 'step_free_route',
        status: 'answered',
        value: 'yes',
        text: 'Step-free route from the street directly to ground-floor dining tables.',
        caveats: ['Narrow cobblestone pavement outside the front door.'],
      },
      {
        topic: 'accessible_toilet',
        status: 'answered',
        value: 'no',
        text: 'No wheelchair-accessible toilet on site.',
        caveats: [],
      },
    ])
    const serializedReports = JSON.stringify(branchJson.reports).toLowerCase()
    for (const privateTerm of [
      'peanuts',
      'cross_contact',
      'allergen_menu',
      'tree_nuts',
      'separate fryer',
      'casa lima, good afternoon.',
      'boa tarde',
      'diner@example.com',
    ]) {
      expect(serializedReports, `public report API leaked "${privateTerm}"`).not.toContain(
        privateTerm,
      )
    }

    await expect(page.getByRole('heading', { level: 1, name: /Casa Lima/i })).toBeVisible()
    const staffSection = page.getByRole('region', { name: 'Staff reports' })
    await expect(staffSection.getByText(/Step-free route from the street/i)).toBeVisible()
    await expect(staffSection.getByText(/Narrow cobblestone pavement/i)).toBeVisible()
    await expect(staffSection.getByText(/No wheelchair-accessible toilet on site/i)).toBeVisible()
    // Zero unticked or private data (including seeded translated captions) appears in the public staff report UI
    const staffText = (await staffSection.innerText()).toLowerCase()
    for (const forbidden of [
      'peanuts',
      'shared equipment',
      'allergen menu',
      'separate fryer',
      'casa lima, good afternoon.',
      'diner@example.com',
      'boa tarde',
    ]) {
      expect(staffText, `public staff report UI leaked "${forbidden}"`).not.toContain(forbidden)
    }

    // 4. Sign back in as the original owner, withdraw from Calls, and confirm removal on Casa Lima
    await signOutViaHeader(page)
    await page.getByTestId(/^(header|mobile)-account$/).filter({visible:true}).getByRole('link', { name: 'Sign in' }).click()
    await signInWithMockMagicLink(page, 'diner@example.com')

    await page
      .getByRole('navigation', { name: 'Primary navigation' })
      .getByRole('link', { name: 'Calls' })
      .click()
    await expect(page.getByRole('heading', { level: 1, name: 'Calls' })).toBeVisible()
    const casaCallCard = page.locator('article[data-call-id="call-casa-lima-shareable"]')
    await expect(casaCallCard.getByText('Published')).toBeVisible()

    await casaCallCard.getByRole('button', { name: 'Withdraw' }).click()
    const dialog = page.getByRole('dialog', { name: 'Withdraw published report?' })
    await dialog.getByRole('button', { name: 'Withdraw report' }).click()

    await expect(page.getByText(/Published report withdrawn from Casa Lima/i)).toBeVisible()
    await expect(casaCallCard.getByText('Withdrawn')).toBeVisible()

    // Confirm public report is removed from Casa Lima via SPA navigation
    await page
      .getByRole('navigation', { name: 'Primary navigation' })
      .getByRole('link', { name: 'Explore' })
      .click()
    await expect(page.getByRole('heading',{level:1,name:'Explore'})).toBeVisible()
    const restaurant = page.getByRole('link', { name: /Casa Lima/i })
    await expect(restaurant).toHaveAttribute('href','/restaurants/branch-casa-lima')
    await restaurant.click()
    await expect(page.getByRole('heading', { level: 1, name: /Casa Lima/i })).toBeVisible()
    await expect(
      page.getByText('No staff reports have been published for this restaurant yet.'),
    ).toBeVisible()
  })
})

test.describe('Out-of-page route tests: Acceptance 2 (dropped stream + duplicates + reload) and Acceptance 4 (expired preview)', () => {
  test.use({ serviceWorkers: 'block' })

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      ;(globalThis as { __CALLAHEAD_DISABLE_MSW__?: boolean }).__CALLAHEAD_DISABLE_MSW__ = true
    })
  })

  test('Acceptance 2 (Accessible live flow): keyboard-only follow-up, dropped stream, duplicate seq ignored, reload restores captions and reachable End button', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    let followUpPosts = 0
    let endPosts = 0
    let streamAttempts = 0

    const baseCaptions = [
      {
        utteranceId: 'u-acc2-1',
        final: true,
        speaker: 'staff',
        original: 'Casa Lima, boa tarde.',
        originalLang: 'pt-PT',
        translated: 'Casa Lima, good afternoon.',
        translationStatus: 'ok',
      },
    ]

    const followUpsList: Array<{
      messageId: string
      clientMessageId: string
      text: string
      status: 'accepted' | 'spoken'
    }> = []

    await page.route('**/api/v1/session', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          user: { id: 'u-1', email: 'diner@example.com', isDemo: false },
          csrfToken: 'csrf-acc2',
          activeCallId: 'call-acc2-1',
          languages: { spoken: ['pt-PT', 'en-GB'], reading: ['en-GB', 'pt-PT'] },
          calling: {
            allowed: true,
            quota: { usedToday: 1, dailyLimit: 3, usedThisMonth: 1, monthlyLimit: 10 },
          },
        }),
      })
    })

    await page.route('**/api/v1/calls/call-acc2-1', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 'call-acc2-1',
          kind: 'simulated',
          branch: {
            id: 'branch-casa-lima',
            name: 'Casa Lima',
            address: 'Rua de São Miguel 18, Lisboa',
            timeZone: 'Europe/Lisbon',
          },
          state: 'connected',
          statusDetail: 'Asking questions',
          createdAt: '2026-12-19T14:00:00Z',
          startedAt: '2026-12-19T14:00:05Z',
          sharing: { status: 'private' },
          spokenLang: 'pt-PT',
          readingLang: 'en-GB',
          questionIds: ['peanuts'],
          lastSeq: streamAttempts > 0 ? 4 : 1,
          revision: 1,
          captions:
            streamAttempts > 0
              ? [
                  ...baseCaptions,
                  {
                    utteranceId: 'u-acc2-2',
                    final: true,
                    speaker: 'staff',
                    original: 'Fritadeira separada para batatas.',
                    originalLang: 'pt-PT',
                    translated: 'Separate fryer for chips.',
                    translationStatus: 'ok',
                  },
                ]
              : baseCaptions,
          findings: [],
          followUps: followUpsList,
        }),
      })
    })

    await page.route('**/api/v1/calls/call-acc2-1/events*', async (route) => {
      streamAttempts += 1
      if (streamAttempts === 1) {
        // Emit one new caption + a duplicate of seq 1, then drop stream
        const events = [
          {
            callId: 'call-acc2-1',
            seq: 1,
            at: '2026-12-19T14:00:06Z',
            type: 'caption',
            ...baseCaptions[0],
          },
          {
            callId: 'call-acc2-1',
            seq: 3,
            at: '2026-12-19T14:00:12Z',
            type: 'caption',
            utteranceId: 'u-acc2-2',
            final: true,
            speaker: 'staff',
            original: 'Fritadeira separada para batatas.',
            originalLang: 'pt-PT',
            translated: 'Separate fryer for chips.',
            translationStatus: 'ok',
          },
          {
            callId: 'call-acc2-1',
            seq: 3,
            at: '2026-12-19T14:00:12Z',
            type: 'caption',
            utteranceId: 'u-acc2-2',
            final: true,
            speaker: 'staff',
            original: 'Fritadeira separada para batatas.',
            originalLang: 'pt-PT',
            translated: 'Separate fryer for chips.',
            translationStatus: 'ok',
          },
        ]
        await route.fulfill({
          status: 200,
          headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
          body: events.map((e) => `id: ${e.seq}\ndata: ${JSON.stringify(e)}\n\n`).join(''),
        })
        return
      }

      await route.fulfill({
        status: 200,
        headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
        body: ': reconnected\n\n',
      })
    })

    await page.route('**/api/v1/calls/call-acc2-1/follow-ups', async (route) => {
      followUpPosts += 1
      const body = route.request().postDataJSON() as { clientMessageId: string; text: string }
      followUpsList.push({
        messageId: 'msg-acc2-1',
        clientMessageId: body.clientMessageId,
        text: body.text,
        status: 'spoken',
      })
      await route.fulfill({
        status: 202,
        contentType: 'application/json',
        body: JSON.stringify({ messageId: 'msg-acc2-1', status: 'spoken' }),
      })
    })

    await page.route('**/api/v1/calls/call-acc2-1/end', async (route) => {
      endPosts += 1
      await route.fulfill({
        status: 202,
        contentType: 'application/json',
        body: JSON.stringify({ state: 'ending' }),
      })
    })

    async function tabUntilFocused(
      locator: ReturnType<Page['locator']>,
      maxTabs = 40,
    ) {
      for (let i = 0; i < maxTabs; i += 1) {
        const focused = await locator.evaluate((el) => el === document.activeElement)
        if (focused) return
        await page.keyboard.press('Tab')
      }
      await expect(locator).toBeFocused()
    }

    await page.goto('/calls/call-acc2-1/live')

    const captions = page.getByTestId('captions-scroll-region')
    await expect(captions.getByText('Separate fryer for chips.')).toBeVisible({ timeout: 8000 })
    // Duplicate seq 3 must produce exactly ONE caption bubble for u-acc2-2
    await expect(page.locator('[data-utterance-id="u-acc2-2"]')).toHaveCount(1)

    // Keyboard-only follow-up entry and submit via real Tab traversal (no .focus() / .click(), Finding 19)
    await tabUntilFocused(page.getByRole('button', { name: 'Type a follow-up' }))
    await page.keyboard.press('Enter')
    const input = page.getByLabel('Ask a follow-up question')
    await tabUntilFocused(input)
    await page.keyboard.type('Do you use a separate fryer?')
    await tabUntilFocused(page.getByRole('button', { name: 'Send' }), 10)
    await page.keyboard.press('Enter')
    await expect(page.getByText('Spoken to staff')).toBeVisible()
    expect(followUpPosts).toBe(1)

    // Reload page -> captions and follow-up are restored and End call + dialog confirm are reachable via Tab + Enter only
    await page.reload()
    await expect(captions.getByText('Casa Lima, good afternoon.')).toBeVisible()
    await expect(captions.getByText('Separate fryer for chips.')).toBeVisible()
    const endBtn = page.getByRole('button', { name: 'End call' })
    await expect(endBtn).toBeVisible()
    await tabUntilFocused(endBtn)
    await page.keyboard.press('Enter')
    const dialog = page.getByRole('dialog', { name: 'End this call?' })
    await expect(dialog).toBeVisible()
    await tabUntilFocused(dialog.getByRole('button', { name: 'End call now' }), 10)
    await page.keyboard.press('Enter')
    await expect.poll(() => endPosts).toBe(1)
  })

  test('Acceptance 4 (expired preview): stale_preview explains why, creates a fresh preview, and requires explicit re-confirmation before publishing', async ({
    page,
  }) => {
    let previewCount = 0
    let publishCount = 0

    await page.route('**/api/v1/session', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          user: { id: 'u-1', email: 'diner@example.com', isDemo: false },
          csrfToken: 'csrf-exp',
          activeCallId: null,
          languages: { spoken: ['pt-PT', 'en-GB'], reading: ['en-GB', 'pt-PT'] },
          calling: {
            allowed: true,
            quota: { usedToday: 0, dailyLimit: 3, usedThisMonth: 0, monthlyLimit: 10 },
          },
        }),
      })
    })

    await page.route('**/api/v1/calls/call-exp-1', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 'call-exp-1',
          kind: 'real',
          branch: {
            id: 'branch-casa-lima',
            name: 'Casa Lima',
            address: 'Rua de São Miguel 18, Lisboa',
            timeZone: 'Europe/Lisbon',
          },
          state: 'complete',
          createdAt: '2026-12-19T14:00:00Z',
          endedAt: '2026-12-19T14:02:00Z',
          sharing: { status: 'private' },
          spokenLang: 'pt-PT',
          readingLang: 'en-GB',
          questionIds: ['step_free_route'],
          lastSeq: 4,
          revision: previewCount >= 1 ? 2 : 1,
          captions: [],
          findings: [
            {
              id: 'f-route-exp',
              questionId: 'step_free_route',
              topic: 'step_free_route',
              status: 'answered',
              value: 'yes',
              text: 'Step-free entrance from the street.',
              caveats: ['Narrow pavement outside.'],
              source: 'staff',
              observedAt: '2026-12-19T14:02:00Z',
              eligibleForSharing: true,
            },
          ],
          followUps: [],
        }),
      })
    })

    await page.route('**/api/v1/calls/call-exp-1/preview', async (route) => {
      previewCount += 1
      const futureIso = new Date(Date.now() + 10 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z')
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          previewId: `prev-exp-${previewCount}`,
          expiresAt: futureIso,
          revision: previewCount,
          report: {
            branchId: 'branch-casa-lima',
            source: 'staff',
            observedAt: '2026-12-19T14:02:00Z',
            findings: [
              {
                topic: 'step_free_route',
                status: 'answered',
                value: 'yes',
                text: 'Step-free entrance from the street.',
                caveats: ['Narrow pavement outside.'],
              },
            ],
          },
        }),
      })
    })

    await page.route('**/api/v1/reports', async (route) => {
      publishCount += 1
      if (publishCount === 1) {
        await route.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({
            error: { code: 'stale_preview', message: 'Preview expired.' },
          }),
        })
        return
      }
      await route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({ reportId: 'rep-exp-ok-1' }),
      })
    })

    await page.goto('/calls/call-exp-1/share')
    await expect(page.getByRole('button', { name: 'Preview report' })).toBeVisible()
    await page.getByLabel(/Step-free route to a table/i).click()
    await page.getByRole('button', { name: 'Preview report' }).click()
    await expect(page.getByTestId('public-report-preview')).toBeVisible()

    // First publish hits 409 stale_preview -> explains why, generates fresh preview, resets confirmation!
    await page.getByLabel(/I have read this preview and want to publish/i).click()
    await page.getByRole('button', { name: 'Publish report' }).click()

    await expect(
      page.getByText(/previous preview expired or the call summary changed/i),
    ).toBeVisible()
    await expect(page.getByTestId('public-report-preview')).toBeVisible()
    await expect(
      page.getByLabel(/I have read this preview and want to publish/i),
    ).not.toBeChecked()
    expect(previewCount).toBe(2)

    // User re-confirms and publishes the fresh preview
    await page.getByLabel(/I have read this preview and want to publish/i).click()
    await page.getByRole('button', { name: 'Publish report' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Report published' })).toBeVisible()
  })
})

test.describe('W3 sign-in roundtrip, cold demo, sign-out privacy, high contrast 7:1, and Live focus gap', () => {
  test('sign-in from the Ask screen returns to Ask without starting a call', async ({ page }) => {
    await enableFastMockCalls(page)
    await page.addInitScript(() => {
      ;(globalThis as { __CALLAHEAD_MOCK_GUEST__?: boolean }).__CALLAHEAD_MOCK_GUEST__ = true
    })
    await page.setViewportSize({ width: 390, height: 844 })

    await page.goto('/restaurants/branch-casa-lima/ask')
    await expect(
      page.getByText(/may need to choose them again after signing in/i),
    ).toBeVisible()
    await page.locator('main').getByRole('link', { name: 'Sign in' }).click()

    await expect(page).toHaveURL(/\/sign-in\?returnTo=%2Frestaurants%2Fbranch-casa-lima%2Fask/)
    await signInWithMockMagicLink(page, 'diner@example.com')

    await expect(page).toHaveURL(/\/restaurants\/branch-casa-lima\/ask$/)
    await expect(page.getByRole('button', { name: 'Review and call' })).toBeEnabled()
    // Verify the account on the phone via Preferences after returning to Ask.
    await page.getByRole('link',{name:'CallAhead'}).click()
    await page.getByRole('link',{name:'Preferences'}).click()
    await expect(
      page.getByTestId(/^(header|mobile)-account$/).filter({visible:true}).getByText('Signed in as diner@example.com'),
    ).toBeVisible()
  })

  test('demo page works cold on phone (390px) and laptop (1440px) and never leaks phone number', async ({
    page,
  }) => {
    await enableFastMockCalls(page)
    await page.addInitScript(() => {
      ;(globalThis as { __CALLAHEAD_MOCK_GUEST__?: boolean }).__CALLAHEAD_MOCK_GUEST__ = true
    })
    const consoleMessages: string[] = []
    const visitedUrls: string[] = []
    page.on('console', (msg) => consoleMessages.push(msg.text()))
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) visitedUrls.push(frame.url())
    })

    const demoRequestBodies: Array<Record<string, unknown>> = []
    page.on('request', (req) => {
      if (req.url().endsWith('/api/v1/demo/calls') && req.method() === 'POST') {
        demoRequestBodies.push(req.postDataJSON() as Record<string, unknown>)
      }
    })

    // Cold visit on phone directly to /demo as guest
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/demo')
    await expect(page.getByRole('heading', { level: 1, name: 'Try a live demo call' })).toBeVisible()
    await expect(page.getByText(/Your phone will ring/i)).toBeVisible()
    await expect(page.getByText(/There is a daily limit for each phone number\./i)).toBeVisible()
    await page.getByText('Ideas for what to answer').click()
    await expect(page.getByText(/say 'one moment' and stay quiet for a while/i)).toBeVisible()
    await expectNoHorizontalScroll(page)
    await expectNoAxeViolations(page)
    await page.getByText('Ideas for what to answer').click()
    await maybeCaptureScreenshot(page, 'demo-step1-390.png')

    // Unlock with demo code
    await page.getByRole('textbox', { name: 'Demo access code' }).fill('CALLAHEAD-DEMO')
    await page.getByRole('button', { name: 'Continue' }).click()
    await expect(
      page.getByRole('heading', { level: 2, name: /Choose your number and questions/i }),
    ).toBeVisible()
    // Five Lisbon demo questions are pre-ticked; reset box is hidden initially
    await expect(page.getByLabel(/^Peanuts/i)).toBeChecked()
    await expect(page.getByRole('button', { name: 'Select Lisbon demo questions' })).toHaveCount(0)
    await expectNoHorizontalScroll(page)
    await expectNoAxeViolations(page)
    await maybeCaptureScreenshot(page, 'demo-step2-390.png')

    // Also inspect laptop layout before starting the call
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.evaluate(() => window.scrollTo(0, 0))
    await expectNoHorizontalScroll(page)
    await expectNoAxeViolations(page)
    await maybeCaptureScreenshot(page, 'demo-step2-1440.png')

    // Invalid phone number is rejected before calling (Finding 19)
    await page.getByLabel('Country').selectOption('+44')
    await page.getByLabel('Phone number').fill('123')
    await page.getByLabel('I agree to receive one automated call to this number').click()
    await page.getByRole('button', { name: 'Start demo call' }).click()
    await expect(page.getByText(/Enter a valid phone number/i)).toBeVisible()
    expect(demoRequestBodies).toHaveLength(0)

    // Editing phone number resets consent; fill valid UK phone, re-tick consent, and start demo call
    await page.getByLabel('Phone number').fill('07700 900456')
    await expect(
      page.getByLabel('I agree to receive one automated call to this number'),
    ).not.toBeChecked()
    await expect(page.getByTestId('demo-normalised-phone')).toHaveText(
      'Number that will be called: +447700900456',
    )
    await page.getByLabel('Language you will answer in').selectOption('pt-PT')
    await page.getByLabel('I agree to receive one automated call to this number').click()
    await page.getByRole('button', { name: 'Start demo call' }).click()

    // Lands on standard Live call screen with Demo label
    await expect(page.getByText('Demo call to your phone')).toBeVisible()
    await expect(page.getByRole('heading', { level: 1, name: /Live call/i })).toBeVisible()

    // Assert exact outbound POST /api/v1/demo/calls payload (Findings 2 & 19)
    expect(demoRequestBodies).toHaveLength(1)
    expect(demoRequestBodies[0]).toEqual({
      branchId: 'casa-lima-demo',
      phoneNumber: '+447700900456',
      answerLang: 'pt-PT',
      readingLang: 'en-GB',
      questionIds: [
        'peanuts',
        'cross_contact',
        'allergen_menu',
        'step_free_route',
        'accessible_toilet',
      ],
      consent: true,
    })

    // Phone number must NEVER appear in URL, localStorage, sessionStorage, history.state, or console
    await expectNoPrivateDataInBrowserSurfaces(page, consoleMessages, visitedUrls, [
      '7700900456',
      '900456',
    ])
  })

  test('sign out leaves nothing private on the page or in browser storage', async ({ page }) => {
    await enableFastMockCalls(page)
    const consoleMessages: string[] = []
    const visitedUrls: string[] = []
    page.on('console', (msg) => consoleMessages.push(msg.text()))
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) visitedUrls.push(frame.url())
    })

    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto('/preferences')
    await page.locator('summary').filter({hasText:/^Nuts/}).click()
    await page.locator('summary').filter({hasText:/^Seafood/}).click()
    await expect(page.getByLabel('Peanuts')).toBeVisible()
    await page.getByLabel('Peanuts').click()
    await page.getByLabel('Shellfish (crustaceans)').click()
    await page.getByRole('button', { name: 'Save preferences' }).click()
    await expect(page.getByText('Preferences saved.')).toBeVisible()

    // Open Calls via SPA navigation so saved preferences and private calls are both cached
    await page
      .getByRole('navigation', { name: 'Primary navigation' })
      .getByRole('link', { name: 'Calls' })
      .click()
    await expect(page.locator('article[data-call-id="call-casa-lima-shareable"]')).toBeVisible()

    // Sign out via header
    await signOutViaHeader(page)
    await expect(page).toHaveURL(/\/$/)
    await expect(page.getByRole('heading', { level: 1, name: 'Explore' })).toBeVisible()

    // Nothing private remains on screen
    const bodyText = (await page.locator('body').innerText()).toLowerCase()
    expect(bodyText).not.toContain('diner@example.com')
    expect(bodyText).not.toContain('shellfish')
    expect(bodyText).not.toContain('remove peanuts filter')

    // Nothing private in localStorage, sessionStorage, history.state, URL, or console
    await expectNoPrivateDataInBrowserSurfaces(page, consoleMessages, visitedUrls, [
      'diner@example.com',
      'peanuts',
      'shellfish',
      'separate fryer',
    ])
  })

  test('high contrast passes WCAG AAA 7:1 text contrast and persists across reload without flash', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto('/preferences')
    await expect(page.getByLabel(/High contrast/i)).toBeVisible()

    await page.getByRole('radio', { name: 'Large', exact: true }).click()
    await page.getByRole('radio', { name: /High contrast/i }).click()

    await expect(page.locator('html')).toHaveAttribute('data-contrast', 'high')
    await expect(page.locator('html')).toHaveAttribute('data-text-size', 'large')

    // Reload with app bundle delayed so we prove the inline head script applies styles BEFORE app JS executes (Finding 19)
    let releaseAppBundle: () => void = () => {}
    let bundleIntercepted = false
    const bundleGate = new Promise<void>((resolve) => {
      releaseAppBundle = resolve
    })
    const interceptAppScript = async (route: Parameters<Parameters<Page['route']>[1]>[0]) => {
      bundleIntercepted = true
      await bundleGate
      await route.continue()
    }
    await page.route('**/src/main.tsx*', interceptAppScript)
    await page.route('**/assets/index-*.js*', interceptAppScript)

    const reloadPromise = page.reload({ waitUntil: 'domcontentloaded' })
    await expect.poll(() => bundleIntercepted).toBe(true)

    // Before app JS runs, #root is still empty yet <html> ALREADY has high-contrast + large attributes!
    const prePaintState = await page.evaluate(() => ({
      contrast: document.documentElement.dataset.contrast,
      textSize: document.documentElement.dataset.textSize,
      rootHtml: document.getElementById('root')?.innerHTML ?? '',
    }))
    expect(prePaintState.contrast).toBe('high')
    expect(prePaintState.textSize).toBe('large')
    expect(prePaintState.rootHtml).toBe('')

    releaseAppBundle()
    await reloadPromise
    await page.unroute('**/src/main.tsx*', interceptAppScript)
    await page.unroute('**/assets/index-*.js*', interceptAppScript)
    await expect(page.getByRole('heading', { level: 1, name: 'Preferences' })).toBeVisible()

    // Verify 7:1 enhanced contrast (WCAG AAA) via axe-core
    const results = await new AxeBuilder({ page })
      .withRules(['color-contrast-enhanced'])
      .analyze()
    expect(results.violations).toEqual([])
  })

  test('live call heading focus ring does not touch the status badge at 390px and 1280px', async ({
    page,
  }) => {
    await enableFastMockCalls(page)

    for (const vp of [
      { width: 390, height: 844, name: '390' },
      { width: 1280, height: 720, name: '1280' },
    ]) {
      await page.setViewportSize({ width: vp.width, height: vp.height })
      await page.goto('/restaurants/branch-casa-lima/ask')
      await page.getByRole('button', { name: 'Select all suggested' }).click()
      await page.getByRole('button', { name: 'Review and call' }).click()
      await page.getByRole('button', { name: 'Start call' }).click()

      const heading = page.getByRole('heading', { level: 1, name: /Live call/i })
      await expect(heading).toBeVisible()
      await expect(page.getByText('Connected', { exact: true })).toBeVisible({ timeout: 8000 })

      // Route headings receive focus without drawing a control ring.
      await heading.focus()
      await expect(heading).toBeFocused()
      await expect(heading).toHaveCSS("outline-style","none")
      const gapCheck = await page.evaluate(() => {
        const h1 = document.querySelector('main h1')
        const badges = Array.from(document.querySelectorAll('main section:first-of-type .ca-badge'))
        if (!h1 || badges.length === 0) return { ok: false, reason: 'missing heading or badges' }
        const hr = h1.getBoundingClientRect()
        const ring = hr
        for (const badge of badges) {
          const br = badge.getBoundingClientRect()
          const overlapsX = ring.left < br.right && br.left < ring.right
          const overlapsY = ring.top < br.bottom && br.top < ring.bottom
          if (overlapsX && overlapsY) {
            return {
              ok: false,
              reason: `Focus ring touches badge "${badge.textContent?.trim()}" (h1 bottom+7=${Math.round(ring.bottom)}, badge top=${Math.round(br.top)})`,
            }
          }
        }
        return { ok: true, reason: '' }
      })
      expect(gapCheck.ok, `${vp.name}px: ${gapCheck.reason}`).toBe(true)

      await maybeCaptureScreenshot(page, `live-focus-${vp.name}.png`, { fullPage: false })
      await expect(page.getByRole('link', { name: 'View call summary' })).toBeVisible({
        timeout: 15_000,
      })
    }
  })
})

test.describe('W3 new screens accessibility, viewports (320/390/768/1440), 200% text, and screenshots', () => {
  for (const vp of VIEWPORTS) {
    test(`Sign-in, Share report, Calls, Preferences, Saved, and Demo have no axe faults and no sideways scroll at ${vp.name}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height })

      // 1. Share report (selection + preview)
      await page.goto('/calls/call-casa-lima-shareable/share')
      await expect(page.getByRole('button', { name: 'Preview report' })).toBeVisible()
      await expectNoHorizontalScroll(page)
      await expectHeaderControlsDoNotOverlapOrClip(page)
      await expectNoAxeViolations(page)
      if (vp.width === 390 || vp.width === 1440) {
        await maybeCaptureScreenshot(page, `share-select-${vp.width}.png`)
      }

      await page.getByLabel(/Step-free route to a table/i).click()
      await page.getByRole('button', { name: 'Preview report' }).click()
      await expect(page.getByTestId('public-report-preview')).toBeVisible()
      await expectNoHorizontalScroll(page)
      await expectHeaderControlsDoNotOverlapOrClip(page)
      await expectNoAxeViolations(page)
      if (vp.width === 390 || vp.width === 1440) {
        await maybeCaptureScreenshot(page, `share-preview-${vp.width}.png`)
      }

      // 2. Calls list
      await page.goto('/calls')
      await expect(page.getByRole('heading', { level: 1, name: 'Calls' })).toBeVisible()
      await expect(page.locator('article[data-call-id="call-casa-lima-shareable"]')).toBeVisible()
      await expectNoHorizontalScroll(page)
      await expectHeaderControlsDoNotOverlapOrClip(page)
      await expectNoAxeViolations(page)
      if (vp.width === 390 || vp.width === 1440) {
        await maybeCaptureScreenshot(page, `calls-${vp.width}.png`)
      }

      // 3. Preferences
      await page.goto('/preferences')
      await expect(page.getByRole('heading', { level: 1, name: 'Preferences' })).toBeVisible()
      await expect(page.getByRole('button', { name: 'Save preferences' })).toBeVisible()
      await expectNoHorizontalScroll(page)
      await expectHeaderControlsDoNotOverlapOrClip(page)
      await expectNoAxeViolations(page)
      if (vp.width === 390 || vp.width === 1440) {
        await maybeCaptureScreenshot(page, `preferences-${vp.width}.png`)
      }

      // 4. Saved (pre-save two branches so cards render cleanly)
      await page.evaluate(() => {
        window.localStorage.setItem(
          'callahead.savedBranches.v1',
          JSON.stringify(['branch-casa-lima', 'branch-oliveira']),
        )
      })
      await page.goto('/saved')
      await expect(page.getByRole('link', { name: 'Casa Lima', exact: true })).toBeVisible()
      await expectNoHorizontalScroll(page)
      await expectHeaderControlsDoNotOverlapOrClip(page)
      await expectNoAxeViolations(page)
      if (vp.width === 390 || vp.width === 1440) {
        await maybeCaptureScreenshot(page, `saved-${vp.width}.png`)
      }

      // 5. Sign-in (guest view via SPA Sign out -> Sign in link so MSW stays signed out)
      await signOutViaHeader(page)
      await page.getByTestId(/^(header|mobile)-account$/).filter({visible:true}).getByRole('link', { name: 'Sign in' }).click()
      await expect(page.getByLabel('Email address')).toBeVisible()
      await expectNoHorizontalScroll(page)
      await expectHeaderControlsDoNotOverlapOrClip(page)
      await expectNoAxeViolations(page)
      if (vp.width === 390 || vp.width === 1440) {
        await maybeCaptureScreenshot(page, `sign-in-${vp.width}.png`)
      }

      // 6. Demo (step 1)
      await page.goto('/demo')
      await expect(page.getByRole('textbox', { name: 'Demo access code' })).toBeVisible()
      await expectNoHorizontalScroll(page)
      await expectHeaderControlsDoNotOverlapOrClip(page)
      await expectNoAxeViolations(page)
      if (vp.width === 1440) {
        await maybeCaptureScreenshot(page, 'demo-step1-1440.png')
      }
    })
  }

  test('all new W3 screens have no sideways scroll and no clipped header controls at 200% text on 320px', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 640 })

    const routes: Array<{ path: string; readyCheck: () => Promise<void> }> = [
      {
        path: '/calls/call-casa-lima-shareable/share',
        readyCheck: async () => {
          await expect(page.getByRole('button', { name: 'Preview report' })).toBeVisible()
        },
      },
      {
        path: '/calls',
        readyCheck: async () => {
          await expect(
            page.locator('article[data-call-id="call-casa-lima-shareable"]'),
          ).toBeVisible()
        },
      },
      {
        path: '/preferences',
        readyCheck: async () => {
          await expect(page.getByRole('button', { name: 'Save preferences' })).toBeVisible()
        },
      },
      {
        path: '/saved',
        readyCheck: async () => {
          await expect(
            page.getByRole('heading', { level: 1, name: 'Saved restaurants' }),
          ).toBeVisible()
        },
      },
      {
        path: '/demo',
        readyCheck: async () => {
          await expect(page.getByRole('textbox', { name: 'Demo access code' })).toBeVisible()
        },
      },
      {
        path: '/sign-in',
        readyCheck: async () => {
          await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible()
        },
      },
    ]

    for (const entry of routes) {
      await page.goto(entry.path)
      await entry.readyCheck()
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '200%'
      })
      await expectHeaderControlsDoNotOverlapOrClip(page)
      await expectNoHorizontalScroll(page)
    }
  })
})
