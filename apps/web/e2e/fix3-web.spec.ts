import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'

async function expectNoAxeViolations(page: Page) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze()
  expect(results.violations).toEqual([])
}

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  )
  expect(overflow).toBeLessThanOrEqual(1)
}

test.describe('Fix3 web browser checks (390px mobile + axe)', () => {
  test('#12 Delete this call dialog focuses Cancel first, uses destructive button, passes axe, and navigates to /calls', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/calls/call-casa-lima-shareable')

    const deleteTrigger = page.getByRole('button', { name: 'Delete this call' })
    await expect(deleteTrigger).toBeVisible()
    await deleteTrigger.click()

    const dialog = page.getByRole('dialog', { name: 'Delete this call?' })
    await expect(dialog).toBeVisible()
    await expect(dialog).toContainText('cannot be undone')

    const cancelBtn = dialog.getByRole('button', { name: 'Cancel' })
    const confirmBtn = dialog.getByRole('button', { name: 'Delete this call' })
    await expect(cancelBtn).toBeFocused()
    const destructiveBg = await confirmBtn.evaluate((el) => getComputedStyle(el).backgroundColor)
    // #A32121 -> rgb(163, 33, 33)
    expect(destructiveBg).toBe('rgb(163, 33, 33)')

    await expectNoHorizontalScroll(page)
    await expectNoAxeViolations(page)

    await confirmBtn.click()
    await expect(page).toHaveURL(/\/calls$/)
    await expect(page.getByRole('status')).toHaveText('Call deleted.')
    await expectNoHorizontalScroll(page)
    await expectNoAxeViolations(page)
  })

  test('#12 Delete my account dialog focuses Cancel first, uses destructive button, passes axe, and returns home as guest', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/preferences')

    const deleteTrigger = page.getByRole('button', { name: 'Delete my account' })
    await expect(deleteTrigger).toBeVisible()
    await deleteTrigger.click()

    const dialog = page.getByRole('dialog', { name: 'Delete your account?' })
    await expect(dialog).toBeVisible()
    await expect(dialog).toContainText('cannot be undone')

    const cancelBtn = dialog.getByRole('button', { name: 'Cancel' })
    const confirmBtn = dialog.getByRole('button', { name: 'Delete my account' })
    await expect(cancelBtn).toBeFocused()
    const destructiveBg = await confirmBtn.evaluate((el) => getComputedStyle(el).backgroundColor)
    expect(destructiveBg).toBe('rgb(163, 33, 33)')

    await expectNoHorizontalScroll(page)
    await expectNoAxeViolations(page)

    await confirmBtn.click()
    await expect(page).toHaveURL(/\/$/)
    await expect(page.getByText('Your account has been deleted.')).toBeVisible()
    await expect(page.getByTestId('header-account')).toContainText('Not signed in')
    await expectNoHorizontalScroll(page)
    await expectNoAxeViolations(page)
  })

  test('#25 Report an error form handles contact-details 400 and 201 success at 390px with axe', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/restaurants/branch-casa-lima')

    await page.getByRole('button', { name: 'Report an error' }).click()
    const form = page.getByRole('form', { name: 'Report an error' })
    await expect(form).toBeVisible()
    await expect(
      form.getByText(
        'We read every report. Reports are not shown on this page. Do not include names, phone numbers, email addresses or links.',
      ),
    ).toBeVisible()
    await expect(form.getByText('0 / 500 characters')).toBeVisible()

    await expectNoHorizontalScroll(page)
    await expectNoAxeViolations(page)

    // Trigger 400 contact details error
    const textarea = form.getByLabel('What is wrong?')
    await textarea.fill('Call me on +351 211 234 567')
    await form.getByRole('button', { name: 'Send report' }).click()
    await expect(form.getByRole('alert')).toContainText('contact details or a link')
    await expectNoAxeViolations(page)

    // Submit clean report about Google listing with optional topic
    await form.getByLabel('What is this about?').selectOption('google_listing')
    await form.getByLabel('Topic (optional)').selectOption('accessible_toilet')
    await textarea.fill('The accessible toilet is out of order this week.')
    await form.getByRole('button', { name: 'Send report' }).click()

    await expect(page.getByText('Thank you. We will read your report.')).toBeVisible()
    await expect(form).toBeHidden()
    await expectNoHorizontalScroll(page)
    await expectNoAxeViolations(page)
  })

  test('#13 Check again shows retryAfter message, keeps button focusable with aria-disabled, and clears it automatically at 390px with axe', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      Object.assign(window, { __CALLAHEAD_MOCK_CHECK_RETRY_AFTER__: 3 })
    })
    await page.setViewportSize({ width: 390, height: 844 })

    await page.goto('/restaurants/branch-casa-lima')
    const checkBtn = page.getByRole('button', { name: 'Check again' })
    await expect(checkBtn).toBeEnabled()
    await checkBtn.focus()
    await checkBtn.click()

    await expect(checkBtn).toHaveAttribute('aria-disabled', 'true')
    expect(await checkBtn.evaluate((el) => (el as HTMLButtonElement).disabled)).toBe(false)
    await expect(checkBtn).toBeFocused()
    await expect(page.getByTestId('check-retry-after')).toContainText(
      /You can check again in about [1-3] seconds?\./,
    )
    await expect(page.getByTestId('website-check-live-status')).toHaveText(
      'You can check again in about 3 seconds.',
    )
    await expectNoHorizontalScroll(page)
    await expectNoAxeViolations(page)

    // Automatically clears cooldown after 3 seconds
    await expect(checkBtn).not.toHaveAttribute('aria-disabled', 'true', { timeout: 6000 })
    await expect(page.getByTestId('check-retry-after')).toBeHidden()
  })
})
