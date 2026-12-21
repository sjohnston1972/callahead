---
title: CallAhead
subtitle: Frontend implementation specification · MVP v1
lang: en-GB
---

## Build brief for Claude Code

Build a mobile-first React app that lets someone check a restaurant, ask staff questions in another language and share selected answers without speaking or hearing. Target **callahead.clydeford.net** on Cloudflare Workers Static Assets. Keep the host configurable. The domain is proposed and deployment is outside this handoff.

Start with deterministic fixtures and the six routes below. Use the PNGs as layout references. Build semantic components with real text, controls and licensed imagery. Never flatten a screen into a background. The illustrations show different example conversations. Use the single Lisbon scenario below for connected tests. Where a mock-up differs, follow this written spec.

**First milestone** — Complete the entire flow with simulated calls. Mark the demo visibly and keep real calling and publishing disabled until an authenticated backend is connected.

## Screen atlas

![Explore shows restaurant cards. Ask the restaurant selects questions. Call summary groups staff answers by topic.](journey.png)

![Website check links to evidence. Live call shows translated captions. Share report previews what will be public.](conversation.png)

## 01 Explore · `/`

- Show the CallAhead wordmark, location picker, a “Find a restaurant” button (see `docs/SPEC.md` section 12.2a), removable filter chips and a list of restaurant cards. Bottom navigation has Explore, Saved and Calls. Link to preferences from the header.
- Start from the device's location (see `docs/SPEC.md` section 12.2a). Denial starts with Lisbon and leaves the city choice available. Hide distance without coordinates. Abort stale requests and preserve scroll on return.
- Each card links to a branch, with name, neighbourhood, cuisine and website evidence status. Keep the save toggle outside the link. Label “Peanuts” as a topic of interest in the filter editor. Never imply a restaurant is peanut-free. Show unknowns separately when filtering for a requirement.
- Provide loading, retry and clear-filter states. A failed search must not appear as zero matches.

## 02 Website check · `/restaurants/:id`

Show branch address, official website and latest check time. Display a source link for each supported claim, including PDF page where available. Distinguish “Guide found”, “No guide found”, “Partly checked”, “Couldn’t check” and “No website listed”. Offer a text alternative to inaccessible PDFs. Keep “Call Ahead” available in all states.

Group facts by website, dated staff report and community correction. Show conflicting answers side by side with “Reports differ”. Never infer absence from a missing mention. Show published reports for this branch only. Allow reporting an error. Preselect unanswered topics from preferences and let users recheck any answer.

## 03 Ask the restaurant · `/restaurants/:id/ask`

Use separate selectors for spoken language and reading language. Display language names. Show the exact questions before calling. Use native checkboxes grouped in fieldsets. Let users add a short custom question and warn them to omit personal details.

| Topic | Question the agent should convey |
|---|---|
| Ingredients | Which dishes contain peanuts? Can any be prepared without them? |
| Cross-contact | Are utensils, preparation surfaces or frying oil shared? |
| Menu | Is there an allergen menu and how can a diner get it? |
| Wheelchair route | Is there a step-free route from the street to a dining table? Are there narrow doors or steps inside? |
| Toilet | Is there a wheelchair-accessible toilet on a step-free route? |

Support separate selections for peanuts, specific tree nuts, fish, shellfish, wheat and gluten/coeliac needs. Generate questions per selected topic. Preserve distinctions in results. Never infer coeliac suitability from a gluten-free label.

Require at least one question, a callable branch and supported languages. Confirm branch, languages, questions and potential charges before “Start call”. Explain the agent identifies itself and asks permission to proceed. Disable repeat taps while pending. If the request times out, reconcile using the same request key before offering another call.

## 04 Live call · `/calls/:id/live`

Show venue, textual status, elapsed time, language pair, speaker-labelled captions, “Type a follow-up” and “End call”. No user microphone or audio permission is needed. Keep controls reachable above the keyboard. Let users read the original text alongside a translation. Label uncertain translations. If translation fails, retain original text with a warning.

- Normal progression is queued → ringing → connected → summarising → complete. Busy, no answer, declined and failed are separate outcomes. End requests show “Ending…” until acknowledged. Save any partial answers and leave the rest unknown.
- Show interim captions visually. Replace by utterance ID and announce final captions once. Pause auto-scroll when reading earlier lines. Show “Jump to latest”. Keep the timer out of live regions.
- A follow-up uses a labelled multiline field, character count up to 300 and explicit Send. Show pending, accepted, spoken or failed. Preserve unsent text on failure. Prevent resending an already accepted request.
- Leaving the page does not end a call. Show a persistent return banner. On disconnect show “Connection lost. The call may still be active.” Reconnect with the last sequence number and recover from the server snapshot. Keep End available through HTTP. Never claim the call ended while offline.

