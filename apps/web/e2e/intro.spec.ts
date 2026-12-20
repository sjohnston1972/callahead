import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'

// A first visit: nothing is stored yet.
test.use({ storageState: { cookies: [], origins: [] } })

for (const { width, height, text } of [
  { width: 390, height: 844, text: '100%' },
  { width: 320, height: 640, text: '200%' },
  { width: 1366, height: 768, text: '100%' },
  { width: 390, height: 667, text: '125%' },
]) {
  test(`the introduction can be read and closed at ${width}px with ${text} text`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await page.goto('/')
    await page.evaluate((size) => (document.documentElement.style.fontSize = size), text)
    const dialog = page.getByRole('dialog', { name: 'Welcome to CallAhead' })
    await expect(dialog).toBeVisible()
    expect((await new AxeBuilder({ page }).include('[role=dialog]').analyze()).violations).toEqual([])
    expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    const last = dialog.getByText(/Your device may ask/)
    await last.scrollIntoViewIfNeeded()
    await expect(last).toBeInViewport({ ratio: 1 })
    const start = dialog.getByRole('button', { name: 'Get started' })
    await start.scrollIntoViewIfNeeded()
    await expect(start).toBeInViewport({ ratio: 1 })
    await start.click()
    await expect(dialog).toBeHidden()
    await page.reload()
    await expect(page.getByRole('link', { name: /Casa Lima/ })).toBeVisible()
    await expect(dialog).toBeHidden()
  })
}

test('the introduction can be scrolled with the keyboard', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 600 })
  await page.goto('/')
  await expect(page.getByRole('button', { name: 'Close' })).toBeFocused()
  await page.keyboard.press('Tab')
  await page.keyboard.press('End')
  await expect(page.getByText(/Your device may ask/)).toBeInViewport({ ratio: 1 })
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: 'Get started' })).toBeFocused()
})
