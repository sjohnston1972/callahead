import { expect, it } from 'vitest'
import { periodsSchema, schedule } from '../../src/api/hours'
import { demoNumber } from '../../src/api/numbers'

const periods = [
  { open: { day: 6, hour: 18, minute: 0 }, close: { day: 0, hour: 2, minute: 0 } },
  { open: { day: 0, hour: 12, minute: 0 }, close: { day: 0, hour: 15, minute: 0 } },
  { open: { day: 0, hour: 18, minute: 0 }, close: { day: 0, hour: 22, minute: 0 } }
]
it.each([
  ['2026-03-29T00:30:00Z', undefined],
  ['2026-03-29T01:10:00Z', '2026-03-29T11:30:00.000Z'],
  ['2026-03-29T11:29:59Z', '2026-03-29T11:30:00.000Z'],
  ['2026-03-29T11:30:00Z', undefined],
  ['2026-03-29T14:00:00Z', '2026-03-29T17:30:00.000Z'],
  ['2026-03-29T17:05:00Z', '2026-03-29T17:30:00.000Z'],
  ['2026-03-29T21:00:00Z', '2026-04-04T17:00:00.000Z']
])('handles local services at %s', (now, expected) => {
  expect(schedule(Date.parse(now), 'Europe/Lisbon', periods)).toBe(expected)
})
it('uses fallback hours and handles 24 hours', () => {
  const now = Date.parse('2026-03-28T21:00:00Z')
  expect(schedule(now, 'Europe/London')).toBe('2026-03-29T09:00:00.000Z')
  expect(schedule(now, 'Europe/London', [{ open: { day: 0, hour: 0, minute: 0 } }])).toBeUndefined()
})
it('admits ordinary national numbers and rejects risky destinations', () => {
  for (const n of ['+14155550123', '+14165550123', '+442071234567', '+447700900123', '+351912345678', '+34612345678', '+353871234567', '+33612345678', '+4915112345678', '+31612345678', '+393331234567', '+61412345678', '+919876543210']) expect(demoNumber(n)).toBe(true)
  for (const n of ['+18095550123', '+18765550123', '+19005550123', '+18005550123', '+449001234567', '+448001234567', '+447001234567', '+447601234567', '+351808123456', '+34902123456', '+33890123456', '+491901234567', '+870123456789', '+112']) expect(demoNumber(n)).toBe(false)
})

it('allows geographic 5xx codes and excludes German premium and toll-free ranges', () => {
  expect(demoNumber('+15145550123')).toBe(true)
  expect(demoNumber('+499001234567')).toBe(false)
  expect(demoNumber('+498001234567')).toBe(false)
})

it('defaults an omitted day to Sunday midnight', () => {
  expect(periodsSchema.parse([{ open: {} }])).toEqual([{ open: { day: 0, hour: 0, minute: 0 } }])
})
it.each(['+353700123456', '+17005550123', '+17105550123'])('blocks %s', n => {
  expect(demoNumber(n)).toBe(false)
  expect(demoNumber('+441534123456')).toBe(true)
})
