import {
  API_BASE, LanguageSchema, LocalPathSchema, SessionResponseSchema, type MagicLinkRequest,
  type SessionResponse
} from '@callahead/contract'
import { z } from 'zod'
import type { Env } from '../env'
import { demoLimits, dailyLimit, encoder, Failure, hash, input, iso, limit, logUnexpected, randomToken } from './common'

import { counted, mayRingRestaurants, switchedOn, testPhone } from '../test-restaurant'
import { demoKey, globalKey, mailboxKey, removed, sameMailbox } from './usage'
import { active, cutoffs } from './admission'

const cookieName = '__Host-callahead'
const lifetime = 30 * 86400
const cookie = (value: string) =>
  `${cookieName}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${value ? lifetime : 0}`

export type Session = {
  id_hash: string
  csrf_token: string
  user_id: string | null
  email: string | null
  is_demo: number | null
}

// Judges share an account, but each browser owns its own requests.
export function idempotencyOwner(session: Session) {
  if (!session.user_id) throw new Failure('not_allowed')
  return session.is_demo === 1 ? 'demo:' + session.id_hash : session.user_id
}

export async function current(request: Request, env: Env) {
  const raw = request.headers.get('Cookie')?.match(/(?:^|;\s*)__Host-callahead=([a-f0-9]{64})(?:;|$)/)?.[1]
  if (!raw) return null
  return env.DB.prepare(`SELECT id_hash,csrf_token,user_id,email,is_demo FROM sessions
    LEFT JOIN users ON users.id=user_id WHERE id_hash=? AND expires_at>?`)
    .bind(await hash(raw), iso()).first<Session>()
}

async function replace(env: Env, old: Session | null, user: string | null) {
  const raw = randomToken()
  const csrf = randomToken()
  const id = await hash(raw)
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE id_hash=?').bind(old?.id_hash ?? null),
    env.DB.prepare('INSERT INTO sessions(id_hash,user_id,csrf_token,created_at,expires_at) VALUES(?,?,?,?,?)')
      .bind(id, user, csrf, iso(), iso(Date.now() + lifetime * 1000)),
  ])
  return { csrf, headers: { 'Set-Cookie': cookie(raw), 'Cache-Control': 'no-store' } }
}

export async function session(env: Env, existing: Session | null, ip: string) {
  if (!existing) await limit(env, 'guest', ip, 60, 3600)
  const fresh = existing ? null : await replace(env, null, null)
  const demo = existing?.is_demo === 1
  const user = existing?.user_id ? { id: existing.user_id, email: existing.email, isDemo: demo } : null
  let activeCallId = null
  const calling: SessionResponse['calling'] = { allowed: false, quota: null }
  calling.bookings = env.BOOKINGS_ENABLED === 'true'
  if (!user) calling.reason = 'sign_in_required'
  if (user) {
    const today = iso().slice(0, 10)
    const month = today.slice(0, 7)
    const counts = await env.DB.prepare(`SELECT count(*) AS total,
      count(CASE WHEN created_at >= ? THEN 1 END) AS today
      FROM calls WHERE ${sameMailbox} AND is_demo=? AND ${counted} AND created_at>=? AND (?=0 OR session_id=?)`)
      .bind(today, user.id, Number(demo), month, Number(demo), existing?.id_hash ?? null)
      .first<{ total: number; today: number }>()
    if (!counts) throw new Failure('internal')
    if (!demo) {
      const key = await mailboxKey(env, user.id)
      const past = await env.DB.prepare(`SELECT ${removed} AS today, ${removed} AS total`)
        .bind(key, today, key, month).first<{ today: number; total: number }>()
      counts.today += past?.today ?? 0
      counts.total += past?.total ?? 0
    }
    const dailyLimit = demo ? demoLimits(env).perDay : Number(env.USER_CALLS_PER_DAY)
    const year = Number(month.slice(0, 4))
    const monthNumber = Number(month.slice(5))
    const daysInMonth = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate()
    const monthlyLimit = demo ? dailyLimit * daysInMonth : Number(env.USER_CALLS_PER_MONTH)
    calling.quota = { usedToday: counts.today, usedThisMonth: counts.total, dailyLimit, monthlyLimit }
    const global = await env.DB.prepare(`SELECT count(*) + ${removed} AS n FROM calls WHERE is_demo=? AND ${counted} AND created_at>=?`)
      .bind(demo ? demoKey : globalKey, today, Number(demo), today).first<number>('n')
    if (!demo && (counts.today >= dailyLimit || counts.total >= monthlyLimit)) calling.reason = 'quota_reached'
    else if ((global ?? 0) >= (demo ? demoLimits(env).perDay : Number(env.GLOBAL_CALLS_PER_DAY)))
      calling.reason = 'daily_cap_reached'
    // A test account can ring the test restaurant. The page of each other restaurant still says that calls are off.
    else {
      const enabled = demo ? switchedOn(env, 'demo', undefined) : mayRingRestaurants(env, user.id) || testPhone(env, user.id)
      if (!enabled) calling.reason = 'calls_disabled'
    }
    activeCallId = await env.DB.prepare(`SELECT id FROM calls WHERE user_id=? AND is_demo=?
      AND (?=0 OR session_id=?) AND ${active}
      ORDER BY created_at DESC,rowid DESC LIMIT 1`)
      .bind(user.id, Number(demo), Number(demo), existing?.id_hash ?? null, ...cutoffs(Date.now())).first<string>('id')
  }
  calling.allowed = !calling.reason
  const languages = z.array(LanguageSchema).parse(env.SUPPORTED_LANGUAGES.split(',').map(s => s.trim()))
  return Response.json(SessionResponseSchema.parse({
    csrfToken: existing?.csrf_token ?? fresh?.csrf, user, activeCallId, calling,
    languages: { spoken: languages, reading: languages },
  }), { headers: fresh?.headers ?? { 'Cache-Control': 'no-store' } })
}

