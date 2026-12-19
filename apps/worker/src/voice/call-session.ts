// One CallSession exists per phone call and holds that call's state.
// Milestone V1 fills this in.
import type { Env } from '../env'

export class CallSession implements DurableObject {
  constructor(
    protected readonly ctx: DurableObjectState,
    protected readonly env: Env,
  ) {}

  async fetch(_request: Request): Promise<Response> {
    return new Response('Not implemented', { status: 501 })
  }
}
