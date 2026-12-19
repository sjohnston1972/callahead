import type { Topic } from '@callahead/contract'
import {
  createContext,
  useCallback,
  useContext,
  useRef,
  useState,
  type MutableRefObject,
  type ReactNode,
} from 'react'

export type LocationSelection =
  | { mode: 'city'; city: string }
  | { mode: 'coordinates'; latitude: number; longitude: number }

export interface ExploreState {
  location: LocationSelection
  query: string
  topics: Topic[]
  /** True once the user explicitly changed topics on Explore (changes stay temporary). */
  topicsCustomised: boolean
}

interface ExploreStateContextValue {
  state: ExploreState
  setLocation: (location: LocationSelection) => void
  setQuery: (query: string) => void
  setTopics: (topics: Topic[]) => void
  /** Applies saved preference needs as a starting point without marking them customised. */
  seedTopicsFromPreferences: (topics: readonly Topic[]) => void
  removeTopic: (topic: Topic) => void
  clearFilters: () => void
  /** Clears private filters (topics and search query) on sign out. */
  resetPrivateExploreState: () => void
  scrollYRef: MutableRefObject<number>
}

const INITIAL_STATE: ExploreState = {
  location: { mode: 'city', city: 'Lisbon' },
  query: '',
  topics: [],
  topicsCustomised: false,
}

const ExploreStateContext = createContext<ExploreStateContextValue | null>(null)

export function ExploreStateProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<ExploreState>(INITIAL_STATE)
  const scrollYRef = useRef<number>(0)

  const setLocation = useCallback(
    (location: LocationSelection) => setState((prev) => ({ ...prev, location })),
    [],
  )

  const setQuery = useCallback(
    (query: string) => setState((prev) => ({ ...prev, query })),
    [],
  )

  const setTopics = useCallback(
    (topics: Topic[]) =>
      setState((prev) => ({ ...prev, topics: [...topics], topicsCustomised: true })),
    [],
  )

  const seedTopicsFromPreferences = useCallback((topics: readonly Topic[]) => {
    setState((prev) => ({
      ...prev,
      topics: [...topics],
      topicsCustomised: false,
    }))
  }, [])

  const removeTopic = useCallback(
    (topic: Topic) =>
      setState((prev) => ({
        ...prev,
        topics: prev.topics.filter((t) => t !== topic),
        topicsCustomised: true,
      })),
    [],
  )

  const clearFilters = useCallback(
    () =>
      setState((prev) => ({
        ...prev,
        query: '',
        topics: [],
        topicsCustomised: true,
      })),
    [],
  )

  const resetPrivateExploreState = useCallback(() => {
    setState((prev) => ({
      ...prev,
      query: '',
      topics: [],
      topicsCustomised: false,
    }))
  }, [])

  return (
    <ExploreStateContext.Provider
      value={{
        state,
        setLocation,
        setQuery,
        setTopics,
        seedTopicsFromPreferences,
        removeTopic,
        clearFilters,
        resetPrivateExploreState,
        scrollYRef,
      }}
    >
      {children}
    </ExploreStateContext.Provider>
  )
}

export function useExploreState(): ExploreStateContextValue {
  const ctx = useContext(ExploreStateContext)
  if (!ctx) {
    throw new Error('useExploreState must be used within ExploreStateProvider')
  }
  return ctx
}
