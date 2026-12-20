import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  )
  expect(overflow).toBeLessThanOrEqual(1)
}

async function expectNoAxeViolations(page: Page) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze()
  expect(results.violations).toEqual([])
}

async function expectFourTabNavGeometryAtLargeText(page: Page, baseFontSizes: number[]) {
  const result = await page.evaluate((baseSizes) => {
    const nav = document.querySelector<HTMLElement>('nav[aria-label="Bottom navigation"]')
    if (!nav) return { ok: false, reason: 'Bottom navigation not found' }
    const links = Array.from(nav.querySelectorAll<HTMLAnchorElement>('a'))
    if (links.length !== 4) {
      return { ok: false, reason: `Expected 4 bottom tabs, found ${links.length}` }
    }

    const vw = document.documentElement.clientWidth
    const linkRects: Array<{
      label: string
      left: number
      right: number
      top: number
      bottom: number
      width: number
      height: number
      fontSize: number
    }> = []
    const labelRects: Array<{
      label: string
      left: number
      right: number
      top: number
      bottom: number
    }> = []

    for (let i = 0; i < links.length; i += 1) {
      const link = links[i]
      if (!link) continue
      const span = link.querySelector<HTMLElement>('span')
      if (!span) return { ok: false, reason: `Missing label span on tab ${i}` }
      const lr = link.getBoundingClientRect()
      const sr = span.getBoundingClientRect()
      const fontSize = Number.parseFloat(window.getComputedStyle(link).fontSize)
      const label = span.textContent?.trim() ?? ''

      const base = baseSizes[i] ?? 12.8
      if (fontSize < base * 1.9) {
        return {
          ok: false,
          reason: `Tab "${label}" font-size did not scale to 200%: ${fontSize.toFixed(1)}px vs base ${base.toFixed(1)}px`,
        }
      }
      if (lr.left < -1 || lr.right > vw + 1) {
        return {
          ok: false,
          reason: `Tab "${label}" clips viewport (${lr.left.toFixed(1)}..${lr.right.toFixed(1)} vs ${vw})`,
        }
      }
      if (lr.width < 47.5 || lr.height < 47.5) {
        return {
          ok: false,
          reason: `Tab "${label}" target too small (${lr.width.toFixed(1)}x${lr.height.toFixed(1)})`,
        }
      }
      if (
        sr.left < lr.left - 1 ||
        sr.right > lr.right + 1 ||
        sr.top < lr.top - 1 ||
        sr.bottom > lr.bottom + 1
      ) {
        return {
          ok: false,
          reason: `Label "${label}" overflows its tab box`,
        }
      }

      linkRects.push({
        label,
        left: lr.left,
        right: lr.right,
        top: lr.top,
        bottom: lr.bottom,
        width: lr.width,
        height: lr.height,
        fontSize,
      })
      labelRects.push({
        label,
        left: sr.left,
        right: sr.right,
        top: sr.top,
        bottom: sr.bottom,
      })
    }

    // Confirm two rows are used when four large labels need room at 320px.
    const distinctRows = new Set(linkRects.map((r) => Math.round(r.top / 10)))
    if (distinctRows.size < 2) {
      return { ok: false, reason: `Expected 2 rows at 320px/200%, got ${distinctRows.size} row` }
    }

    // Check no two tab boxes or label boxes overlap.
    for (let i = 0; i < linkRects.length; i += 1) {
      for (let j = i + 1; j < linkRects.length; j += 1) {
        const a = linkRects[i]
        const b = linkRects[j]
        if (a && b && a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) {
          return { ok: false, reason: `Tabs "${a.label}" and "${b.label}" overlap` }
        }
        const la = labelRects[i]
        const lb = labelRects[j]
        if (
          la &&
          lb &&
          la.left < lb.right - 1 &&
          lb.left < la.right - 1 &&
          la.top < lb.bottom - 1 &&
          lb.top < la.bottom - 1
        ) {
          return { ok: false, reason: `Labels "${la.label}" and "${lb.label}" overlap` }
        }
      }
    }

    // Check that the bottom bar does not hide content at the bottom of <main>.
    window.scrollTo(0, document.documentElement.scrollHeight)
    const actionsEl = nav.closest<HTMLElement>('.actions')
    const main = document.querySelector<HTMLElement>('main')
    if (main && actionsEl) {
      const actionsRect = actionsEl.getBoundingClientRect()
      const focusables = Array.from(
        main.querySelectorAll<HTMLElement>('a, button, input, select, textarea, summary'),
      ).filter((el) => {
        const r = el.getBoundingClientRect()
        return r.width > 0 && r.height > 0
      })
      const lastFocusable = focusables[focusables.length - 1]
      if (lastFocusable) {
        const lastRect = lastFocusable.getBoundingClientRect()
        if (lastRect.bottom > actionsRect.top + 1) {
          return {
            ok: false,
            reason: `Bottom bar hides last control (${lastRect.bottom.toFixed(1)} > ${actionsRect.top.toFixed(1)})`,
          }
        }
        // Also verify keyboard focus scrolls cleanly into view above any sticky bar.
        lastFocusable.focus()
        const focusedRect = lastFocusable.getBoundingClientRect()
        const barRectAfterFocus = actionsEl.getBoundingClientRect()
        const barStyle = window.getComputedStyle(actionsEl)
        if (barStyle.position === 'sticky' && focusedRect.bottom > barRectAfterFocus.top + 1) {
          return {
            ok: false,
            reason: `Sticky bottom bar covers focused control (${focusedRect.bottom.toFixed(1)} > ${barRectAfterFocus.top.toFixed(1)})`,
          }
        }
      }
    }

    return { ok: true, reason: '' }
  }, baseFontSizes)

  expect(result.ok, result.reason).toBe(true)
}

