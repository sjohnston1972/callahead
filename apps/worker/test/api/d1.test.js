import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SessionResponseSchema, SearchResponseSchema, ErrorResponseSchema } from '@callahead/contract'
import { handleApi } from '../../src/api/handler'
import { cleanupExpired } from '../../src/api/cleanup'
import { current, idempotencyOwner } from '../../src/api/auth'
import { Failure, idempotent } from '../../src/api/common'

// Only adapt D1's calling convention. All statements run on SQLite.
function adapter(sql) {
  return {
    prepare(query) {
      const stmt = sql.prepare(query)
      return {
        bind(...values) {
          return {
            first(column) {
              const row = stmt.get(...values)
              return (column ? row?.[column] : row) ?? null
            },
            all: () => ({ results: stmt.all(...values) }),
            run: () => stmt.run(...values),
          }
        },
      }
    },
    batch(statements) {
      sql.exec('BEGIN')
      try {
        const results = statements.map(stmt => stmt.all())
        sql.exec('COMMIT')
        return results
      } catch (error) {
        sql.exec('ROLLBACK')
        throw error
      }
    },
  }
}

const origin = 'https://example.test'
let sql, env, remote, guest
function request(path, headers = {}, body, method = 'GET') {
  return handleApi(new Request(origin + '/api/v1' + path, { method, headers, body }), env, {})
}
const cookie = r => r.headers.get('set-cookie').split(';')[0]
async function session(value) {
  const response = await request('/session', value ? { Cookie: value } : {})
  const data = SessionResponseSchema.parse(await response.json())
  return { data, headers: { Cookie: value ?? cookie(response), 'X-CSRF-Token': data.csrfToken } }
}
function post(path, data, headers = guest.headers) {
  return request(path, { 'Content-Type': 'application/json', ...headers }, JSON.stringify(data), 'POST')
}
beforeEach(async () => {
  remote = vi.fn(async () => Response.json({}))
  // Cloudflare refuses redirect: 'error', although Node accepts it. Behave like Cloudflare.
  vi.stubGlobal('fetch', async (url, init) => {
    if (init?.redirect === 'error') throw new TypeError("Cloudflare does not support redirect: 'error'")
    return remote(url, init)
  })
  sql = new DatabaseSync(':memory:')
  sql.exec('PRAGMA foreign_keys = ON')
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const dir = new URL('../../migrations/', import.meta.url)
  for (const file of readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) {
    sql.exec(readFileSync(new URL(file, dir), 'utf8'))
  }
  env = {
    DB: adapter(sql), SESSION_SECRET: 'test', APP_HOST: 'example.test', MAIL_FROM: 'test@example.test',
    DEMO_ACCESS_CODE: 'correct', SUPPORTED_LANGUAGES: 'pt-PT,en-GB', REAL_CALLS_ENABLED: 'false',
    USER_CALLS_PER_DAY: '3', USER_CALLS_PER_MONTH: '10', GLOBAL_CALLS_PER_DAY: '30', DEMO_CALLS_PER_DAY: '50'
  }
  guest = await session()
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  sql.close()
})

it('sets a host cookie, stores only its hash and rejects missing or incorrect CSRF and foreign origins', async () => {
  expect(guest.data.calling).toEqual({ allowed: false, quota: null, reason: 'calls_disabled' })
  expect(guest.headers.Cookie).toMatch(/^__Host-callahead=[a-f0-9]{64}$/)
  expect(sql.prepare('SELECT id_hash FROM sessions').get().id_hash).not.toBe(guest.headers.Cookie.split('=')[1])
  expect((await request('/session')).headers.get('Set-Cookie')).toContain('Path=/; HttpOnly; Secure; SameSite=Lax')
  for (const headers of [{ Cookie: guest.headers.Cookie }, { ...guest.headers, 'X-CSRF-Token': 'wrong' },
  { ...guest.headers, Origin: 'https://other.test' }]) {
    const response = await post('/auth/logout', {}, headers)
    expect(response.status).toBe(403)
    ErrorResponseSchema.parse(await response.json())
  }
  expect((await request('/auth/demo-code', guest.headers, '{}', 'POST')).status).toBe(400)
  expect((await post('/auth/demo-code', { code: 'correct', extra: 'x'.repeat(65536) })).status).toBe(400)
})

