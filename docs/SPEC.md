# CallAhead - System Build Specification

**Product:** CallAhead
**Host:** `callahead.clydeford.net` (Cloudflare; host kept configurable)
**Purpose:** Twilio Voice AI Hackathon entry, Track 1 (The Voice AI Agent)
**Hackathon deadline:** 26 Jan 2027, 01:00 GMT (25 Jan 2027, 5:00 PM PT). Internal deadline: 24 Jan 2027.
**Lead builder:** Claude Code, orchestrating Codex and Antigravity (AGY) agents
**Owner:** Steven (not a coder; see section 21)

---

## 0. Document map and precedence

| Document | Location | Owns |
|---|---|---|
| System spec (this file) | `docs/SPEC.md` | Architecture, telephony, call behaviour, data model, backend rules, agent orchestration, milestones, frontend extensions in section 12 |
| Frontend spec | `docs/frontend-spec/Frontend.md` | Screens, routes, design system, accessibility, frontend architecture, browser-facing `/api/v1` contract, frontend acceptance plan |
| Screen references | `docs/frontend-spec/journey.png`, `docs/frontend-spec/conversation.png` | Layout references only |
| Rendered copy | `docs/frontend-spec/CallAhead.html` | Same content as Frontend.md; not a source of truth |
| Agent rules | `AGENTS.md` | Rules every coding agent follows |

**Precedence rules**
1. For UI, routes, accessibility and the browser-facing API, `Frontend.md` wins, except where section 12 of this file extends it.
2. For telephony, call behaviour, data storage, security and orchestration, this file wins.
3. Section 12 lists every place this file adds to or changes `Frontend.md`. Agents apply those changes and do not treat them as conflicts.
4. Any other conflict: stop and ask Steven.

## 1. The idea in one paragraph

People with a hearing or speech disability, people with food allergies, and wheelchair users often cannot easily phone a restaurant to ask "is this place safe for me?", and in a foreign country the language barrier makes it worse. CallAhead finds a restaurant, checks its website for published allergen information, then has an AI voice agent phone the restaurant in the local language and ask the user's chosen questions about allergies, cross-contact, step-free access and an accessible toilet. The user follows the call as live, translated captions and can type follow-up questions. Answers are saved privately; the user can choose individual findings to publish, anonymously, for other users.

## 2. Plain-English overview (for Steven)

Think of it as a network path:

- **The PWA** is the end user's device.
- **The Cloudflare Worker** is the edge router: every request lands there first and is routed to static files, the API, or Twilio handlers.
- **Twilio** is the carrier and SIP trunk. It places the real phone call over the PSTN.
- **ConversationRelay** is a media gateway inside Twilio. It turns the restaurant's speech into text and our text into speech, and exchanges text with us over a WebSocket.
- **The Durable Object `CallSession`** is a session border controller with its own session table. One instance per call holds call state, talks to the AI model, and streams captions to the user's screen.
- **Claude (the LLM)** decides what to say next, records answers, and translates.
- **D1** is the database: venues, findings, calls and published reports.

```
User's phone (CallAhead PWA)
   |  HTTPS /api/v1  +  Server-Sent Events (live captions)
   v
Cloudflare Worker ----> D1 (venues, findings, calls, reports)
   |        \
   |         +--> Google Places API (search, details, photos, accessibility flags)
   |         +--> Restaurant website (allergen check)
   v
Durable Object "CallSession" (one per call)
   ^      |
   |      +--> Anthropic API (Claude): conversation, tools, translation
   |
   | WebSocket (text in / text out)
Twilio ConversationRelay (speech-to-text, text-to-speech, turn-taking)
   |
   | PSTN call
   v
Restaurant phone
```

## 3. Hackathon requirements

| Requirement | How CallAhead meets it |
|---|---|
| Real-time voice agent using ConversationRelay, Agent Connect, Media Streams or Elastic SIP | ConversationRelay over WebSocket to a Cloudflare Durable Object |
| Integrates an AI model | Anthropic Claude via API, with tool calls during the call |
| Handles real-time speech, interruptions, latency | Streaming tokens, interrupt handling, filler phrases, target under 1 s to first spoken word |
| Natural call, graceful errors | IVR navigation, hold handling, "call back later", voicemail detection, honest AI disclosure, typed follow-ups |
| Public repo with open-source licence shown at the top | MIT licence, public GitHub repo |
| Judges can trigger a call | `/demo` route (section 12.1): judge enters their own number and plays the restaurant. Or the judge rings our number (section 12.1a) |
| The Twilio phone number is part of the entry | (656) 219-4594. It answers with the phone-in demo |
| Free, unrestricted access for judges until judging ends, 17 Feb 2027, 01:00 GMT | Access code in the testing instructions, and higher demo limits during judging (section 15) |
| Public YouTube video under 3 minutes that shows a live call working end to end | Section 19. Our own aim, not a rule: the live call within 15 s |
| No third-party trademarks or music in the video without permission | Only the fictional Casa Lima. Check maps, logos and photos before publishing |
| Repository has everything needed to install and run the project | README, finished in I2 |

Checked against the official rules (as updated on 7 Dec 2026) on 19 Dec 2026. Five equally weighted criteria: technological implementation, design, potential impact, innovation, presentation. Design asks about natural calls and clear turn-taking. Judging runs from 4 to 16 Feb 2027 (Pacific Time), and judges may decide from the text, images and video alone.
| Optional architecture write-up | README architecture section built from sections 2 and 11 |

ConversationRelay is used rather than Agent Connect because Agent Connect's SDK is Python-first and Cloudflare Workers are TypeScript-first. ConversationRelay is an accepted option. Do not switch without asking Steven.

## 4. Users and scenarios

**Personas**
1. **Hearing or speech impaired diner:** cannot make the call; everything must work in text.
2. **Traveller with a severe allergy:** can speak, but not the local language.
3. **Wheelchair user:** needs a step-free route to a table and an accessible toilet.

**Scenario A (headline demo, matches the Lisbon fixture in Frontend.md):** user in Lisbon with a peanut allergy, using a wheelchair, opens Casa Lima. The website check finds an allergen PDF listing peanuts in desserts. The user selects peanut ingredients, shared equipment, allergen menu, step-free entrance and accessible toilet, confirms Portuguese speech with English captions, and starts the call. Staff answer in Portuguese; captions appear in both languages; the user types "Do you use a separate fryer?"; the agent asks it. The summary shows answers grouped under Food allergies and Access. The user publishes the access findings only.

