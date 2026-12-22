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

async function expectFourBottomNavTargetsFit(page: Page) {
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
      return {
        label: a.textContent?.trim() ?? '',
        left: r.left,
        right: r.right,
        top: r.top,
        bottom: r.bottom,
        width: r.width,
        height: r.height,
      }
    })
    for (const r of rects) {
      if (r.width < 47.5 || r.height < 47.5) {
        return { ok: false, reason: `"${r.label}" target smaller than 48px (${r.width.toFixed(1)}x${r.height.toFixed(1)})` }
      }
      if (r.left < -1 || r.right > vw + 1) {
        return { ok: false, reason: `"${r.label}" clips viewport (${r.left.toFixed(1)}..${r.right.toFixed(1)} vs ${vw})` }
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

test.describe('#32 Demo discoverability on Explore, navigation, and /demo', () => {
  test('guest on 375x667 phone sees Demo callout and Find a restaurant stays above the fold, and 320px 4-tab nav fits at 100% and 200% text', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      Object.assign(globalThis, { __CALLAHEAD_MOCK_GUEST__: true })
    })

    // 375x667 iPhone SE viewport: demo callout visible and search button above the fold
    await page.setViewportSize({ width: 375, height: 667 })
    await page.goto('/')

    const callout = page.getByTestId('explore-demo-callout')
    await expect(callout).toBeVisible()
    await expect(callout).toContainText(
      'Judging or just curious? Try a demo call: CallAhead rings your phone and you play the restaurant.',
    )
    const demoLink = callout.getByRole('link', { name: 'Try a demo call' })
    await expect(demoLink).toHaveAttribute('href', '/demo')

    const findButton = page.locator('#find-restaurant')
    await expect(findButton).toBeVisible()
    await expect(findButton).toBeInViewport({ ratio: 1 })

    const aboveBottomBar = await page.evaluate(() => {
      const btn = document.querySelector('#find-restaurant')?.getBoundingClientRect()
      const nav = document.querySelector('nav[aria-label="Bottom navigation"]')?.getBoundingClientRect()
      if (!btn || !nav) return false
      return btn.bottom <= nav.top
    })
    expect(aboveBottomBar).toBe(true)

    await expectNoHorizontalScroll(page)
    await expectNoAxeViolations(page)

    // 320px width at 100% and 200% text size: all 4 bottom nav items (including Demo) fit with >= 48px targets
    await page.setViewportSize({ width: 320, height: 640 })
    const mobileNav = page.getByRole('navigation', { name: 'Bottom navigation' })
    await expect(mobileNav.getByRole('link', { name: 'Demo' })).toHaveAttribute('href', '/demo')
    await expectFourBottomNavTargetsFit(page)
    await expectNoHorizontalScroll(page)
    await expectNoAxeViolations(page)

    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%'
    })
    await expectFourBottomNavTargetsFit(page)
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

test.describe('#32 calls_disabled on restaurant and Ask screens for guests', () => {
  test.use({ serviceWorkers: 'block' })

  test('guest sees calls disabled with Try a demo call on restaurant page and Ask without Sign in button', async ({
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

    const websiteNotice = page.getByTestId('restaurant-calls-disabled-notice')
    await expect(websiteNotice).toBeVisible()
    await expect(websiteNotice).toContainText('Calls to real restaurants are switched off for now.')
    await expect(websiteNotice.getByRole('link', { name: 'Try a demo call' })).toHaveAttribute(
      'href',
      '/demo',
    )
    await expectNoHorizontalScroll(page)
    await expectNoAxeViolations(page)

    // Opening Call Ahead -> Ask explains calls disabled with Try a demo call and NO Sign in button
    await page.getByRole('link', { name: /Call Ahead/ }).click()
    await expect(page).toHaveURL(/\/restaurants\/branch-casa-lima\/ask$/)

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
  test('shows Report an error heading and team note with no empty claim on Casa Lima, and keeps Community corrections list on Taberna Oliveira', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 })

    // 1. Casa Lima has empty corrections
    await page.goto('/restaurants/branch-casa-lima')
    const reportSection = page.getByRole('region', { name: 'Report an error' })
    await expect(reportSection).toBeVisible()
    await expect(reportSection.getByRole('heading', { level: 2, name: 'Report an error' })).toBeVisible()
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

    // 2. Taberna Oliveira has existing corrections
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
        'Reports go to the CallAhead team. They are not shown on this page.',
      ),
    ).toBeVisible()
    await expectNoHorizontalScroll(page)
    await expectNoAxeViolations(page)
  })
})
