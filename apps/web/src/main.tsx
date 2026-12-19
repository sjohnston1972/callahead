import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import { App } from './app/App'

async function enableMocksIfConfigured(): Promise<void> {
  const g = globalThis as { __CALLAHEAD_DISABLE_MSW__?: boolean }
  if (
    import.meta.env.DEV &&
    import.meta.env.VITE_USE_MOCKS === 'true' &&
    g.__CALLAHEAD_DISABLE_MSW__ !== true
  ) {
    const { worker } = await import('./mocks/browser')
    await worker.start({
      quiet: true,
      onUnhandledFrame: 'bypass',
      serviceWorker: {
        url: '/mockServiceWorker.js',
      },
    })
  }
}

async function bootstrap(): Promise<void> {
  await enableMocksIfConfigured()

  const root = document.getElementById('root')
  if (!root) throw new Error('Missing #root element')

  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
}

void bootstrap()