function extractCallId(url: string): string {
  const match = /\/calls\/([^/]+)\/(?:live)?/.exec(url)
  const callId = match?.[1] ?? ''
  expect(callId).toBeTruthy()
  return callId
}

test.describe('Demo journey (#14, #A), missing branch details (#B), and normal test branch', () => {
  test('walks a demo-only user through do_not_call, two distinct demo calls, slow refresh while typing, reload, and 320px/200% 4-tab nav boxes', async ({
    page,
  }) => {
    test.setTimeout(90_000)
    await page.addInitScript(() => {
      Object.assign(globalThis, {
        __CALLAHEAD_FAST_MOCKS__: true,
        __CALLAHEAD_MOCK_GUEST__: true,
      })
    })

    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/demo')

    // Step 1: Enter demo access code (keyboard submit)
    const codeInput = page.getByRole('textbox', { name: 'Demo access code' })
    await expect(codeInput).toBeVisible()
    await codeInput.fill('CALLAHEAD-DEMO')
    await page.keyboard.press('Enter')

    // Lands on Step 2 form
    await expect(
      page.getByRole('heading', { level: 2, name: /Choose your number and questions/i }),
    ).toBeVisible()

    // #A: do_not_call (403) puts the message at the phone number field with focus
    const phoneInput = page.getByLabel('Phone number')
    await page.getByLabel('Country').selectOption('+44')
    await phoneInput.fill('07700 900999')
    await page.getByLabel('I agree to receive one automated call to this number').click()
    await page.getByRole('button', { name: 'Start demo call' }).click()

    const dncMessage =
      "This number asked us never to ring it again, so we can't call it. Use another number."
    await expect(page.getByText(dncMessage)).toBeVisible()
    await expect(phoneInput).toHaveAttribute('aria-invalid', 'true')
    await expect(phoneInput).toBeFocused()
    await expectNoHorizontalScroll(page)
    await expectNoAxeViolations(page)

    // Switch to an allowed number, re-tick consent, and start the FIRST demo call
    await phoneInput.fill('07700 900123')
    await expect(page.getByText(dncMessage)).toBeHidden()
    await page.getByLabel('I agree to receive one automated call to this number').click()
    await page.getByRole('button', { name: 'Start demo call' }).click()

    // First live call
    await expect(page).toHaveURL(/\/calls\/[^/]+\/live$/)
    const firstCallId = extractCallId(page.url())
    await expect(page.getByText('Demo call to your phone')).toBeVisible()
    await expect(page.getByRole('link', { name: 'View call summary' })).toBeVisible({
      timeout: 15_000,
    })
    await page.getByRole('link', { name: 'View call summary' }).click()

    // #14: Summary screen for a demo call has "Try another demo call" -> /demo
    await expect(page.getByRole('heading', { level: 1, name: /Call summary/i })).toBeVisible()
    const tryAnother = page.getByRole('link', { name: 'Try another demo call' })
    await expect(tryAnother).toBeVisible()
    await expect(tryAnother).toHaveAttribute('href', '/demo')
    await expect(page.getByRole('link', { name: 'Ask again' })).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'Back to restaurant' })).toHaveCount(0)
    await expect(page.getByText(/Saved privately to your account/i)).toHaveCount(0)
    await expect(page.getByText(/can never be shared as public reports/i)).toHaveCount(0)
    await expectNoHorizontalScroll(page)
    await expectNoAxeViolations(page)

    // Clicking "Try another demo call" lands directly on the Step 2 form with Start enabled
    await tryAnother.click()
    await expect(
      page.getByRole('heading', { level: 2, name: /Choose your number and questions/i }),
    ).toBeVisible()
    await expect(page.getByRole('textbox', { name: 'Demo access code' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Start demo call' })).toBeEnabled()

    // Slow session refresh while typing must not wipe input or steal focus
    await page.evaluate(() => {
      ;(globalThis as { __CALLAHEAD_MOCK_SESSION_DELAY_MS__?: number }).__CALLAHEAD_MOCK_SESSION_DELAY_MS__ = 250
      window.dispatchEvent(new Event('focus'))
    })
    const secondPhoneInput = page.getByLabel('Phone number')
    await secondPhoneInput.click()
    await secondPhoneInput.fill('07700 900456')
    await page.waitForTimeout(350)
    await expect(secondPhoneInput).toHaveValue('07700 900456')
    await expect(secondPhoneInput).toBeFocused()
    await page.evaluate(() => {
      ;(globalThis as { __CALLAHEAD_MOCK_SESSION_DELAY_MS__?: number }).__CALLAHEAD_MOCK_SESSION_DELAY_MS__ = 0
    })

    // Start the SECOND demo call and verify it gets a distinct call ID
    await page.getByLabel('I agree to receive one automated call to this number').click()
    await page.getByRole('button', { name: 'Start demo call' }).click()
    await expect(page).toHaveURL(/\/calls\/[^/]+\/live$/)
    const secondCallId = extractCallId(page.url())
    expect(secondCallId).not.toBe(firstCallId)

    await expect(page.getByRole('link', { name: 'View call summary' })).toBeVisible({
      timeout: 15_000,
    })
    await page.getByRole('link', { name: 'View call summary' }).click()
    await page.getByRole('link', { name: 'Try another demo call' }).click()
    await expect(
      page.getByRole('heading', { level: 2, name: /Choose your number and questions/i }),
    ).toBeVisible()

    // Reload /demo with the restored demo session -> lands directly on Step 2 form
    await page.addInitScript(() => {
      Object.assign(globalThis, {
        __CALLAHEAD_FAST_MOCKS__: true,
        __CALLAHEAD_MOCK_GUEST__: false,
        __CALLAHEAD_MOCK_DEMO_SESSION__: true,
      })
    })
    await page.reload()
    await expect(
      page.getByRole('heading', { level: 2, name: /Choose your number and questions/i }),
    ).toBeVisible()
    await expect(page.getByRole('textbox', { name: 'Demo access code' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Start demo call' })).toBeEnabled()

    // Back from /demo goes to Explore, where 4-tab bottom nav is shown.
    // Measure base font sizes at 320px/100%, then verify 200% scaling, 2-row boxes, zero overlap, and zero bar obscuring.
    await page.setViewportSize({ width: 320, height: 640 })
    await page.getByRole('link', { name: 'Back to Explore' }).click()
    const mobileNav = page.getByRole('navigation', { name: 'Bottom navigation' })
    await expect(mobileNav.getByRole('link', { name: 'Demo' })).toBeVisible()

    const baseTabFontSizes = await page.evaluate(() => {
      const nav = document.querySelector('nav[aria-label="Bottom navigation"]')
      if (!nav) return []
      return Array.from(nav.querySelectorAll('a')).map((a) =>
        Number.parseFloat(window.getComputedStyle(a).fontSize),
      )
    })
    expect(baseTabFontSizes).toHaveLength(4)

    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%'
    })
    await expectNoHorizontalScroll(page)
    await expectFourTabNavGeometryAtLargeText(page, baseTabFontSizes)
    await expectNoAxeViolations(page)

    // Calls and Saved at 320px / 200% text also keep 4-tab boxes clean and unobstructed
    await mobileNav.getByRole('link', { name: 'Calls' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Calls' })).toBeVisible()
    await expectNoHorizontalScroll(page)
    await expectFourTabNavGeometryAtLargeText(page, baseTabFontSizes)

    await mobileNav.getByRole('link', { name: 'Saved' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Saved restaurants' })).toBeVisible()
    await expectNoHorizontalScroll(page)
    await expectFourTabNavGeometryAtLargeText(page, baseTabFontSizes)

    // Preferences -> mobile account Demo link returns directly to /demo form
    await page.getByRole('link', { name: 'Preferences' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Preferences' })).toBeVisible()
    await expectNoHorizontalScroll(page)
    await page.getByTestId('mobile-account').getByRole('link', { name: 'Demo' }).click()
    await expect(
      page.getByRole('heading', { level: 2, name: /Choose your number and questions/i }),
    ).toBeVisible()
  })

  test('covers declined, failed, and cancelled demo calls returning cleanly to Step 2', async ({
    page,
  }) => {
    test.setTimeout(60_000)

    // 1. Declined demo call
    await page.addInitScript(() => {
      Object.assign(globalThis, {
        __CALLAHEAD_FAST_MOCKS__: true,
        __CALLAHEAD_MOCK_DEMO_SESSION__: true,
        __CALLAHEAD_MOCK_SCENARIO__: 'declined',
      })
    })

    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/demo')
    await page.getByLabel('Country').selectOption('+44')
    await page.getByLabel('Phone number').fill('07700 900123')
    await page.getByLabel('I agree to receive one automated call to this number').click()
    await page.getByRole('button', { name: 'Start demo call' }).click()

    await expect(page.getByRole('link', { name: 'View call summary' })).toBeVisible({
      timeout: 15_000,
    })
    await page.getByRole('link', { name: 'View call summary' }).click()
    await expect(page.getByRole('heading', { level: 1, name: /Call summary/i })).toBeVisible()
    await expect(page.getByText(/Call declined/i)).toBeVisible()
    await expect(page.getByRole('link', { name: 'Try another demo call' })).toHaveAttribute(
      'href',
      '/demo',
    )
    await expect(page.getByRole('link', { name: 'Ask again' })).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'Back to restaurant' })).toHaveCount(0)

    // 2. Failed demo call
    await page.getByRole('link', { name: 'Try another demo call' }).click()
    await page.evaluate(() => {
      ;(globalThis as { __CALLAHEAD_MOCK_SCENARIO__?: string }).__CALLAHEAD_MOCK_SCENARIO__ =
        'failed_partial'
    })
    await page.getByLabel('Phone number').fill('07700 900124')
    await page.getByLabel('I agree to receive one automated call to this number').click()
    await page.getByRole('button', { name: 'Start demo call' }).click()

    await expect(page.getByRole('link', { name: 'View call summary' })).toBeVisible({
      timeout: 15_000,
    })
    await page.getByRole('link', { name: 'View call summary' }).click()
    await expect(page.getByRole('heading', { level: 1, name: /Call summary/i })).toBeVisible()
    await expect(page.getByText(/Call failed/i)).toBeVisible()
    await expect(page.getByRole('link', { name: 'Try another demo call' })).toHaveAttribute(
      'href',
      '/demo',
    )
    await expect(page.getByRole('link', { name: 'Ask again' })).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'Back to restaurant' })).toHaveCount(0)

    // 3. Cancelled demo call (end before staff answer in normal-speed ringing)
    await page.getByRole('link', { name: 'Try another demo call' }).click()
    await page.evaluate(() => {
      const g = globalThis as {
        __CALLAHEAD_FAST_MOCKS__?: boolean
        __CALLAHEAD_MOCK_SCENARIO__?: string
      }
      g.__CALLAHEAD_FAST_MOCKS__ = false
      g.__CALLAHEAD_MOCK_SCENARIO__ = 'casa_lima'
    })
    await page.getByLabel('Phone number').fill('07700 900125')
    await page.getByLabel('I agree to receive one automated call to this number').click()
    await page.getByRole('button', { name: 'Start demo call' }).click()

    await expect(page).toHaveURL(/\/calls\/[^/]+\/live$/)
    await page.getByRole('button', { name: 'End call' }).click()
    await page.getByRole('button', { name: 'End call now' }).click()

    await expect(page.getByRole('link', { name: 'View call summary' })).toBeVisible({
      timeout: 15_000,
    })
    await page.getByRole('link', { name: 'View call summary' }).click()
    await expect(page.getByRole('heading', { level: 1, name: /Call summary/i })).toBeVisible()
    await expect(page.getByText(/Call cancelled/i)).toBeVisible()
    await expect(page.getByRole('link', { name: 'Try another demo call' })).toHaveAttribute(
      'href',
      '/demo',
    )
    await expect(page.getByRole('link', { name: 'Ask again' })).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'Back to restaurant' })).toHaveCount(0)

    await page.getByRole('link', { name: 'Try another demo call' }).click()
    await expect(page.getByRole('button', { name: 'Start demo call' })).toBeEnabled()
  })

  test('normal account flow on Casa Lima (test) (isDemo false) is unchanged through Ask, booking, popup, and summary', async ({
    page,
  }) => {
    test.setTimeout(60_000)
    await page.addInitScript(() => {
      Object.assign(globalThis, {
        __CALLAHEAD_FAST_MOCKS__: true,
        __CALLAHEAD_MOCK_BOOKING_SCENARIO__: 'all_met_booked',
      })
    })

    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/restaurants/casa-lima-test')

    await expect(page.getByRole('heading', { level: 1, name: /Casa Lima \(test\)/i })).toBeVisible()
    // Normal account on non-demo branch keeps interactive topic checkboxes and Call Ahead button
    await expect(page.getByRole('checkbox', { name: /Peanuts/i })).toBeVisible()
    const callAheadLink = page.getByRole('link', { name: /Call Ahead/i })
    await expect(callAheadLink).toHaveAttribute('href', '/restaurants/casa-lima-test/ask')
    await expect(page.getByRole('link', { name: /Try a demo call/i })).toHaveCount(0)

    await callAheadLink.click()
    await expect(page).toHaveURL(/\/restaurants\/casa-lima-test\/ask$/)
    await expect(
      page.getByRole('heading', { level: 1, name: /Ask the restaurant/i }),
    ).toBeVisible()

    await page.getByLabel(/^Peanuts/i).check()
    await page.getByLabel(/^Step-free route to a table/i).check()
    await page.getByLabel(/^Book a table if this goes well/i).check()
    await page.getByLabel('First name').fill('Elena')
    await page.getByLabel('Last name').fill('Ribeiro')
    await page.getByLabel('Country').selectOption('+44')
    await page.getByLabel('Phone number').fill('07700 900777')

    await page.getByRole('button', { name: 'Review and call' }).click()
    await expect(page.getByTestId('ask-review-booking')).toBeVisible()
    await page.getByRole('button', { name: 'Start call' }).click()
    await expect(page).toHaveURL(/\/calls\/[^/]+\/live$/)

    // Booking offer popup appears and confirms table
    const dialog = page.getByTestId('booking-offer-dialog')
    await expect(dialog).toBeVisible({ timeout: 10_000 })
    await dialog.getByRole('button', { name: 'Book this table' }).click()

    await expect(page.getByRole('link', { name: 'View call summary' })).toBeVisible({
      timeout: 15_000,
    })
    await page.getByRole('link', { name: 'View call summary' }).click()

    // Normal call summary is completely unchanged
    await expect(page.getByRole('heading', { level: 1, name: /Casa Lima \(test\)/i })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Table booked' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Ask again' })).toHaveAttribute(
      'href',
      '/restaurants/casa-lima-test/ask',
    )
    await expect(page.getByRole('link', { name: 'Back to restaurant' })).toHaveAttribute(
      'href',
      '/restaurants/casa-lima-test',
    )
    await expect(page.getByText('Saved privately to your account.')).toBeVisible()
    await expect(page.getByText('Simulated calls can never be shared as public reports.')).toBeVisible()
    await expect(page.getByRole('link', { name: 'Try another demo call' })).toHaveCount(0)
  })

  test('shows honest missing-details state (#B) across restaurant page, Ask, and Saved at 320px and 390px', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/restaurants/branch-details-missing')

    await expect(
      page.getByText("Some details can't be loaded right now. What we have saved is below."),
    ).toBeVisible()
    await expect(page.getByText('Peanuts are used in the house tart.')).toBeVisible()
    await expect(
      page.getByText('Step-free route from the street to the dining room.'),
    ).toBeVisible()
    await expect(page.getByText(/No website listed/i)).toHaveCount(0)
    await expect(page.getByText(/No wheelchair access details are listed on Google/i)).toHaveCount(0)
    await expectNoHorizontalScroll(page)
    await expectNoAxeViolations(page)

    // Save the restaurant, then check Ask
    await page.getByRole('button', { name: 'Save Restaurant (name not available)' }).click()
    await page.getByRole('link', { name: /Call Ahead/i }).click()

    await expect(page.getByText("Some details can't be loaded right now.")).toBeVisible()
    await expect(page.getByText(/What we have saved is below/i)).toHaveCount(0)
    await expect(
      page.getByRole('link', { name: /See saved details on the restaurant page/i }),
    ).toHaveAttribute('href', '/restaurants/branch-details-missing')
    await expect(
      page.getByText("We can't call this restaurant right now. Try again later."),
    ).toBeVisible()
    await expect(page.getByRole('button', { name: 'Review and call' })).toBeDisabled()
    await expect(
      page.getByText('Step-free route from the street to the dining room.'),
    ).toBeVisible()
    await expectNoHorizontalScroll(page)
    await expectNoAxeViolations(page)

    // Check Saved at 320px with 200% text size
    await page.setViewportSize({ width: 320, height: 640 })
    await page.goto('/saved')
    await expect(
      page.getByRole('link', { name: 'Restaurant (name not available)' }),
    ).toBeVisible()
    await expect(page.getByText("Some details can't be loaded right now.")).toBeVisible()
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%'
    })
    await expectNoHorizontalScroll(page)
    await expectNoAxeViolations(page)
  })
})