**Scenario B:** another user checked a branch 10 days ago and published findings. They show with date and source. The app offers "Ask again" rather than calling automatically.

**Scenario C:** staff say "we're busy, call back after 4". The agent agrees, ends politely, and the call is rescheduled.

**Scenario D:** If restaurant details are temporarily unavailable, the page still shows saved website findings, reports, corrections and the last phone check. It tries to show the name and address separately. Calling waits until details are available. If no local time zone can be determined, the page uses UTC for display only and reports `details_unavailable`.

## 5. Scope

### In scope (v1)
1. Restaurant search by city and by "Use my location".
2. Website allergen check with per-claim source links.
3. Outbound AI call with user-selected questions, in the venue's language.
4. Live captions with original and translation, and typed follow-ups.
5. Private call summaries; opt-in publishing of selected findings; withdrawal.
6. Community error reports.
7. Accounts by email magic link; anonymous browsing.
8. Call quotas and global spending caps.
9. Judge demo mode.
10. Warnings and caveats wherever findings are shown.
11. Booking a table in the same call, with a confirmation email. Approved by Steven on 19 Dec 2026. Design: `docs/superpowers/specs/2026-12-19-table-booking-design.md`. Where it differs from this file, the design wins. Switched off if it is not finished by 13 Jan.

### Stretch (only if all v1 milestones pass by 13 Jan)
1. **Inbound callback line:** a restaurant that missed the call rings the Twilio number back; the agent recognises the caller ID and resumes the open enquiry.
2. "Show to staff" card: the user's allergies translated into the local language, full screen.

### Out of scope
Payments, native apps, restaurant owner portal, storing call audio.

## 6. Technology stack

| Layer | Choice | Notes |
|---|---|---|
| Repo | pnpm monorepo | `apps/web`, `apps/worker`, `packages/contract` |
| Frontend | As `Frontend.md`: Vite, React, strict TypeScript, React Router, Tailwind, TanStack Query, Zod, i18next, MSW | Served as Worker static assets with SPA fallback |
| Shared contract | `packages/contract` | Zod schemas and TypeScript types for every `/api/v1` request, response and `CallEvent`; imported by web and worker |
| Backend | Cloudflare Worker (TypeScript) | `/api/v1/*`, `/twilio/*`, static assets |
| Call state | Durable Object `CallSession` | Twilio WebSocket, SSE fan-out, event log, alarms |
| Database | Cloudflare D1 | Section 9 |
| Telephony | Twilio Programmable Voice + ConversationRelay | Section 11 |
| LLM in call | Anthropic `claude-haiku-5-5` | Lowest latency; name in config |
| LLM while booking | Anthropic `claude-sonnet-5-5` | From the diner's yes onwards. In rehearsals on 20 December 2026, Haiku sometimes refused or accepted staff's offer without asking the diner; name in config |
| LLM offline | Anthropic `claude-sonnet-5-5` | Website extraction, summaries, answer verification; name in config |
| Places | Google Places API (New) | Search, details, photos, `accessibilityOptions` |
| Website fetch | Worker `fetch`, fallback Cloudflare Browser Rendering | |
| Sign-in email | Resend magic links | |
| Sessions | Secure HttpOnly SameSite cookies, CSRF token for writes | As `Frontend.md` |

## 7. Restaurant data (Google Places)

- Search and details come from Google Places API (New): name, address, location, phone, website, opening hours, UTC offset, photos, `accessibilityOptions`.
- Store `google_place_id` permanently. Re-fetch other Google fields when needed and cache them only as long as Google's terms allow. The README notes that a post-hackathon version must review the Places terms.
- Calls and Saved reuse full details already in memory. For missing names, request only `displayName` and `formattedAddress` once per restaurant in parallel. Keep them in memory for one minute. Skip both Casa Lima fixtures. Wait at most three seconds in total. Show "Restaurant (name not available)" on the list or a single call if a lookup fails.
- **Photos:** fetched through a Worker proxy route so the API key never reaches the browser. Display the author attribution supplied with each photo, as Google requires. Do not store photos in our own storage. Reserve 16:9 space as `Frontend.md` requires.
- **Google listing source:** Google `accessibilityOptions` (wheelchair entrance, toilet, seating) are shown as a fourth evidence source labelled "Google listing". They never count as an answer, never satisfy a filter, and never pre-fill a finding.
- Store each branch's time zone so calls respect local opening hours and summaries show local time.
- Search result card badges show website evidence status only where a website check already exists. Unchecked branches show "Not checked yet". Search never triggers website checks in bulk.

## 8. Website allergen check

Triggered by `POST /api/v1/restaurants/:id/checks` and automatically when a branch page opens with no check in the last 30 days.

1. No website on the listing: status `no_website` ("No website listed").
2. Fetch the home page; find candidate links whose text or URL matches allergy terms in English and the local language (allergen, allergy, alérgenos, alergénios, allergènes, Allergene, allergeni, gluten, menu, carta, ementa). Include PDFs.
3. Fetch up to 5 candidates. Retry JavaScript-heavy pages with Browser Rendering.
4. Extract text, keeping PDF page numbers. Send to Claude Sonnet with a strict JSON schema returning one claim per fact, each with `topic`, `claim_text`, `source_url`, `pdf_page` and a verbatim snippet.
5. Quote complete sentences, lines or cells from the cited page, keeping the opening words. Discard unsupported warnings individually. Keep disclaimers and reject unqualified assurances.
6. Status: `guide_found`, `no_guide_found`, `partly_checked`, `could_not_check` or `no_website`, matching the states in `Frontend.md`. `partly_checked` means that some of the website was read and gave evidence or a PDF text, no guide was found, and a part could not be read (for example a menu that is a picture).
7. For PDFs, store the extracted text so the frontend can offer a text alternative.
8. Never record absence: a missing mention is not a "no".

Time limit 20 s; on timeout status is `could_not_check`. Limit downloads to 2 MB per document, parsed HTML tags to 8,192 characters and compressed PDF stream output to 4 MB per document. Skip unsupported PDF encodings.

## 9. Data model (D1)

