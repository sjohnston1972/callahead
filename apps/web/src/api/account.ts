import {
  DemoCodeRequestSchema,
  LocalPathSchema,
  MagicLinkRequestSchema,
  PreferencesSchema,
  type DemoCodeRequest,
  type MagicLinkRequest,
  type Preferences,
} from '@callahead/contract'
import { apiRequest, apiRequestVoid, setCsrfToken } from './client'

export const DEFAULT_PREFERENCES: Preferences = {
  needs: [],
  spokenLang: null,
  readingLang: 'en-GB',
  textSize: 'standard',
  contrast: 'standard',
}

/** Validates a candidate local returnTo path; falls back to '/' for unsafe or external values. */
export function parseReturnTo(raw: string | null | undefined): string {
  if (!raw) return '/'
  const parsed = LocalPathSchema.safeParse(raw)
  if (!parsed.success) return '/'
  // Avoid redirecting back to /sign-in itself.
  if (parsed.data === '/sign-in' || parsed.data.startsWith('/sign-in?')) return '/'
  return parsed.data
}

/** Builds a /sign-in URL carrying a validated local returnTo path (never private query params). */
export function buildSignInPath(currentPath?: string): string {
  if (!currentPath) return '/sign-in'
  const safe = parseReturnTo(currentPath)
  if (safe === '/') return '/sign-in'
  return `/sign-in?returnTo=${encodeURIComponent(safe)}`
}

export async function requestMagicLink(
  request: MagicLinkRequest,
  signal?: AbortSignal,
): Promise<void> {
  const validated = MagicLinkRequestSchema.parse(request)
  await apiRequestVoid('/auth/magic-link', {
    method: 'POST',
    body: validated,
    signal,
  })
}

export async function logout(signal?: AbortSignal): Promise<void> {
  await apiRequestVoid('/auth/logout', {
    method: 'POST',
    signal,
  })
  // Clear CSRF token only after the server acknowledges logout so failed attempts can retry cleanly.
  setCsrfToken(null)
}

export async function deleteAccount(signal?: AbortSignal): Promise<void> {
  await apiRequestVoid('/account', {
    method: 'DELETE',
    signal,
  })
  setCsrfToken(null)
}

export async function submitDemoCode(
  request: DemoCodeRequest,
  signal?: AbortSignal,
): Promise<void> {
  const validated = DemoCodeRequestSchema.parse(request)
  await apiRequestVoid('/auth/demo-code', {
    method: 'POST',
    body: validated,
    signal,
  })
}

export async function getPreferences(signal?: AbortSignal): Promise<Preferences> {
  return apiRequest('/preferences', {
    method: 'GET',
    schema: PreferencesSchema,
    signal,
  })
}

export async function savePreferences(
  preferences: Preferences,
  signal?: AbortSignal,
): Promise<Preferences> {
  const validated = PreferencesSchema.parse(preferences)
  return apiRequest('/preferences', {
    method: 'PUT',
    body: validated,
    schema: PreferencesSchema,
    signal,
  })
}
