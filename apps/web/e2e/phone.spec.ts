import { expect, test, type Page } from '@playwright/test'
test.use({ viewport: { width: 390, height: 844 } })
async function checkShell(page: Page) {
  const heading = page.getByRole('heading', { level: 1 })
  await expect(heading).toHaveCount(1)
  await page.evaluate(() => scrollTo(0, 0))
  const gap = await page.evaluate(() => {
    const bar = document.querySelector('[data-testid="header-row"]')
    if (!bar) throw new Error('Missing header')
    const content = Array.from(
      document.querySelectorAll('main h1, main .banner, main #restaurant-search, main .ca-badge'),
    )
      .map((el) => el.getBoundingClientRect())
      .filter((rect) => rect.height > 1)
    return Math.min(...content.map((rect) => rect.top)) - bar.getBoundingClientRect().bottom
  })
  expect(gap).toBeGreaterThanOrEqual(12)
  await heading.focus()
  await expect(heading).toBeFocused()
  await expect(heading).toHaveCSS('outline-style', 'none')
  expect(
    await page.getByTestId('header-row').evaluate((el) => el.getBoundingClientRect().height),
  ).toBeLessThanOrEqual(64)
}
test('phone shell on every route and a compact five-topic call', async ({ page }) => {
  test.setTimeout(60000)
  await page.addInitScript(() => Object.assign(window, { __CALLAHEAD_FAST_MOCKS__: true }))
  for (const path of [
    '/',
    '/saved',
    '/calls',
    '/preferences',
    '/demo',
    '/sign-in',
    '/calls/call-casa-lima-shareable',
    '/calls/call-casa-lima-shareable/share',
    '/restaurants/branch-casa-lima',
  ]) {
    await page.goto(path)
    await page.locator('main h1:not([data-route-loading])').waitFor()
    await checkShell(page)
  }
  await page.evaluate(() => scrollTo(0, 0))
  const unanswered = page.getByRole('region', { name: 'Still unanswered' })
  await expect(unanswered.getByRole('heading')).toBeInViewport({ ratio: 1 })
  const first = unanswered.locator('label.topic-row').first()
  await expect(first).toBeInViewport({ ratio: 1 })
  expect(await first.evaluate((el) => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(
    await page.locator('main .actions').evaluate((el) => el.getBoundingClientRect().top),
  )
  await page.goto('/restaurants/branch-casa-lima/ask')
  await page.getByRole('button', { name: 'Select all suggested' }).click()
  await checkShell(page)
  await page.evaluate(() => scrollTo(0, 0))
  const selected = page.locator('label.topic-row:has(input:checked)')
  await expect(selected).toHaveCount(5)
  for (const row of await selected.all()) await expect(row).toBeInViewport({ ratio: 1 })
  const review = page.getByRole('button', { name: 'Review and call' })
  await expect(review).toBeInViewport({ ratio: 1 })
  await review.click()
  await checkShell(page)
  await page.getByRole('button', { name: 'Start call' }).click()
  const captions = page.locator('[data-utterance-id]')
  await expect(captions.nth(1)).toBeVisible()
  await checkShell(page)
  await page.evaluate(() => scrollTo(0, 0))
  for (const name of ['End call', 'Type a follow-up'])
    await expect(page.getByRole('button', { name, exact: true })).toBeInViewport({ ratio: 1 })
  await expect(captions.last()).toBeInViewport({ ratio: 0.95 })
  expect(
    await captions
      .last()
      .evaluate(
        (el) =>
          el.getBoundingClientRect().bottom <=
          (document.querySelector('[data-testid="live-bottom-bar"]')?.getBoundingClientRect().top ??
            0) +
            1,
      ),
  ).toBe(true)

  await page.getByRole('button', { name: 'Type a follow-up' }).click()
  const counter = page.locator('#follow-up-count')
  await expect(counter).toBeInViewport({ ratio: 1 })
  expect(
    await counter.evaluate((el) => {
      const r = el.getBoundingClientRect()
      return Array.from(document.querySelectorAll('button')).every((button) => {
        const b = button.getBoundingClientRect()
        return b.bottom <= r.top || b.top >= r.bottom || b.right <= r.left || b.left >= r.right
      })
    }),
  ).toBe(true)
})

test('wordmark and tab labels stay on one line at double text size', async ({ page }) => {
  await page.goto('/')
  await page.locator('#restaurant-search').waitFor()
  await page.evaluate(() => (document.documentElement.style.fontSize = '200%'))
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 })
    const labels = page.locator('[data-testid=header-row] a span:visible, .actions nav a span:visible')
    await expect(labels).toHaveCount(4)
    for (const label of await labels.all()) {
      expect(
        await label.evaluate((el) => {
          const range = document.createRange()
          range.selectNodeContents(el)
          const rect = range.getBoundingClientRect()
          return range.getClientRects().length === 1 && rect.left >= 0 && rect.right <= innerWidth
        }),
      ).toBe(true)
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    )
  }
})
