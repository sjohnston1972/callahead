// Clock times at the restaurant.
const MINUTE = 60_000

/** How far the local clock is ahead of UTC at this moment. */
function offset(at: number, timeZone: string): number {
  const part = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
    })
      .formatToParts(at)
      .map(({ type, value }) => [type, Number(value)]),
  ) as Record<string, number>
  const local = Date.UTC(part.year ?? 0, (part.month ?? 1) - 1, part.day, part.hour, part.minute, part.second)
  return local - Math.floor(at / 1000) * 1000
}

/** For example "Friday 14:32". */
export function localTime(at: number, timeZone: string): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'long', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .format(at)
    .replace(',', '')
}

/** The moment when the restaurant's clock shows `clock` ("16:05"), this many days from today. */
export function atLocalClock(now: number, timeZone: string, clock: string, days: number): number {
  const today = new Date(now + offset(now, timeZone))
  today.setUTCDate(today.getUTCDate() + days)
  return localMoment(timeZone, today.toISOString().slice(0, 10), clock)
}

/** The moment when the restaurant's calendar and clock show this date ("2027-01-15") and time ("20:00"). */
export function localMoment(timeZone: string, date: string, clock: string): number {
  const local = Date.parse(`${date}T${clock.padStart(5, '0')}:00Z`)
  // The clock may change between now and then, so use the difference that applies at that time.
  const guess = local - offset(local, timeZone)
  return local - offset(guess, timeZone)
}

/** False for a day that does not exist, and for a time that the clock skips when it goes forward. */
export function clockExists(timeZone: string, date: string, clock: string): boolean {
  const at = localMoment(timeZone, date, clock)
  if (Number.isNaN(at)) return false
  const shown = new Intl.DateTimeFormat('sv-SE', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at)
  return shown === `${date} ${clock.padStart(5, '0')}`
}

const EARLIEST = 10 * 60
const LATEST = 21 * 60 + 30

/** Staff or opening hours can give an early or late time, but nothing rings in the night. "Ring at four" never means 04:00. */
export function isNight(at: number, timeZone: string): boolean {
  const hour = new Date(at + offset(at, timeZone)).getUTCHours()
  return hour < 8 || hour >= 23
}

/** A time when nobody minds being rung: moves a time in the night to the next morning. */
export function atGoodHour(at: number, timeZone: string): number {
  const local = new Date(at + offset(at, timeZone))
  const minutes = local.getUTCHours() * 60 + local.getUTCMinutes()
  if (minutes >= EARLIEST && minutes <= LATEST) return at
  return atLocalClock(at, timeZone, '10:30', minutes > LATEST ? 1 : 0)
}

export const minutesLater = (minutes: number, now = Date.now()) => now + minutes * MINUTE