const email = 'guest@example.test'
async function link() {
  expect((await post('/auth/magic-link', { email, returnTo: '/saved' })).status).toBe(202)
  const mail = JSON.parse(remote.mock.lastCall[1].body)
  const url = mail.text.match(/https:\/\/\S+/)[0]
  expect(mail.html).toContain(url)
  return url.slice((origin + '/api/v1').length)
}
const submit = path => request(path, {
  Cookie: guest.headers.Cookie, Origin: origin,
  'Content-Type': 'application/x-www-form-urlencoded'
}, '', 'POST')

it('rejects external return paths and never consumes a token on GET, rotates session on POST exactly once', async () => {
  for (const returnTo of ['//evil.test', '/\\evil.test', 'https://evil.test']) {
    expect((await post('/auth/magic-link', { email, returnTo })).status).toBe(400)
  }
  const path = await link()
  const page = await request(path)
  expect(page.headers.get('Referrer-Policy')).toBe('same-origin')
  expect(page.headers.get('Content-Security-Policy')).toContain("default-src 'none'")
  expect(await page.text()).toContain('<button')
  expect(sql.prepare('SELECT used_at FROM sign_in_tokens').get().used_at).toBeNull()
  for (const headers of [{}, { Origin: 'null' }, { Origin: 'https://other.test' }]) {
    expect((await request(path, headers, '', 'POST')).status).toBe(403)
  }
  const responses = await Promise.all([submit(path), submit(path)])
  expect(responses.map(r => r.status).sort()).toEqual([303, 403])
  await expiredPage(responses.find(r => r.status === 403))
  const success = responses.find(r => r.status === 303)
  expect(success.headers.get('Location')).toBe(origin + '/saved')
  expect(cookie(success)).not.toBe(guest.headers.Cookie)
  expect((await post('/auth/logout', {})).status).toBe(403)
  const logged = await session(cookie(success))
  expect(logged.data.csrfToken).not.toBe(guest.data.csrfToken)
  expect(logged.data.user.email).toBe(email)
  sql.exec("INSERT INTO venues(id,created_at) VALUES('v','now')")
  sql.prepare("INSERT INTO calls(id,user_id,venue_id,state) VALUES('c',?,'v','queued')").run(logged.data.user.id)
  env.REAL_CALLS_ENABLED = 'true'
  env.USER_CALLS_PER_DAY = '1'
  expect((await session(cookie(success))).data).toMatchObject({
    activeCallId: 'c',
    calling: { reason: 'quota_reached', quota: { usedToday: 1, usedThisMonth: 1 } }
  })
  expect((await post('/auth/logout', {}, logged.headers)).headers.get('Set-Cookie')).toContain('Max-Age=0')
  expect((await session(cookie(success))).data.user).toBeNull()
})

async function expiredPage(response) {
  expect(response.status).toBe(403)
  expect(response.headers.get('content-type')).toContain('text/html')
  const html = await response.text()
  expect(html).toContain('<h1>')
  expect(html).toContain('expired or was already used')
  expect(html).toContain('href="/sign-in"')
}

it('rejects expired tokens and limits by hashed identity', async () => {
  const path = await link()
  sql.exec("UPDATE sign_in_tokens SET expires_at='2000-01-01T00:00:00Z'")
  await expiredPage(await submit(path))
  await expiredPage(await submit('/auth/verify?token=' + '0'.repeat(64)))
  await link()
  await link()
  const limited = await post('/auth/magic-link', { email })
  expect(limited.status).toBe(429)
  expect(Number(limited.headers.get('Retry-After'))).toBeGreaterThan(0)
  for (const row of sql.prepare('SELECT key FROM rate_limits').all()) expect(row.key).toHaveLength(44)
})

