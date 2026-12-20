# Table Booking Implementation Plan

> **For agentic workers:** Tasks 1 to 5 and 8 are done by Claude Code in `CallAhead-wt-voice`, Task 6 by Codex in `CallAhead-wt-data`, Task 7 by Antigravity in `CallAhead-wt-web`. Steps use checkbox (`- [ ]`) syntax. AGENTS.md applies to everybody.

**Goal:** A diner can book a table in the same phone call, by one tap, after hearing what staff said about their needs.

**Architecture:** The diner's details travel with the start request. During the call, the `CallSession` Durable Object decides when to offer, what kind of offer it is, and when it ends; the AI model only talks. The model gets no date, time or number of people before the tap, and never gets the name or phone number: it writes `[NAME]`, and our code puts the real words in on the way to Twilio. D1 keeps one `bookings` row per call, and sends one email.

**Tech stack:** as in the repository. No new libraries.

**Spec:** `docs/superpowers/specs/2026-12-19-table-booking-design.md`. It wins over this plan.

## Global constraints

- No booking without a tap. Popup only if every question asked has `status: answered`, `value: yes` and no caveats.
- An offer lasts 30 seconds. At most two new offers after the first. The call limit is 300 seconds, plus 120 once the diner taps.
- Date and time are the restaurant's local time, in the future, at most 90 days ahead. 1 to 12 people. Phone number in E.164.
- Names and phone numbers never go into a prompt by our doing, nor into `console`, telemetry, public reports or live captions.
- `BOOKINGS_ENABLED` (default `false`) switches everything off: no fields on screen, and a start request with `booking` is refused with `calls_disabled`.
- Never say or imply that food is safe. The summary keeps "Confirm with staff before ordering."
- No em-dashes in user-facing text. No test ever books at a real restaurant.

## Review focus

1. **Two taps, or a tap as the time runs out** (two tabs, double click): exactly one answer counts. Same answer again is 200, any other is 409. Task 4.
2. **Staff ask "for what time?" while we wait for the diner:** the agent asks for a moment, and neither invents a time nor ends the offer. Tasks 4 and 8.
3. **The page is reloaded during the offer:** the snapshot still has the offer, and the popup comes back. Tasks 4 and 7.
4. **Names such as "Zoë O'Neill-Núñez", and staff cutting us off in the middle of a name:** spoken whole, and no half name in captions or history. Task 3.
5. **The diner's device is in another time zone, or its clock is wrong:** the date and time are always the restaurant's, and a wrong clock never hides an open offer. Tasks 6 and 7.

---

### Task 1: Contract, port and switch (first, because the others depend on it)

**Files:** modify `packages/contract/src/calls.ts`, `packages/contract/src/account.ts`, `apps/worker/src/call-port.ts`, `apps/worker/src/env.ts`, `apps/worker/wrangler.toml`. Test: `packages/contract/test/contract.test.ts`.

**Produces** (used by every other task):

```ts
// packages/contract/src/calls.ts
export const PersonNameSchema // trimmed, 1 to 40, letters of any script, spaces, . ' ’ and -
const bookingTable = { date: 'YYYY-MM-DD', time: 'HH:MM', partySize: 1..12, note?: 1..200 characters }
export const BookingRequestSchema     // bookingTable + firstName, lastName, phoneNumber
export const DemoBookingRequestSchema // bookingTable only. The server adds a fictional name and number.
// StartCallRequestSchema.booking?: BookingRequest    StartDemoCallRequestSchema.booking?: DemoBookingRequest

export const BookingStatusSchema = z.enum([
  'requested',   // nothing has been offered yet
  'offered',     // waiting for the diner's tap: `offer` is there
  'booking',     // approved, and we are asking staff
  'checking',    // the call is over, and the check is not
  'confirmed', 'unconfirmed', 'not_booked', // final
])
export const BookingReasonSchema = z.enum([
  'full', 'deposit', 'not_by_phone', 'answer_taken_back', 'too_many_changes', // from staff
  'declined', 'no_answer', 'not_watching', 'time_passed',                      // from the diner's side
  'not_offered', 'call_ended',                                                 // the call did not get that far
])
export const BookingOfferSchema // { id, kind: 'all_met' | 'not_all_met', expiresAt, change: boolean,
                                //   concerns: { questionId, text }[] }
export const BookingSchema      // { status, reason?, date, time, partySize, condition?, offer?,
                                //   noteConfirmed?: boolean, lateWarning?: boolean }
export const BookingDetailsSchema // BookingSchema + name?, restaurantPhone?,
                                  //   emailStatus?: 'sending' | 'sent' | 'failed' | 'no_address'
// CallEventSchema gains { type: 'booking', booking: Booking }: always the whole, newest version.
// CallSnapshotSchema.booking?: BookingDetails
export const BookingAnswerRequestSchema  // { offerId, decision: 'book' | 'decline' }
// POST /calls/:id/booking returns 200 with { booking: Booking }, or 409 conflict for an old or expired offer.

// packages/contract/src/account.ts: SessionResponse.calling.bookings?: boolean (missing means false)

// apps/worker/src/call-port.ts
NewCall.booking?: BookingRequest
StartResult reason gains 'unfit_note'
LiveCall.booking?: Booking
CallReport.result.booking?: Booking      // only final statuses
// apps/worker/src/voice/session.ts
answerOffer(env, callId, answer: BookingAnswerRequest): Promise<Booking | 'closed'>
```

