import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { msw } from 'msw/vite'
import { defineConfig, loadEnv } from 'vite'

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, '.')
  const useMocks = env.VITE_USE_MOCKS === 'true'

  if (command === 'build' && useMocks) {
    throw new Error(
      'Production build aborted: VITE_USE_MOCKS=true is not allowed in production builds.',
    )
  }

  return {
    plugins: [
      react(),
      tailwindcss(),
      // Serve /mockServiceWorker.js only in dev when mocks are explicitly enabled.
      // Never include it in production builds so the worker file cannot reach dist/.
      ...(command === 'serve' && useMocks ? [msw({ mode: 'worker-only' })] : []),
    ],
  }
})
