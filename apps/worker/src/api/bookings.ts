import {
  BookingAnswerRequestSchema, BookingAnswerResponseSchema, BookingSchema, isTerminalState, PhoneNumberSchema,
  type Booking, type BookingRequest, type CallState, type DemoBookingRequest
} from '@callahead/contract'
import type { Env } from '../env'
import { testId } from '../test-restaurant'
import { answerOffer } from '../voice/session'
import { atLocalClock } from '../voice/times'
import { ownNames, zone } from './branch'
import { retentionMs } from './cleanup'
import { dailyLimit, Failure, input, iso } from './common'
import { cachedDetails, details, placeNames } from './places'

const day = 86400000
const localDate = (at: number, timeZone: string) =>
  new Intl.DateTimeFormat('sv-SE', { timeZone }).format(at)

// Use the same occurrence of a repeated hour as voice. Round-trip the
// result because a missing spring hour can silently become another time.
export function validBookingTime({ date, time }: Pick<Booking, 'date' | 'time'>,
  timeZone: string, now: number, scheduledFor?: string) {
  const days = (Date.parse(date) - Date.parse(localDate(now, timeZone))) / day
  const at = atLocalClock(now, timeZone, time, days)
  const clock = new Intl.DateTimeFormat('en-GB', { timeZone, hourCycle: 'h23', hour: '2-digit', minute: '2-digit' })
  // The same 90 days as the calendar on the screen. The call itself needs some minutes too.
  return at > now && days <= 90 && (!scheduledFor || at >= Date.parse(scheduledFor) + 600_000)
    && localDate(at, timeZone) === date && clock.format(at) === time
}

export function prepareBooking(request: BookingRequest | DemoBookingRequest | undefined,
  timeZone: string, now: number, scheduledFor?: string): BookingRequest | undefined {
  if (!request) return
  if (!validBookingTime(request, timeZone, now, scheduledFor)) 
    throw new Failure('invalid_request', undefined, 'We cannot book for this date and time. Choose a later time, at most 90 days from today.')
  return 'firstName' in request ? request :
    { ...request, firstName: 'Alex', lastName: 'Morgan', phoneNumber: '+447700900123' }
}

export function insertBooking(env: Env, id: string, b: BookingRequest) {
  // The conditional call insert can reject admission without throwing.
  return env.DB.prepare(`INSERT INTO bookings(call_id,status,date,time,party_size,first_name,last_name,phone_number,note,created_at)
    SELECT id,'requested',?,?,?,?,?,?,?,created_at FROM calls WHERE id=?`)
    .bind(b.date, b.time, b.partySize, b.firstName, b.lastName, b.phoneNumber, b.note ?? null, id)
}

export async function answerBooking(env: Env, id: string, body: unknown) {
  const result = await answerOffer(env, id, input(BookingAnswerRequestSchema, body))
  if (result === 'closed') throw new Failure('conflict')
  return Response.json(BookingAnswerResponseSchema.parse({ booking: result }))
}

type Stored = {
  status: Booking['status']; reason: string | null; date: string; time: string; party_size: number
  condition: string | null; note_confirmed: number | null; late_warning: number | null
  name: string | null; email_status: string | null
}
const columns = `status,reason,date,time,party_size,condition,note_confirmed,late_warning,
  first_name || ' ' || last_name AS name,email_status`

/** The first usable number. Google writes them with spaces, such as "+351 21 123 4567". */
export function restaurantPhone(...phones: (string | null | undefined)[]) {
  return phones.map(phone => PhoneNumberSchema.safeParse(phone?.replace(/[\s().-]/g, '')).data).find(Boolean)
}

/** For an abandoned call. In every other ending, the database does this itself. */
export async function closeBooking(env: Env, id: string) {
  await env.DB.prepare(`UPDATE bookings SET status='not_booked',reason='call_ended',first_name=NULL,last_name=NULL,
    phone_number=NULL,note=NULL WHERE call_id=? AND status='requested'`).bind(id).run()
}

