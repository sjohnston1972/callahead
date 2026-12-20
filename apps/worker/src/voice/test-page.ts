// The developer page. At /dev/call-test: start a call to our own test phone and watch it live, or read the call log.
// At /dev/call-log: only the call log, which stays when test calls are switched off. Plain on purpose.
import { TOPICS } from '@callahead/contract'

const DEFAULT_TOPICS = ['peanuts', 'cross_contact', 'allergen_menu', 'step_free_route', 'accessible_toilet']

/** `logOnly`: show only the call log. */
export function testPage(logOnly: boolean): Response {
  const nonce = crypto.randomUUID()
  const topics = Object.entries(TOPICS)
    .map(([id, { label }]) => {
      const checked = DEFAULT_TOPICS.includes(id) ? ' checked' : ''
      return `<label><input type="checkbox" name="topic" value="${id}"${checked}> ${label}</label>`
    })
    .join('')
  const html = `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>CallAhead call test</title>
<style nonce="${nonce}">
  :root { color-scheme: light }
  body { font: 18px/1.5 system-ui, sans-serif; margin: 0 auto; padding: 16px; max-width: 1100px; background: #fff9f1; color: #102a2a }
  h1 { font-size: 1.6rem } h2 { font-size: 1.15rem; margin: 0 0 8px }
  button, input[type=text], input[type=password], select { font: inherit; min-height: 48px; padding: 8px 16px; border-radius: 12px; border: 1px solid #54706b; background: #fff; color: inherit }
  button { background: #005e53; color: #fff; font-weight: 700; cursor: pointer }
  button.stop { background: #8a1c1c } button:disabled { background: #6b7a78; cursor: default }
  :focus-visible { outline: 3px solid #102a2a; outline-offset: 2px }
  input[type=text] { width: 100%; box-sizing: border-box }
  .topics { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 4px; margin: 8px 0 }
  .card { background: #fff; border: 1px solid #d8c9b6; border-radius: 16px; padding: 16px; margin: 16px 0 }
  .columns { display: grid; gap: 16px } @media (min-width: 800px) { .columns { grid-template-columns: 3fr 2fr } }
  .columns .card { margin: 0 }
  #status { font-weight: 700; font-size: 1.15rem }
  #captions, #findings, #messages { list-style: none; margin: 0; padding: 0 }
  #captions { max-height: 55vh; overflow-y: auto }
  #captions li, #findings li { padding: 8px 12px; margin: 8px 0; border-radius: 12px; background: #f6efe4 }
  #captions li.staff { background: #e0f2ec } #captions li.live { opacity: .7 }
  .who { display: block; font-size: .85rem; font-weight: 700 }
  .tabs[hidden] { display: none } .tabs { display: flex; gap: 8px; margin: 16px 0 } .tabs button { background: #fff; color: inherit } .tabs button[aria-selected=true] { background: #005e53; color: #fff }
  #calls { list-style: none; margin: 0; padding: 0 } #calls button { width: 100%; text-align: left; background: #f6efe4; color: inherit; font-weight: 400; margin: 4px 0 }
  #calls button[aria-current=true] { outline: 3px solid #005e53 }
  table { border-collapse: collapse; width: 100% } td { padding: 4px 8px; vertical-align: top; border-top: 1px solid #eadfce } td:first-child { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums }
  tr.staff { background: #e0f2ec } tr.technical { color: #54706b; font-size: .85rem } .hide-technical tr.technical { display: none }
  form { margin: 0 } .row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; margin-top: 8px }
</style>
</head>
<body>
<h1>CallAhead ${logOnly ? 'call log' : 'call test'}</h1>
<p id="key-row"><label>Developer key<br><input type="password" id="key" autocomplete="off"></label></p>
<div class="tabs" role="tablist"${logOnly ? ' hidden' : ''}>
  <button role="tab" id="tab-make" aria-controls="make" aria-selected="true">Make a call</button>
  <button role="tab" id="tab-log" aria-controls="log" aria-selected="false">Call log</button>
</div>

<section id="log" role="tabpanel" aria-labelledby="tab-log" hidden>
  <p>The newest 40 calls of the last 30 days: demo calls by judges, and tests with your phone or the robot. Pick one to read it.</p>
  <div class="row"><button id="refresh">Refresh</button><label><input type="checkbox" id="technical"> Show technical lines</label></div>
  <p id="log-status" role="status"></p>
  <div class="columns">
    <section class="card"><h2>Calls</h2><ul id="calls"></ul></section>
    <section class="card"><h2 id="log-title">No call picked</h2><p id="log-summary"></p><ul id="log-findings"></ul><table><tbody id="lines" class="hide-technical"></tbody></table></section>
  </div>
</section>

<div id="make" role="tabpanel" aria-labelledby="tab-make">
<p>This rings your own test phone. Answer it and play the restaurant.</p>

<form id="setup" class="card">
  <fieldset><legend>Questions to ask</legend><div class="topics">${topics}</div></fieldset>
  <p><label>Your own question (optional)<br><input type="text" id="custom" maxlength="300"></label></p>
  <p><label>Language of the call (you read English)<br>
    <select id="spoken"><option value="en-GB">English</option><option value="pt-PT">Portuguese</option><option value="es-ES">Spanish</option><option value="fr-FR">French</option></select></label></p>
  <p><label>Calling for a customer who<br>
    <select id="introduce"><option value="cannot_phone">can't make phone calls</option><option value="language_barrier">doesn't speak the language</option><option value="">(say nothing)</option></select></label></p>
  <button id="start">Ring my phone</button>
</form>

<p id="status" role="status">Not started</p>

<form id="ask" class="card" hidden>
  <label for="question">Type a question now, and the agent will ask it</label>
  <input type="text" id="question" maxlength="300" autocomplete="off" placeholder="Do you use a separate fryer?">
  <div class="row"><button id="send" disabled>Send question</button><button type="button" id="end" class="stop" disabled>End call</button></div>
  <ul id="messages"></ul>
</form>

<div class="columns">
  <section class="card"><h2>Live captions</h2><ul id="captions"></ul></section>
  <section class="card"><h2>Answers</h2><ul id="findings"></ul><p id="summary"></p></section>
</div>
</div>

<script type="module" nonce="${nonce}">
const labels = ${JSON.stringify(Object.fromEntries(Object.entries(TOPICS).map(([id, { label }]) => [id, label])))}
const $ = (id) => document.getElementById(id)
// The key can arrive after the # in the address, which browsers never send to a server.
let key = new URLSearchParams(location.hash.slice(1)).get('key') ?? sessionStorage.getItem('key') ?? ''
history.replaceState(null, '', location.pathname)
if (key) { sessionStorage.setItem('key', key); $('key-row').hidden = true }
let callId, lastSeq = 0, finished = true
const done = ['complete', 'busy', 'no_answer', 'declined', 'failed', 'cancelled']
const api = (path, options = {}) => fetch('/dev/' + path, { ...options, headers: { Authorization: 'Bearer ' + key } })

// Every row is made with textContent, so words from the call can never run as code.
function row(list, id, className, title, text) {
  let item = document.getElementById(id)
  if (!item) { item = document.createElement('li'); item.id = id; list.append(item) }
  const who = document.createElement('span'); who.className = 'who'; who.textContent = title
  item.className = className; item.replaceChildren(who, text)
  return item
}

function showFinding(f, list = $('findings'), prefix = 'f-') {
  row(list, prefix + f.id, '', (labels[f.topic] ?? 'Your question') + ': ' + f.status.replace('_', ' ') + ', need met: ' + f.value,
    [f.text, ...f.caveats.map((c) => 'Note: ' + c)].join(' '))
}

let pending = {}
const messageStatus = {}

function show(event) {
  lastSeq = event.seq
  if (event.type === 'state') {
    $('status').textContent = event.state.replace('_', ' ') + (event.statusDetail ? ': ' + event.statusDetail : '') + (event.scheduledFor ? ' at ' + new Date(event.scheduledFor).toLocaleString('en-GB') : '')
    const live = event.state === 'connected'
    $('send').disabled = !live
    $('end').disabled = !(live || event.state === 'queued' || event.state === 'ringing')
    if (done.includes(event.state)) { finished = true; $('start').disabled = false; $('setup').hidden = false; showSummary() }
  } else if (event.type === 'caption') {
    row($('captions'), 'c-' + event.utteranceId, event.speaker + (event.final ? '' : ' live'),
      (event.speaker === 'staff' ? 'Restaurant' : 'CallAhead') + ({ pending: ' (translating)', uncertain: ' (translation may be wrong)', failed: ' (could not translate)' }[event.translationStatus] ?? ''),
      event.translated ? event.translated + '  [' + event.original + ']' : event.original)
    $('captions').scrollTop = $('captions').scrollHeight // moves the list only, never the page
  } else if (event.type === 'finding') {
    showFinding(event.finding)
  } else if (event.type === 'message') {
    messageStatus[event.messageId] = event.status // it can arrive before the reply to our request
    const item = document.getElementById('m-' + event.messageId)
    if (item) item.querySelector('.who').textContent = event.status
  }
}

async function showSummary() {
  const id = callId
  const reply = await api('calls/' + id).catch(() => undefined)
  const end = reply?.ok ? await reply.json().catch(() => undefined) : undefined
  if (id !== callId) return // another call has started since
  if (!end) {
    // Answers that we cannot check must not stay on the page.
    $('findings').replaceChildren()
    $('summary').textContent = 'Could not load the checked answers.'
    return
  }
  $('summary').textContent = end.summaryText ?? ''
  // Only checked answers stay on the page.
  $('findings').replaceChildren()
  end.findings.forEach((finding) => showFinding(finding))
}

async function follow() {
  while (!finished) {
    try {
      const reply = await api('calls/' + callId + '/events?after=' + lastSeq)
      const reader = reply.body.pipeThrough(new TextDecoderStream()).getReader()
      let text = ''
      for (;;) {
        const { done: ended, value } = await reader.read()
        if (ended) break
        text += value
        const events = text.split('\\n\\n'); text = events.pop()
        for (const event of events) {
          const data = event.split('\\n').find((line) => line.startsWith('data: '))
          if (data) show(JSON.parse(data.slice(6)))
        }
        if (finished) { reader.cancel(); break }
      }
    } catch { $('status').textContent = 'Reconnecting...' }
    if (!finished) await new Promise((resolve) => setTimeout(resolve, 1000))
  }
}

function readKey() {
  if (!key) { key = $('key').value.trim(); if (key) sessionStorage.setItem('key', key) }
}
function refuseKey() { key = ''; sessionStorage.removeItem('key'); $('key-row').hidden = false }

// ---------- Call log ----------

function pickTab(name) {
  for (const tab of ['make', 'log']) { $(tab).hidden = tab !== name; $('tab-' + tab).setAttribute('aria-selected', tab === name) }
  if (name === 'log') loadCalls()
}
$('tab-make').addEventListener('click', () => pickTab('make'))
$('tab-log').addEventListener('click', () => pickTab('log'))
$('refresh').addEventListener('click', loadCalls)
$('technical').addEventListener('change', () => $('lines').classList.toggle('hide-technical', !$('technical').checked))

const seconds = (call) => call.startedAt && call.endedAt ? ', ' + Math.round((Date.parse(call.endedAt) - Date.parse(call.startedAt)) / 1000) + ' s' : ''

async function loadCalls() {
  readKey()
  $('log-status').textContent = 'Loading...'
  const reply = await api('calls').catch(() => undefined)
  if (reply?.status === 404) refuseKey()
  if (!reply?.ok) { $('log-status').textContent = reply?.status === 404 ? 'Enter the developer key above, then press Refresh.' : 'Could not load the calls. Press Refresh to try again.'; return }
  const { calls } = await reply.json()
  $('key-row').hidden = true
  $('log-status').textContent = calls.length ? '' : 'No calls yet.'
  $('calls').replaceChildren(...calls.map((call) => {
    const item = document.createElement('li'), button = document.createElement('button')
    button.textContent = new Date(call.at).toLocaleString('en-GB') + ' | ' + call.who + ' | ' + call.state.replace('_', ' ') + seconds(call)
    button.addEventListener('click', () => openCall(call, button))
    item.append(button)
    return item
  }))
}

let opened
async function openCall(call, button) {
  opened = call.id
  for (const other of $('calls').querySelectorAll('button')) other.removeAttribute('aria-current')
  button.setAttribute('aria-current', 'true')
  $('log-title').textContent = button.textContent
  $('lines').replaceChildren(); $('log-findings').replaceChildren(); $('log-summary').textContent = 'Loading...'
  const reply = await api('calls/' + call.id).catch(() => undefined)
  const log = reply?.ok ? await reply.json() : undefined
  if (opened !== call.id) return // another one was picked since
  $('log-summary').textContent = log ? log.summaryText ?? '' : 'This log could not be loaded, or has been deleted.'
  if (!log) return
  log.findings.forEach((finding) => showFinding(finding, $('log-findings'), 'lf-'))
  const start = log.timeline[0]?.at
  $('lines').replaceChildren(...log.timeline.map(({ at, event, text }) => {
    const line = document.createElement('tr')
    const spoken = event === 'said' ? 'CallAhead' : event.startsWith('heard') && event.endsWith('final') ? 'Restaurant' : ''
    line.className = spoken === 'Restaurant' ? 'staff' : spoken || /^(tool|pressed|answered|hung up|failed|interrupted)/.test(event) ? '' : 'technical'
    for (const words of [((at - start) / 1000).toFixed(1), spoken || event, text ?? '']) {
      const cell = document.createElement('td'); cell.textContent = words; line.append(cell)
    }
    return line
  }))
}

$('setup').addEventListener('submit', async (submit) => {
  submit.preventDefault()
  readKey()
  const plan = { spokenLang: $('spoken').value, readingLang: 'en-GB',
    questionIds: [...document.querySelectorAll('[name=topic]:checked')].map((box) => box.value),
    customQuestion: $('custom').value.trim() || undefined, introduceAs: $('introduce').value || undefined }
  $('start').disabled = true; $('status').textContent = 'Starting...'
  const reply = await api('calls', { method: 'POST', body: JSON.stringify(plan) })
  if (!reply.ok) {
    if (reply.status === 404) refuseKey()
    $('status').textContent = reply.status === 404 ? 'That key was not accepted.' : 'Could not start: ' + (await reply.text())
    $('start').disabled = false
    return
  }
  for (const id of ['captions', 'findings', 'messages', 'summary']) $(id).replaceChildren()
  // During the call, the question box takes the place of the form, so it is always in view.
  $('setup').hidden = true; $('ask').hidden = false
  callId = (await reply.json()).callId; lastSeq = 0; finished = false
  follow()
})

$('ask').addEventListener('submit', async (submit) => {
  submit.preventDefault()
  const text = $('question').value.trim()
  if (!text || $('send').disabled) return
  if (text !== pending.text) pending = { text, id: crypto.randomUUID() } // a retry keeps its ID
  $('send').disabled = true
  try {
    const reply = await api('calls/' + callId + '/messages', { method: 'POST', body: JSON.stringify({ clientMessageId: pending.id, text }) })
    if (!reply.ok) { $('status').textContent = await reply.text(); return }
    const { messageId, status } = await reply.json()
    row($('messages'), 'm-' + messageId, '', messageStatus[messageId] ?? status, text)
    pending = {}
    if ($('question').value.trim() === text) $('question').value = ''
  } catch { $('status').textContent = 'Not sent. Try again.' } finally { $('send').disabled = finished }
})
$('end').addEventListener('click', () => api('calls/' + callId + '/end', { method: 'POST' }))
if (${logOnly}) pickTab('log')
</script>
</body>
</html>`
  return new Response(html, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': `default-src 'none'; connect-src 'self'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    },
  })
}