```sql
users (
  id TEXT PRIMARY KEY, email TEXT UNIQUE, created_at TEXT, is_demo INTEGER DEFAULT 0
)

preferences (
  user_id TEXT PRIMARY KEY,
  needs_json TEXT,             -- topics from section 10, plus access needs
  spoken_lang TEXT, reading_lang TEXT,
  text_size TEXT, contrast TEXT, updated_at TEXT
)

venues (
  id TEXT PRIMARY KEY,         -- opaque branch id used in /restaurants/:id
  google_place_id TEXT UNIQUE,
  country_code TEXT, timezone TEXT, default_spoken_lang TEXT,
  do_not_call INTEGER DEFAULT 0, created_at TEXT
)

website_checks (
  id TEXT PRIMARY KEY, venue_id TEXT, status TEXT, checked_at TEXT,
  claims_json TEXT,            -- [{topic, claim_text, source_url, pdf_page, snippet}]
  pdf_text_json TEXT
)

calls (
  id TEXT PRIMARY KEY, user_id TEXT, venue_id TEXT,
  idempotency_key TEXT UNIQUE,
  to_number TEXT, number_hash TEXT, is_demo INTEGER DEFAULT 0,
  session_id TEXT,             -- browser session; separates judges on the demo account
  spoken_lang TEXT, reading_lang TEXT,
  question_ids_json TEXT, custom_question TEXT,
  state TEXT,                  -- CallState from Frontend.md
  attempt INTEGER, scheduled_for TEXT,
  twilio_call_sid TEXT, last_seq INTEGER DEFAULT 0, revision INTEGER DEFAULT 0,
  started_at TEXT, ended_at TEXT, summary_text TEXT
)

call_events (                  -- persisted event log for snapshot and replay
  call_id TEXT, seq INTEGER, at TEXT, type TEXT, payload_json TEXT,
  PRIMARY KEY (call_id, seq)
)

follow_ups (
  id TEXT PRIMARY KEY, call_id TEXT, client_message_id TEXT,
  text TEXT, status TEXT,      -- accepted | spoken | failed
  UNIQUE (call_id, client_message_id)
)

findings (                     -- private to the call owner
  id TEXT PRIMARY KEY, call_id TEXT, venue_id TEXT,
  question_id TEXT, topic TEXT,
  status TEXT,                 -- answered | unsure | not_asked | no_answer
  value TEXT,                  -- yes | no | partial | unknown  (section 12.4)
  text TEXT, caveats_json TEXT,
  original_text TEXT, original_lang TEXT,
  source TEXT,                 -- staff
  observed_at TEXT, eligible_for_sharing INTEGER
)

report_previews (
  id TEXT PRIMARY KEY, call_id TEXT, user_id TEXT,
  finding_ids_json TEXT, call_revision INTEGER,
  sanitised_json TEXT, expires_at TEXT
)

reports (                      -- published, public
  id TEXT PRIMARY KEY, venue_id TEXT, call_id TEXT, user_id TEXT,
  published_json TEXT,         -- frozen sanitised findings with caveats
  observed_at TEXT, published_at TEXT, withdrawn_at TEXT
)

community_corrections (
  id TEXT PRIMARY KEY, venue_id TEXT, user_id TEXT,
  target_type TEXT, target_id TEXT, topic TEXT,
  text TEXT, created_at TEXT, hidden INTEGER DEFAULT 0
)

idempotency_keys (
  key TEXT PRIMARY KEY, user_id TEXT, route TEXT,
  response_json TEXT, created_at TEXT
)

sessions (                     -- guests have a session too, with user_id empty
  id_hash TEXT PRIMARY KEY,    -- only a hash is stored, never the cookie value
  user_id TEXT, csrf_token TEXT, created_at TEXT, expires_at TEXT
)

sign_in_tokens (               -- magic links: single use, 15 minutes
  token_hash TEXT PRIMARY KEY, email TEXT, return_to TEXT,
  expires_at TEXT, used_at TEXT
)

rate_limits (
  key TEXT, window_start TEXT, count INTEGER,
  PRIMARY KEY (key, window_start)
)
```

**Privacy rules**
- Public reports contain branch, date, source and the selected sanitised findings with their caveats. Never identity, preferences, custom question text, transcripts, captions or audio.
- In the app, captions and follow-ups are visible only to the call owner.
- No call audio is stored. Twilio recording stays off.
- **Retention:** captions and typed follow-up text are deleted 30 days after the call ends, by a daily scheduled job in the Worker. This covers `caption` rows in `call_events` and `text` in `follow_ups`. Findings, the diner's own question and the summary stay until the owner deletes the call or the account (section 12.8). Demo calls, web and phone-in, have no owner who can come back, so they are deleted completely after the same 30 days. If the captions of a deleted call cannot be cleared at once, the nightly job tries again until they are.
- **Call log:** each call keeps its own log of what was said by both sides, with timings, for fault finding. Only the operator (Steven) can read it. It is deleted with the captions, 30 days after the call. Decided by Steven on 19 Dec 2026.
- General system logs (Cloudflare Worker logs, error reports) and browser telemetry still exclude locations, needs, captions, question text and phone numbers, because the 30 day deletion does not reach them.
- The agent tells the restaurant only what the question needs ("a customer with a severe peanut allergy"), never names or contact details. The only exception is a booking that the user has just approved (section 5, item 11).

## 10. Allergen and access topics

Selectable topics (each generates its own question and keeps its own finding):

| Group | Topics |
|---|---|
| Nuts | Peanuts; tree nuts, with named choices: almond, hazelnut, walnut, cashew, pecan, Brazil nut, pistachio, macadamia |
| Seafood | Fish; shellfish (crustaceans); molluscs |
| Cereals | Wheat; gluten / coeliac |
| Other | Milk; egg; sesame; soya |
| Cross-contact | Shared utensils, surfaces and frying oil |
| Menu | Allergen menu availability |
| Access | Step-free route from street to table; narrow doors or internal steps; wheelchair-accessible toilet on a step-free route |

Rules:
- Peanuts and tree nuts are always separate.
- Never infer coeliac suitability from a "gluten-free" label. The coeliac topic always includes a cross-contact question.
- "Peanuts" in filters is a topic of interest; the app never labels a restaurant peanut-free.

## 11. The phone call