export async function bookingDetails(env: Env, call: { id: string; user_id: string; state: CallState; abandoned: number; google_place_id: string | null; to_number: string | null },
  ip: string, live?: Booking) {
  const row = await env.DB.prepare(`SELECT ${columns} FROM bookings WHERE call_id=?`).bind(call.id).first<Stored>()
  if (!row) return
  // An abandoned call is over before the daily clean-up has closed its booking.
  if (!live && row.status === 'requested' && (call.abandoned || isTerminalState(call.state))) {
    await closeBooking(env, call.id)
    return { status: 'not_booked' as const, reason: 'call_ended' as const, date: row.date, time: row.time, partySize: row.party_size }
  }
  const place = call.google_place_id
  let phone = place ? restaurantPhone(cachedDetails(env, place)?.phone, call.to_number) : undefined
  // The clean-up deletes the number after 30 days, but a table can be booked 90 days ahead. Then ask Google again.
  if (place && !phone && row.status !== 'not_booked' && Date.parse(row.date) + 2 * 86400000 > Date.now())
    phone = restaurantPhone(await details(env, place, { account: call.user_id, ip }).then(p => p.phone, () => undefined), null)
  const terms = live ? BookingSchema.parse(live) : {
    status: row.status, reason: row.reason ?? undefined, date: row.date, time: row.time, partySize: row.party_size,
    condition: row.condition ?? undefined, noteConfirmed: row.note_confirmed === null ? undefined : !!row.note_confirmed,
    lateWarning: row.late_warning === null ? undefined : !!row.late_warning,
  }
  return { ...terms, name: row.name ?? undefined, restaurantPhone: phone,
    emailStatus: terms.status === 'confirmed' ? row.email_status ?? 'sending' : undefined }
}

export function storeBooking(env: Env, id: string, seq: number, b: Booking) {
  const erase = Number(b.status === 'not_booked')
  return env.DB.prepare(`UPDATE bookings SET status=?,reason=?,date=?,time=?,party_size=?,condition=?,
    note_confirmed=?,late_warning=?,first_name=CASE WHEN ? THEN NULL ELSE first_name END,
    last_name=CASE WHEN ? THEN NULL ELSE last_name END,phone_number=CASE WHEN ? THEN NULL ELSE phone_number END,
    note=CASE WHEN ? THEN NULL ELSE note END
    WHERE call_id IN (SELECT id FROM calls WHERE id=? AND last_seq<?)`)
    .bind(b.status, b.reason ?? null, b.date, b.time, b.partySize, b.condition ?? null,
      b.noteConfirmed === undefined ? null : Number(b.noteConfirmed),
      b.lateWarning === undefined ? null : Number(b.lateWarning), erase, erase, erase, erase, id, seq)
}

function escapeHtml(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;')
}

export function bookingEmail(b: {
  restaurant: string; address?: string; phone?: string; name?: string; date: string; time: string
  partySize: number; hasCondition?: boolean; noteConfirmed?: boolean; lateWarning?: boolean; link: string
}) {
  const date = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', dateStyle: 'full' }).format(Date.parse(b.date))
  const lines = [
    b.lateWarning && 'One answer needs another look. Please check your summary and ring the restaurant if you need to change or cancel.',
    `Your table at ${b.restaurant} is confirmed.`, b.address, b.phone,
    `${date} at ${b.time} (restaurant time) for ${b.partySize} ${b.partySize === 1 ? 'person' : 'people'}.`,
    b.name && 'Booked under ' + b.name + '.', b.hasCondition && 'Staff made a condition. Read it in your summary.',
    b.noteConfirmed === false && 'Staff did not confirm your note.',
    'Confirm with staff before ordering.', 'To change or cancel your booking, ring the restaurant.',
  ].filter((line): line is string => !!line)
  return {
    subject: 'Your table is confirmed',
    text: [...lines, 'See your private summary: ' + b.link].join('\n\n'),
    html: lines.map(line => '<p>' + escapeHtml(line) + '</p>').join('') +
      `<p><a href="${escapeHtml(b.link)}">See your private summary</a></p>`,
  }
}

type Recipient = { email: string | null; user_id: string; venue_id: string; google_place_id: string | null; to_number: string | null }

