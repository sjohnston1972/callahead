# Design: book a table in the same call

Status: approved by Steven on 19 Dec 2026. Size: a project, across all three tracks. Built straight after milestone 3.

## Why
A diner with allergies or access needs has just heard that a restaurant can look after them. Booking in the same call finishes the job, without a second phone call that they may not be able to make. Steven: "the icing on the cake".

## Goals
- The diner gives the booking details before the call, and decides during it with one tap.
- The restaurant gets the booking and the needs together, from the same conversation.
- A successful booking ends with a confirmation email.

## Not included
- Paying, deposits, card details, or agreeing to a cancellation fee.
- Changing or cancelling a booking through the app. The diner rings the restaurant, whose number we show.
- Remembering the name and phone number for the next call.
- Booking in the phone-in demo, which has no screen for the popup.

## It has failed if
- A table is booked that the diner did not approve.
- The app says "booked" when staff did not clearly agree.
- The app suggests that the food is safe.

## Approaches
1. **Same call, and the diner taps to book.** Chosen by Steven. The diner makes the final decision, and it shows well in the video. Staff wait up to 30 seconds.
2. Same call, booked automatically when every need is met. No wait, but a misheard answer could become a real booking.
3. A second call after the answers have had their full check. The most careful, but two calls for the restaurant and twice the cost.
4. A link to the restaurant's website. Quick to build, but no help where booking is by phone only.

## Decided by Steven
- Booking happens in the same call. The details are collected in the app before it.
- Details: date, time, number of people, first and last name, phone number.
- A popup if every need is met. Otherwise a button, with what is not met or not known beside it.
- A confirmation email when the booking succeeds.
- Built straight after milestone 3, so before the rest of I1.

## The flow

