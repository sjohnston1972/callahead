import { createServer } from 'vite'

interface NodeLikeProcess {
  env: Record<string, string | undefined>
}

/**
 * Starts the Vite dev server with VITE_USE_MOCKS=true before Playwright runs,
 * and closes it cleanly via Vite's JS API when the run finishes (avoiding
 * Windows shell/taskkill hangs on teardown).
 */
export default async function globalSetup(): Promise<() => Promise<void>> {
  const nodeProcess = (globalThis as { process?: NodeLikeProcess }).process
  if (nodeProcess) {
    nodeProcess.env.VITE_USE_MOCKS = 'true'
  }

  const server = await createServer({
    root: '.',
    server: {
      host: '127.0.0.1',
      port: 4173,
      strictPort: true,
    },
  })

  await server.listen()

  return async () => {
    await server.close()
  }
}