### 11.1 Starting a call (`POST /api/v1/calls`)
1. Require sign-in, an `Idempotency-Key`, at least one question, a callable branch and a supported language pair. A repeated key returns the original response.
2. Check quota (section 15), `do_not_call`, and local opening hours. If the branch is closed, or within the first 30 minutes of a typical lunch or dinner service where hours show it, return state `queued` with `scheduledFor` (section 12.6) and set a Durable Object alarm. Demo calls skip the opening-hours and service-time checks and always dial at once; they use the limits in section 12.1 instead of the per-user quota, because all judges share one demo account.
3. Create the `calls` row and the `CallSession` Durable Object.
4. Twilio REST `Calls.create`: `to` venue number (or judge number in demo mode), `from` our Twilio number (a UK number for calls to the UK, if `TWILIO_UK_FROM_NUMBER` is set), `url` `/twilio/voice/{callId}`, `statusCallback` `/twilio/status/{callId}`, answering machine detection on in asynchronous mode (`MachineDetection=Enable`, `AsyncAmd=true`, `AsyncAmdStatusCallback` `/twilio/amd/{callId}`). The default synchronous mode blocks the call until detection finishes, so the agent would miss the staff greeting. If a machine answers, hang up without a message and schedule a retry (max 3 attempts, at least 30 minutes apart; then `no_answer`).
5. TwiML:
   ```xml
   <Response>
     <Connect action="https://callahead.clydeford.net/twilio/connect-ended/{callId}">
       <ConversationRelay url="wss://callahead.clydeford.net/twilio/relay/{callId}"
         transcriptionLanguage="{spoken_lang}" ttsLanguage="{spoken_lang}"
         interruptible="speech" dtmfDetection="true">
         <Language code="{spoken_lang}" voice="{voice}" />
         <Language code="en-GB" voice="{voice}" />
       </ConversationRelay>
     </Connect>
   </Response>
   ```
   No `welcomeGreeting`: on an outbound call staff speak first and the agent replies. Check current ConversationRelay docs for exact attribute names and supported voices before coding.

   Checked against Twilio docs on 19 Dec 2026:
   - `transcriptionLanguage="multi"` is valid only with Deepgram transcription. The docs do not list which languages it covers, so V1 must test it with Portuguese. If it fails, use the venue language and the `switch_language` tool.
   - The default pt-PT voice is a basic Google voice (`pt-PT-Standard-A`). Compare it with `pt-PT-Wavenet-E` and `Ines-Neural` before choosing.
   - Twilio sends `X-Twilio-Signature` on the WebSocket handshake, so section 15 validation applies there.

### 11.2 Languages
- The user picks spoken and reading languages separately (`Frontend.md` screen 03). Spoken defaults to the branch country's language; reading defaults to the UI language.
- v1 supported spoken languages: pt-PT, es-ES, fr-FR, en-GB (served by `GET /api/v1/session`). Add more only where ConversationRelay supports both speech recognition and a natural voice.
- Transcription runs in multi-language detection. If staff answer in a different language, the agent switches mid-call and the captions say so.
- Every utterance is translated into the reading language by Claude Haiku in parallel, never delaying the spoken reply. Uncertain translations are flagged; if translation fails, the original is kept with a warning flag.

### 11.3 Public states and internal sub-states

Public `CallState` values are exactly those in `Frontend.md`. Internal sub-states map onto them:

| Internal | Public state | `statusDetail` (section 12.6) |
|---|---|---|
| Scheduled, dialling | `queued` | "Scheduled for 15:00 local time" / "Dialling" |
| Ringing | `ringing` | |
| Phone menu, greeting, questions, readback | `connected` | "Navigating phone menu" / "Asking questions" |
| On hold | `connected` | "On hold" |
| Hang-up requested | `ending` | |
| Writing summary | `summarising` | |
| Done | `complete` | |
| Busy after retries | `busy` | |
| No answer or machine after retries | `no_answer` | |
| Staff refused or asked not to be called | `declined` | |
| Technical failure | `failed` | |
| User ended before connection | `cancelled` | |

"Call back later" ends the attempt and returns the call to `queued` with a new `scheduledFor`.

### 11.4 What the agent says (system prompt essentials)
1. **Disclose first**, in the spoken language: "Hello, I'm an automated assistant calling for a customer who [can't make phone calls / doesn't speak Portuguese]. This call is being turned into text for them. May I ask you a few quick questions about allergies and access?" Proceed only on agreement.
2. Always say yes if asked whether it is a robot or AI.
3. Ask only the selected questions, one at a time, in plain words; each spoken turn under about 25 words. Question wording follows the table in `Frontend.md` screen 03.
4. Ask typed follow-ups at the next natural pause, translated into the spoken language. Follow-ups are capped at 300 characters by the frontend. Before they are spoken, the server screens them, and the customer's own question before the call, with a pattern for contact details and a fast model that looks for names, addresses, abuse and instructions. If the screening fails, the question is not asked.
5. Never book (except as in section 5, item 11), agree to anything, give medical advice, or argue. Accept "I don't know" and move on.
6. Close with a short readback for confirmation, then thank staff.

### 11.5 Tools available to the model in the call

| Tool | Effect |
|---|---|
| `send_digits(digits)` | Navigates a phone menu with ConversationRelay digit sending |
| `switch_language(language)` | Changes speech and transcription language |
| `hold()` | Staff asked us to wait: stay silent for up to 2 minutes |
| `schedule_callback(time, days_from_today)` | Ends politely; call returns to `queued`. At most 2 times, never between 23:00 and 08:00 local time, and not in the demo |
| `end_call(outcome)` | `completed`, `declined`, `staff_ended`, `voicemail` (no message is left) or `do_not_call` (never ring this branch again, which wins over every other outcome) |

The speaking model does not take notes. In rehearsals on 19 Dec 2026, saving findings through a tool made each reply 1.3 to 2.3 s slower, and a typed question was once marked as asked when it was not. Instead:
- **Findings:** a second fast request runs beside the conversation after each thing staff say. It updates the answers and emits `finding` events.
- **Typed questions:** the speaking model writes a label such as `[F1]` in front of a typed question. Our code removes the label before the words are spoken. The question becomes `spoken` only when staff have heard it. If they cut it off, it goes back to `accepted` and is asked again. If the call ends first, it becomes `failed`.

### 11.6 Real-time behaviour
- Stream model tokens to ConversationRelay as `text` messages, `last: true` on the final token.
- **Interruptions:** when Twilio reports an interruption, trim the agent's last turn in the history to what was actually spoken.
- **Latency:** target under 1 s from end of staff speech to first agent audio. If no token within 1.5 s, speak a short pre-translated filler ("Um momento, por favor").
- **Silence:** after 30 s without a sound, ask "are you still there?". After 2 minutes, say goodbye and end the call.
- **Hold:** wait up to 2 minutes in all, ask "are you still there?" 20 seconds before the end, then end politely.
- **Machines:** Twilio's machine detection is often wrong, so it never ends a call alone. A greeting that is long, or sounds like a recording, is checked by the fast model before we introduce ourselves. If that check fails, we stay silent. We hang up after 60 seconds without a person.
- **Before every real dial**, including retries and scheduled calls, `do_not_call` is read again. If it cannot be read, we do not ring.
- **Errors:** model timeout over 6 s or WebSocket failure: speak a pre-translated apology and goodbye, end the call, state `failed`, keep partial findings.
- Hard cap: 5 minutes per call.
- **User hang-up** (`POST /api/v1/calls/:id/end`): the Durable Object asks Twilio to end the call, emits `ending`, then the final state once Twilio confirms.

