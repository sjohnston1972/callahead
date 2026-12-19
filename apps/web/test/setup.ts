import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, vi } from 'vitest'
import { setCsrfToken } from '../src/api'
import { resetMockState } from '../src/mocks/handlers'
import { server } from '../src/mocks/server'

beforeAll(() => {
  Object.defineProperty(window, 'scrollTo', {
    configurable: true,
    writable: true,
    value: vi.fn(),
  })
  server.listen({ onUnhandledFrame: 'error' })
})

afterEach(() => {
  cleanup()
  server.resetHandlers()
  resetMockState()
  setCsrfToken(null)
  window.localStorage.clear()
})

afterAll(() => {
  server.close()
})