## 05 Call summary · `/calls/:id`

Show branch, source, absolute local date, time and time zone. Group answers under Food allergies and Access. Each answer includes question, finding, qualifications and source. Render “Staff unsure”, “Not asked” and “No answer” distinctly. An interrupted call can have useful answers. Do not convert unknown into no.

Save privately on the server. Show “Confirm with staff before ordering.” Offer “Review before sharing” when eligible findings exist. Otherwise explain why sharing is unavailable. Provide “Ask again” with unresolved questions preselected and a new confirmation.

## 06 Share report · `/calls/:id/share`

Default to private. Let the owner choose individual structured findings. Preview exactly the public branch, date, source and selected answers including qualifications. Exclude identity, profile, private notes, custom text, audio and transcripts. Only server-approved redacted fields are eligible. Lock linked safety caveats to their answers.

“Keep private” returns to summary without a publish request. “Publish report” requires explicit confirmation and at least one selection. Show success only on acknowledgement. Refresh the branch report list. Support withdrawal from Calls. If the source revision changes, require a fresh preview.

## Supporting routes

- **/saved** lists saved branches and private summaries. Removing a bookmark leaves reports intact.
- **/calls** lists active and past calls, status, branch, date and visibility. Resume live sessions or open summaries.
- **/preferences** manages optional needs, language pair, text size and contrast. Explain what will be shared with staff. Allow clearing preferences. Make per-call changes temporary unless explicitly saved.
- **/sign-in** uses an email magic link. Public discovery works anonymously. Require authentication for personal data, calls and publishing. Return to the intended local route after sign-in without automatically initiating an action.

## Design system

| Token | Value and usage |
|---|---|
| Canvas / surface | #FFF9F1 / #FFFFFF |
| Text / secondary | #102A25 / #435953 |
| Action | #005E53 with white label |
| Selected | #FFE1C2 with #452208 text and a checkmark |
| Unknown | #FFE6B9 with #703700 text and visible status |
| Destructive | #A32121 with white label |
| Typography | System sans, 1rem body at 1.5 line height, 1.25rem section headings, 2rem page headings, weight 700 |
| Geometry | 4px spacing grid, 20px mobile gutters, 16px card radius, 52px minimum primary button height |

Use an inline handset mark with CallAhead text. Hide decorative icons from assistive technology. Use 16:9 card photos with reserved space. Allow text to wrap and stack answer values below labels on narrow screens.

Below 768px use one column and safe-area-aware sticky controls. From 768px use two columns for Explore and centre tasks at 680px maximum. From 1100px use three result columns within 1200px. Switch bottom navigation to header links. Reserve footer height in the scroll area. Avoid double navigation on task screens.

**WCAG 2.2 AA** — Use a skip link, landmarks, one h1, logical tab order and visible focus rings. Move focus to the new heading on route changes and return it to the trigger after dialogs. Provide 48px touch targets, text contrast ≥4.5:1 and control contrast ≥3:1. Test reflow at 320 CSS px, 200% text resizing and 400% desktop zoom. Respect reduced motion and forced colours. Never rely on sound, colour, flags or gestures alone. Use a polite log for final captions and a separate status region for call changes. Support pausing announcements while preserving the transcript.

## Implementation architecture

Use Vite, React, strict TypeScript, React Router, Tailwind CSS with CSS custom properties, TanStack Query for server state and Zod for runtime validation. Use i18next and Intl for localised labels, dates and distances. Start with en-GB UI, pt-PT speech and en-GB captions. Read supported pairs from the backend. Set lang on original-language passages.

- **src/app** owns providers, route guards, shell, focus restoration and the active-call banner.
- **src/ui** contains Button, CheckboxRow, StatusBadge, SourceLink, EvidenceRow, Dialog, ErrorNotice and EmptyState. Use native controls first.
- **src/features** groups explore, restaurant, questions, live, summary, sharing and account screens. Keep draft selections in a route-level reducer. Key caches by account, branch, locale and call as appropriate.
- **src/api** exports typed fetch functions, schemas and one call-stream adapter. Only the Worker communicates with Twilio, the translation service and restaurant data providers. No provider tokens in Vite variables.
- **src/mocks** uses Mock Service Worker for HTTP and a deterministic event generator behind the same stream interface. Fail production builds if mocks are enabled.

Serve dist with Worker assets and SPA fallback for navigation. Route /api/* to the Worker before static fallback. Include manifest, standalone display, maskable icons and theme colour. Cache versioned static assets only. Never cache private API responses or queue calls or publishing for offline replay. Defer app updates until a call finishes.

## Proposed Worker contract

Base path **/api/v1**. Use JSON over same-origin HTTPS, opaque IDs, UTC ISO timestamps and BCP 47 language tags. Use secure HttpOnly SameSite cookies and CSRF protection for writes. Enforce ownership, consent eligibility and rate limits on the server. These endpoints are specifications for the integration team.