export async function magic(env: Env, ctx: ExecutionContext, ip: string, data: MagicLinkRequest) {
  const email = data.email.toLowerCase()
  const path = input(LocalPathSchema.refine(s => ! /\p{Cc}/u.test(s)), data.returnTo ?? '/')
  await limit(env, 'magic-ip', ip, 10, 900)
  // Match the generated users.mailbox column.
  const [local = '', domain] = email.split('@')
  const base = local.split('+')[0] ?? ''
  const mailbox = domain === 'gmail.com' || domain === 'googlemail.com'
    ? base.replaceAll('.', '') + '@gmail.com' : base + '@' + domain
  const requester = JSON.stringify([mailbox, ip])
  const releases: Awaited<ReturnType<typeof limit>>[] = []
  try {
    releases.push(await limit(env, 'magic-email', requester, 3, 900))
    releases.push(await limit(env, 'daily-email-requester', requester, 3, 86400))
    releases.push(await limit(env, 'daily-emails-to', mailbox, 8, 86400))
    const account = await env.DB.prepare('SELECT 1 FROM users WHERE email=? AND is_demo=0').bind(email).first()
    const pool = await dailyLimit(env, 'emails', account ? 'member/' + ip : ip)
    const token = randomToken()
    await env.DB.prepare('INSERT INTO sign_in_tokens(token_hash,email,return_to,expires_at) VALUES(?,?,?,?)')
      .bind(await hash(token), email, path, iso(Date.now() + 900000)).run()
    const response = await acknowledge(token)
    ctx.waitUntil((async () => {
      if (!pool || !await sendLink(env, email, token)) await Promise.all(releases.map(release => release()))
    })())
    return response
  } catch (error) {
    await Promise.all(releases.map(release => release()))
    throw error
  }
}

async function sendLink(env: Env, email: string, token: string) {
  let accepted = false
  const link = `https://${env.APP_HOST}${API_BASE}/auth/verify?token=${token}`
  const note = 'This link expires in 15 minutes. Ignore this email if you did not request it.'
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST', redirect: 'manual',
      headers: { Authorization: 'Bearer ' + env.RESEND_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: env.MAIL_FROM, to: [email], subject: 'Sign in to CallAhead',
        text: `Sign in to CallAhead: ${link}\n\n${note}`,
        html: `<p><a href="${link}">Sign in to CallAhead</a></p><p>${note}</p>`
      }),
    })
    if (response.ok) accepted = true
    else console.error('Resend', response.status)
    await response.body?.cancel()
  } catch (error) {
    logUnexpected('/auth/magic-link', error)
    // Keep the same acknowledgement even on provider failure.
  }
  return accepted
}

async function acknowledge(token: string) {
  return new Response(null, { status: 202, headers: {
    'Cache-Control': 'no-store',
    'Set-Cookie': `__Host-signin=${await hash(token)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=900`,
  } })
}

export const policies = {
  'Content-Security-Policy': "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
}

