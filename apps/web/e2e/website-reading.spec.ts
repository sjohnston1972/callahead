import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'

const moving = (page: Page) =>
  page.evaluate(() => document.getAnimations().filter((animation) => (animation as CSSAnimation).animationName?.startsWith('reading-')).length)

async function startCheck(page: Page) {
  await page.goto('/restaurants/branch-oliveira')
  await page.getByRole('button', { name: /^Check/ }).first().click()
  await expect(page.getByTestId('website-reading')).toBeVisible()
}

test('a magnifying glass reads a menu while the website is checked, and is gone afterwards', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 })
  await startCheck(page)
  // The glass, what is inside it, the page, and four lines.
  expect(await moving(page)).toBe(7)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
  const results = await new AxeBuilder({ page }).include('.guide-panel').analyze()
  expect(results.violations).toEqual([])
  await expect(page.getByTestId('website-reading')).toHaveCount(0, { timeout: 20_000 })
})

test('it stands still for people who prefer less movement', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await startCheck(page)
  expect(await moving(page)).toBe(0)
})
