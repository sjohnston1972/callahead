import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Locator, type Page } from '@playwright/test'
test.use({ viewport: { width: 390, height: 844 } })
async function checkShell(page: Page) {
  const heading = page.getByRole('heading', { level: 1 })
  await expect(heading).toHaveCount(1)
  await page.evaluate(() => scrollTo(0, 0))
  const gap = await page.evaluate(() => {
    const bar = document.querySelector('[data-testid="header-row"]')
    if (!bar) throw new Error('Missing header')
    const content = Array.from(
      document.querySelectorAll('main h1, main .banner, main #find-restaurant, main .ca-badge'),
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
  await page.locator('#find-restaurant').waitFor()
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

/** Nothing in a dialog may be wider than its place, and the middle must have room to read. */
async function checkDialog(dialog: Locator, where: string) {
  const faults = await dialog.evaluate((el) => {
    const wide = Array.from(el.querySelectorAll('button, label, h2, h3, p, input'))
      .filter((item) => {
        const rect = item.getBoundingClientRect()
        return (
          rect.left < -1 ||
          rect.right > innerWidth + 1 ||
          (item.tagName !== 'INPUT' && item.scrollWidth > item.clientWidth + 1)
        )
      })
      .map((item) => `too wide: ${item.textContent}`)
    const body = el.querySelector('.ca-dialog-body')
    if (!body) return ['no body']
    const scrollers = [el, body].filter(
      (item) =>
        getComputedStyle(item).overflowY === 'auto' && item.scrollHeight > item.clientHeight + 1,
    )
    if (scrollers.length > 1) wide.push('two scroll areas inside each other')
    const room = Math.min(body.scrollHeight, parseFloat(getComputedStyle(body).fontSize) * 8)
    if (body.clientHeight < room - 1) wide.push(`only ${body.clientHeight}px to read`)
    return wide
  })
  expect(faults, where).toEqual([])
}

test('other dialogs stay readable on a small phone with double text size', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 })
  const big = () => page.evaluate(() => (document.documentElement.style.fontSize = '200%'))
  await page.goto('/')
  await page.getByRole('button', { name: 'Topics' }).waitFor()
  await big()
  await page.getByRole('button', { name: 'Topics' }).click()
  await checkDialog(page.getByRole('dialog'), 'Topics')
  await page.goto('/preferences')
  const clear = page.getByRole('button', { name: /^Clear/ }).first()
  await clear.waitFor()
  await big()
  await clear.click()
  await checkDialog(page.getByRole('dialog'), 'Clear preferences')
})

test('the find steps fit a phone, also a small one with double text size', async ({ page }) => {
  await page.goto('/')
  for (const { width, height, text } of [
    { width: 390, height: 844, text: '100%' },
    { width: 320, height: 640, text: '200%' },
  ]) {
    await page.setViewportSize({ width, height })
    await page.evaluate((size) => (document.documentElement.style.fontSize = size), text)
    await page.getByRole('button', { name: 'Find a restaurant' }).click()
    const dialog = page.getByRole('dialog', { name: 'Find a restaurant' })
    await dialog.getByRole('button', { name: 'I know the name' }).click()
    await expect(dialog.getByLabel('Restaurant name')).toBeInViewport({ ratio: 1 })
    await checkDialog(dialog, `name at ${width}px`)
    expect(
      (await new AxeBuilder({ page }).include('[role=dialog]').analyze()).violations,
    ).toEqual([])
    await dialog.getByRole('button', { name: 'Back' }).click()
    for (let step = 1; step <= 4; step++) {
      await expect(dialog.getByRole('heading', { level: 3 })).toContainText(`Step ${step} of 4`)
      const forward = dialog.getByRole('button', { name: step === 4 ? 'Show restaurants' : 'Next' })
      // At double text size the whole dialog scrolls, so that the question keeps enough room.
      if (text === '100%') await expect(forward).toBeInViewport({ ratio: 1 })
      else {
        await expect(dialog.getByRole('heading', { level: 3 })).toBeInViewport({ ratio: 1 })
        await forward.scrollIntoViewIfNeeded()
        await expect(forward).toBeInViewport({ ratio: 1 })
      }
      if (step === 1) await dialog.getByRole('button', { name: 'Another city' }).click()
      if (step === 3) await dialog.getByRole('button', { name: /^Show more/ }).click()
      await checkDialog(dialog, `step ${step} at ${width}px`)
      const { violations } = await new AxeBuilder({ page }).include('[role=dialog]').analyze()
      expect(violations).toEqual([])
      await forward.click()
    }
    await expect(dialog).toBeHidden()
  }
})

test('a restaurant can be found by name with the keyboard', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'Find a restaurant' }).click()
  await page.getByRole('button', { name: 'I know the name' }).click()
  await page.keyboard.type('Oliveira')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('link', { name: /Taberna Oliveira/ })).toBeVisible()
  await expect(page.getByRole('link', { name: /Casa Lima/ })).toBeHidden()
  await expect(page.getByRole('button', { name: 'Find a restaurant' })).toBeFocused()
})

