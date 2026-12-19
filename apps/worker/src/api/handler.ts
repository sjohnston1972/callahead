import {
  API_BASE, CSRF_HEADER, DemoCodeRequestSchema, MagicLinkRequestSchema,
  SearchRequestSchema
} from '@callahead/contract'
import { z } from 'zod'
import type { Env } from '../env'
import { confirmation, current, demoLogin, logout, magic, session, verify } from './auth'
import { Failure, input, limit, logUnexpected } from './common'
import { photo, search } from './places'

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
  if (!bytes && (path === '/auth/logout' || path === '/auth/verify')) return {}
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
  return [...start, ...zeros, ...end].slice(0, 4).join(':') + '::/64'
}

export async function handleApi(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
  let route = '/unknown'
  try {
    const url = new URL(request.url)
    if (!url.pathname.startsWith(API_BASE + '/')) throw new Failure('not_found')
    const path = url.pathname.slice(API_BASE.length)
    const ip = visitor(request)
    const origin = request.headers.get('Origin')
    if (request.method === 'GET') {
      if (path === '/session') {
        route = '/session'
        return await session(env, await current(request, env), ip)
      }
      const ref = /^\/photos\/([^/]+)$/.exec(path)?.[1]
      if (ref) {
        route = '/photos/:ref'
        await limit(env, 'photos', ip, 120, 60)
        return await photo(env, input(z.string().max(16000), ref))
      }
    }
    if (path === '/auth/verify' && ['GET', 'POST'].includes(request.method)) {
      route = '/auth/verify'
      if (request.method === 'POST' && origin !== url.origin) throw new Failure('not_allowed')
      const token = input(z.string().regex(/^[a-f0-9]{64}$/), url.searchParams.get('token'))
      if (request.method === 'GET') return confirmation()
      await readBody(request, path)
      return await verify(env, await current(request, env), token, url.origin)
    }
    const writes = ['/auth/magic-link', '/auth/demo-code', '/auth/logout', '/restaurants/search']
    if (request.method !== 'POST' || !writes.includes(path))
      throw new Failure('not_found')
    route = path
    const old = await current(request, env)
    if (!old || request.headers.get(CSRF_HEADER) !== old.csrf_token || (origin !== null && origin !== url.origin))
      throw new Failure('not_allowed')
    const body = await readBody(request, path)
    switch (path) {
      case '/auth/magic-link': return await magic(env, ip, input(MagicLinkRequestSchema, body))
      case '/auth/demo-code': return await demoLogin(env, old, ip, input(DemoCodeRequestSchema, body).code)
      case '/auth/logout': return await logout(env, old)
      default: return await search(env, ip, input(SearchRequestSchema, body))
    }
  } catch (error) {
    if (error instanceof Failure) return error.response()
    logUnexpected(route, error)
    return new Failure('internal').response()
  }
}
