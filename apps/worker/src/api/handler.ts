// Track D starts here: every /api/v1 route outside the live call.
import type { ErrorResponse } from '@callahead/contract'
import type { Env } from '../env'

export async function handleApi(_request: Request, _env: Env, _ctx: ExecutionContext): Promise<Response> {
  const body: ErrorResponse = { error: { code: 'not_found', message: 'Not found' } }
  return Response.json(body, { status: 404 })
}
