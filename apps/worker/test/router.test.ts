import { ErrorResponseSchema } from '@callahead/contract'
import { describe, expect, it } from 'vitest'
import type { Env } from '../src/env'
import worker from '../src/index'

// Stand-in for the static files service.
const env = { ASSETS: { fetch: async () => new Response('the app') } } as unknown as Env
const ctx = {} as ExecutionContext
const get = (path: string) =>
  worker.fetch(new Request(`https://example.test${path}`) as Parameters<typeof worker.fetch>[0], env, ctx)

describe('front door', () => {
  it('serves the app for page addresses', async () => {
    expect(await (await get('/calls/c1/live')).text()).toBe('the app')
  })

  it('answers unknown API routes with the contract error shape, not the app', async () => {
    const response = await get('/api/v1/nope')
    expect(response.status).toBe(404)
    expect(ErrorResponseSchema.safeParse(await response.json()).success).toBe(true)
  })

  it('never serves the app to Twilio', async () => {
    expect((await get('/twilio/voice/c1')).status).toBe(404)
  })
})
