import {
  API_BASE, CSRF_HEADER, DemoCodeRequestSchema, MagicLinkRequestSchema,
  SearchRequestSchema, CorrectionRequestSchema, IdSchema, PublishResponseSchema
} from '@callahead/contract'
import { z } from 'zod'
import { testId, testPhone } from '../test-restaurant'
import type { Env } from '../env'
import { confirmation, current, demoLogin, idempotencyOwner, logout, magic, session, verify } from './auth'
import { audience, dailyLimit, Failure, idempotent, input, limit, logUnexpected } from './common'
import { photo, search } from './places'
import { branch, check, correct } from './branch'
import { erase } from './erase'
import { admit } from './admission'
import { answerBooking } from './bookings'
import { end, events, followUp, history, ownedCall, snapshot } from './calls'
import { preview, publish, withdraw } from './reports'
import { preferences } from './preferences'

async function privateRoute(request: Request, env: Env, path: string, ip: string) {
  const s = await current(request, env)
  if (!s?.user_id) throw new Failure('sign_in_required')
  const user = s.user_id
  const method = request.method
  const url = new URL(request.url)
  const origin = request.headers.get('Origin')
  if (method !== 'GET' && (request.headers.get(CSRF_HEADER) !== s.csrf_token || (origin && origin !== url.origin)))
    throw new Failure('not_allowed')
  if (method === 'DELETE' && path === '/account') {
    if (s.is_demo) throw new Failure('not_allowed')
    await erase(env, s, user)
    return logout(env, s)
  }
  const run = (action: (key: string) => Promise<Response>) => {
    const key = input(z.string().trim().min(1).max(256), request.headers.get('Idempotency-Key'))
    return idempotent(env.DB, idempotencyOwner(s), path, key, () => action(key))
  }
  if (path === '/preferences' && (method === 'GET' || method === 'PUT'))
    return preferences(env, user, s.is_demo ? s.id_hash : null, method === 'PUT' ? await readBody(request, path) : undefined)
  if (method === 'GET' && path === '/calls') return history(env, s, url.searchParams.get('cursor'), audience(ip, s))
  if (method === 'POST') {
    if (path === '/calls' || path === '/demo/calls')
      return run(async key => admit(env, s, ip, path === '/demo/calls', key, await readBody(request, path)))
    if (path === '/reports') {
      const response = await run(async () => publish(env, user, await readBody(request, path)))
      // A replay may return a cached 201 even after the owner withdrew the report.
      const { reportId } = PublishResponseSchema.parse(await response.clone().json())
      const withdrawn = await env.DB.prepare('SELECT 1 FROM reports WHERE id=? AND user_id=? AND withdrawn_at IS NOT NULL')
        .bind(reportId, user).first()
      if (withdrawn) throw new Failure('stale_preview')
      return response
    }
  }
  const report = /^\/reports\/([^/]+)$/.exec(path)
  if (method === 'DELETE' && report && !s.is_demo) return withdraw(env, user, input(IdSchema, report[1]))
  const match = /^\/calls\/([^/]+)(?:\/(events|end|follow-ups|preview|booking))?$/.exec(path)
  if (match) {
    const c = await ownedCall(env, s, input(IdSchema, match[1]))
    if (method === 'DELETE' && !match[2]) {
      await erase(env, s, user, c)
      return new Response(null, { status: 204 })
    }
    if (method === 'GET') {
      if (!match[2]) return snapshot(env, c, audience(ip, s))
      if (match[2] === 'events') return events(env, c, request)
    }
    if (method === 'POST') {
      if (match[2] === 'booking') return answerBooking(env, c.id, await readBody(request, path))
      if (match[2] === 'preview') return preview(env, c, user, await readBody(request, path))
      if (match[2] === 'follow-ups') return run(async () => followUp(env, s, c, await readBody(request, path)))
      if (match[2] === 'end') return run(() => end(env, c))
    }
  }
  throw new Failure('not_found')
}

async function readBody(request: Request, path: string) {
  const invalid = new Failure('invalid_request')
  const max = 65536
  if (Number(request.headers.get('Content-Length')) > max) throw invalid
  const reader = request.body?.getReader()
  const decoder = new TextDecoder()
  let bytes = 0
  let text = ''
  while (reader) {
    const chunk = await reader.read()
    if (chunk.done) break
    bytes += chunk.value.length
    if (bytes > max) {
      await reader.cancel()
      throw invalid
    }
    text += decoder.decode(chunk.value, { stream: true })
  }
  text += decoder.decode()
  // The confirmation form has one unnamed submit button and no form fields.
  if (!bytes && (path === '/auth/logout' || path === '/auth/verify' || path.endsWith('/checks'))) return {}
  const type = request.headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase()
  if (type !== 'application/json') throw invalid
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw invalid
  }
}