### 11.7 Event stream (`GET /api/v1/calls/:id/events`)
- Served by the `CallSession` Durable Object as Server-Sent Events, owner-only.
- Every event gets the next `seq`. During the call, events and typed questions are kept in the storage of the `CallSession` Durable Object, not in D1. Saved events are replayed for `Last-Event-ID` and `?after=`.
- Interim captions are sent with `final: false` and replaced by `utteranceId`; only final captions are persisted. Interim captions use up `seq` numbers, so **gaps in `seq` after a reconnect are normal** and nothing needs to be reloaded because of them.
- A final caption can be sent again with the same `utteranceId`, when staff interrupt and heard less than was sent.
- A finding shown during the call is a draft. A draft can disappear, because a typed question turned out not to have been asked. So after the final state, the browser loads the snapshot and shows only its findings.
- The server closes the stream after the final state. The browser must not reconnect then. A browser that stops reading is disconnected, and catches up when it reconnects.
- `GET /api/v1/calls/:id` returns the snapshot: state, `lastSeq`, final captions, findings, follow-ups, `revision`.

### 11.8 After the call
1. Claude Sonnet writes the summary and checks every finding against the staff's original words. Unsupported findings are downgraded to `unsure` with value `unknown`. Our code enforces this: the check must quote whole sentences that staff really said, and a `yes` or `partial` must also agree with the notes made during the call by the other model. If they differ, the less favourable answer wins. A warning noted during the call always stays. If any answer was downgraded, the model's summary is replaced by a neutral one.
2. Questions never reached become `not_asked`; questions asked with no reply become `no_answer`. Unknown is never converted to no.
3. Eligibility for sharing: findings with status `answered` or `unsure` and no personal text are `eligibleForSharing`. Personal text is found by a pattern for contact details and by the check after the call, which also looks for names. Custom-question findings are never eligible.
4. Increment `revision`. State `complete`.

## 12. Extensions to Frontend.md

These items add to or change `Frontend.md`. The web agent implements them using the `Frontend.md` design system and accessibility rules.

### 12.1 Judge demo route `/demo`
- Public page. Starting a demo call needs a demo access code, given in the Devpost submission. A correct code signs the judge in to the shared demo account (`users.is_demo = 1`). Wrong codes are limited to 5 in 15 minutes for each internet address. Right ones do not count, because several judges can share an address. The code can be changed at any time.
- The demo account sees only the demo branch calls started from the same browser session, so judges cannot see each other's captions.
- Fields: phone number with country picker (E.164), "Language you will answer in" (English or Portuguese), a fixture branch "Casa Lima (demo)", the standard question selector, and a required checkbox "I agree to receive one automated call to this number".
- "Start demo call" goes to the standard `/calls/:id/live` screen. The page states clearly that the agent will call the number entered and the judge plays the restaurant.
- Limits: see section 15. Demo findings attach only to the demo branch and can never be published.
- Simulated (mock) calls are labelled "Simulated call"; demo calls are labelled "Demo call to your phone". Neither label appears on real calls.

### 12.1a Phone-in demo
Decided by Steven on 19 Dec 2026. Built in I1.
- Our Twilio numbers answer, the American one and the British one. A short welcome says that this is an automated demo, that the call is turned into text, and that the caller plays the restaurant.
- The agent then runs its normal call in English with five set questions (the same five as Scenario A). The caller can ask for another supported language.
- The caller is asked to stay on the line after the agent's goodbye. The normal check of the answers then runs, and the caller hears a short summary of what the diner would see, always in English. Every uncertain answer is named, and the caller hears how many warnings the screen also shows. If the checks found a mistake in the summary, the checked answers are read out with their warnings instead. If the check takes longer than 25 seconds, the caller is told so.
- `PHONE_IN_ENABLED` (default false) switches it on. When it is off, callers hear that the demo is closed. It needs neither `REAL_CALLS_ENABLED` nor `DEMO_CALLS_ENABLED`, because we ring nobody.
- A phone-in call lasts at most 8 minutes. Twilio is asked to enforce that, and our own timer hangs up as well, and tries again until Twilio confirms it.
- It never rings the caller back, and its findings attach only to the demo branch and are never published.
- The caller's number is never shown, logged or stored. A keyed hash of it, different every day, is kept only to count calls, and the clean-up deletes it in the night after that day. Callers who hide their number share one limit.
- It shares the demo limits of section 15 with `/demo`, and has its own lower limit inside them. Over a limit, the caller hears a polite message with the website address.
- Everything about it is deleted after 30 days, as for every demo call. The welcome says how long the text is kept.

### 12.2 Topic list
Replace the allergen selection list in `Frontend.md` screen 03 with section 10 of this file. Question wording for added topics follows the same pattern as the existing table.

### 12.2a Find a restaurant
Decided by Steven on 20 Dec 2026. It replaces the search box on Explore.
- "Find a restaurant" is a button. It opens four short steps: where, kind of food, food allergies, access needs. Every step can be answered by tapping. Only "Another city" and "I know the name" need typing.
- The first two steps have one answer and move on when it is tapped. The last two are tick lists, filled in from the diner's saved needs.
- Nothing changes until "Show restaurants" on the last step, which runs one search. Closing earlier keeps the old filters.
- Explore starts from the device's own location, with the nearest restaurants first. The browser asks for permission once. When it is refused, unknown or takes longer than 4 seconds, Explore starts with Lisbon. A place that the diner picks is never replaced.
- With "Near me", the nearest restaurants come first and each card shows its distance. With a kind of food, these are Google's best matches for that food, sorted by distance. With a restaurant name, the best match comes first. For a city there is no distance, so Google's best matches come first.
- The kind of food is sent as `query` in `POST /restaurants/search`. "Informal eats" means cafés, bars, pubs and bakeries. That choice and a search by name send `places: 'all'`, which is not limited to what Google calls a restaurant. The server then leaves out anything without a food or drink type, such as shops and hotels. A small "I know the name" link on the first step asks for a name and a city instead, and then searches at once with no other filters, because a filter could hide the restaurant that was asked for.