### Before the call (ask screen)
- A tick box, "Book a table if this goes well". It is off by default and opens the booking fields.
- Date and time are in the restaurant's time zone, in the future, at most 90 days ahead. 1 to 12 people. The phone number is in international format.
- Text beside the fields: "We give your name and number to the restaurant only if you choose to book." and "We'll email your confirmation to (the account's address)."
- **Note for the restaurant** (Claude Code's call): a short text that the agent passes on with the booking. It starts with what the diner needs at the table, such as "Needs a step-free route to the table.", and is otherwise empty. Questions are not put in it: they have been answered in the call, and on 20 December 2026 the agent asked them again because of the note. The diner can change or empty it. The agent never adds a need, an allergy or how serious it is. The note is screened like a typed question.
- Text: "Keep this page open during the call. We can only book if you are here to say yes."
- The confirmation step before "Start call" lists the booking details too.

### During the call
1. The agent asks the questions and reads the answers back, as now. If staff refuse to talk, need to go, or ask for a call later, the normal rules apply and nothing is offered.
2. After staff confirm the summary, the agent says that the customer may want to book, and asks staff to hold for a moment.
   **Nobody watching** (Claude Code's call): if no page of the diner is connected, or the requested time has passed, the agent skips the offer and does not ask staff to wait. The summary says why. This matters because a call can wait for opening hours, be retried, or be moved to another day.
3. Our code, not the AI model, decides what the diner sees:
   - **Popup:** every question asked has `status: answered`, `value: yes` and no caveats. Title "Staff said yes to everything you asked", the booking details, "Book this table" and "Not now".
   - **Button:** anything else. "Book anyway", beside a list of what was not met, not known or came with a warning.
4. The offer lasts 30 seconds, and the time left is shown. With "Not now", no answer, or a lost connection, the agent thanks staff and says goodbye. Nothing is booked.
5. After the tap, the agent asks for the table, gives the name, gives the number only if staff ask for it, and passes on the diner's note. It then reads back the day, time, people and name. The booking counts only if staff agree to that.
6. **Any change or condition** (Claude Code's call for everything except the time): another time or day, fewer people, "only outside", "only high tables", "you must leave by nine". The agent asks staff to hold, and the diner gets a new 30 second offer that shows the change in the diner's language. At most two new offers in all. The agent never accepts one alone.
7. **Deposit, card or cancellation fee:** the agent does not agree. Nothing is booked, and the diner sees why.
8. **Staff ask us to ring later, after the tap** (Claude Code's call): the approval ends with this call. In the next call the diner must tap again.
9. **Staff take back an answer while booking:** the agent does not finish the booking. If staff had already agreed to it, the late warning below applies.

The limit for a call stays at 5 minutes, plus 2 minutes once the diner taps to book.

### After the call
- The stricter check also covers the booking: staff must have agreed to the final day, time and number of people. Results:
  - `confirmed`
  - `unconfirmed`: "We are not sure the restaurant has this booking. Please ring them."
  - `not_booked`, with a reason: full, deposit needed, no bookings by phone, not approved by you, you were not there, an answer was taken back, call ended early
- If staff did not acknowledge the note, the booking can still be `confirmed`, and the summary and the email say that staff did not confirm the note.
- **Late warning:** if the check changes an answer for the worse after a booking was confirmed, the summary opens with that warning, the restaurant's number, and advice to change or cancel.
- The summary always keeps "Confirm with staff before ordering."

### Confirmation email
- Sent once, only for `confirmed`, after the check has finished, to the signed-in account's own address. It uses the same email service and daily limit as the sign-in emails.
- Contains: restaurant name, address and phone number, day and local time, number of people, the name on the booking, any late warning in general words ("One answer needs another look"), "Confirm with staff before ordering", how to cancel, and a link to the private summary.
- It does not list allergies or access needs, because email is less private than the app. They are behind the link, which needs sign-in.
- If sending fails, it is tried twice more. The booking stands, and the summary says that the email could not be sent.

## Privacy
- This replaces two rules in the SPEC: "never book" (11.4) and "never names or contact details" (section 9). Names and contact details may be given only after the diner's tap.
- The AI model writes `[NAME]` and `[PHONE]`. Our code puts in the real values just before the words go to Twilio, and takes them out again of anything Twilio reports back. We never put them in a prompt ourselves. Staff may say them, and then they can reach the model with staff's other words. Code also handles spelling the name aloud (`[NAME_SPELLED]`). The app cannot tell whether staff wrote the name correctly, so that does not stop a booking from being `confirmed`.
- Live captions of the booking part show `[your name]` and `[your number]` in the agent's words. Staff may repeat them, and speech recognition can garble them, so hiding them there cannot be complete. For that reason the text of the booking part, captions and call log, is deleted as soon as the check after the call has finished. Only steps and timings stay.
- The note is deleted with the captions, 30 days after the call.
- The name and number are deleted when the call ends without a booking, or on the day after the booking date. Day, time and number of people stay with the call summary.
- None of it goes to system logs, public reports or telemetry.

## Demo
- Judges can book Casa Lima. The name and phone number are fixed and fictional, and cannot be edited. The other details can.
- The demo account has no email address, so no email is sent. The summary says so.

## Parts and owners
- **Contract (Claude Code):** optional `booking` on both start requests, `booking` on the snapshot, a `booking` live event, and `POST /calls/:id/booking` with the offer's id and `book` or `decline`. Repeating the same answer is harmless. An old or expired offer is refused.
- **Voice (Claude Code):** the offer, the hold, the booking conversation, placeholders and the check.
- **Data (Codex):** a `bookings` table in a new migration, validation, owner-only access, the email, and deletion.
- **Screens (Antigravity):** the fields, the popup or button, the booking on the summary, and simulated calls for each result. The popup takes focus, announces itself once, and works at 200% text size and by keyboard.

## Order of work (Claude Code's call)
Today no call has the real app, an account with an email address and Steven's phone together. So after milestone 3 is merged:
1. The first part of I1: connect the app to the real server, with a test restaurant that only Steven's account can see and that rings only his phone.
2. Booking, as described here.
3. The phone-in demo and the rest of I1.

If booking is not finished by 13 January, it is switched off and the rest of I1 goes first.

## Tests
- Unit tests for each rule above, above all: no booking without a tap, popup only if every need is met without caveats, one email only, and deletion.
- Rehearsals with the real AI: all met and booked; no tap; nobody watching; a condition such as high tables; asked to ring later after the tap; a need not met; another time offered; full; deposit; an answer taken back; interrupted while giving the number; the call drops after the tap.
- Done when Steven rings the test restaurant from the app, plays staff on his own phone, taps the popup, hears the booking read back, and receives the email.
- No test ever books at a real restaurant.

## Left to the builders
Exact wording in each language, visual design within `Frontend.md`, field names, and the order of work inside each track.