- [ ] Write contract tests: accepts "Zoë O'Neill-Núñez"; refuses names with digits, `[`, `@` or 41 characters; refuses 13 people, `24:00` and `2026-02-30`; an event and a snapshot with a booking parse; a start request without `booking` still parses. Run `pnpm --filter @callahead/contract test`: FAIL.
- [ ] Implement. Add `BOOKINGS_ENABLED = "false"` to `wrangler.toml` and `env.ts`. Run `pnpm check`: PASS.
- [ ] Commit, merge to `main`, and bring all worktrees up to date.

### Task 2: The rules, as pure functions

**Files:** create `apps/worker/src/voice/booking.ts`, test `apps/worker/test/voice/booking.test.ts`.

**Produces:**

```ts
export type Terms = { date: string; time: string; partySize: number; condition?: string }
/** What stands between the diner and an easy yes. Empty means a popup. */
export function concerns(questions: QuestionToCheck[], reading: Language): BookingOffer['concerns']
/** Why we must not offer now, or undefined. */
export function cannotOffer(terms: Terms, timeZone: string, watching: number, now: number): 'time_passed' | 'not_watching' | undefined
/** Did an answer get worse since the diner said yes? */
export function gotWorse(before: Record<string, Finding>, after: Record<string, Finding>): boolean
/** Final status from what the agent reported and what the check found. */
export function bookingResult(told: 'agreed' | BookingReason | undefined, checked: 'agreed' | 'unclear' | 'not_agreed' | null): { status; reason? }
```

- [ ] Tests for `concerns`: all yes without caveats gives `[]`; a caveat, `partial`, `no`, `unsure` and a question without any finding each give one entry, with the words from `RESULT_WORDS` when there is no finding.
- [ ] Tests for `gotWorse`: yes to no, yes to partial, answered to unsure, and a new caveat are worse; no to yes and the same again are not.
- [ ] Tests for `bookingResult`, the whole table:

| Agent reported | Check | Result |
|---|---|---|
| agreed | agreed | `confirmed` |
| agreed | anything else, or failed | `unconfirmed` |
| a reason | agreed or unclear | `unconfirmed` |
| a reason | not agreed, or failed | `not_booked`, that reason |
| nothing (the call dropped) | not agreed | `not_booked`, `call_ended` |
| nothing | anything else, or failed | `unconfirmed` |

- [ ] Run: FAIL. Implement. Run: PASS. Commit.

### Task 3: Placeholders

**Files:** create `apps/worker/src/voice/placeholders.ts`, test `apps/worker/test/voice/placeholders.test.ts`; modify `agent.ts` (`labelRemover`), `call-session.ts`.

**Produces:**

```ts
export type Secrets = { NAME: string; NAME_SPELLED: string; PHONE: string }
export function secretsOf(booking: BookingRequest, speaking: Language): Secrets // number in groups, name letter by letter
export function fill(text: string, secrets: Secrets): string
/** Twilio says how much staff heard, with the real words. Gives the same point in our own text, never inside a placeholder. */
export function heardOf(text: string, heard: string, secrets: Secrets): string
/** Hides exact repeats by staff, whatever the case. */
export function hide(text: string, secrets: Secrets): string
```

- [ ] Tests: `fill('For [NAME], please.')`; `heardOf('For [NAME]. Is it free?', 'For Zoë O’Ne')` is `'For'`; heard up to after the name keeps `[NAME]`; `hide('Zoë, yes', …)`; a placeholder split over two pieces from the model is spoken whole; before the tap, `[NAME]` is never filled and is removed from the speech.
- [ ] `Speech.text`, history, transcript, captions and log keep the placeholder. Only `sendToTwilio` gets the real words. `interrupted()` compares with the filled text. Captions show `[your name]` and `[your number]` in the reading language, put in after translation.
- [ ] Run: FAIL, implement, PASS. Commit.