| Method and path | Request and result |
|---|---|
| POST /restaurants/search | Query, city or coordinates, topics and cursor → branch cards and next cursor |
| GET /restaurants/:id | Branch, time zone, call availability, website evidence and public reports |
| POST /restaurants/:id/checks | Start check → 202. Refetch branch with backoff until resolved |
| GET /session | User or guest, active call ID, languages, call permissions |
| POST /calls | Branch ID, spoken and reading locales, selected question IDs and optional custom question → 201 with call ID and state |
| GET /calls and GET /calls/:id | Owner history or snapshot with state, last sequence, available captions, findings and revision |
| GET /calls/:id/events | Authenticated server-sent events. Resume with Last-Event-ID or after query parameter |
| POST /calls/:id/follow-ups | Text and client message ID → accepted message ID |
| POST /calls/:id/end | Request hang-up → 202. Reconcile with snapshot |
| POST /calls/:id/preview | Finding IDs and revision → sanitised public report and expiring preview ID |
| POST /reports | Preview ID → published report ID. Reject stale previews |
| DELETE /reports/:id | Owner withdrawal → 204 |
| DELETE /calls/:id | Owner deletes an ended call and everything from it → 204 (see SPEC 12.8) |
| DELETE /account | Delete the account and sign out → 204 (see SPEC 12.8) |

Use an Idempotency-Key per call, follow-up, hang-up and publish intent. Reuse it for retries of the same intent only. On 401 ask for sign-in, on 403 explain unavailable actions, on 409 refresh the resource, on 429 show Retry-After. For ambiguous network failures reconcile before retry. Render remote strings as text and accept only vetted HTTPS evidence links. Exclude locations, needs, captions and question text from telemetry. Clear private caches on logout.

### Types for the stream and evidence

```typescript
type Finding = {
  id: string
  questionId: string
  status: 'answered' | 'unsure' | 'not_asked' | 'no_answer'
  text: string
  caveats: string[]
  source: 'website' | 'staff' | 'community'
  observedAt: string
  sourceUrl?: string
  eligibleForSharing: boolean
}
type CallState = 'queued' | 'ringing' | 'connected' | 'ending'
  | 'summarising' | 'complete' | 'busy' | 'no_answer'
  | 'declined' | 'failed' | 'cancelled'
type CallEvent = { callId: string, seq: number, at: string } & (
  | { type: 'state', state: CallState }
  | { type: 'caption', utteranceId: string, final: boolean,
      speaker: 'staff' | 'assistant', original: string,
      translated?: string }
  | { type: 'message', messageId: string,
      status: 'accepted' | 'spoken' | 'failed' }
  | { type: 'finding', finding: Finding }
)
```

Ignore events for other calls and duplicate sequence numbers. On a gap, reload the snapshot and resume after its last sequence. Close the stream on unmount or terminal status. Refetch summary on completion. If streaming fails, poll the snapshot every five seconds while the call is active. Announce delayed captions.

## Acceptance plan

Use Vitest and Testing Library for reducers and controls. Use Playwright with axe-core for route tests. Document manual VoiceOver/Safari and TalkBack/Chrome results separately.

1. **Lisbon fixture** — Deny location, type Lisbon, choose Casa Lima and open the allergen PDF. Select peanuts, shared equipment, allergen menu, step-free entrance and toilet. Confirm Portuguese speech with English captions. Double-tap Start. Expect one simulated call.
2. **Accessible live flow** — Complete the journey with sound disabled and a keyboard. Type a fryer question. Simulate a dropped stream, duplicates and a page reload. Expect a single follow-up, restored captions and a reachable End button.
3. **Evidence** — Show peanuts in desserts, staff unsure about shared equipment, menu available on request, step-free entrance and no accessible toilet. Preserve uncertainty in preview. A missing website and an unanswered call produce no negative claims.
4. **Sharing** — Keep private sends no publish request. Select access findings only. Check the public branch as a second user. Expect exactly those findings and no private data. Withdraw and confirm removal. Expired previews require review again.
5. **Resilience** — Exercise busy, declined, end during ringing, lost connectivity during hang-up, unauthorised deep links and changed branch evidence. No mutation may replay on refresh.
6. **Release** — Test 320, 390, 768 and 1440px widths, long translations, zoom, keyboard focus and screen-reader announcements. Verify direct route reloads and offline messaging. Keep initial route JS below 200 KB gzip as a target. Lazy-load secondary routes and images.

Deliver source, lockfile, fixture instructions, environment template without secrets and scripts for dev, typecheck, lint, test, e2e and build. Document remaining backend dependencies. Keep real telephony disabled until the backend confirms supported destinations, disclosure and consent handling, retention rules and spending limits.
