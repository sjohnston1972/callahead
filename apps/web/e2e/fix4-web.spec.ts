import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'

async function expectNoAxeViolations(page: Page) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze()
  expect(results.violations).toEqual([])
}

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  )
  expect(overflow).toBeLessThanOrEqual(1)
}

async function expectFourBottomNavTabsOnOneRow(page: Page) {
  const check = await page.evaluate(() => {
    const nav = document.querySelector<HTMLElement>('nav[aria-label="Bottom navigation"]')
    if (!nav) return { ok: false, reason: 'Bottom navigation not found' }
    const links = Array.from(nav.querySelectorAll<HTMLAnchorElement>('a'))
    if (links.length !== 4) {
      return { ok: false, reason: `Expected 4 bottom nav items, got ${links.length}` }
    }
    const vw = document.documentElement.clientWidth
    const rects = links.map((a) => {
      const r = a.getBoundingClientRect()
      const span = a.querySelector<HTMLElement>('span')
      const sr = span?.getBoundingClientRect() ?? null
      const fontSize = Number.parseFloat(window.getComputedStyle(a).fontSize)
      const range = document.createRange()
      if (span) range.selectNodeContents(span)
      const lineCount = span ? range.getClientRects().length : 0
      return {
        label: a.textContent?.trim() ?? '',
        left: r.left,
        right: r.right,
        top: r.top,
        bottom: r.bottom,
        width: r.width,
        height: r.height,
        fontSize,
        lineCount,
        spanLeft: sr?.left ?? r.left,
        spanRight: sr?.right ?? r.right,
        spanScrollWidth: span?.scrollWidth ?? 0,
        spanClientWidth: span?.clientWidth ?? 0,
      }
    })
    const rows = new Set(rects.map((r) => Math.round(r.top / 10)))
    if (rows.size !== 1) {
      return { ok: false, reason: `Expected 1 row of tabs, got ${rows.size} rows` }
    }
    for (const r of rects) {
      if (r.fontSize < 12) {
        return { ok: false, reason: `"${r.label}" font-size below 12px (${r.fontSize.toFixed(1)}px)` }
      }
      if (r.width < 47.5 || r.height < 47.5) {
        return {
          ok: false,
          reason: `"${r.label}" target smaller than 48px (${r.width.toFixed(1)}x${r.height.toFixed(1)})`,
        }
      }
      if (r.left < -1 || r.right > vw + 1) {
        return {
          ok: false,
          reason: `"${r.label}" clips viewport (${r.left.toFixed(1)}..${r.right.toFixed(1)} vs ${vw})`,
        }
      }
      if (r.lineCount !== 1 || r.spanLeft < r.left - 1 || r.spanRight > r.right + 1 || r.spanScrollWidth > r.spanClientWidth + 1) {
        return {
          ok: false,
          reason: `"${r.label}" label wraps or is cut off (lines=${r.lineCount}, scroll=${r.spanScrollWidth}, client=${r.spanClientWidth})`,
        }
      }
    }
    for (let i = 0; i < rects.length; i += 1) {
      for (let j = i + 1; j < rects.length; j += 1) {
        const a = rects[i]
        const b = rects[j]
        if (
          a &&
          b &&
          a.left < b.right - 1 &&
          b.left < a.right - 1 &&
          a.top < b.bottom - 1 &&
          b.top < a.bottom - 1
        ) {
          return { ok: false, reason: `"${a.label}" and "${b.label}" overlap` }
        }
      }
    }
    return { ok: true, reason: '' }
  })
  expect(check.ok, check.reason).toBe(true)
}

async function expectFindButtonVisibleAboveBar(page: Page) {
  const findButton = page.locator('#find-restaurant')
  await expect(findButton).toBeVisible()
  await expect(findButton).toBeInViewport({ ratio: 1 })

  const geometry = await page.evaluate(() => {
    const btn = document.querySelector('#find-restaurant')?.getBoundingClientRect()
    const nav = document.querySelector('nav[aria-label="Bottom navigation"]')?.getBoundingClientRect()
    const callout = document.querySelector('[data-testid="explore-demo-callout"]')?.getBoundingClientRect()
    if (!btn || !nav) return { ok: false, reason: 'Missing search button or bottom nav' }
    if (btn.top < 0 || btn.bottom > nav.top) {
      return {
        ok: false,
        reason: `Find button (${btn.top.toFixed(1)}..${btn.bottom.toFixed(1)}) is not fully above bottom nav (${nav.top.toFixed(1)})`,
      }
    }
    if (callout && callout.top < btn.bottom - 1) {
      return {
        ok: false,
        reason: `Demo line (${callout.top.toFixed(1)}) is not below Find button (${btn.bottom.toFixed(1)})`,
      }
    }
    return { ok: true, reason: '' }
  })
  expect(geometry.ok, geometry.reason).toBe(true)
}