### 12.2b Introduction
Decided by Steven on 20 Dec 2026.
- On the first visit to Explore, a short dialog says in plain words what the app is for: find a restaurant, our assistant phones them, read the answers. It also says that answers can be wrong.
- The browser asks for the location only after the dialog is closed.
- The device remembers that it was closed, and nothing else. "How it works" on Explore opens it again. It does not show on a direct link to a restaurant or report.
- The main button on a restaurant page is "Call Ahead". It opens the questions. Nothing is dialled until the diner has checked them and taps "Start call".

### 12.3 Fourth evidence source
`Finding.source` and evidence rows add `'google'`, labelled "Google listing", shown in its own group on screen 02 after website, staff and community. It never appears in call summaries or published reports and never satisfies a filter.

### 12.4 Structured value on findings
Add `value: 'yes' | 'no' | 'partial' | 'unknown'` and `topic: string` to `Finding`. Display text comes from `text` and `caveats`.

Explore uses published reports that have not been withdrawn. Count from when the answer was observed. Exactly 90 days ago is still recent. Missing or invalid dates count as old.
- Hide a restaurant if any selected topic has recent answers and all of them say no.
- Show it under "Recent matches" only if every selected topic has a recent yes without warnings. Any recent partial, unknown, no or yes with warnings rules out a match. An old no also rules out a match, even with a recent yes.
- Show all other restaurants under "Needs checking", including those with no reports.

`value` always means "is the diner's need met?", never the literal yes or no staff said. If staff say "yes, we share the fryer", cross-contact is `no`. If staff say "no, there are no steps inside", that topic is `yes`. Without this rule a filter would recommend the wrong restaurants. The meaning of `yes` for each topic is defined once, in `packages/contract/src/topics.ts`.

### 12.5 Card photos
Restaurant photos come from Google Places through `GET /api/v1/photos/:ref`. Show the photo's author attribution under or over the image, readable at 200% text size. If no photo exists, show a neutral cuisine illustration in the reserved 16:9 space.

### 12.6 Call snapshot additions
Add optional `scheduledFor` (UTC ISO) and `statusDetail` (short text) to the call snapshot and to `state` events. The live screen shows `statusDetail` in the status region. `/calls` shows scheduled calls with their local time and a "Cancel" action.

Caption events and snapshot captions also add `originalLang` and `translationStatus` (`not_needed`, `pending`, `ok`, `uncertain`, `failed`), needed for the language switching and translation warnings in section 11.2. The snapshot adds `captionsExpireAt`, so the app can say when captions will be deleted.

### 12.7 Charges wording
The confirmation before "Start call" shows quota use, for example "Uses 1 of your 3 calls today", in place of "potential charges". Users never pay.

### 12.8 Additional routes
| Method and path | Purpose |
|---|---|
| GET /api/v1/photos/:ref | Photo proxy with attribution in headers |
| POST /api/v1/restaurants/:id/corrections | Community error report. Stays hidden: in v1 none are shown on the page. Each new one is emailed to the operator at `REPORTS_EMAIL` (a secret; no email when it is not set). Decided by Steven on 21 Dec 2026 |
| POST /api/v1/demo/calls | Demo call (same body as POST /calls plus phone number and answer language) |
| POST /api/v1/auth/magic-link, GET /api/v1/auth/verify, POST /api/v1/auth/logout | Sign-in |
| POST /api/v1/auth/demo-code | Exchange the demo access code for a demo session |
| GET/PUT /api/v1/preferences | Saved preferences |
| DELETE /api/v1/calls/:id | Owner deletes a call that has ended, with its findings, summary, follow-ups, captions, call log and any report published from it → 204. A call that is waiting or running → 409 `conflict` |
| DELETE /api/v1/account | Deletes the signed-in account and everything it owns, and signs out → 204. Not for the demo account |

## 13. Warnings (required wording and placement)

- **Branch page, call summary and public reports:** "Information from phone calls and websites can be wrong or out of date, and staff may not know the full kitchen process. Confirm your allergy with staff before ordering."
- **Findings older than 90 days:** "May be out of date".
- **Google listing:** "From the Google listing. Not checked by CallAhead."
- **Severe allergy topics selected:** "If you carry emergency medication, keep it with you."
- **Before the first call, also:** "We keep the word-for-word text of your call for 30 days, and the person who runs CallAhead can read it to fix faults. The answers and the summary stay until you delete the call." For demo calls: "We delete everything about a demo call after 30 days. Until then, the person who runs CallAhead can read the text to fix faults."
- **Before the first call:** the agent says it is automated, and nothing is published unless the user chooses to.
- Caveats are locked to their findings in previews and published reports, as `Frontend.md` requires.

## 14. Twilio account setup (Steven)

- Upgrade the account from trial. Trial accounts can only call verified numbers and play a trial message.
- Buy one voice-capable number (UK).
- Enable Voice Geographic Permissions for the UK, Portugal and any countries judges are likely to be in (at least the US).
- Accept the "Predictive and Generative AI/ML Features Addendum" in the console (Voice settings, Privacy & Security). ConversationRelay does not work without it.
- Set a spending limit or usage alert in the Twilio console.

Before each outgoing call, including a demo or a retry, CallAhead checks whether the restaurant or the number has asked for no more calls.

## 15. Abuse and cost controls

- One internet address can start 10 website demo calls a day, and 60 while the judges are at work, because an office shares one address. Only calls that start count. It can start 6 real calls a day.
- Real calls require sign-in with an account in `REAL_CALLS_USER_IDS` (section 17). Quota: 3 calls per user per day, 10 per month.
- Global cap: 30 real calls per day (config). When reached, "Start call" is disabled with an explanation.
- Demo calls, web and phone-in together: 5 per number per day and 50 per day in total. From 24 Jan 2027 until judging ends on 17 Feb 2027, 01:00 GMT: 20 per number and 100 in total. Then back to 5 and 50. The dates are in `wrangler.toml`, so this happens by itself. Of these, people who ring us can use at most 30 a day in total and 5 per number, so that calls remain for the website demo. Measure the real cost of a call before raising them, and keep enough Twilio credit for judging.
- A branch checked by phone in the last 14 days shows existing reports first; calling again needs explicit confirmation.
- A request for no more calls applies to the number wherever it appears, including in demos. The permanent list stores keyed hashes. Each call except our test restaurant keeps its hash until 30 days after the call ends, even though demo numbers are cleared after 24 hours.
- Changing `SESSION_SECRET` effectively empties the list of refused numbers, so never change it without a plan to preserve the list.
- Validate `X-Twilio-Signature` on every Twilio webhook and on the ConversationRelay WebSocket upgrade where Twilio supplies it.
- Explore keeps results for 15 minutes. Restaurant pages retain saved findings when lookups run out. Booking confirmations request full details only if the name or stored phone number is missing.
- Browser limits reset at midnight UTC. Guests together can use up to half the browser total. Signed-in visitors and demo browsers share the remaining capacity, with a minimum reserved for demo use. Each address has a limit within each audience. Booking name lookups are separate (10 per account, 20 total).

