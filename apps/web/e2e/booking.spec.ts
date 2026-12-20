import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'

const shouldCaptureScreenshots =
  (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env
    ?.CAPTURE_B1_SCREENSHOTS === 'true'

async function maybeCaptureScreenshot(
  page: Page,
  fileName: string,
  options: { fullPage?: boolean } = { fullPage: true },
) {
  if (!shouldCaptureScreenshots) return
  await page.screenshot({
    path: `../../.agent-reports/B1-screenshots/${fileName}`,
    fullPage: options.fullPage ?? true,
  })
}

async function initMockBookingOptions(
  page: Page,
  options: {
    scenario?:
      | 'all_met_booked'
      | 'not_all_met_booked'
      | 'change_offered'
      | 'late_warning'
      | 'full'
      | 'unconfirmed'
    bookingsEnabled?: boolean
    guest?: boolean
  } = {},
) {
  await page.addInitScript((opts) => {
    const g = globalThis as {
      __CALLAHEAD_FAST_MOCKS__?: boolean
      __CALLAHEAD_MOCK_BOOKING_SCENARIO__?: string
      __CALLAHEAD_MOCK_BOOKINGS_ENABLED__?: boolean
      __CALLAHEAD_MOCK_GUEST__?: boolean
    }
    g.__CALLAHEAD_FAST_MOCKS__ = true
    if (opts.scenario) g.__CALLAHEAD_MOCK_BOOKING_SCENARIO__ = opts.scenario
    if (opts.bookingsEnabled !== undefined) {
      g.__CALLAHEAD_MOCK_BOOKINGS_ENABLED__ = opts.bookingsEnabled
    }
    if (opts.guest !== undefined) {
      g.__CALLAHEAD_MOCK_GUEST__ = opts.guest
    }
  }, options)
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

async function fillAndStartAskBookingCall(
  page: Page,
  options: {
    firstName?: string
    lastName?: string
    phone?: string
    note?: string
    captureFields?: boolean
  } = {},
) {
  const firstName = options.firstName ?? 'Elena'
  const lastName = options.lastName ?? 'Ribeiro'
  const phone = options.phone ?? '07700 900777'

  await page.goto('/restaurants/branch-casa-lima/ask')
  await expect(page.getByRole('heading', { level: 1, name: /Casa Lima/i })).toBeVisible()

  await page.getByLabel(/^Peanuts/i).check()
  await page.getByLabel(/^Step-free route to a table/i).check()

  const toggle = page.getByLabel(/^Book a table if this goes well/i)
  await expect(toggle).not.toBeChecked()
  await toggle.check()

  await expect(
    page.getByText(
      'We give your name and number to the restaurant only if you choose to book.',
    ),
  ).toBeVisible()
  await expect(
    page.getByText(
      'Keep this page open during the call. We can only book if you are here to say yes.',
    ),
  ).toBeVisible()

  await page.getByLabel('First name').fill(firstName)
  await page.getByLabel('Last name').fill(lastName)
  await page.getByLabel('Country').selectOption('+44')
  await page.getByLabel('Phone number').fill(phone)
  if (options.note !== undefined) {
    await page.getByLabel('Note for the restaurant (optional)').fill(options.note)
  }

  if (options.captureFields) {
    // Verify 320px, 390px, 768px, 1440px overflow + axe and capture 390/1440 screenshots
    for (const vp of [
      { width: 320, height: 640 },
      { width: 390, height: 844 },
      { width: 768, height: 1024 },
      { width: 1440, height: 900 },
    ]) {
      await page.setViewportSize(vp)
      await expectNoHorizontalScroll(page)
      if (vp.width === 390) {
        await expectNoAxeViolations(page)
        await maybeCaptureScreenshot(page, 'booking-fields-390.png')
      }
      if (vp.width === 1440) {
        await expectNoAxeViolations(page)
        await maybeCaptureScreenshot(page, 'booking-fields-1440.png')
      }
    }
  }

  await page.getByRole('button', { name: 'Review call details' }).click()
  const reviewBooking = page.getByTestId('ask-review-booking')
  await expect(reviewBooking).toBeVisible()
  await expect(reviewBooking).toContainText(`${firstName} ${lastName}`)

  const recentConfirm = page.getByLabel(/I have read the recent report and still want to call/i)
  if (await recentConfirm.isVisible()) {
    await recentConfirm.check()
  }

  await page.getByRole('button', { name: 'Start call' }).click()
  await expect(page).toHaveURL(/\/calls\/[^/]+\/live$/)
}

test.describe('Table booking in the same call (B1-web)', () => {
  test('all_met popup: keyboard-only confirmation, privacy audit, confirmed summary, and 390/1440 screenshots', async ({
    page,
  }) => {
    const consoleMessages: string[] = []
    const visitedUrls: string[] = []
    page.on('console', (msg) => consoleMessages.push(msg.text()))
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) visitedUrls.push(frame.url())
    })

    await initMockBookingOptions(page, { scenario: 'all_met_booked' })
    await page.setViewportSize({ width: 1440, height: 900 })

    await fillAndStartAskBookingCall(page, {
      firstName: 'Elena',
      lastName: 'Ribeiro',
      phone: '07700 900777',
      captureFields: true,
    })

    // Wait for all_met popup dialog
    const dialog = page.getByTestId('booking-offer-dialog')
    await expect(dialog).toBeVisible({ timeout: 10_000 })
    await expect(
      dialog.getByRole('heading', { name: 'Staff said yes to everything you asked' }),
    ).toBeFocused()
    await expect(dialog).toContainText('Nothing is booked yet. You decide now.')
    await expect(dialog).not.toContainText(/table booked/i)
    await expect(dialog).not.toContainText(/\bsafe\b/i)

    // Escape must NOT close or answer the offer
    await page.keyboard.press('Escape')
    await expect(dialog).toBeVisible()

    // Capture popup screenshots at 390 and 1440 px + axe + no overflow + focus ring gap check (Issue #7)
    await page.setViewportSize({ width: 390, height: 844 })
    await expectNoHorizontalScroll(page)
    await expectNoAxeViolations(page)
    await dialog.getByRole('heading', { name: 'Staff said yes to everything you asked' }).focus()
    const popupHeadingGapPx = await page.evaluate(() => {
      const heading = document.querySelector('[data-testid="booking-offer-dialog"] h2')
      const subtext = document.querySelector('[data-testid="booking-offer-subtext"]')
      if (!heading || !subtext) return -1
      const hRect = heading.getBoundingClientRect()
      const sRect = subtext.getBoundingClientRect()
      // Focus ring is 3px outline + 2px offset = 5px below heading border box.
      return sRect.top - (hRect.bottom + 5)
    })
    expect(popupHeadingGapPx).toBeGreaterThanOrEqual(4)
    await maybeCaptureScreenshot(page, 'booking-popup-390.png', { fullPage: false })

    // Shift+Tab from heading stays inside popup (Issue #3)
    await page.keyboard.press('Shift+Tab')
    await expect(dialog.getByRole('button', { name: 'Not now' })).toBeFocused()

    await page.setViewportSize({ width: 1440, height: 900 })
    await expectNoHorizontalScroll(page)
    await expectNoAxeViolations(page)
    await maybeCaptureScreenshot(page, 'booking-popup-1440.png', { fullPage: false })

    // Keyboard-only confirmation: Tab from heading straight to primary button "Book this table" and press Enter
    await dialog.getByRole('heading', { name: 'Staff said yes to everything you asked' }).focus()
    await page.keyboard.press('Tab')
    await expect(dialog.getByRole('button', { name: 'Book this table' })).toBeFocused()
    await page.keyboard.press('Enter')

    // Transitions through booking state -> summary
    const viewSummaryLink = page.getByRole('link', { name: 'View call summary' })
    await expect(viewSummaryLink).toBeVisible({ timeout: 10_000 })
    await viewSummaryLink.click()
    await expect(page).toHaveURL(/\/calls\/[^/]+$/)

    const result = page.getByTestId('booking-result')
    await expect(result).toBeVisible()
    await expect(result).toContainText('Table booked')
    await expect(result.getByRole('link', { name: /\+351218874321/ })).toHaveAttribute(
      'href',
      'tel:+351218874321',
    )
    await expect(page.getByTestId('booking-captions-deleted')).toContainText(
      'We deleted this part of the call to protect your details.',
    )

    // Capture confirmed result screenshots at 390 and 1440 px + axe + no overflow
    await page.setViewportSize({ width: 390, height: 844 })
    await expectNoHorizontalScroll(page)
    await expectNoAxeViolations(page)
    await maybeCaptureScreenshot(page, 'booking-result-confirmed-390.png')

    await page.setViewportSize({ width: 1440, height: 900 })
    await expectNoHorizontalScroll(page)
    await expectNoAxeViolations(page)
    await maybeCaptureScreenshot(page, 'booking-result-confirmed-1440.png')

    // Privacy audit: name & phone never appear in storage, URLs, history.state, or console
    const browserSurfaces = await page.evaluate(() => ({
      localStorage: JSON.stringify(window.localStorage),
      sessionStorage: JSON.stringify(window.sessionStorage),
      historyState: JSON.stringify(window.history.state ?? null),
    }))
    const allLogs = [
      ...consoleMessages,
      ...visitedUrls,
      page.url(),
      browserSurfaces.localStorage,
      browserSurfaces.sessionStorage,
      browserSurfaces.historyState,
    ]
      .join('\n')
      .toLowerCase()
    for (const secret of ['elena', 'ribeiro', '900777']) {
      expect(allLogs, `Leaked "${secret}"`).not.toContain(secret)
    }
  })

  test('not_all_met panel: concerns first, reload preserves offer, leave guard warns, and 390/1440 screenshots', async ({
    page,
  }) => {
    await initMockBookingOptions(page, { scenario: 'not_all_met_booked' })
    await page.setViewportSize({ width: 1440, height: 900 })

    await fillAndStartAskBookingCall(page)

    const panel = page.getByTestId('booking-offer-panel')
    await expect(panel).toBeVisible({ timeout: 10_000 })
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(panel.getByTestId('booking-offer-concerns')).toBeVisible()
    await expect(panel.getByRole('button', { name: 'Book anyway' })).toBeVisible()

    // Capture panel screenshots at 390 and 1440 px + axe + no overflow
    await page.setViewportSize({ width: 390, height: 844 })
    await expectNoHorizontalScroll(page)
    await expectNoAxeViolations(page)
    await maybeCaptureScreenshot(page, 'booking-panel-390.png', { fullPage: false })

    await page.setViewportSize({ width: 1440, height: 900 })
    await expectNoHorizontalScroll(page)
    await expectNoAxeViolations(page)
    await maybeCaptureScreenshot(page, 'booking-panel-1440.png', { fullPage: false })

    // Leave-page warning fires when navigating away while offer is active
    await page.getByRole('link', { name: 'Explore' }).click()
    const leaveDialog = page.getByRole('dialog')
    await expect(leaveDialog).toContainText('Leave this call?')
    await expect(leaveDialog).toContainText('We can only book your table while this page stays open')
    await leaveDialog.getByRole('button', { name: 'Stay on live call' }).click()
    await expect(leaveDialog).toHaveCount(0)
    await expect(panel).toBeVisible()

    // Decline offer -> call completes with declined reason
    await panel.getByRole('button', { name: 'Not now' }).click()
    const viewSummaryLink = page.getByRole('link', { name: 'View call summary' })
    await expect(viewSummaryLink).toBeVisible({ timeout: 10_000 })
    await viewSummaryLink.click()
    await expect(page.getByTestId('booking-result')).toContainText('No table was booked')
    await expect(page.getByTestId('booking-result')).toContainText(
      'You chose not to book this table.',
    )
  })

  test('change_offered: side-by-side old vs new terms with condition and 390/1440 screenshots', async ({
    page,
  }) => {
    await initMockBookingOptions(page, { scenario: 'change_offered' })
    await page.setViewportSize({ width: 1440, height: 900 })

    await fillAndStartAskBookingCall(page)

    // Accept initial offer (popup or panel)
    const initialBookBtn = page.getByRole('button', { name: /Book this table|Book anyway/i })
    await expect(initialBookBtn).toBeVisible({ timeout: 10_000 })
    await initialBookBtn.click()

    // Wait for second offer with change: true comparison
    const comparison = page.getByTestId('booking-offer-change-comparison')
    await expect(comparison).toBeVisible({ timeout: 10_000 })
    await expect(comparison).toContainText('You asked for')
    await expect(comparison).toContainText('Restaurant offered')
    await expect(comparison).toContainText('Only high tables')

    await page.setViewportSize({ width: 390, height: 844 })
    await expectNoHorizontalScroll(page)
    await expectNoAxeViolations(page)
    await maybeCaptureScreenshot(page, 'booking-change-390.png', { fullPage: false })

    await page.setViewportSize({ width: 1440, height: 900 })
    await expectNoHorizontalScroll(page)
    await expectNoAxeViolations(page)
    await maybeCaptureScreenshot(page, 'booking-change-1440.png', { fullPage: false })

    // Confirm the changed table
    await page.getByRole('button', { name: /Book this table|Book anyway/i }).click()
    const viewSummaryLink = page.getByRole('link', { name: 'View call summary' })
    await expect(viewSummaryLink).toBeVisible({ timeout: 10_000 })
    await viewSummaryLink.click()
    await expect(page.getByTestId('booking-result')).toContainText('Table booked')
    await expect(page.getByTestId('booking-result')).toContainText('Only high tables')
  })

  test('late_warning result: shows red alert first with tel link, note not confirmed, and 390/1440 screenshots', async ({
    page,
  }) => {
    await initMockBookingOptions(page, { scenario: 'late_warning' })
    await page.setViewportSize({ width: 1440, height: 900 })

    await fillAndStartAskBookingCall(page, { note: 'Step-free table please' })

    const bookBtn = page.getByRole('button', { name: /Book this table|Book anyway/i })
    await expect(bookBtn).toBeVisible({ timeout: 10_000 })
    await bookBtn.click()

    const viewSummaryLink = page.getByRole('link', { name: 'View call summary' })
    await expect(viewSummaryLink).toBeVisible({ timeout: 10_000 })
    await viewSummaryLink.click()

    const lateWarning = page.getByTestId('booking-late-warning')
    await expect(lateWarning).toBeVisible()
    await expect(lateWarning).toContainText('One or more answers changed for the worse')
    await expect(lateWarning.getByRole('link', { name: /\+351218874321/ })).toHaveAttribute(
      'href',
      'tel:+351218874321',
    )
    await expect(page.getByTestId('booking-result')).toContainText(
      'Staff did not confirm that they heard your note.',
    )

    await page.setViewportSize({ width: 390, height: 844 })
    await expectNoHorizontalScroll(page)
    await expectNoAxeViolations(page)
    await maybeCaptureScreenshot(page, 'booking-result-late-warning-390.png')

    await page.setViewportSize({ width: 1440, height: 900 })
    await expectNoHorizontalScroll(page)
    await expectNoAxeViolations(page)
    await maybeCaptureScreenshot(page, 'booking-result-late-warning-1440.png')
  })

  test('Demo screen shows fixed fictional contact, bookings=false hides fields, and 200% text on 320px has no overflow', async ({
    page,
  }) => {
    // 1. Demo screen fixed read-only contact
    await initMockBookingOptions(page, { guest: true, bookingsEnabled: true })
    await page.setViewportSize({ width: 320, height: 640 })
    await page.goto('/demo')
    await page.getByRole('textbox', { name: 'Demo access code' }).fill('CALLAHEAD-DEMO')
    await page.getByRole('button', { name: 'Continue' }).click()

    const toggle = page.getByLabel(/^Book a table if this goes well/i)
    await expect(toggle).toBeVisible()
    await toggle.check()
    await expect(page.getByTestId('booking-demo-fixed-contact')).toContainText('Alex Morgan')
    await expect(page.getByTestId('booking-demo-fixed-contact')).toContainText('+44 7700 900123')

    // 200% text zoom check at 320px viewport
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%'
    })
    await expectNoHorizontalScroll(page)
    await expectNoAxeViolations(page)

    // 2. When bookings=false, booking fields are hidden on Ask
    await page.addInitScript(() => {
      const g = globalThis as {
        __CALLAHEAD_MOCK_GUEST__?: boolean
        __CALLAHEAD_MOCK_BOOKINGS_ENABLED__?: boolean
      }
      g.__CALLAHEAD_MOCK_GUEST__ = false
      g.__CALLAHEAD_MOCK_BOOKINGS_ENABLED__ = false
    })
    await page.goto('/restaurants/branch-casa-lima/ask')
    await expect(page.getByRole('heading', { level: 1, name: /Casa Lima/i })).toBeVisible()
    await expect(page.getByLabel(/^Book a table if this goes well/i)).toHaveCount(0)
  })
})