it('refuses bad or unset demo codes, shares one user and isolates demo sessions', async () => {
  const login = (code, headers) => post('/auth/demo-code', { code }, headers)
  expect((await login('wrong')).status).toBe(403)
  env.DEMO_ACCESS_CODE = ''
  expect((await login('wrong')).status).toBe(403)
  expect((await login('  ')).status).toBe(400)
  env.DEMO_ACCESS_CODE = ' correct\n'
  const first = await session(cookie(await login('correct')))
  expect(first.data.user.isDemo).toBe(true)
  expect(first.data.calling).toMatchObject({ allowed: false, reason: 'calls_disabled' })
  expect(first.data.csrfToken).not.toBe(guest.data.csrfToken)
  sql.exec("INSERT INTO venues(id,created_at) VALUES('v','now')")
  sql.exec(`INSERT INTO calls(id,user_id,venue_id,state,is_demo,session_id)
    SELECT 'demo',user_id,'v','connected',1,id_hash FROM sessions WHERE user_id IS NOT NULL`)
  const second = await session(cookie(await login('correct', (await session()).headers)))
  expect(second.data.user).toEqual(first.data.user)
  expect(second.data.activeCallId).toBeNull()
  expect((await session(first.headers.Cookie)).data.activeCallId).toBe('demo')
  const action = vi.fn(async () => Response.json(action.mock.calls.length))
  for (const judge of [first, second]) {
    const record = await current(new Request(origin, { headers: judge.headers }), env)
    const owner = idempotencyOwner(record)
    expect(owner).toBe('demo:' + record.id_hash)
    await idempotent(env.DB, owner, '/calls', 'same', action)
  }
  expect(action).toHaveBeenCalledTimes(2)
  expect((await post('/auth/logout', {}, first.headers)).status).toBe(204)
  expect(sql.prepare('SELECT session_id FROM calls').get()).toEqual({ session_id: null })
})

it('reserves a key across concurrent actions and replays only within user, route and 24 hours', async () => {
  sql.exec("INSERT INTO users(id) VALUES ('a'),('b')")
  const action = vi.fn(async () => {
    await new Promise(resolve => setTimeout(resolve, 35))
    return Response.json({ n: action.mock.calls.length }, { status: 201, headers: { Location: '/calls' } })
  })
  const run = (user = 'a', route = '/calls') => idempotent(env.DB, user, route, 'same', action)
  const pair = await Promise.all([run(), run()])
  expect(action).toHaveBeenCalledTimes(1)
  for (const res of [...pair, await run()]) {
    expect(res.status).toBe(201)
    expect(res.headers.get('Location')).toBe('/calls')
    expect(await res.json()).toEqual({ n: 1 })
  }
  expect(await (await run('b')).json()).toEqual({ n: 2 })
  expect(await (await run('a', '/publish')).json()).toEqual({ n: 3 })
  sql.exec("UPDATE idempotency_keys SET created_at='2000-01-01T00:00:00Z'")
  expect(await (await run()).json()).toEqual({ n: 4 })
})

const place = {
  id: 'google_private', displayName: { text: 'Cafe' }, location: { latitude: 1, longitude: 2 },
  addressComponents: [{ types: ['country'], shortText: 'PT' }], timeZone: { id: 'Europe/Lisbon' },
  accessibilityOptions: { wheelchairAccessibleEntrance: true },
  photos: [{ name: 'places/google_private/photos/p', authorAttributions: [{ displayName: 'A B' }] }]
}
async function search(topics = [], options = { city: 'Lisbon' }) {
  remote.mockResolvedValueOnce(Response.json({ places: [place], nextPageToken: 'private-token' }))
  const response = await post('/restaurants/search', { ...options, topics })
  const data = SearchResponseSchema.parse(await response.json())
  expect(JSON.stringify(data)).not.toContain('google_private')
  return data
}