function signInPage(title: string, content: string, status = 200) {
  const nonce = randomToken()
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${title} | CallAhead</title><style nonce="${nonce}">
    body{background:#fff9f1;color:#102a25;font:1.125rem/1.5 system-ui;margin:20px}
    main{max-width:28rem;margin:10vh auto;overflow-wrap:anywhere}
    h1{font-size:1.65rem;line-height:1.2}
    button,a{display:flex;align-items:center;justify-content:center;box-sizing:border-box;
      min-height:56px;min-width:56px;width:100%;padding:10px 20px;border:1px solid transparent;
      border-radius:14px;background:#005e53;color:white;font:inherit;font-weight:bold;
      cursor:pointer;text-decoration:none;text-align:center}
    :is(button,a):hover{background:#004940}
    :focus-visible{outline:3px solid #005e53;outline-offset:4px}
    aside{padding:16px;background:#ffe6b9;color:#703700;border-radius:16px;margin-bottom:20px}
    </style><main><strong>CallAhead</strong><h1>${title}</h1>${content}</main></html>`, {
    status, headers: { ...policies, 'Content-Type': 'text/html; charset=utf-8',
      'Referrer-Policy': status === 200 ? 'same-origin' : 'no-referrer',
      'Content-Security-Policy': policies['Content-Security-Policy'] + "; style-src 'nonce-" + nonce + "'" },
  })
}

function unavailable() {
  return signInPage('Sign-in link unavailable', `<p>This link has expired or was already used.</p>
    <a href="/sign-in">Request a new sign-in link</a>`, 403)
}

export async function confirmation(env: Env, request: Request, token: string) {
  const digest = await hash(token)
  const email = await env.DB.prepare(`SELECT email FROM sign_in_tokens
    WHERE token_hash=? AND used_at IS NULL AND expires_at>?`).bind(digest, iso()).first<string>('email')
  if (!email) return unavailable()
  const requested = request.headers.get('Cookie')?.split(';').some(c => c.trim() === '__Host-signin=' + digest)
  const account = email.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  return signInPage('Confirm sign-in', `<p>You will sign in as <strong><bdi>${account}</bdi></strong>.</p>
    ${requested ? '' : '<aside><strong>This browser did not request this link.</strong> Only continue if you requested it on another device and this is your email address. The account owner can see your calls and allergy information.</aside>'}
    <form method="post"><button type="submit">Sign in to CallAhead</button></form>`)
}

export async function verify(env: Env, old: Session | null, token: string, origin: string) {
  const now = iso()
  const row = await env.DB.prepare(`UPDATE sign_in_tokens SET used_at=?
    WHERE token_hash=? AND used_at IS NULL AND expires_at>? RETURNING email,return_to`)
    .bind(now, await hash(token), now).first<{ email: string; return_to: string }>()
  if (!row) return unavailable()
  const user = await env.DB.prepare(`INSERT INTO users(id,email,created_at) VALUES(?,?,?)
    ON CONFLICT(email) DO UPDATE SET email=excluded.email RETURNING id`)
    .bind(crypto.randomUUID(), row.email, now).first<string>('id')
  if (!user) throw new Failure('internal')
  const { headers } = await replace(env, old, user)
  return new Response(null, {
    status: 303, headers: {
      ...headers, ...policies,
      Location: new URL(LocalPathSchema.parse(row.return_to), origin).href
    }
  })
}

/** One shared account for all demo calls. */
export async function demoUser(env: Env): Promise<string> {
  const user = await env.DB.prepare(`INSERT INTO users(id,is_demo,created_at) VALUES(?,1,?)
    ON CONFLICT(is_demo) WHERE is_demo=1 DO UPDATE SET is_demo=1 RETURNING id`)
    .bind(crypto.randomUUID(), iso()).first<string>('id')
  if (!user) throw new Failure('internal')
  return user
}

export async function demoLogin(env: Env, old: Session, ip: string, code: string) {
  // Only wrong codes count, because several judges can share one address. The place is taken first and given back after a right one.
  const release = await limit(env, 'demo', ip, 5, 900)
  const expected = env.DEMO_ACCESS_CODE?.trim()
  if (!expected) throw new Failure('not_allowed')
  // Compare fixed-size MACs with the native verifier, without a string comparison.
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  const key = await crypto.subtle.importKey(
    'raw', bytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']
  )
  const mac = await crypto.subtle.sign('HMAC', key, encoder.encode(expected.toLowerCase()))
  if (!await crypto.subtle.verify('HMAC', key, mac, encoder.encode(code.trim().toLowerCase()))) throw new Failure('not_allowed')
  await release()
  const user = await demoUser(env)
  return new Response(null, { status: 204, headers: (await replace(env, old, user)).headers })
}

export async function logout(env: Env, old: Session) {
  await env.DB.prepare('DELETE FROM sessions WHERE id_hash=?').bind(old.id_hash).run()
  return new Response(null, { status: 204, headers: { 'Set-Cookie': cookie(''), 'Cache-Control': 'no-store' } })
}