// Treat changing device addresses on the same IPv6 network as one visitor.
function visitor(request: Request) {
  const ip = request.headers.get('CF-Connecting-IP') ?? 'local'
  if (!ip.includes(':')) return ip
  if (!z.ipv6().safeParse(ip).success) return 'local'
  const address = new URL('https://[' + ip + ']').hostname.slice(1, -1)
  const [left, right] = address.split('::')
  const start = left ? left.split(':') : []
  const end = right ? right.split(':') : []
  const zeros = Array<string>(8 - start.length - end.length).fill('0')
  return [...start, ...zeros, ...end].slice(0, 3).join(':') + '::/48'
}

export async function handleApi(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  let route = '/unknown'
  try {
    const url = new URL(request.url)
    if (!url.pathname.startsWith(API_BASE + '/')) throw new Failure('not_found')
    const path = url.pathname.slice(API_BASE.length)
    const ip = visitor(request)
    if (/^\/(?:account|calls|demo\/calls|preferences|reports)(?:\/|$)/.test(path)) {
      route = '/private'
      const response = await privateRoute(request,env,path,ip)
      const headers = new Headers(response.headers)
      headers.set('Cache-Control','no-store')
      return new Response(response.body,{status:response.status,headers})
    }
    const origin = request.headers.get('Origin')
    const restaurant = /^\/restaurants\/([^/]+)(?:\/(checks|corrections))?$/.exec(path)
    // The test restaurant does not exist for anybody else.
    if (restaurant?.[1] === testId && !testPhone(env, (await current(request, env))?.user_id)) throw new Failure('not_found')
    if (request.method === 'GET') {
      if (restaurant && !restaurant[2]) {
        route = '/restaurants/:id'
        const viewer = await current(request, env)
        return await branch(env, ctx, input(IdSchema, restaurant[1]), audience(ip, viewer), viewer)
      }
      if (path === '/session') {
        route = '/session'
        return await session(env, await current(request, env), ip)
      }
      const ref = /^\/photos\/([^/]+)$/.exec(path)?.[1]
      if (ref) {
        route = '/photos/:ref'
        const viewer = audience(ip, await current(request, env))
        await limit(env, 'photos', viewer, 120, 60)
        await dailyLimit(env, 'photos', viewer)
        return await photo(env, input(z.string().max(16000), ref))
      }
    }
    if (path === '/auth/verify' && ['GET', 'POST'].includes(request.method)) {
      route = '/auth/verify'
      if (request.method === 'POST' && origin !== url.origin) throw new Failure('not_allowed')
      const token = input(z.string().regex(/^[a-f0-9]{64}$/), url.searchParams.get('token'))
      if (request.method === 'GET') return await confirmation(env, request, token)
      await readBody(request, path)
      return await verify(env, await current(request, env), token, url.origin)
    }
    const writes = ['/auth/magic-link', '/auth/demo-code', '/auth/logout', '/restaurants/search']
    if (request.method !== 'POST' || (!writes.includes(path) && !restaurant?.[2]))
      throw new Failure('not_found')
    route = restaurant?.[2] ? '/restaurants/:id/' + restaurant[2] : path
    const old = await current(request, env)
    if (!old || request.headers.get(CSRF_HEADER) !== old.csrf_token || (origin !== null && origin !== url.origin))
      throw new Failure('not_allowed')
    const body = await readBody(request, path)
    if (restaurant?.[2]) {
      const id = input(IdSchema, restaurant[1])
      if (restaurant[2] === 'checks') {
        input(z.strictObject({}), body)
        return await check(env, ctx, id, audience(ip, old))
      }
      return await correct(env, ctx, id, ip, old.user_id, input(CorrectionRequestSchema, body))
    }
    switch (path) {
      // The pool is chosen by the address the link goes to, not by who asks for it.
      case '/auth/magic-link': return await magic(env, ctx, ip, input(MagicLinkRequestSchema, body))
      case '/auth/demo-code': return await demoLogin(env, old, ip, input(DemoCodeRequestSchema, body).code)
      case '/auth/logout': return await logout(env, old)
      default: return await search(env, audience(ip, old), input(SearchRequestSchema, body), !!testPhone(env, old.user_id))
    }
  } catch (error) {
    if (error instanceof Failure) return error.response()
    logUnexpected(route, error)
    return new Failure('internal').response()
  }
}