it('uses only published evidence, excludes no, requires unanimous yes across all topics', async () => {
  const topics = ['step_free_route', 'milk']
  const first = (await search(topics)).results[0]
  expect(first).toMatchObject({ filterResult: 'unknown', websiteStatus: 'not_checked' })
  expect(first.distanceMetres).toBeUndefined()
  expect(sql.prepare('SELECT * FROM venues').get()).toMatchObject({ timezone: 'Europe/Lisbon', default_spoken_lang: 'pt-PT' })
  expect(sql.prepare('SELECT * FROM website_checks').all()).toHaveLength(0)
  sql.exec("INSERT INTO users(id) VALUES('u')")
  sql.prepare("INSERT INTO website_checks(id,venue_id,status) VALUES('w',?,'guide_found')").run(first.id)
  sql.prepare("INSERT INTO calls(id,user_id,venue_id,state) VALUES('c','u',?,'complete')").run(first.id)
  function publish(id, topic, value) {
    const findings = [{ topic, value, status: value === 'unknown' ? 'unsure' : 'answered', text: 'answer', caveats: [] }]
    sql.prepare(`INSERT INTO reports(id,venue_id,user_id,call_id,published_json,published_at)
      VALUES(?,?,'u','c',?,?)`).run(id, first.id, JSON.stringify({ findings }), new Date().toISOString())
  }
  publish('1', 'milk', 'yes')
  expect((await search(topics)).results[0]).toMatchObject({ id: first.id, filterResult: 'unknown', websiteStatus: 'guide_found' })
  publish('2', 'step_free_route', 'no')
  expect((await search(topics)).results).toHaveLength(0)
  publish('unsure', 'step_free_route', 'unknown')
  expect((await search(topics)).results).toHaveLength(0)
  publish('3', 'step_free_route', 'yes')
  expect((await search(topics)).results[0].filterResult).toBe('unknown')
  sql.exec("UPDATE reports SET withdrawn_at='now' WHERE id='2'")
  expect((await search(topics)).results[0].filterResult).toBe('unknown')
  sql.exec("UPDATE reports SET published_at=NULL WHERE id='unsure'")
  sql.exec("UPDATE website_checks SET checked_at='2026-01-01'")
  sql.prepare("INSERT INTO website_checks(id,venue_id,status) VALUES('new',?,'checking')").run(first.id)
  expect((await search(topics)).results[0].websiteStatus).toBe('checking')
  expect((await search(topics)).results[0].filterResult).toBe('match')
  publish('4', 'milk', 'partial')
  expect((await search(topics)).results[0].filterResult).toBe('unknown')
})

it('protects cursors and photos, credits authors, refuses non-images and provider failures', async () => {
  const options = { coordinates: place.location }
  const { results, nextCursor } = await search([], options)
  expect(results[0].distanceMetres).toBe(0)
  expect(remote.mock.lastCall[1].headers['X-Goog-FieldMask']).toContain('places.photos')
  const path = '/photos/' + results[0].photo.ref
  expect((await request(path + 'x')).status).toBe(400)
  expect((await post('/restaurants/search', { ...options, cursor: nextCursor + 'x' })).status).toBe(400)
  expect(remote).toHaveBeenCalledTimes(1)
  await search([], { ...options, cursor: nextCursor })
  expect(JSON.parse(remote.mock.lastCall[1].body).pageToken).toBe('private-token')
  remote.mockResolvedValueOnce(new Response('image', { headers: { 'Content-Type': 'image/jpeg' } }))
  const image = await request(path)
  expect(image.status).toBe(200)
  expect(decodeURIComponent(image.headers.get('X-Photo-Attribution'))).toContain('A B')
  expect((await request(path)).status).toBe(500)
  remote.mockResolvedValueOnce(new Response('private failure', { status: 503 }))
  const failure = await post('/restaurants/search', options)
  expect(failure.status).toBe(500)
  expect(ErrorResponseSchema.parse(await failure.json()).error.code).toBe('internal')
})

