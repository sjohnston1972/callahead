import type { Topic } from '@callahead/contract'
import { createContext, useContext, useRef, useState, type MutableRefObject, type ReactNode } from 'react'

export type LocationSelection =
  | { mode: 'city'; city: string }
  | { mode: 'coordinates'; latitude: number; longitude: number }

export interface ExploreState {
  location: LocationSelection
  query: string
  topics: Topic[]
}

interface ExploreStateContextValue {
  state: ExploreState
  setLocation: (location: LocationSelection) => void
  setQuery: (query: string) => void
  setTopics: (topics: Topic[]) => void
  removeTopic: (topic: Topic) => void
  clearFilters: () => void
  scrollYRef: MutableRefObject<number>
}

const INITIAL_STATE: ExploreState = {
  location: { mode: 'city', city: 'Lisbon' },
  query: '',
  topics: [],
}

const ExploreStateContext = createContext<ExploreStateContextValue | null>(null)

export function ExploreStateProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<ExploreState>(INITIAL_STATE)
  const scrollYRef = useRef<number>(0)

  const setLocation = (location: LocationSelection) =>
    setState((prev) => ({ ...prev, location }))

  const setQuery = (query: string) => setState((prev) => ({ ...prev, query }))

  const setTopics = (topics: Topic[]) => setState((prev) => ({ ...prev, topics }))

  const removeTopic = (topic: Topic) =>
    setState((prev) => ({ ...prev, topics: prev.topics.filter((t) => t !== topic) }))

  const clearFilters = () =>
    setState((prev) => ({
      ...prev,
      query: '',
      topics: [],
    }))

  return (
    <ExploreStateContext.Provider
      value={{
        state,
        setLocation,
        setQuery,
        setTopics,
        removeTopic,
        clearFilters,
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
