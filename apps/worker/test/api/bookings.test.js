import { expect, it } from 'vitest'
import { validBookingTime, bookingEmail, restaurantPhone } from '../../src/api/bookings'

it.each([
  ['2026-06-01T12:00Z', '2026-06-01', '12:59', false],
  ['2026-06-01T12:00Z', '2026-06-01', '13:00', false],
  ['2026-06-01T12:00Z', '2026-06-01', '13:01', true],
  ['2026-06-01T12:00Z', '2026-08-30', '13:00', true],
  ['2026-06-01T12:00Z', '2026-08-30', '23:30', true],
  ['2026-06-01T12:00Z', '2026-08-31', '00:30', false],
  ['2026-03-28T12:00Z', '2026-03-29', '01:30', false],
  ['2026-03-28T12:00Z', '2026-03-29', '02:30', true],
  ['2026-10-24T12:00Z', '2026-10-25', '01:30', true],
])('checks London time from %s for %s %s', (now, date, time, expected) => {
  expect(validBookingTime({ date, time }, 'Europe/London', Date.parse(now))).toBe(expected)
})

it('escapes all email fields and puts the warning first', () => {
  const { html, text, subject } = bookingEmail({
    restaurant: '<b>Cafe</b>', address: 'A & B', phone: '+441234567890', name: "O'Neil",
    date: '2026-06-10', time: '19:30', partySize: 2, hasCondition: true,
    noteConfirmed: false, lateWarning: true, link: 'https://example.test/calls/a"b'
  })
  expect(subject).toContain('confirmed')
  expect(text.startsWith('One answer needs another look')).toBe(true)
  for (const part of ['&lt;b&gt;', 'A &amp; B', 'O&#39;Neil', 'Staff made a condition. Read it in your summary.', 'a&quot;b',
    'did not confirm', 'Confirm with staff before ordering.', 'cancel', '+441234567890', 'Wednesday', '19:30'])
    expect(html).toContain(part)
})

it('finds a number that can be rung, also with spaces as Google writes it', () => {
  expect(restaurantPhone('+351 21 123 4567')).toBe('+351211234567')
  expect(restaurantPhone('+1 (656) 219-4594')).toBe('+16562194594')
  expect(restaurantPhone('21 123 4567', '+351211234567')).toBe('+351211234567')
  expect(restaurantPhone(undefined, null)).toBeUndefined()
})