### Task 4: Offer, tap and conversation

**Files:** modify `call-session.ts`, `agent.ts`, `live-events.ts` (`get watching(): number`), `session.ts`, `twilio.ts` (`TimeLimit`), `phrases.ts`. Test: `apps/worker/test/voice/booking-call.test.ts`, with `fake-call.ts`.

`StoredCall.booking?: { request, terms, status, reason?, offer?, offers: number, answers: Record<string, 'book' | 'decline'>, told?, noteGiven?, before?: findings at the tap, fromLine?: transcript length at the tap }`

Tools, only in the list when the plan has a booking and it is not over:
- `ask_customer {}`: after the summary is confirmed.
- `propose_change { date?, time?, party_size?, condition? }`: only after a tap.
- `finish_booking { result: 'agreed' | 'full' | 'deposit' | 'not_by_phone' | 'answer_taken_back', note_acknowledged: boolean }`: only after a tap.

Rules the code enforces, each with a test of that name in `booking-call.test.ts`:
- [ ] `tells the model nothing about the table before the tap`: no request before it contains the date, time, number of people, note, name or number.
- [ ] `offers a popup only when every answer is yes without warnings`, waiting up to 5 seconds for the notes on staff's last words.
- [ ] `does not offer when nobody is watching` and `when the time has passed`: the status note says so beforehand, the tool is refused, and the reason is kept.
- [ ] `lasts 30 seconds, then says goodbye`: `no_answer`. Also after a restart of the Durable Object during the offer.
- [ ] `takes one answer only`: book then book is 200 twice with one new turn; book then decline is `closed`; an old offer's id is `closed`; at 30 001 ms it is `closed`.
- [ ] `asks staff for a moment if they speak during the offer`, and keeps the offer open.
- [ ] `never accepts a change alone`: `propose_change` makes a new offer with `change: true`; `finish_booking agreed` while that offer is open is refused; a third change ends with `too_many_changes`.
- [ ] `forgets the tap when staff ask us to ring later`: status `requested` again in the next attempt.
- [ ] `tells the agent to stop when an answer gets worse after the tap`, through the status note.
- [ ] `cannot end the call without saying how the booking went`: `end_call` after a tap without `finish_booking` is refused once.
- [ ] `gives two more minutes only after the tap`: Twilio's `TimeLimit` is 420 when the plan has a booking; without a tap our own timer says goodbye at 300.
- [ ] `checks the note like a typed question`: an unfit note gives `unfit_note`, and nothing rings. `isFitToAsk` gets a third argument, `'question' | 'note'`.
- [ ] In the instructions, the two "never" rules (booking, names) stay word for word without a booking. With one, they say: only after the note says that the customer has said yes.
- [ ] Run each: FAIL first, then PASS. `pnpm check`. Commit.

### Task 5: The check after the call, and deletion

**Files:** modify `review.ts` (`reviewBooking`), `call-session.ts`, `live-events.ts` (`eraseCaptions(ids: string[]): Promise<void>`). Test: `booking-call.test.ts`.

```ts
reviewBooking(client, model, terms: Terms, note: string | undefined, transcript: TranscriptLine[]):
  Promise<{ agreed: 'agreed' | 'unclear' | 'not_agreed'; staff_quote: string; note_acknowledged: boolean }>
```

- [ ] `confirmed needs a real quote`: "agreed" with a quote that staff never said counts as `unclear`.
- [ ] It runs beside `reviewCall`, only if the diner tapped. If it fails three times, `null`.
- [ ] `warns when an answer is worse after the check`: `lateWarning: true` only with `confirmed` or `unconfirmed`.
- [ ] `takeNotes` and `reviewCall` are told that talk about the table answers no question.
- [ ] `deletes the booking part after the check`: captions, transcript, log text and history from `fromLine` on are gone, steps and timings stay, and the name and number are nowhere in storage in any final state. Also for `busy`, `no_answer`, `cancelled` and `failed`.
- [ ] The final `booking` event comes before the final `state` event, because that closes the stream.
- [ ] Run: FAIL, implement, PASS. Commit.

### Task 6: Data (Codex)

**Files:** create `apps/worker/migrations/0006_bookings.sql`, `apps/worker/src/api/bookings.ts`, `apps/worker/test/api/bookings.test.js`; modify `admission.ts`, `calls.ts`, `handler.ts`, `call-store.ts`, `cleanup.ts`, `auth.ts`.

Consumes `NewCall.booking`, `answerOffer`, `CallReport.result.booking` from Task 1.