test.describe('#32 Demo discoverability, Explore layout at Extra large and 200%, and /demo tab bar', () => {
  test('guest sees Find a restaurant above the bar at 375x667 standard and at 320x568 with the app Extra large setting, and 4 tabs stay on one row through 200%', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      Object.assign(globalThis, { __CALLAHEAD_MOCK_GUEST__: true })
    })

    // 1. 375x667 standard text: Find a restaurant above the bar, demo sentence with text link below it
    await page.setViewportSize({ width: 375, height: 667 })
    await page.goto('/')

    const callout = page.getByTestId('explore-demo-callout')
    await expect(callout).toBeVisible()
    await expect(callout).toContainText('Try a demo call and play the restaurant on your own phone.')
    await expect(callout.getByRole('link', { name: 'Try a demo call' })).toHaveAttribute(
      'href',
      '/demo',
    )
    await expectFindButtonVisibleAboveBar(page)
    await expectFourBottomNavTabsOnOneRow(page)
    await expectNoHorizontalScroll(page)
    await expectNoAxeViolations(page)

    // 2. Turn on the app's own "Extra large" text setting on Preferences, then test 320x568
    await page.setViewportSize({ width: 320, height: 568 })
    await page.getByRole('link', { name: 'Preferences' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Preferences' })).toBeVisible()
    await page.getByLabel('Extra large').check()
    await expect(page.locator('html')).toHaveAttribute('data-text-size', 'extra_large')

    await page.getByRole('link', { name: 'Back to Explore' }).click()
    await expect(page.locator('#find-restaurant')).toBeVisible()
    await page.evaluate(() => window.scrollTo(0, 0))

    await expectFindButtonVisibleAboveBar(page)
    await expectFourBottomNavTabsOnOneRow(page)
    await expectNoHorizontalScroll(page)
    await expectNoAxeViolations(page)

    // 3. At 200% browser text size on 320x568: 4 tabs still stay on one row and demo sentence stays compact
    await page.evaluate(() => {
      document.documentElement.removeAttribute('data-text-size')
      document.documentElement.style.fontSize = '200%'
    })
    await expectFourBottomNavTabsOnOneRow(page)
    const calloutHeight = await callout.evaluate((el) => el.getBoundingClientRect().height)
    expect(calloutHeight).toBeLessThan(260)
    await expectNoHorizontalScroll(page)
    await expectNoAxeViolations(page)
  })

  test('tab bar stays visible after tapping Demo, and /demo Step 1 and Step 2 buttons stay above the bar', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      Object.assign(globalThis, { __CALLAHEAD_MOCK_GUEST__: true })
    })

    await page.setViewportSize({ width: 320, height: 568 })
    await page.goto('/')

    const mobileNav = page.getByRole('navigation', { name: 'Bottom navigation' })
    await mobileNav.getByRole('link', { name: 'Demo' }).click()
    await expect(page).toHaveURL(/\/demo$/)

    // Tab bar remains visible on /demo with Demo selected and all 4 tabs on one row
    await expect(mobileNav).toBeVisible()
    await expect(mobileNav.getByRole('link', { name: 'Demo' })).toHaveAttribute(
      'aria-current',
      'page',
    )
    await expectFourBottomNavTabsOnOneRow(page)

    // Step 1 Continue button and phone-in jump link are never covered by the bottom bar when scrolled down
    await expect(page.getByRole('button', { name: 'Continue' })).toBeVisible()
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
    const step1Clear = await page.evaluate(() => {
      const bar = document.querySelector('nav[aria-label="Bottom navigation"]')?.closest('.actions')?.getBoundingClientRect()
      const continueBtn = Array.from(document.querySelectorAll('main button')).find((b) =>
        b.textContent?.includes('Continue'),
      )?.getBoundingClientRect()
      const jumpLink = document.querySelector('a[href="#demo-phone-in-heading"]')?.getBoundingClientRect()
      if (!bar || !continueBtn || !jumpLink) return false
      return continueBtn.bottom <= bar.top + 1 && jumpLink.bottom <= bar.top + 1
    })
    expect(step1Clear).toBe(true)
    await expectNoHorizontalScroll(page)
    await expectNoAxeViolations(page)

    // Enter mock demo code -> Step 2 also keeps tab bar visible and Start demo call strictly above it
    await page.getByRole('textbox', { name: 'Demo access code' }).fill('CALLAHEAD-DEMO')
    await page.getByRole('button', { name: 'Continue' }).click()
    const startButton = page.getByRole('button', { name: 'Start demo call' })
    await expect(startButton).toBeVisible()
    await expect(mobileNav).toBeVisible()

    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
    const step2Clear = await page.evaluate(() => {
      const bar = document.querySelector('nav[aria-label="Bottom navigation"]')?.closest('.actions')?.getBoundingClientRect()
      const start = Array.from(document.querySelectorAll('main button')).find((b) =>
        b.textContent?.includes('Start demo call'),
      )?.getBoundingClientRect()
      if (!bar || !start) return false
      return start.bottom <= bar.top + 1
    })
    expect(step2Clear).toBe(true)
    await expectNoHorizontalScroll(page)
    await expectNoAxeViolations(page)
  })

  test('desktop guest sees Demo in header nav and /demo links visitors without a code to visible tel: numbers', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      Object.assign(globalThis, { __CALLAHEAD_MOCK_GUEST__: true })
    })

    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto('/')

    const primaryNav = page.getByRole('navigation', { name: 'Primary navigation' })
    const navDemoLink = primaryNav.getByRole('link', { name: 'Demo' })
    await expect(navDemoLink).toBeVisible()
    await expect(navDemoLink).toHaveAttribute('href', '/demo')
    await expectNoAxeViolations(page)

    await navDemoLink.click()
    await expect(page).toHaveURL(/\/demo$/)

    // Phone-in block with tel: links is visible before code entry
    const phoneIn = page.getByRole('region', { name: 'Or ring us and play the restaurant.' })
    await expect(phoneIn).toBeVisible()
    await expect(phoneIn.getByRole('link', { name: '+44 141 673 6572 (UK)' })).toHaveAttribute(
      'href',
      'tel:+441416736572',
    )
    await expect(phoneIn.getByRole('link', { name: '+1 656 219 4594 (US)' })).toHaveAttribute(
      'href',
      'tel:+16562194594',
    )

    // Under code field: plain-English note and jump link that moves focus to phoneInHeading
    const codeSection = page.getByRole('region', { name: 'Step 1: Enter the demo access code' })
    await expect(
      codeSection.getByText(
        'No code? You can ring us instead and play the restaurant. No code needed.',
      ),
    ).toBeVisible()
    const jumpLink = codeSection.getByRole('link', { name: 'See our phone numbers' })
    await expect(jumpLink).toHaveAttribute('href', '#demo-phone-in-heading')
    await jumpLink.click()
    await expect(
      page.getByRole('heading', { level: 2, name: 'Or ring us and play the restaurant.' }),
    ).toBeFocused()

    await expectNoHorizontalScroll(page)
    await expectNoAxeViolations(page)
  })
})

