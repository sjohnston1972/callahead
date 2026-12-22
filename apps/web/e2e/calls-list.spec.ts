import { expect, test } from '@playwright/test'

test.use({ serviceWorkers: 'block' })

for (const width of [320, 390])
  test(`a demo call keeps its name readable on a phone of ${width} px`, async ({ page }) => {
    await page.addInitScript(() => {
      ;(globalThis as { __CALLAHEAD_DISABLE_MSW__?: boolean }).__CALLAHEAD_DISABLE_MSW__ = true
    })
    const branch = { id: 'casa-lima-demo', name: 'Casa Lima', address: 'Lisboa', timeZone: 'Europe/Lisbon' }
    await page.route('**/api/v1/session', (route) =>
      route.fulfill({
        json: {
          user: { id: 'demo', email: null, isDemo: true },
          csrfToken: 'csrf',
          activeCallId: null,
          languages: { spoken: ['pt-PT', 'en-GB'], reading: ['en-GB'] },
          calling: { allowed: true, bookings: true, quota: { usedToday: 0, dailyLimit: 5, usedThisMonth: 0, monthlyLimit: 100 } },
        },
      }),
    )
    await page.route('**/api/v1/calls*', (route) =>
      route.fulfill({
        json: {
          calls: [{ id: 'd1', kind: 'demo', branch, state: 'complete', createdAt: '2026-12-22T12:34:00Z', endedAt: '2026-12-22T12:37:00Z', sharing: { status: 'private' } }],
          nextCursor: null,
        },
      }),
    )
    await page.setViewportSize({ width, height: 800 })
    await page.goto('/calls')
    const name = page.getByRole('heading', { name: 'Casa Lima' })
    const lineHeight = await name.evaluate((heading) => parseFloat(getComputedStyle(heading).lineHeight))
    expect((await name.boundingBox())?.height).toBeLessThan(lineHeight * 1.5)
    expect((await page.locator('.call-row').boundingBox())?.height).toBeLessThan(180)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
  })
