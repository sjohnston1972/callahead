import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'

async function expectNoAxeViolations(page: import('@playwright/test').Page) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze()
  expect(results.violations).toEqual([])
}

async function expectNoHorizontalScroll(page: import('@playwright/test').Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  )
  expect(overflow).toBeLessThanOrEqual(1)
}

test.describe('Fix2 web browser checks (mobile 390px, laptop 1280px, axe)', () => {
  test('demo page phone-in section, Still to check, Sign in buttons, and summary alignment pass at 390px and 1280px with axe', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 })

    // NEW: /demo phone-in section with UK & US tel: links at 390px
    await page.goto('/demo')
    const phoneIn = page.getByRole('region', { name: 'Or ring us and play the restaurant.' })
    await expect(phoneIn).toBeVisible()
    await expect(phoneIn.getByRole('link', { name: '+44 141 673 6572 (UK)' })).toHaveAttribute(
      'href',
      'tel:+441416736572',
    )
    await expect(phoneIn.getByRole('link', { name: '+1 656 219 4594 (US)' })).toHaveAttribute(
      'href',
      'tel:+16562194594',
    )
    await expect(
      phoneIn.getByText(
        'The assistant asks its questions. Stay on the line after its goodbye to hear what the diner would see.',
      ),
    ).toBeVisible()
    await expectNoHorizontalScroll(page)
    await expectNoAxeViolations(page)

    // #19 & #30: Taberna Oliveira "Still to check" shows hint and includes yes-with-warning Peanuts
    await page.goto('/restaurants/branch-oliveira')
    const toCheck = page.getByRole('region', { name: 'Still to check' })
    await expect(toCheck).toBeVisible()
    await expect(toCheck.getByText('Tick what you want us to ask.')).toBeVisible()
    await expect(toCheck.getByLabel('Peanuts')).toBeVisible()
    await expectNoHorizontalScroll(page)
    await expectNoAxeViolations(page)

    // #26: Call summary "Back to restaurant" and "Ask again" line up cleanly at 390px (stacked, same width/edges)
    await page.goto('/calls/call-casa-lima-shareable')
    const backBtn = page.getByRole('link', { name: 'Back to restaurant' })
    const askBtn = page.getByRole('link', { name: 'Ask again' })
    await expect(backBtn).toBeVisible()
    await expect(askBtn).toBeVisible()

    const backBox390 = await backBtn.boundingBox()
    const askBox390 = await askBtn.boundingBox()
    expect(backBox390).not.toBeNull()
    expect(askBox390).not.toBeNull()
    if (backBox390 && askBox390) {
      expect(Math.abs(backBox390.x - askBox390.x)).toBeLessThanOrEqual(1)
      expect(Math.abs(backBox390.width - askBox390.width)).toBeLessThanOrEqual(1)
    }
    await expectNoHorizontalScroll(page)
    await expectNoAxeViolations(page)

    // #26: At laptop size (1280px), "Back to restaurant" and "Ask again" sit side by side on the same baseline
    await page.setViewportSize({ width: 1280, height: 800 })
    const backBox1280 = await backBtn.boundingBox()
    const askBox1280 = await askBtn.boundingBox()
    expect(backBox1280).not.toBeNull()
    expect(askBox1280).not.toBeNull()
    if (backBox1280 && askBox1280) {
      expect(Math.abs(backBox1280.y - askBox1280.y)).toBeLessThanOrEqual(1)
      expect(Math.abs(backBox1280.height - askBox1280.height)).toBeLessThanOrEqual(1)
      expect(Math.abs(backBox1280.width - askBox1280.width)).toBeLessThanOrEqual(2)
    }
    await expectNoAxeViolations(page)
  })

  test('#17 guest Sign in buttons look like primary green buttons on Ask, Calls and Saved at 390px with axe', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      Object.assign(window, { __CALLAHEAD_MOCK_GUEST__: true })
    })
    await page.setViewportSize({ width: 390, height: 844 })

    for (const path of ['/restaurants/branch-casa-lima/ask', '/calls', '/saved']) {
      await page.goto(path)
      const signIn = page.locator('main').getByRole('link', { name: 'Sign in' })
      await expect(signIn).toBeVisible()
      const bg = await signIn.evaluate((el) => getComputedStyle(el).backgroundColor)
      // #005e53 -> rgb(0, 94, 83)
      expect(bg).toBe('rgb(0, 94, 83)')
      await expectNoHorizontalScroll(page)
      await expectNoAxeViolations(page)
    }
  })

  test('#18 & #15 live call regions, phone non-focusable answers column, and inline follow-up feedback at 390px with axe', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      Object.assign(window, { __CALLAHEAD_FAST_MOCKS__: true })
    })
    await page.setViewportSize({ width: 390, height: 844 })

    await page.goto('/restaurants/branch-casa-lima/ask')
    await page.getByLabel('Peanuts').check()
    await page.getByRole('button', { name: 'Review and call' }).click()
    await page.getByRole('button', { name: 'Start call' }).click()

    const captionsBox = page.getByTestId('captions-scroll-region')
    await expect(captionsBox).toBeVisible()
    await expect(captionsBox).toHaveAttribute('role', 'region')
    await expect(page.getByRole('region', { name: 'Live captions' })).toBeVisible()

    // On a 390px phone, answers column does not scroll so it must not have tabindex
    const answersCol = page.getByTestId('live-answers-column')
    await expect(answersCol).toHaveAttribute('role', 'region')
    await expect(answersCol).toHaveAttribute('aria-label', 'Answers so far')
    await expect(answersCol).not.toHaveAttribute('tabindex', '0')

    // Send a follow-up and check inline status is visible inside the 390px viewport beside the text box
    await page.getByRole('button', { name: 'Type a follow-up' }).click()
    const input = page.getByLabel('Ask a follow-up question')
    await expect(input).toBeEnabled({ timeout: 5000 })
    await input.fill('Is the oil separate?')
    await page.getByRole('button', { name: 'Send' }).click()

    const inlineStatus = page.getByTestId('follow-up-inline-status')
    await expect(inlineStatus).toBeVisible()
    await expect(inlineStatus).toBeInViewport()
    await expectNoHorizontalScroll(page)
    await expectNoAxeViolations(page)
  })
})
