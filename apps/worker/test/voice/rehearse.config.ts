import { defineConfig } from 'vitest/config'

// Kept out of the normal test run, because it uses the real Claude and costs money.
export default defineConfig({ test: { include: ['test/voice/rehearse.ts'], silent: false, disableConsoleIntercept: true } })
