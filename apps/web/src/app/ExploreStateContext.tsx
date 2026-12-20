import type { Topic } from '@callahead/contract'
import type { Cuisine } from '../lib/cuisines'
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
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
  /** Where Explore starts: the device's own location, or Lisbon when that is refused or unknown. */
  defaultLocation: LocationSelection
  /** True once the diner picked a place. The device's location must not replace that choice. */
  locationChosen: boolean
  /** False while waiting a moment for the device's location, so that nothing is searched twice. */
  locationSettled: boolean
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
  /** Asks the device where it is, once per visit (and again after a sign-out). */
  findStartLocation: () => void
  /** Back to where Explore started. */
  resetLocation: () => void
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

const LISBON: LocationSelection = { mode: 'city', city: 'Lisbon' }
/** After this, show Lisbon and swap when an answer still comes. Someone may be reading the question. */
const START_LOCATION_WAIT_MS = 4000

const INITIAL_STATE: ExploreState = {
  location: LISBON,
  defaultLocation: LISBON,
  locationChosen: false,
  locationSettled: false,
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
    (location: LocationSelection) =>
      setState((prev) => ({ ...prev, location, locationChosen: true, locationSettled: true })),
    [],
  )

  const resetLocation = useCallback(
    () => setState((prev) => ({ ...prev, location: prev.defaultLocation, locationChosen: false })),
    [],
  )

  // The number of the visit for which the device was asked, so that late answers for an earlier
  // account are ignored.
  const visitRef = useRef(0)
  const askedForRef = useRef<number | null>(null)
  const waitRef = useRef<number | undefined>(undefined)
  useEffect(
    () => () => {
      window.clearTimeout(waitRef.current)
      askedForRef.current = null
    },
    [],
  )
  const findStartLocation = useCallback(() => {
    const visit = visitRef.current
    if (askedForRef.current === visit) return
    askedForRef.current = visit
    const settle = (found?: LocationSelection) => {
      if (visitRef.current !== visit) return
      window.clearTimeout(waitRef.current)
      setState((prev) =>
        prev.locationSettled && !found
          ? prev
          : {
              ...prev,
              locationSettled: true,
              defaultLocation: found ?? prev.defaultLocation,
              location: found && !prev.locationChosen ? found : prev.location,
            },
      )
    }
    if (!('geolocation' in navigator) || !navigator.geolocation) {
      settle()
      return
    }
    waitRef.current = window.setTimeout(() => settle(), START_LOCATION_WAIT_MS)
    try {
      navigator.geolocation.getCurrentPosition(
        ({ coords }) =>
          settle({ mode: 'coordinates', latitude: coords.latitude, longitude: coords.longitude }),
        () => settle(),
        { enableHighAccuracy: false, timeout: 10_000, maximumAge: 300_000 },
      )
    } catch {
      settle()
    }
  }, [])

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
    visitRef.current += 1
    window.clearTimeout(waitRef.current)
    setState(INITIAL_STATE)
    setResetCount((count) => count + 1)
  }, [])

  return (
    <ExploreStateContext.Provider
      value={{
        state,
        setLocation,
        findStartLocation,
        resetLocation,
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