| Request | Per address | Browser total | Reserved within total for demo |
|---|---:|---:|---:|
| Search | 60 (20 for demo) | 150 | 40 |
| Name and address | 60 | 130 | 35 |
| Restaurant page details | 60 | 160 | 40 |
| Photos | 200 for guests, 400 for members and demo | 800 | 200 |
| Website checks | 20 | 50 | 15 |

- Sign-in emails have separate daily pools of 30 for existing accounts and 30 for new email addresses (60 total). Each IP can request 10 per UTC day across both pools, and each address can receive 5. The pool depends only on whether the address already has an account, not on who asks.
- Call and booking details have 30 browser lookups per UTC day (8 per account and per address) and 10 reserved for confirmation emails (8 per account). Booking emails have a separate limit of 10 per account and 30 across the site.
- Sign-in links show the account address and warn when the browser lacks the matching request cookie. GET displays the page and POST consumes the link.
- After a failed website check, wait 60 seconds before retrying.
- Every claim from a website is checked twice before it is shown: by fixed wording rules, and by a second Claude request that judges its meaning. Promises that an allergen is absent or that something is safe are never shown. Labels for gluten or lactose on single dishes are. Without a complete answer from the second check, no claim is shown. If a claim was left out, the page says that it could not read everything.
- At most 20 error reports a day are emailed. The others are saved. An IPv6 network counts as one address by its first 48 bits, and one address can use at most a third of what guests have together.
- A refused typed question says why, with no more than 10 typed questions in a call. A refused booking note counts towards the same limit as a refused question.
- Rate limits on search, checks, corrections and sign-in emails; 429 responses include `Retry-After`.
- Idempotency keys stored for 24 hours.

## 16. Routes summary

Browser-facing routes: `Frontend.md` "Proposed Worker contract" plus section 12.8. Twilio-facing routes:

| Method | Path | Purpose |
|---|---|---|
| POST | `/twilio/voice/:callId` | Returns TwiML |
| POST | `/twilio/status/:callId` | Call status callback |
| POST | `/twilio/amd/:callId` | Answering machine detection result |
| POST | `/twilio/connect-ended/:callId` | ConversationRelay session ended |
| GET (WebSocket) | `/twilio/relay/:callId` | ConversationRelay |
| POST | `/twilio/inbound` | Somebody rings our number: the phone-in demo (section 12.1a) |

## 17. Configuration and secrets

Secrets via `wrangler secret`, set by Steven: `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER`, `TWILIO_UK_FROM_NUMBER` (optional), `ANTHROPIC_API_KEY`, `GOOGLE_PLACES_API_KEY`, `RESEND_API_KEY`, `SESSION_SECRET`, `DEMO_ACCESS_CODE`.

Vars in `wrangler.toml`: host, model names, quotas, caps, demo limits, call length cap, supported languages, `REAL_CALLS_ENABLED` (default false), `REAL_CALLS_USER_IDS` (default empty), `DEMO_CALLS_ENABLED` (default false), `BOOKINGS_ENABLED` (default false), `DEV_TOOLS_ENABLED` (default false). There are two switches (22 Dec 2026). `REAL_CALLS_ENABLED` controls calls to restaurants, and only for the accounts in `REAL_CALLS_USER_IDS`: everybody else, signed in or not, reads that calls are switched off. `DEMO_CALLS_ENABLED` controls the website demo, which rings the visitor's own phone and needs the access code. Neither opens the other. Test calls from `/dev` routes are separate: they need `DEV_TOOLS_ENABLED` and the secret `DEV_TOOLS_KEY`, and can only ring the number in the secret `DEV_CALL_NUMBER` or the test robot. Decided by Steven on 20 Dec 2026: the call log at `/dev/call-log` stays, and needs only `DEV_TOOLS_KEY`, so that we can read judges' calls. Test calls, the test robot and the test restaurant are switched off (`DEV_TOOLS_ENABLED=false`) before judging starts, and are kept in the code for testing after it.

**Test restaurant:** "Casa Lima (test)" (`casa-lima-test`) appears in search only for the two accounts named in `TEST_USER_ID` and `TEST_ROBOT_USER_ID`. For everybody else it does not exist. It rings `DEV_CALL_NUMBER` (our own phone) or the test robot, never a restaurant, so it works while `REAL_CALLS_ENABLED` is false. Its calls have their own limit of 20 a day and do not count towards the limits for real restaurants. It exists only while `DEV_TOOLS_ENABLED=true`.

Local development uses `.dev.vars`. Steven's own keys live in `.env` in the main folder. Both are listed in `.gitignore`. Coding agents never receive production secrets.

## 18. Build plan: three agents, three tracks

### 18.1 Roles

| Agent | Role | Owns |
|---|---|---|
| **Claude Code** | Lead and integrator | Repo, `packages/contract`, `AGENTS.md`, Track V (voice): `CallSession` Durable Object, ConversationRelay, prompts, tools, event stream. Only agent that merges to `main` and deploys. |
| **AGY (Antigravity CLI)** | Frontend | Track W: everything in `apps/web` per `Frontend.md` and section 12, against MSW mocks until integration |
| **Codex** | API and data | Track D: `apps/worker` routes outside the call path: D1 migrations, auth, Places search, photos proxy, website check, previews, reports, corrections, idempotency, rate limits |

Cross-review: no agent reviews its own work. Codex reviews Track W; AGY reviews Track D; Codex reviews Track V. Claude Code resolves review comments and merges.

