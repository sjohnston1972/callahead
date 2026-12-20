import type { Topic } from '@callahead/contract'
import type { Cuisine } from '../lib/cuisines'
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
  /** Chosen in the "Find a restaurant" steps. null means any food. */
  cuisine: Cuisine | null
  /** Set only when the diner looks for one restaurant by name. Empty otherwise. */
  name: string
  topics: Topic[]
  /** True once the user explicitly changed topics on Explore (changes stay temporary). */
  topicsCustomised: boolean
}

interface ExploreStateContextValue {
  state: ExploreState
  setLocation: (location: LocationSelection) => void
  setCuisine: (cuisine: Cuisine | null) => void
  setName: (name: string) => void
  setTopics: (topics: Topic[]) => void
  /** Applies saved preference needs as a starting point without marking them customised. */
  seedTopicsFromPreferences: (topics: readonly Topic[]) => void
  removeTopic: (topic: Topic) => void
  clearFilters: () => void
  /** Clears private filters (topics, kind of food and restaurant name) on sign out. */
  resetPrivateExploreState: () => void
  /** Goes up at every sign-out or account switch, so that open private forms can close. */
  resetCount: number
  scrollYRef: MutableRefObject<number>
}

const INITIAL_STATE: ExploreState = {
  location: { mode: 'city', city: 'Lisbon' },
  cuisine: null,
  name: '',
  topics: [],
  topicsCustomised: false,
}

const ExploreStateContext = createContext<ExploreStateContextValue | null>(null)

export function ExploreStateProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<ExploreState>(INITIAL_STATE)
  const [resetCount, setResetCount] = useState(0)
  const scrollYRef = useRef<number>(0)

  const setLocation = useCallback(
    (location: LocationSelection) => setState((prev) => ({ ...prev, location })),
    [],
  )

  const setCuisine = useCallback(
    (cuisine: Cuisine | null) => setState((prev) => ({ ...prev, cuisine })),
    [],
  )

  const setName = useCallback((name: string) => setState((prev) => ({ ...prev, name })), [])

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
        cuisine: null,
        name: '',
        topics: [],
        topicsCustomised: true,
      })),
    [],
  )

  const resetPrivateExploreState = useCallback(() => {
    scrollYRef.current = 0
    setState(INITIAL_STATE)
    setResetCount((count) => count + 1)
  }, [])

  return (
    <ExploreStateContext.Provider
      value={{
        state,
        setLocation,
        setCuisine,
        setName,
        setTopics,
        seedTopicsFromPreferences,
        removeTopic,
        clearFilters,
        resetPrivateExploreState,
        resetCount,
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
