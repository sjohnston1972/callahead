import { z } from 'zod'
import { Failure, iso } from './common'

const point = z.object({
  day: z.int().min(0).max(6).default(0), hour: z.int().min(0).max(23).default(0),
  minute: z.int().min(0).max(59).default(0),
})
export const periodsSchema = z.array(z.object({ open: point, close: point.optional() })).max(100)
type Period = z.output<typeof periodsSchema>[number]
const day = 1440
const week = 7 * day
const minute = (p: Period['open']) => p.day * day + p.hour * 60 + p.minute

// Work in local weekly minutes. Advance the actual UTC clock, so nonexistent
// and repeated wall times are handled by the zone's own transition rules.
export function schedule(now: number, timeZone: string, periods?: Period[]) {
  if (periods?.some(p => !p.close)) return
  const windows = periods?.length ? periods.map(({ open, close }) => {
    const split = periods.some(p => p.open.day === open.day && p.open !== open)
    const skip = split && ((open.hour >= 11 && open.hour < 15) || (open.hour >= 17 && open.hour < 22))
    const start = minute(open)
    const end = minute(close ?? open)
    return [start + (skip ? 30 : 0), end + (end <= start ? week : 0)] as const
  }) : Array.from({ length: 7 }, (_, i) => [i * day + 600, i * day + 1260] as const)
  const clock = new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
  for (let t = Math.floor(now / 60000) * 60000; t <= now + week * 60000;) {
    const parts = clock.formatToParts(t)
    const get = (type: string) => parts.find(p => p.type === type)?.value ?? ''
    const local = days.indexOf(get('weekday')) * day + Number(get('hour')) * 60 + Number(get('minute'))
    let step = 60
    for (const [start, end] of windows) {
      const elapsed = (local - start + week * 2) % week
      if (elapsed < end - start) return t <= now ? undefined : iso(t)
      step = Math.min(step, week - elapsed)
    }
    // Cross an hour boundary before computing the next jump (DST).
    t += Math.min(step, 60 - local % 60) * 60000
  }
  throw new Failure('not_allowed')
}
