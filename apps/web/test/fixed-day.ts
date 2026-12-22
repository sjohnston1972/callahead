// The tests always run on the same day, because many of them book a table on 15 January 2027.
// The clock still ticks, and a test may still set its own time with vi.setSystemTime.
const RealDate = Date
const shift = RealDate.parse('2026-12-22T12:00:00Z') - RealDate.now()

class TestDate extends RealDate {
  constructor(...parts: []) {
    if (parts.length) super(...parts)
    else super(RealDate.now() + shift)
  }
  static override now(): number {
    return RealDate.now() + shift
  }
}
globalThis.Date = TestDate as DateConstructor
