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

async function maybeCaptureScreenshot(page: Page, fileName: string) {
  if (!shouldCaptureScreenshots) return
  await page.screenshot({
    path: `../../.agent-reports/W2-screenshots/${fileName}`,
    fullPage: true,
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

test.describe('W2 core user journeys', () => {
  test('full Casa Lima journey from Explore to Call summary with a typed follow-up question and privacy checks', async ({
    page,
  }) => {
    await enableFastMockCalls(page)
    await page.setViewportSize({ width: 390, height: 844 })

    const consoleMessages: string[] = []
    page.on('console', (msg) => {
      consoleMessages.push(msg.text())
    })

    // 1. Explore -> choose Peanuts topic -> open Casa Lima
    await page.goto('/')
    await expect(page.getByRole('link', { name: /Casa Lima/i })).toBeVisible()

    await page.getByRole('button', { name: 'Choose topics' }).click()
    const filterDialog = page.getByRole('dialog', { name: 'Choose topics of interest' })
    await filterDialog.locator('label[for="filter-topic-peanuts"]').click()
    await filterDialog.getByRole('button', { name: 'Apply' }).click()

    await page.getByRole('link', { name: /Casa Lima/i }).click()
    await expect(page.getByRole('heading', { level: 1, name: /Casa Lima/i })).toBeVisible()

    // 2. Website check -> Ask the restaurant
    await page.getByRole('link', { name: /Choose questions/i }).click()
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
    await expect(page.getByLabel('Language for the phone call')).toHaveValue('pt-PT')
    await expect(page.getByLabel('Language for your captions')).toHaveValue('en-GB')

    // Review step checks
    await page.getByRole('button', { name: 'Review call details' }).click()
    await expect(
      page.getByRole('heading', { level: 2, name: 'Review before calling' }),
    ).toBeVisible()
    await expect(page.getByText('Uses 1 of your 3 calls today')).toBeVisible()
    await expect(
      page.getByText(
        'We keep the text of your call for 30 days. The person who runs CallAhead can read it to fix faults.',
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
    const followUpInput = page.getByLabel('Ask a follow-up question')
    await expect(followUpInput).toBeEnabled({ timeout: 5000 })
    await followUpInput.fill('Do you use a separate fryer?')
    await page.getByRole('button', { name: 'Send' }).click()

    // Follow-up becomes spoken on the call
    await expect(page.getByText('Spoken to staff')).toBeVisible({ timeout: 5000 })

    // Verify dual-language captions and uncertain translation label
    const captionsRegion = page.getByTestId('captions-scroll-region')
    await expect(captionsRegion.getByText('Casa Lima, good afternoon.')).toBeVisible({
      timeout: 8000,
    })
    await expect(captionsRegion.getByText('Casa Lima, boa tarde.')).toBeVisible()
    await expect(captionsRegion.getByText('Uncertain translation')).toBeVisible({ timeout: 8000 })

    // Wait for call to complete and navigate to Call summary
    const viewSummaryLink = page.getByRole('link', { name: 'View call summary' })
    await expect(viewSummaryLink).toBeVisible({ timeout: 12000 })
    await viewSummaryLink.click()

    // 4. Call summary verification
    await expect(page.getByRole('heading', { level: 1, name: /Call summary/i })).toBeVisible()
    await expect(page.getByRole('heading', { level: 2, name: 'Food allergies' })).toBeVisible()
    await expect(page.getByRole('heading', { level: 2, name: 'Access' })).toBeVisible()
    await expect(page.getByRole('heading', { level: 2, name: 'Your questions' })).toBeVisible()
    await expect(page.getByText('Staff unsure')).toBeVisible()
    await expect(page.getByText(/Captions will be deleted on/i)).toBeVisible()
    await expect(
      page.getByText(
        'Information from phone calls and websites can be wrong or out of date, and staff may not know the full kitchen process. Confirm your allergy with staff before ordering.',
      ),
    ).toBeVisible()

    // Never use the word "safe" on Call summary
    const summaryTextContent = await page.locator('main').innerText()
    expect(summaryTextContent.toLowerCase()).not.toMatch(/\bsafe\b/)

    // Review before sharing goes to W3 placeholder
    const shareLink = page.getByRole('link', { name: /Review before sharing/i })
    await expect(shareLink).toBeVisible()
    await shareLink.click()
    await expect(page.getByRole('heading', { level: 1, name: 'Share report' })).toBeVisible()
    await expect(page.getByText('Not built yet.')).toBeVisible()

    // Privacy checks: no needs, questions, follow-ups or captions in console, localStorage, or URL
    const joinedConsole = consoleMessages.join('\n').toLowerCase()
    expect(joinedConsole).not.toContain('separate fryer')
    expect(joinedConsole).not.toContain('boa tarde')
    expect(joinedConsole).not.toContain('peanuts')

    const storageDump = await page.evaluate(() => JSON.stringify(window.localStorage)).then((s) =>
      s.toLowerCase(),
    )
    expect(storageDump).not.toContain('separate fryer')
    expect(storageDump).not.toContain('boa tarde')
    expect(storageDump).not.toContain('peanuts')

    expect(page.url().toLowerCase()).not.toContain('fryer')
    expect(page.url().toLowerCase()).not.toContain('peanuts')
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

    // Tab to Choose questions and press Enter
    const chooseQuestions = page.getByRole('link', { name: /Choose questions/i })
    await tabToLocator(page, chooseQuestions)
    await page.keyboard.press('Enter')
    await expect(page.getByRole('heading', { level: 1, name: /Ask the restaurant/i })).toBeFocused()

    // Tab to "Select all suggested" and activate with Enter
    const selectSuggested = page.getByRole('button', { name: 'Select all suggested' })
    await tabToLocator(page, selectSuggested)
    await page.keyboard.press('Enter')
    await expect(page.locator('#ask-topic-peanuts')).toBeChecked()

    // Tab to "Review call details" and press Enter
    const reviewBtn = page.getByRole('button', { name: 'Review call details' })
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

    // Wait for Connected, Tab to follow-up input, type question, Tab to Send and press Enter
    const followUpInput = page.getByLabel('Ask a follow-up question')
    await expect(followUpInput).toBeEnabled({ timeout: 5000 })
    await tabToLocator(page, followUpInput, 30)
    await page.keyboard.type('Do you use a separate fryer?')

    const sendBtn = page.getByRole('button', { name: 'Send' })
    await tabToLocator(page, sendBtn, 10)
    await page.keyboard.press('Enter')
    await expect(page.getByText('Spoken to staff')).toBeVisible({ timeout: 5000 })

    // Wait for completion, Tab to View call summary and press Enter
    const summaryLink = page.getByRole('link', { name: 'View call summary' })
    await expect(summaryLink).toBeVisible({ timeout: 12000 })
    // Move focus back to top via Shift+Tab or Tab directly from active element
    await page.keyboard.press('Home')
    await summaryLink.scrollIntoViewIfNeeded()
    // Tab from the main landmark or loop until focused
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

  test('handles a dropped and resumed stream on Tasca Mouraria with nothing lost or repeated', async ({
    page,
  }) => {
    await enableFastMockCalls(page)
    await page.setViewportSize({ width: 390, height: 844 })

    await page.goto('/restaurants/branch-mouraria/ask')
    await expect(
      page.getByRole('heading', { level: 1, name: /Ask the restaurant/i }),
    ).toBeVisible()

    await page.getByRole('button', { name: 'Select all suggested' }).click()
    await page.getByRole('button', { name: 'Review call details' }).click()
    await page.getByRole('button', { name: 'Start call' }).click()

    await expect(page.getByRole('heading', { level: 1, name: /Live call/i })).toBeVisible()

    // Wait for the call to survive the simulated SSE drop, resume, and complete
    await expect(page.getByRole('link', { name: 'View call summary' })).toBeVisible({
      timeout: 15000,
    })

    // All 4 persisted captions from before AND after the drop must be present with zero duplicates
    const captionsRegion = page.getByTestId('captions-scroll-region')
    await expect(captionsRegion.getByText('Tasca Mouraria, good afternoon.')).toBeVisible()
    await expect(
      captionsRegion.getByText(
        'Yes, the entrance is completely level from the street to the tables.',
      ),
    ).toBeVisible()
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
      await expectNoAxeViolations(page)
      if (vp.width === 390 || vp.width === 1440) {
        await maybeCaptureScreenshot(page, `ask-${vp.width}.png`)
      }

      // 2. Advance through Review to Live call
      await page.getByRole('button', { name: 'Review call details' }).click()
      await expect(
        page.getByRole('heading', { level: 2, name: 'Review before calling' }),
      ).toBeVisible()
      await expectNoHorizontalScroll(page)
      await expectNoAxeViolations(page)

      await page.getByRole('button', { name: 'Start call' }).click()
      await expect(page.getByRole('heading', { level: 1, name: /Live call/i })).toBeVisible()
      // Capture Live call screenshot while Connected with active captions and End call button
      const captionsRegion = page.getByTestId('captions-scroll-region')
      await expect(captionsRegion.getByText('Casa Lima, good afternoon.')).toBeVisible({
        timeout: 8000,
      })
      if (vp.width === 390 || vp.width === 1440) {
        await page.evaluate(() => window.scrollTo(0, 0))
        await maybeCaptureScreenshot(page, `live-${vp.width}.png`)
      }

      await expect(captionsRegion.getByText('Uncertain translation')).toBeVisible({ timeout: 8000 })

      await expectNoHorizontalScroll(page)
      await expectHeaderControlsDoNotOverlapOrClip(page)
      await expectNoAxeViolations(page)

      // 3. Complete and check Call summary
      const summaryLink = page.getByRole('link', { name: 'View call summary' })
      await expect(summaryLink).toBeVisible({ timeout: 12000 })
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
    await page.getByRole('button', { name: 'Review call details' }).click()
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
    await expect(summaryLink).toBeVisible({ timeout: 12000 })
    await summaryLink.click()

    await expect(page.getByRole('heading', { level: 1, name: /Call summary/i })).toBeVisible()
    await expectHeaderControlsDoNotOverlapOrClip(page)
    await expectNoHorizontalScroll(page)
  })
})
