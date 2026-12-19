import type { StartCallRequest, Topic } from '@callahead/contract'
import { createContext, useCallback, useContext, useState, type ReactNode } from 'react'

export interface UnresolvedStartIntent {
  branchId: string
  branchName: string
  key: string
  payload: StartCallRequest
  sessionCheckFailed: boolean
}

export interface AskPreselectMemory {
  branchId: string
  topics: Topic[]
}

interface CallSessionMemoryContextValue {
  /** In-memory only: preselected topics passed from Call summary "Ask again" or sign-in return. Never persisted to browser history or storage. */
  askPreselect: AskPreselectMemory | null
  setAskPreselect: (next: AskPreselectMemory | null) => void
  /** In-memory only: tracks a start-call attempt whose outcome could not be confirmed. */
  unresolvedStart: UnresolvedStartIntent | null
  setUnresolvedStart: (next: UnresolvedStartIntent | null) => void
  /** Clears every private in-memory draft (called on sign out). */
  clearAll: () => void
}

const CallSessionMemoryContext = createContext<CallSessionMemoryContextValue | null>(null)

export function CallSessionMemoryProvider({ children }: { children: ReactNode }) {
  const [askPreselect, setAskPreselectState] = useState<AskPreselectMemory | null>(null)
  const [unresolvedStart, setUnresolvedStartState] = useState<UnresolvedStartIntent | null>(null)

  const setAskPreselect = useCallback((next: AskPreselectMemory | null) => {
    setAskPreselectState(next)
  }, [])

  const setUnresolvedStart = useCallback((next: UnresolvedStartIntent | null) => {
    setUnresolvedStartState(next)
  }, [])

  const clearAll = useCallback(() => {
    setAskPreselectState(null)
    setUnresolvedStartState(null)
  }, [])

  return (
    <CallSessionMemoryContext.Provider
      value={{
        askPreselect,
        setAskPreselect,
        unresolvedStart,
        setUnresolvedStart,
        clearAll,
      }}
    >
      {children}
    </CallSessionMemoryContext.Provider>
  )
}

export function useCallSessionMemory(): CallSessionMemoryContextValue {
  const ctx = useContext(CallSessionMemoryContext)
  if (!ctx) {
    throw new Error('useCallSessionMemory must be used within CallSessionMemoryProvider')
  }
  return ctx
}