it('atomically enforces the IP limit across different addresses', async () => {
  const responses = await Promise.all(Array.from({ length: 12 }, (_, i) =>
    post('/auth/magic-link', { email: 'user' + i + '@example.test' }, { ...guest.headers, 'CF-Connecting-IP': '192.0.2.1' })))
  expect(responses.filter(r => r.status === 202)).toHaveLength(10)
  expect(responses.filter(r => r.status === 429)).toHaveLength(2)
  expect(remote).toHaveBeenCalledTimes(10)
  expect(sql.prepare('SELECT max(count) AS n FROM rate_limits').get().n).toBe(12)
})

it('replays empty and unsuccessful responses without executing the action again', async () => {
  sql.exec("INSERT INTO users(id) VALUES('a')")
  for (const status of [204, 409]) {
    const action = vi.fn(async () => new Response(null, { status }))
    for (let i = 0; i < 2; i++) {
      const result = await idempotent(env.DB, 'a', '/calls', String(status), action)
      expect(result.status).toBe(status)
      expect(result.body).toBeNull()
    }
    expect(action).toHaveBeenCalledTimes(1)
  }
})

it('never forwards the Places key to an image host and refuses arbitrary redirects', async () => {
  env.GOOGLE_PLACES_API_KEY = 'fake'
  const path = '/photos/' + (await search()).results[0].photo.ref
  remote.mockResolvedValueOnce(Response.redirect('https://evil.test/photo'))
  expect((await request(path)).status).toBe(500)
  expect(remote).toHaveBeenCalledTimes(2)
  remote.mockResolvedValueOnce(Response.redirect('https://lh3.googleusercontent.com/photo'))
  remote.mockResolvedValueOnce(new Response('image', { headers: { 'Content-Type': 'image/png' } }))
  expect((await request(path)).status).toBe(200)
  expect(remote.mock.lastCall).toEqual(['https://lh3.googleusercontent.com/photo', { redirect: 'manual' }])
})

it('accepts longer Google tokens, extra fields and protocol-relative credits', async () => {
  const author = { displayName: 'A', uri: '//example.test/a' }
  const photos = [{ ...place.photos[0], authorAttributions: [author] }]
  for (const size of [848, 4096]) {
    const nextPageToken = 'a'.repeat(size)
    remote.mockResolvedValueOnce(Response.json({ places: [{ ...place, photos }], nextPageToken, extra: true }))
    const response = await post('/restaurants/search', { city: 'Lisbon', topics: [] })
    const { results, nextCursor } = SearchResponseSchema.parse(await response.json())
    expect(results[0].photo.attributions[0].url).toBe('https://example.test/a')
    const count = remote.mock.calls.length
    for (const [city, cursor] of [['Porto', nextCursor], ['Lisbon', results[0].photo.ref]]) {
      expect((await post('/restaurants/search', { city, cursor, topics: [] })).status).toBe(400)
    }
    expect(remote).toHaveBeenCalledTimes(count)
    await search([], { city: 'Lisbon', cursor: nextCursor })
    expect(JSON.parse(remote.mock.lastCall[1].body).pageToken).toBe(nextPageToken)
  }
})

it('releases known refusals and temporary responses but keeps uncertain reservations', async () => {
  const run = action => idempotent(env.DB, 'owner', '/calls', 'same', action)
  const rows = () => sql.prepare('SELECT response_json FROM idempotency_keys').all()
  await expect(run(async () => { throw new Failure('not_allowed') })).rejects.toBeInstanceOf(Failure)
  expect(rows()).toEqual([])
  for (const status of [429, 503]) {
    expect((await run(async () => new Response(null, { status }))).status).toBe(status)
    expect(rows()).toEqual([])
  }
  await expect(run(async () => { throw new Error('uncertain') })).rejects.toThrow('uncertain')
  expect(rows()).toEqual([{ response_json: null }])
})