- [ ] **Table** `bookings(call_id PRIMARY KEY, status, reason, date, time, party_size, condition, first_name, last_name, phone_number, note, note_confirmed, late_warning, email_status, created_at)`. Written in the same batch as the `calls` row, and gone if that row is released.
- [ ] **Admission:** refuse a booking when `BOOKINGS_ENABLED` is not `true`; a date and time in the past, more than 90 calendar days ahead, or that does not exist because the clocks change, all in the venue's time zone; a booking time before `scheduledFor`. Demo: the server adds "Alex Morgan" and `+447700900123`. `unfit_note` is 400 with "Your note must not contain names or contact details."
- [ ] **`POST /calls/:id/booking`:** owner only (404 otherwise), CSRF, no Idempotency-Key, `closed` is 409 `conflict`.
- [ ] **Snapshot:** the live booking wins over D1 during the call; name, email status and the restaurant's number come from the API. No booking event, log or public report ever has the name or number.
- [ ] **`recordCall`:** stores the final booking under the same sequence rule. `not_booked` deletes name, number and note at once. `confirmed` sends the email.
- [ ] **Email**, through Resend as for sign-in, with header `Idempotency-Key: booking/<callId>`: claimed by one SQL update, so two reports send one email; three tries in all; counted in the same daily limit; `no_address` for the demo account. It contains what the design lists, and no need or allergy, no question, and not the condition's reason. A failed email never makes `recordCall` throw.
- [ ] **Cleanup:** name and number go on the day after the booking date (venue's time zone); the note after 30 days; an email stuck in `sending` for a day becomes `failed`.
- [ ] `GET /session` gives `calling.bookings`.
- [ ] Every line above has a failing test first. `pnpm check` passes. Report in `.agent-reports/B1-data.md`.

### Task 7: Screens (Antigravity)

**Files:** create `apps/web/src/features/booking/BookingFields.tsx`, `BookingOffer.tsx`, `BookingResult.tsx`, `bookingForm.ts`; modify the Ask, Demo, Live and Summary screens, `api/calls.ts` (`answerOffer`), `liveCallReducer.ts`, `mocks/*`, `i18n/en-GB.ts`. Tests: `apps/web/test/booking.test.tsx`, `apps/web/e2e/booking.spec.ts`.

- [ ] **Fields**, only if `calling.bookings` is true: the tick box "Book a table if this goes well", off by default, then date, time, people, first and last name, phone with the demo page's country picker, and the note. Texts from the design, word for word. The note starts from the chosen questions until the diner edits it. Times are labelled "Restaurant's local time". Nothing is kept in storage or the URL. Demo: name and number are shown as fixed text.
- [ ] **Offer:** `all_met` is a dialog "Staff said yes to everything you asked" with "Book this table" and "Not now". `not_all_met` is a panel on the page, not a dialog: the concerns first, then "Book anyway" and "Not now". `change: true` shows old and new side by side. Focus moves to the dialog's heading and goes back after; it is announced once, with the seconds at 30 and 10 only. Escape does not answer. The offer disappears only when the server says so, never by the local clock.
- [ ] **While the tap is sent:** both buttons wait. 409 says "This offer has ended." A network error keeps the offer and lets the diner try again.
- [ ] **Summary:** one clear result at the top for each status and each reason, in plain words. A late warning comes first, with the restaurant's number as a `tel:` link. "We will email you" or "We could not send the email" from `emailStatus`, asked again while it is `sending`, for at most 30 seconds. Where the booking part of the captions was: "We deleted this part of the call to protect your details."
- [ ] **Simulated calls** for: all met and booked, not all met and booked, not now, time ran out, another time offered, full, unconfirmed, late warning.
- [ ] axe, keyboard only, 200% text, 320 to 1440 px. Screenshots at 390 and 1440 px. Report in `.agent-reports/B1-web.md`.

### Task 8: Rehearse, review, try

- [ ] Rehearsals with the real AI, in `rehearse.ts`, with a `tap` per scene: all met and booked; no tap; nobody watching; "only high tables"; ring later after the tap; a need not met; another time offered; full; deposit; an answer taken back; interrupted while giving the number; the call drops after the tap; staff ask "for what time?" during the offer. Each runs three times.
- [ ] Merge the tracks. Codex reviews screens and voice, Antigravity reviews data. All points answered.
- [ ] `BOOKINGS_ENABLED=true` for the live site only once the reviews are closed. Migration `0006` first.
- [ ] One robot scene, `booking`, from the app with the robot account. It counts towards the approved 20 calls (14 used).
- [ ] **Done when** Steven rings the test restaurant from the app, plays staff on his own phone, taps the popup, hears the booking read back, and receives the email.
