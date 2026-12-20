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

async function expectHeaderControlsDoNotOverlapOrClip(page: import('@playwright/test').Page) {
  const result = await page.evaluate(() => {
    const header = document.querySelector('header')
    if (!header) return { ok: false, reason: 'missing header' }
    const vw = document.documentElement.clientWidth
    const interactive = Array.from(header.querySelectorAll<HTMLElement>('a, button')).filter(
      (el) => {
        const style = window.getComputedStyle(el)
        const rect = el.getBoundingClientRect()
        return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0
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
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
      }
    })

    for (const r of rects) {
      if (r.left < -1 || r.right > vw + 1) {
        return { ok: false, reason: `Control "${r.label}" clips viewport (${r.left}..${r.right} vs ${vw})` }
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

test.describe('W1 accessibility and layout across viewports', () => {
  for (const vp of VIEWPORTS) {
    test(`Explore screen has no axe violations and no sideways scroll at ${vp.name}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height })
      await page.goto('/')
      await expect(page.getByRole('link', { name: /Casa Lima/i })).toBeVisible()
      await expect(page.getByText('Demo data')).toBeVisible()

      // Verify restaurant card link meets 48px touch target height (Finding 18).
      const casaBox = await page.getByRole('link', { name: /Casa Lima/i }).boundingBox()
      expect(casaBox).not.toBeNull()
      if (casaBox) {
        expect(casaBox.height).toBeGreaterThanOrEqual(48)
      }

      await expectNoHorizontalScroll(page)
      await expectHeaderControlsDoNotOverlapOrClip(page)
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
      await expect(page.getByText('Allergen guide found')).toBeVisible()

      await expectNoHorizontalScroll(page)
      await expectHeaderControlsDoNotOverlapOrClip(page)
      await expectNoAxeViolations(page)
      if (vp.width === 390 || vp.width === 1440) {
        await maybeCaptureScreenshot(page, `website-check-${vp.width}.png`)
      }
    })
  }

  test('header and controls do not clip or overlap at 200% text size on 320px mobile (Finding 15)', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 640 })

    // Explore at 200% text
    await page.goto('/')
    await expect(page.getByRole('link', { name: /Casa Lima/i })).toBeVisible()
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%'
    })
    await expectHeaderControlsDoNotOverlapOrClip(page)
    await expectNoHorizontalScroll(page)

    // Website check (has Back button + wordmark + Preferences button in header) at 200% text
    await page.goto('/restaurants/branch-casa-lima')
    await expect(page.getByRole('heading', { level: 1, name: /Casa Lima/i })).toBeVisible()
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%'
    })
    await expectHeaderControlsDoNotOverlapOrClip(page)
    await expectNoHorizontalScroll(page)
  })

  test('checkboxes stay visually unambiguous in forced-colours mode (Finding 14)', async ({
    page,
  }) => {
    await page.emulateMedia({ forcedColors: 'active' })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/')
    await expect(page.getByRole('link', { name: /Casa Lima/i })).toBeVisible()

    await page.getByRole('button', { name: 'Topics' }).click()
    const dialog = page.getByRole('dialog', { name: 'Choose topics of interest' })
    const peanutsLabel = dialog.locator('label[for="filter-topic-peanuts"]')

    // Unchecked row must not render a checkmark SVG icon.
    await expect(peanutsLabel.locator('.ca-checkbox-box svg')).toHaveCount(0)

    await peanutsLabel.click()
    // Checked row renders the checkmark SVG icon.
    await expect(peanutsLabel.locator('.ca-checkbox-box svg')).toHaveCount(1)
  })
})

test.describe('W1 core user journeys', () => {
  test('keyboard-only path from Explore to Casa Lima and PDF dialog uses Tab and traps focus', async ({
    page,
  }) => {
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

    // Activate link with Enter and confirm focus moves to the new page h1 inside the viewport.
    await page.keyboard.press('Enter')
    const heading = page.getByRole('heading', { level: 1, name: /Casa Lima/i })
    await expect(heading).toBeVisible()
    await expect(heading).toBeFocused()

    // Reach "Read as text" solely via Tab (no programmatic focus; Weak test #2).
    const pdfButton = page.getByRole('button', { name: /Read as text/i })
    for (let i = 0; i < 30; i++) {
      if (await pdfButton.evaluate((el) => el === document.activeElement)) {
        break
      }
      await page.keyboard.press('Tab')
    }
    await expect(pdfButton).toBeFocused()

    await page.keyboard.press('Enter')
    const dialog = page.getByRole('dialog', { name: 'Allergen PDF text' })
    await expect(dialog).toBeVisible()

    // Verify focus remains trapped inside the dialog across forward and backward Tab presses.
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press('Tab')
      const inside = await dialog.evaluate((el) => el.contains(document.activeElement))
      expect(inside).toBe(true)
    }
    await page.keyboard.press('Shift+Tab')
    const stillInside = await dialog.evaluate((el) => el.contains(document.activeElement))
    expect(stillInside).toBe(true)

    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(pdfButton).toBeFocused()
  })

  test('opening a branch from far down Explore scrolls the focused h1 into view (Finding 11)', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 640 })
    await page.goto('/')
    const lastCardLink = page.getByRole('link', { name: /Tasca Mouraria/i })
    await expect(lastCardLink).toBeVisible()

    await lastCardLink.scrollIntoViewIfNeeded()
    const scrollBefore = await page.evaluate(() => window.scrollY)
    expect(scrollBefore).toBeGreaterThan(200)

    await lastCardLink.click()
    const heading = page.getByRole('heading', { level: 1, name: /Tasca Mouraria/i })
    await expect(heading).toBeVisible()
    await expect(heading).toBeFocused()

    // Focused heading must be visible within the current viewport.
    const visibleInViewport = await heading.evaluate((el) => {
      const rect = el.getBoundingClientRect()
      return rect.top >= 0 && rect.bottom <= window.innerHeight
    })
    expect(visibleInViewport).toBe(true)
  })

  test('location refused leaves manual city search working across Porto and back to Lisbon', async ({
    page,
  }) => {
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

    // Change to Porto and verify results actually change (Weak test #3).
    const cityInput = page.getByLabel('City')
    await cityInput.fill('Porto')
    await page.getByRole('button', { name: 'Search this city' }).click()

    await expect(page.getByRole('dialog')).toBeHidden()
    await expect(page.getByRole('button', { name: /Location: Porto/i })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'No restaurants found' })).toBeVisible()
    await expect(page.getByTestId('explore-live-status')).toHaveText('No restaurants found.')
    await expect(page.getByRole('link', { name: /Casa Lima/i })).toBeHidden()

    // Switch back to Lisbon and confirm Lisbon restaurants return.
    await page.getByRole('button', { name: /Location: Porto/i }).click()
    await page.getByLabel('City').fill('Lisbon')
    await page.getByRole('button', { name: 'Search this city' }).click()

    await expect(page.getByRole('button', { name: /Location: Lisbon/i })).toBeVisible()
    await expect(page.getByRole('link', { name: /Casa Lima/i })).toBeVisible()
  })

  test('browser console stays free of search queries, cities and allergy topics (Finding 4)', async ({
    page,
  }) => {
    const consoleMessages: string[] = []
    page.on('console', (msg) => {
      consoleMessages.push(msg.text())
    })

    await page.goto('/')
    await expect(page.getByRole('link', { name: /Casa Lima/i })).toBeVisible()

    await page.getByRole('button', { name: 'Topics' }).click()
    const dialog = page.getByRole('dialog', { name: 'Choose topics of interest' })
    await dialog.locator('label[for="filter-topic-peanuts"]').click()
    await dialog.getByRole('button', { name: 'Apply' }).click()

    await page.getByRole('button', { name: 'Find a restaurant' }).click()
    await page.getByRole('button', { name: 'Lisbon', exact: true }).click()
    await page.getByRole('button', { name: 'Seafood', exact: true }).click()
    await page.getByRole('button', { name: 'Next' }).click()
    await page.getByRole('button', { name: 'Show restaurants' }).click()
    await expect(page.getByRole('button', { name: 'Remove Seafood filter' })).toBeVisible()
    await expect(page.getByRole('link', { name: /Taberna Oliveira/i })).toBeHidden()

    const joined = consoleMessages.join('\n').toLowerCase()
    expect(joined).not.toContain('peanuts')
    expect(joined).not.toContain('casa lima')
    expect(joined).not.toContain('seafood')
    expect(joined).not.toContain('"city"')
  })

  test('failed search displays error notice instead of zero matches and recovers on retry', async ({
    page,
  }) => {
    await page.goto('/')
    await expect(page.getByRole('link', { name: /Casa Lima/i })).toBeVisible()

    await page.getByRole('button', { name: /^Location:/ }).click()
    await page.getByLabel('City').fill('fail-once')
    await page.getByRole('button', { name: 'Search this city' }).click()

    const alert = page.getByRole('alert')
    await expect(alert).toBeVisible()
    await expect(alert).toContainText('Could not load restaurants')
    await expect(page.getByText('No restaurants found')).toBeHidden()

    await alert.getByRole('button', { name: 'Try again' }).click()
    await expect(page.getByRole('link', { name: /Casa Lima/i })).toBeVisible()
  })
})