it('checks for completion after the last wait', async () => {
  vi.useFakeTimers()
  const action = vi.fn(async () => {
    await new Promise(resolve => setTimeout(resolve, 2400))
    return Response.json('done')
  })
  const run = () => idempotent(env.DB, 'a', '/calls', 'same', action)
  const pair = Promise.all([run(), run()])
  await vi.advanceTimersByTimeAsync(2540)
  expect(await (await pair)[1].json()).toBe('done')
  expect(action).toHaveBeenCalledTimes(1)
})

it('isolates ordinary users and counts UTC days, months and the shared daily cap', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-05-12T12:00:00Z'))
  env.REAL_CALLS_ENABLED = 'true'
  guest = await session()
  const other = await session()
  sql.exec(`INSERT INTO users(id,email) VALUES('a','a@example.test'),('b','b@example.test');
    INSERT INTO venues(id,created_at) VALUES('v','now');
    INSERT INTO calls(id,user_id,venue_id,state,created_at,idempotency_key) VALUES
      ('active','a','v','connected','2026-05-12T00:00:00Z','same'),
      ('yesterday','a','v','complete','2026-05-11T23:59:59Z',NULL),
      ('old','a','v','complete','2026-04-30T23:59:59Z',NULL),
      ('other','b','v','complete','2026-05-12T01:00:00Z','same')`)
  for (const [id, user] of [['a', guest], ['b', other]]) {
    sql.prepare('UPDATE sessions SET user_id=? WHERE csrf_token=?').run(id, user.data.csrfToken)
    expect(idempotencyOwner(await current(new Request(origin, { headers: user.headers }), env))).toBe(id)
    expect((await session(user.headers.Cookie)).data).toMatchObject({
      activeCallId: id === 'a' ? 'active' : null,
      calling: { allowed: true, quota: { usedToday: 1, usedThisMonth: id === 'a' ? 2 : 1 } },
    })
  }
  env.GLOBAL_CALLS_PER_DAY = '2'
  expect((await session(other.headers.Cookie)).data.calling.reason).toBe('daily_cap_reached')
})

const address = ip => ({ 'CF-Connecting-IP': ip })

it('limits new guests per IPv6 /64 for one hour and leaves existing sessions alone', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-05-01T00:00:00Z'))
  guest = await session()
  const network = address('2001:db8::1')
  for (let i = 0; i < 60; i++) expect((await request('/session', network)).status).toBe(200)
  expect((await request('/session', address('2001:0db8:0:0:1234::2'))).status).toBe(429)
  expect((await request('/session', { ...guest.headers, ...network })).headers.has('Set-Cookie')).toBe(false)
  expect((await request('/session', address('2001:db8:0:1::1'))).status).toBe(200)
  vi.setSystemTime(Date.now() + 3600000)
  expect((await request('/session', network)).status).toBe(200)
})

it('limits demo attempts only on the offending network', async () => {
  const attempt = (ip, code) => post('/auth/demo-code', { code }, { ...guest.headers, ...address(ip) })
  for (let i = 0; i < 5; i++) expect((await attempt('::1', 'wrong')).status).toBe(403)
  expect((await attempt('::2', 'correct')).status).toBe(429)
  expect((await attempt('192.0.2.1', 'correct')).status).toBe(204)
})

it('limits photos per minute and expires references after one day', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const now = Date.now()
  const path = '/photos/' + (await search()).results[0].photo.ref
  remote.mockImplementation(async () => new Response('x', { headers: { 'Content-Type': 'image/png' } }))
  for (let i = 0; i < 120; i++) expect((await request(path)).status).toBe(200)
  expect((await request(path)).status).toBe(429)
  expect((await request(path, address('192.0.2.1'))).status).toBe(200)
  vi.setSystemTime(now + 60000)
  expect((await request(path)).status).toBe(200)
  vi.setSystemTime(now + 86400000)
  expect((await request(path)).status).toBe(400)
  expect(remote).toHaveBeenCalledTimes(123)
})