test.describe('#32 calls_disabled and guest blocking reasons on restaurant and Ask screens', () => {
  test.use({ serviceWorkers: 'block' })

  test('restaurant page with calls off has one primary button (Try a demo call) with plain secondary note and no amber box; Ask blocks guest without Sign in', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      ;(globalThis as { __CALLAHEAD_DISABLE_MSW__?: boolean }).__CALLAHEAD_DISABLE_MSW__ = true
    })

    await page.route('**/api/v1/session', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          user: null,
          csrfToken: 'csrf-fix4-disabled',
          activeCallId: null,
          languages: { spoken: ['pt-PT', 'en-GB'], reading: ['en-GB', 'pt-PT'] },
          calling: { allowed: false, reason: 'sign_in_required', quota: null },
        }),
      })
    })

    await page.route('**/api/v1/restaurants/branch-casa-lima', async (route) => {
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
          websiteUrl: 'https://casalima.example.com',
          timeZone: 'Europe/Lisbon',
          defaultSpokenLang: 'pt-PT',
          isDemo: false,
          calling: { available: false, reason: 'calls_disabled', lastPhoneCheckAt: null },
          website: {
            status: 'no_guide_found',
            checkedAt: '2026-12-20T12:00:00Z',
            claims: [],
            pdfTexts: [],
          },
          googleListing: null,
          reports: [],
          corrections: [],
        }),
      })
    })

    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/restaurants/branch-casa-lima')

    // No loud amber calls-disabled box; plain secondary line sits by the sticky Try a demo call button
    await expect(page.getByTestId('restaurant-calls-disabled-notice')).toHaveCount(0)
    const note = page.getByTestId('restaurant-calls-disabled-note')
    await expect(note).toBeVisible()
    await expect(note).toHaveText('Calls to real restaurants are switched off for now.')
    const noteStyles = await note.evaluate((el) => {
      const cs = window.getComputedStyle(el)
      return {
        bg: cs.backgroundColor,
        borderTopWidth: cs.borderTopWidth,
      }
    })
    expect(noteStyles.bg).toBe('rgba(0, 0, 0, 0)')
    expect(noteStyles.borderTopWidth).toBe('0px')

    // Only one primary button on the restaurant page: Try a demo call -> /demo
    const stickyDemoButton = page.locator('main .actions').getByRole('link', { name: 'Try a demo call' })
    await expect(stickyDemoButton).toBeVisible()
    await expect(stickyDemoButton).toHaveAttribute('href', '/demo')
    await expect(page.getByRole('link', { name: /Call Ahead/i })).toHaveCount(0)
    const primaryCount = await page
      .locator('main a.bg-action, main button.bg-action')
      .count()
    expect(primaryCount).toBe(1)

    await expectNoHorizontalScroll(page)
    await expectNoAxeViolations(page)

    // Direct navigation to Ask for a guest with calls_disabled shows Try a demo call and NO Sign in button
    await page.goto('/restaurants/branch-casa-lima/ask')
    const blocker = page.getByRole('region', { name: 'Calling is not available right now' })
    await expect(blocker).toBeVisible()
    await expect(blocker).toContainText('Calls to real restaurants are switched off for now.')
    await expect(blocker.getByRole('link', { name: 'Try a demo call' })).toHaveAttribute(
      'href',
      '/demo',
    )
    await expect(page.locator('main').getByRole('link', { name: 'Sign in' })).toHaveCount(0)
    await expectNoHorizontalScroll(page)
    await expectNoAxeViolations(page)
  })
})