### 18.2 How Claude Code runs the other agents
1. Each track works in its own git worktree and branch (`track/web`, `track/data`, `track/voice`), like separate VLANs on one switch: no shared files except through `packages/contract`.
2. `packages/contract` is written first and frozen per milestone. Changing it needs Claude Code's approval and a note in `docs/CONTRACT-CHANGES.md`.
3. Each task is sent as one self-contained prompt naming: the milestone, the spec sections to read, the files the agent may touch, the "Done when" test, and the report file to write.
4. Every agent writes a report to `.agent-reports/<milestone>.md`: what changed, commands run, test results, open questions. Claude Code reads the report and the git diff, not the agent's console output.
5. Invocation (confirm flags with `--help` on the build machine first):
   - Both were tested on the build machine on 19 Dec 2026. Run each from inside its track worktree.
   - Codex: `codex exec --color never --sandbox workspace-write -o <final.txt> - < <prompt.txt>`. The sandbox limits writes to the worktree.
   - AGY: `agy -p "<task prompt>" --mode accept-edits --output-format stream-json`. With `stream-json` the output is captured normally, so no pseudo-terminal is needed.
6. Before the first real task, Claude Code runs a smoke test with each agent ("create `.agent-reports/smoke.md` containing OK") and stops if either fails.
7. Agents do not get auto-approve-everything permission flags, deploy credentials or production secrets.
8. Merge gate for every milestone: typecheck, lint, unit tests and the relevant Playwright tests pass; reviewer agent's comments resolved; Steven confirms any "Done when" that needs a phone.

### 18.3 Milestones

| Date | Track V (Claude Code) | Track W (AGY) | Track D (Codex) |
|---|---|---|---|
| 20 Dec | **C0 (Claude Code):** monorepo, MIT licence, `packages/contract` from `Frontend.md` plus section 12, `AGENTS.md`, worktrees, agent smoke tests. Steven: Twilio, Google, Anthropic, Resend keys; DNS for callahead.clydeford.net | | |
| 23 Dec | **V1:** echo call. Done when Steven's mobile rings and the agent repeats what he says | **W1:** app shell, design system tokens, Explore and Website check on Lisbon fixtures | **D1:** D1 schema, auth, session, Places search, photos proxy |
| 30 Dec | **V2:** English script, tools, findings, SSE events, follow-ups. Done when Steven plays staff and captions, findings and a follow-up appear live on the test page (below) | **W2:** Ask the restaurant, Live call (mock stream), Call summary | **D2:** website check, branch evidence, corrections |
| 6 Jan | **V3:** Portuguese calls, translation, phone menus, hold, voicemail, call-back-later, hang-up. Done when the section 18.4 script passes | **W3:** Share, Saved, Calls, Preferences, Sign-in, `/demo`; Frontend.md acceptance tests 1 to 4 on mocks | **D3:** POST /calls quota and idempotency, snapshot, preview, publish, withdraw |
| 13 Jan | **I1 integration (Claude Code):** mocks off in production build, `DEMO_CALLS_ENABLED` on, `REAL_CALLS_ENABLED` on for Steven's account only, full Lisbon journey end to end with a real call, and the phone-in demo. Done when Steven also rings our number, plays the restaurant and hears the summary | | |
| 20 Jan | **I2:** Frontend.md acceptance tests 5 and 6, accessibility pass, a friend completes `/demo` cold, README with architecture section, stretch items only if everything passes | | |
| 24 Jan | **I3:** demo video, Devpost submission with the phone number and the access code, judge access code checked, demo limits raised for judging | | |

**V2 test page:** the real frontend stays on mocks until I1, so Track V builds a plain page at `/dev/call-test` showing live captions, findings and a follow-up box. Its "Call log" tab lists the newest 40 calls of the last 30 days, from phones and from the test robot, and shows each call's own log. It is served only when `DEV_TOOLS_ENABLED=true`. The call log alone is also at `/dev/call-log` (see section 17).

### 18.4 Call edge-case script (Steven or a friend plays staff)
Answers in English when Portuguese expected; says "one moment" and goes silent for 60 s; says "call back after 4"; asks "are you a robot?"; interrupts mid-question; says "I don't know"; says "don't call here again"; hangs up mid-call; plays a recorded phone menu "press 1 for reservations"; user types a follow-up during a staff answer; user presses End while ringing.

## 19. Demo video plan (under 3 minutes)

- 0:00 to 0:15: phone rings, "Casa Lima, boa tarde", the agent replies in Portuguese; English captions scroll in the app.
- 0:15 to 1:15: the call, including a typed fryer follow-up and one interruption handled cleanly.
- 1:15 to 1:45: call summary with "Staff unsure" shown honestly; publish access findings only.
- 1:45 to 2:20: who it is for, and the second user seeing the published report.
- 2:20 to 2:50: architecture: ConversationRelay, Durable Object, Claude.
- Rehearsed with a Portuguese speaker playing staff.

## 20. Repository layout

```
/
  LICENSE                      MIT
  README.md                    judges + deploy guide + architecture
  AGENTS.md                    rules for all agents
  docs/
    SPEC.md
    CONTRACT-CHANGES.md
    frontend-spec/
      Frontend.md
      journey.png
      conversation.png
      CallAhead.html
  packages/contract/           Zod schemas + types
  apps/web/                    Vite React PWA
  apps/worker/                 Worker, CallSession, D1 migrations, Twilio handlers
  .agent-reports/              per-milestone agent reports
```

## 21. Instructions for Claude Code

1. Steven is not a coder and wants to learn. At each milestone, explain what was built in plain English, using networking analogies where they help. Keep it short.
2. Do not start a milestone until Steven confirms the previous "Done when" test.
3. Before using any paid service or creating any account, say what it costs and ask.
4. Never commit secrets. Steven sets production secrets himself.
5. Check current Twilio ConversationRelay, Google Places, Codex CLI and Antigravity CLI docs before relying on them.
6. Keep code simple and commented; prefer fewer files and clear names.
7. No em-dashes in any user-facing text.

## 22. Glossary

| Term | Meaning | Networking analogy |
|---|---|---|
| Worker | Code run by Cloudflare for every request | A policy applied at every PoP |
| Durable Object | One stateful instance that a call's traffic is pinned to | A session table entry on one firewall |
| D1 | Cloudflare's SQL database | A central CMDB |
| WebSocket | Long-lived two-way connection | A persistent TCP session |
| Server-Sent Events | One-way stream from server to browser, resumable by sequence number | Syslog stream with sequence numbers |
| TwiML | XML telling Twilio what to do with a call | A dial plan |
| ConversationRelay | Twilio service converting speech to text and back | A media gateway / transcoder |
| DTMF | Keypad tones | In-band signalling |
| Idempotency key | A unique ID that makes a retried request safe | Duplicate packet suppression by sequence number |
| Git worktree | A separate working copy of the repo for one agent | A separate VLAN on the same switch |
| Shared contract | Types both sides must agree on | An interconnect agreement before cabling |
