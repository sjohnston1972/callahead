import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'

const VIEWPORTS = [
  { name: '320px', width: 320, height: 640 },
  { name: '390px', width: 390, height: 844 },
  { name: '768px', width: 768, height: 1024 },
  { name: '1440px', width: 1440, height: 900 },
] as const

const shouldCaptureScreenshots =
  (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env
    ?.CAPTURE_SCREENSHOTS === 'true'

async function maybeCaptureScreenshot(
  page: import('@playwright/test').Page,
  fileName: string,
) {
  if (!shouldCaptureScreenshots) return
  await page.screenshot({
    path: `../../.agent-reports/W1-screenshots/${fileName}`,
    fullPage: true,
  })
}

async function expectNoHorizontalScroll(page: import('@playwright/test').Page) {
  const overflow = await page.evaluate(() => {
    return document.documentElement.scrollWidth - document.documentElement.clientWidth
  })
  expect(overflow).toBeLessThanOrEqual(1)
}

async function expectNoAxeViolations(page: import('@playwright/test').Page) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze()
  expect(results.violations).toEqual([])
}

test.describe('W1 accessibility and layout across viewports', () => {
  for (const vp of VIEWPORTS) {
    test(`Explore screen has no axe violations and no sideways scroll at ${vp.name}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height })
      await page.goto('/')
      await expect(page.getByRole('link', { name: /Casa Lima/i })).toBeVisible()
      await expect(page.getByText('Demo data')).toBeVisible()

      await expectNoHorizontalScroll(page)
      await expectNoAxeViolations(page)
      if (vp.width === 390 || vp.width === 1440) {
        await maybeCaptureScreenshot(page, `explore-${vp.width}.png`)
      }
    })

    test(`Website check screen (Casa Lima) has no axe violations and no sideways scroll at ${vp.name}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height })
      await page.goto('/restaurants/branch-casa-lima')
      await expect(page.getByRole('heading', { level: 1, name: /Casa Lima/i })).toBeVisible()
      await expect(page.getByText('Guide found')).toBeVisible()

      await expectNoHorizontalScroll(page)
      await expectNoAxeViolations(page)
      if (vp.width === 390 || vp.width === 1440) {
        await maybeCaptureScreenshot(page, `website-check-${vp.width}.png`)
      }
    })
  }
})

test.describe('W1 core user journeys', () => {
  test('keyboard-only path from Explore to Casa Lima and PDF text dialog', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(page.getByRole('link', { name: /Casa Lima/i })).toBeVisible()

    // First Tab reaches skip link.
    await page.keyboard.press('Tab')
    await expect(page.getByRole('link', { name: 'Skip to main content' })).toBeFocused()

    // Tab until the Casa Lima card link receives focus.
    const casaLink = page.getByRole('link', { name: /Casa Lima/i })
    for (let i = 0; i < 40; i++) {
      if (await casaLink.evaluate((el) => el === document.activeElement)) {
        break
      }
      await page.keyboard.press('Tab')
    }
    await expect(casaLink).toBeFocused()

    // Activate link with Enter and confirm focus moves to the new page h1.
    await page.keyboard.press('Enter')
    const heading = page.getByRole('heading', { level: 1, name: /Casa Lima/i })
    await expect(heading).toBeVisible()
    await expect(heading).toBeFocused()

    // Open PDF text alternative with keyboard and close with Escape.
    const pdfButton = page.getByRole('button', { name: /Read the PDF as text/i })
    await pdfButton.focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('dialog', { name: 'Allergen PDF text' })).toBeVisible()

    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog', { name: 'Allergen PDF text' })).toBeHidden()
    await expect(pdfButton).toBeFocused()
  })

  test('location refused leaves manual city search working', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'geolocation', {
        configurable: true,
        value: {
          getCurrentPosition: (_success: unknown, error?: (err: unknown) => void) => {
            error?.({
              code: 1,
              PERMISSION_DENIED: 1,
              POSITION_UNAVAILABLE: 2,
              TIMEOUT: 3,
              message: 'User denied geolocation',
            })
          },
        },
      })
    })

    await page.goto('/')
    await expect(page.getByRole('link', { name: /Casa Lima/i })).toBeVisible()

    await page.getByRole('button', { name: /Location: Lisbon/i }).click()
    await page.getByRole('button', { name: /Use my location/i }).click()

    await expect(page.getByText(/Location access was not granted/i)).toBeVisible()

    // Manual city entry for Lisbon still works.
    const cityInput = page.getByLabel('City')
    await cityInput.fill('Lisbon')
    await page.getByRole('button', { name: 'Search this city' }).click()

    await expect(page.getByRole('dialog')).toBeHidden()
    await expect(page.getByRole('link', { name: /Casa Lima/i })).toBeVisible()
  })

  test('failed search displays error notice instead of zero matches and recovers on retry', async ({
    page,
  }) => {
    await page.goto('/')
    await expect(page.getByRole('link', { name: /Casa Lima/i })).toBeVisible()

    const searchInput = page.getByLabel('Find a restaurant')
    await searchInput.fill('fail-once')

    const alert = page.getByRole('alert')
    await expect(alert).toBeVisible()
    await expect(alert).toContainText('Could not load restaurants')
    await expect(page.getByText('No restaurants found')).toBeHidden()

    await alert.getByRole('button', { name: 'Try again' }).click()
    await expect(page.getByRole('link', { name: /Casa Lima/i })).toBeVisible()
  })
})
