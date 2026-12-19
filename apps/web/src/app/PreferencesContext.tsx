import type { Preferences, Topic } from '@callahead/contract'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
  type ReactNode,
} from 'react'
import { getPreferences, getSessionScope, queryKeys, useSessionQuery } from '../api'

export const DISPLAY_PREFERENCES_STORAGE_KEY = 'callahead.displayPreferences.v1'

export interface DisplayPreferences {
  textSize: Preferences['textSize']
  contrast: Preferences['contrast']
}

export const DEFAULT_DISPLAY_PREFERENCES: DisplayPreferences = {
  textSize: 'standard',
  contrast: 'standard',
}

function isValidTextSize(value: unknown): value is Preferences['textSize'] {
  return value === 'standard' || value === 'large' || value === 'extra_large'
}

function isValidContrast(value: unknown): value is Preferences['contrast'] {
  return value === 'standard' || value === 'high'
}

/**
 * Reads browser-only display settings (text size and contrast).
 * Health/allergy needs are NEVER stored in localStorage.
 */
export function readDisplayPreferences(): DisplayPreferences {
  try {
    const raw = window.localStorage.getItem(DISPLAY_PREFERENCES_STORAGE_KEY)
    if (!raw) return DEFAULT_DISPLAY_PREFERENCES
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) return DEFAULT_DISPLAY_PREFERENCES
    const record = parsed as Record<string, unknown>
    return {
      textSize: isValidTextSize(record.textSize) ? record.textSize : 'standard',
      contrast: isValidContrast(record.contrast) ? record.contrast : 'standard',
    }
  } catch {
    return DEFAULT_DISPLAY_PREFERENCES
  }
}

export function writeDisplayPreferences(prefs: DisplayPreferences): void {
  try {
    // Store ONLY textSize and contrast; never store needs, languages, or account data.
    window.localStorage.setItem(
      DISPLAY_PREFERENCES_STORAGE_KEY,
      JSON.stringify({
        textSize: prefs.textSize,
        contrast: prefs.contrast,
      }),
    )
  } catch {
    // Ignore storage failures (for example in private browsing modes).
  }
}

export function applyDisplayPreferencesToDocument(prefs: DisplayPreferences): void {
  if (typeof document === 'undefined') return
  document.documentElement.dataset.textSize = prefs.textSize
  document.documentElement.dataset.contrast = prefs.contrast
}

interface PreferencesContextValue {
  displayPrefs: DisplayPreferences
  setDisplayPrefs: (patch: Partial<DisplayPreferences>) => void
  resetDisplayPrefs: () => void
  preferences: Preferences | null
  savedNeeds: readonly Topic[]
  isLoadingPreferences: boolean
  preferencesError: unknown
  refetchPreferences: () => Promise<unknown>
  setServerPreferencesCache: (prefs: Preferences) => void
}

const PreferencesContext = createContext<PreferencesContextValue | null>(null)

export function PreferencesProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient()
  const sessionQuery = useSessionQuery()
  const userId = sessionQuery.data?.user?.id ?? null
  const sessionScope = getSessionScope(sessionQuery.data)
  const isSignedIn = Boolean(userId)

  const [displayPrefs, setDisplayPrefsState] = useState<DisplayPreferences>(() =>
    readDisplayPreferences(),
  )

  useLayoutEffect(() => {
    applyDisplayPreferencesToDocument(displayPrefs)
  }, [displayPrefs])

  const preferencesQuery = useQuery({
    queryKey: isSignedIn ? queryKeys.preferences(sessionScope) : ['guest', 'preferences-disabled'],
    queryFn: ({ signal }) => getPreferences(signal),
    enabled: isSignedIn,
    staleTime: 60_000,
  })

  // When a signed-in user's saved preferences load from the server, apply their display
  // settings globally and sync the local display cache to avoid any flash on future loads.
  const serverPrefs = isSignedIn ? (preferencesQuery.data ?? null) : null
  useEffect(() => {
    if (!serverPrefs) return
    const next: DisplayPreferences = {
      textSize: serverPrefs.textSize,
      contrast: serverPrefs.contrast,
    }
    setDisplayPrefsState((prev) => {
      if (prev.textSize === next.textSize && prev.contrast === next.contrast) {
        return prev
      }
      return next
    })
    applyDisplayPreferencesToDocument(next)
    writeDisplayPreferences(next)
  }, [serverPrefs])

  const setDisplayPrefs = useCallback((patch: Partial<DisplayPreferences>) => {
    setDisplayPrefsState((prev) => {
      const next: DisplayPreferences = {
        textSize: patch.textSize ?? prev.textSize,
        contrast: patch.contrast ?? prev.contrast,
      }
      applyDisplayPreferencesToDocument(next)
      writeDisplayPreferences(next)
      return next
    })
  }, [])

  const resetDisplayPrefs = useCallback(() => {
    setDisplayPrefsState(DEFAULT_DISPLAY_PREFERENCES)
    applyDisplayPreferencesToDocument(DEFAULT_DISPLAY_PREFERENCES)
    writeDisplayPreferences(DEFAULT_DISPLAY_PREFERENCES)
  }, [])

  const setServerPreferencesCache = useCallback(
    (prefs: Preferences) => {
      if (isSignedIn) {
        queryClient.setQueryData(queryKeys.preferences(sessionScope), prefs)
      }
      const nextDisplay: DisplayPreferences = {
        textSize: prefs.textSize,
        contrast: prefs.contrast,
      }
      setDisplayPrefsState(nextDisplay)
      applyDisplayPreferencesToDocument(nextDisplay)
      writeDisplayPreferences(nextDisplay)
    },
    [isSignedIn, queryClient, sessionScope],
  )

  const refetchPreferences = useCallback(async () => {
    if (!userId) return
    await preferencesQuery.refetch()
  }, [preferencesQuery, userId])

  return (
    <PreferencesContext.Provider
      value={{
        displayPrefs,
        setDisplayPrefs,
        resetDisplayPrefs,
        preferences: serverPrefs,
        savedNeeds: serverPrefs?.needs ?? [],
        isLoadingPreferences: Boolean(userId) && preferencesQuery.isPending,
        preferencesError: userId ? preferencesQuery.error : null,
        refetchPreferences,
        setServerPreferencesCache,
      }}
    >
      {children}
    </PreferencesContext.Provider>
  )
}

export function usePreferences(): PreferencesContextValue {
  const ctx = useContext(PreferencesContext)
  if (!ctx) {
    throw new Error('usePreferences must be used within PreferencesProvider')
  }
  return ctx
}