it('removes only expired data from all five tables', async () => {
  sql.exec(`INSERT INTO users(id) VALUES('u');
    INSERT INTO venues(id,created_at) VALUES('v','now');
    INSERT INTO calls(id,user_id,venue_id,state) VALUES('c','u','v','complete');
    INSERT INTO report_previews(id,call_id,user_id,expires_at) VALUES
      ('old','c','u','2000'),('live','c','u','2099');
    INSERT INTO sessions VALUES('old',NULL,'csrf','1999','2000');
    INSERT INTO sign_in_tokens VALUES('old','a@example.test','/','2000',NULL);
    INSERT INTO idempotency_keys(key,owner,route,created_at) VALUES('old','u','/','2000');
    INSERT INTO rate_limits VALUES('old','1999','2000',1)`)
  await link()
  await idempotent(env.DB, 'u', '/', 'live', async () => Response.json({}))
  await cleanupExpired(env)
  for (const table of ['sessions', 'sign_in_tokens', 'rate_limits', 'report_previews', 'idempotency_keys']) {
    const rows = sql.prepare('SELECT * FROM ' + table).all()
    expect(rows).toHaveLength(table === 'rate_limits' ? 3 : 1)
    expect(JSON.stringify(rows)).not.toContain('"old"')
  }
  expect(sql.prepare("PRAGMA index_info('previews_expiry')").get().name).toBe('expires_at')
})

it('cancels unused bodies and logs only status or route and class', async () => {
  for (const method of ['log', 'warn', 'info', 'debug']) vi.spyOn(console, method).mockImplementation(() => {})
  const path = '/photos/' + (await search()).results[0].photo.ref
  const canceled = vi.fn()
  function reply(status, headers) {
    const stream = new ReadableStream({ cancel: canceled })
    remote.mockResolvedValueOnce(new Response(stream, { status, headers }))
  }
  reply(200)
  await link()
  reply(422)
  await link()
  remote.mockRejectedValueOnce(new TypeError(email))
  await link()
  reply(503)
  await post('/restaurants/search', { city: 'Lisbon', query: 'private', topics: ['milk'] })
  reply(302, { Location: 'https://lh3.googleusercontent.com/image' })
  reply(404)
  await request(path)
  reply(200)
  await request(path)
  remote.mockRejectedValueOnce(new Error(path))
  await request(path)
  expect(canceled).toHaveBeenCalledTimes(6)
  expect(console.error.mock.calls).toEqual([
    ['Resend', 422], ['/auth/magic-link', 'TypeError'], ['Google', 503],
    ['Google', 404], ['/photos/:ref', 'Error'],
  ])
  for (const method of ['log', 'warn', 'info', 'debug']) expect(console[method]).not.toHaveBeenCalled()
})

it('copes with gaps in real Google data, but never reports a bad answer as no results', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const good = { id: 'p1', displayName: { text: 'Good' }, addressComponents: [{ longText: 'No types here' }] }
  remote.mockResolvedValueOnce(Response.json({ places: [good, { id: 'p2' }] }))
  const some = await post('/restaurants/search', { city: 'Lisbon' })
  expect((await some.json()).results.map(r => r.name)).toEqual(['Good'])
  expect(log.mock.calls).toEqual([['Google places skipped', 1]])
  remote.mockResolvedValueOnce(Response.json({ places: [{ id: 'p2' }] }))
  expect((await post('/restaurants/search', { city: 'Lisbon' })).status).toBe(500)
  remote.mockResolvedValueOnce(Response.json({}))
  expect((await (await post('/restaurants/search', { city: 'Lisbon' })).json()).results).toEqual([])
  log.mockRestore()
})
