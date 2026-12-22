import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { build } from 'vite'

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

// The build shortens our CSS. On 22 December 2026 it turned an animation rule without a name into "none", so the live
// site stood still while every test on the development version passed.
test('the animation is still there in the real build', async () => {
  // A real build refuses to run with pretend data (vite.config.ts), which the other tests here use.
  const { env } = (globalThis as unknown as { process: { env: Record<string, string | undefined> } }).process
  delete env.VITE_USE_MOCKS
  const built = await build({ logLevel: 'silent', build: { write: false } }).finally(() => (env.VITE_USE_MOCKS = 'true'))
  const files = (Array.isArray(built) ? built : [built]).flatMap((result) => ('output' in result ? result.output : []))
  const css = files.flatMap((file) => (file.type === 'asset' && file.fileName.endsWith('.css') ? [String(file.source)] : [])).join('')
  const rules = [...css.matchAll(/([^{}]*\.reading-glass[^{}]*)\{([^{}]*)\}/g)].map(([, , body]) => body).join(';')
  expect(rules).toContain('animation-name:reading-glass')
  expect(rules).toContain('animation-duration:7s')
  expect(rules).toContain('animation-iteration-count:infinite')
  expect(rules).not.toContain('animation:none')
})