for (const { name, width, height, text = '100%' } of [
  { name: 'phone', width: 390, height: 844 },
  { name: 'phone with large text and high contrast', width: 390, height: 844, text: '150%' },
  { name: 'tablet', width: 820, height: 1180 },
  { name: 'laptop', width: 1366, height: 768 },
]) {
  test(`the main button stays docked while scrolling on a ${name}`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    for (const [path, label] of [
      ['/restaurants/branch-casa-lima', 'Call Ahead'],
      ['/restaurants/branch-casa-lima/ask', 'Review and call'],
      ['/calls/call-casa-lima-shareable/share', 'Preview report'],
    ] as const) {
      await page.goto(path)
      const button = page.locator('main .actions').getByText(label)
      await button.waitFor()
      await page.evaluate((size) => {
        document.documentElement.style.fontSize = size
        if (size !== '100%') document.documentElement.dataset.contrast = 'high'
      }, text)
      const end = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)
      if (label === 'Call Ahead') expect(end).toBeGreaterThan(100)
      for (const part of [0, 0.25, 0.5, 0.75, 1]) {
        await page.evaluate((y) => scrollTo(0, y), end * part)
        await expect(button, `${path} at ${part * 100}%`).toBeInViewport({ ratio: 1 })
      }
    }
  })
}

for (const { name, keyboard = 0, addressBar = 0, scale = 1, offsetTop = 0 } of [
  { name: 'the address bar slides in', addressBar: 56 },
  { name: 'the page is zoomed in a little', scale: 1.3 },
  { name: 'the keyboard opens', keyboard: 320 },
  { name: 'the keyboard is open and the page moves up', keyboard: 320, offsetTop: 210 },
  { name: 'the keyboard is open on a zoomed page', keyboard: 320, scale: 1.05 },
]) {
  test(`the main button sits in the right place when ${name}`, async ({ page }) => {
    // A desktop browser has no address bar or keyboard that slides, so pretend.
    await page.addInitScript(() => {
      const viewport = Object.assign(new EventTarget(), { scale: 1, offsetTop: 0, covered: 0 })
      Object.defineProperty(viewport, 'height', {
        get: () => (innerHeight - viewport.covered) / viewport.scale,
      })
      Object.defineProperty(window, 'visualViewport', { value: viewport })
    })
    await page.goto('/restaurants/branch-casa-lima')
    const bar = page.locator('main .actions')
    await bar.waitFor()
    await page.evaluate(() => scrollTo(0, 200))
    const place = () =>
      bar.evaluate((el) => Math.round(innerHeight - el.getBoundingClientRect().bottom))
    await expect.poll(place).toBe(0)
    const visibleEnd = await page.evaluate(
      (change) => {
        const viewport = Object.assign(window.visualViewport as VisualViewport, change)
        viewport.dispatchEvent(new Event('resize'))
        return innerHeight - viewport.offsetTop - viewport.height
      },
      { covered: keyboard + addressBar, scale, offsetTop },
    )
    await expect.poll(place).toBe(keyboard ? Math.round(visibleEnd) : 0)
  })
}
