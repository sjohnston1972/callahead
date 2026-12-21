import type { Env } from '../env'
import { Failure, hash } from './common'

// Keep only aggregate counters when a diner deletes calls.
export const sameMailbox = 'user_id IN (SELECT id FROM users WHERE mailbox=(SELECT mailbox FROM users WHERE id=?))'
export const removed = '(SELECT coalesce(sum(count),0) FROM rate_limits WHERE key=? AND window_start>=?)'
export const globalKey = 'calls:global'
export const demoKey = 'calls:demo'
export const testKey = 'calls:test'

export async function mailboxKey(env: Env, user: string | null) {
  const mailbox = await env.DB.prepare('SELECT mailbox FROM users WHERE id=?').bind(user).first<string>('mailbox')
  if (!mailbox || !env.SESSION_SECRET) throw new Failure('internal')
  return hash(JSON.stringify([env.SESSION_SECRET, 'calls', mailbox]))
}
