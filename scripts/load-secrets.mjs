// Copies the secrets the Worker needs from .env to Cloudflare. Run by Steven:
//   node scripts/load-secrets.mjs <path to .env>
// It prints names only, never values. Cloudflare and GitHub keys are not sent.
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseEnv } from 'node:util'

const envFile = resolve(process.argv[2] ?? '.env')
if (!existsSync(envFile)) throw new Error(`No file at ${envFile}`)

// Make the random ones once and keep them in .env.
let text = readFileSync(envFile, 'utf8')
for (const name of ['SESSION_SECRET', 'DEV_TOOLS_KEY']) {
  if (parseEnv(text)[name]) continue
  const line = `${text.endsWith('\n') ? '' : '\n'}${name}=${randomBytes(32).toString('hex')}\n`
  appendFileSync(envFile, line)
  text += line
  console.log(`Made a new ${name} and saved it in .env`)
}

const env = parseEnv(text)
const required = [
  'TWILIO_ACCOUNT_SID',
  'TWILIO_AUTH_TOKEN',
  'TWILIO_FROM_NUMBER',
  'ANTHROPIC_API_KEY',
  'GOOGLE_PLACES_API_KEY',
  'RESEND_API_KEY',
  'SESSION_SECRET',
  'DEV_TOOLS_KEY',
  'DEV_CALL_NUMBER',
]
const missing = required.filter((name) => !env[name])
if (missing.length) {
  console.error(`Nothing sent. Missing from .env: ${missing.join(', ')}`)
  process.exit(1)
}
if (!/^\+[1-9]\d{7,14}$/.test(env.DEV_CALL_NUMBER)) {
  console.error('Nothing sent. DEV_CALL_NUMBER must look like +447700900123, with no spaces.')
  process.exit(1)
}

const secrets = Object.fromEntries(required.map((name) => [name, env[name]]))
if (env.DEMO_ACCESS_CODE) secrets.DEMO_ACCESS_CODE = env.DEMO_ACCESS_CODE
const worker = join(dirname(fileURLToPath(import.meta.url)), '..', 'apps', 'worker')
// Secrets go through standard input, so they never appear in a command line or a file.
const result = spawnSync('npx wrangler secret bulk', {
  cwd: worker,
  shell: true,
  input: JSON.stringify(secrets),
  stdio: ['pipe', 'inherit', 'inherit'],
  env: {
    ...process.env,
    CLOUDFLARE_API_TOKEN: env.CLOUDFLARE_API_TOKEN,
    CLOUDFLARE_ACCOUNT_ID: env.CLOUDFLARE_ACCOUNT_ID,
  },
})
console.log(result.status === 0 ? `Sent: ${Object.keys(secrets).join(', ')}` : 'Sending failed. See the message above.')
process.exit(result.status ?? 1)