async function deliver(env: Env, id: string, b: Stored) {
  const c = await env.DB.prepare(`SELECT CASE WHEN c.is_demo=0 THEN u.email END AS email,
    c.user_id,c.venue_id,v.google_place_id,c.to_number FROM calls c
    JOIN users u ON u.id=c.user_id JOIN venues v ON v.id=c.venue_id WHERE c.id=?`).bind(id).first<Recipient>()
  if (!c?.email) return 'no_address'
  // Background work has no browser IP. Keep the shared site limit and
  // use the account for the individual bucket.
  const visitor = 'booking/' + c.user_id
  const google = c.google_place_id
  const name = google ? (await placeNames(env, [google], visitor)).get(google) : undefined
  const full = google && (!name || !c.to_number)
    ? await details(env, google, { account: c.user_id }).catch(() => undefined) : undefined
  const place = name ?? full
  const mail = bookingEmail({
    restaurant: ownNames.get(c.venue_id) ?? place?.name ?? 'the restaurant',
    address: place?.address, phone: c.venue_id === testId ? undefined : restaurantPhone(full?.phone, c.to_number),
    date: b.date, time: b.time, partySize: b.party_size, name: b.name ?? undefined,
    hasCondition: !!b.condition, noteConfirmed: b.note_confirmed === 0 ? false : undefined,
    lateWarning: !!b.late_warning, link: `https://${env.APP_HOST}/calls/${id}`,
  })
  const body = JSON.stringify({ from: env.MAIL_FROM, to: [c.email], ...mail })
  await dailyLimit(env, 'bookingEmails', visitor)
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST', redirect: 'manual', body, signal: AbortSignal.timeout(10_000),
        headers: { Authorization: 'Bearer ' + env.RESEND_API_KEY, 'Content-Type': 'application/json',
          'Idempotency-Key': 'booking/' + id },
      })
      await response.body?.cancel()
      if (response.ok) return 'sent'
      // The same wrong request stays wrong. Only "too slow" and "too busy" may get better.
      if (response.status < 500 && ![408, 429].includes(response.status)) return 'failed'
    } catch { /* Retry with the same key and body, without logging provider data. */ }
  }
  return 'failed'
}

export async function sendConfirmation(env: Env, id: string, seq: number) {
  const claimed = await env.DB.prepare(`UPDATE bookings SET email_status='sending',email_started_at=?
    WHERE call_id=? AND status='confirmed' AND email_status IS NULL
    AND EXISTS (SELECT 1 FROM calls WHERE id=? AND last_seq=?) RETURNING ${columns}`)
    .bind(iso(), id, id, seq).first<Stored>()
  if (!claimed) return
  const status = await deliver(env, id, claimed).catch(() => 'failed')
  // Tried three times: otherwise an email that has arrived would be shown as failed a day later.
  for (let attempt = 1; ; attempt++) {
    try {
      await env.DB.prepare("UPDATE bookings SET email_status=? WHERE call_id=? AND email_status='sending'").bind(status, id).run()
      return
    } catch (error) {
      if (attempt === 3) throw error
    }
  }
}

export async function cleanupBookings(env: Env, now: number) {
  const zones = await env.DB.prepare(`SELECT DISTINCT v.timezone FROM bookings b JOIN calls c ON c.id=b.call_id
    JOIN venues v ON v.id=c.venue_id WHERE b.first_name IS NOT NULL AND b.date<=?`)
    .bind(iso(now + day).slice(0, 10)).all<{ timezone: string | null }>()
  await env.DB.batch([
    env.DB.prepare(`UPDATE bookings SET email_status='failed' WHERE status='confirmed' AND (email_status='sending' OR email_status IS NULL)
      AND coalesce(email_started_at,(SELECT ended_at FROM calls WHERE id=call_id),created_at)<=?`)
      .bind(iso(now - day)),
    env.DB.prepare('UPDATE bookings SET note=NULL WHERE note IS NOT NULL AND call_id IN (SELECT id FROM calls WHERE ended_at<=?)')
      .bind(iso(now - retentionMs(env))),
    ...zones.results.map(({ timezone }) => env.DB.prepare(`UPDATE bookings SET first_name=NULL,last_name=NULL,phone_number=NULL
      WHERE first_name IS NOT NULL AND date<? AND call_id IN
      (SELECT c.id FROM calls c JOIN venues v ON v.id=c.venue_id WHERE v.timezone IS ?)`)
      .bind(localDate(now, zone(timezone) ?? 'UTC'), timezone)),
  ])
}