test.describe('#33 Report an error section on restaurant page (empty vs non-empty corrections)', () => {
  test('uses both report sentences appropriately on Casa Lima (no corrections) and Taberna Oliveira (existing corrections)', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 })

    // 1. Casa Lima has empty corrections
    await page.goto('/restaurants/branch-casa-lima')
    await expect(
      page.getByText('No phone answers have been shared for this restaurant yet.'),
    ).toBeVisible()
    const reportSection = page.getByRole('region', { name: 'Report an error' })
    await expect(reportSection).toBeVisible()
    await expect(
      reportSection.getByRole('heading', { level: 2, name: 'Report an error' }),
    ).toBeVisible()
    await expect(
      reportSection.getByText(
        'Reports go to the CallAhead team. They are not shown on this page.',
      ),
    ).toBeVisible()
    await expect(page.getByText(/No community corrections/i)).toHaveCount(0)
    await expect(
      page.getByRole('heading', { level: 2, name: 'Community corrections' }),
    ).toHaveCount(0)
    await expectNoHorizontalScroll(page)
    await expectNoAxeViolations(page)

    // 2. Taberna Oliveira has existing corrections -> uses checked-reports sentence
    await page.goto('/restaurants/branch-oliveira')
    const communitySection = page.getByRole('region', { name: 'Community corrections' })
    await expect(communitySection).toBeVisible()
    await expect(
      communitySection.getByRole('heading', { level: 2, name: 'Community corrections' }),
    ).toBeVisible()
    await expect(
      communitySection.getByText(/portable ramp was quickly placed/i),
    ).toBeVisible()
    await expect(
      communitySection.getByText(
        'New reports go to the CallAhead team. We only show a report here after we have checked it.',
      ),
    ).toBeVisible()
    await expect(
      communitySection.getByText(/They are not shown on this page/i),
    ).toHaveCount(0)
    await expectNoHorizontalScroll(page)
    await expectNoAxeViolations(page)
  })
})
