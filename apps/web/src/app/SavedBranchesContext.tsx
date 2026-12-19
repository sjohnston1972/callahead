import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'

const STORAGE_KEY = 'callahead.savedBranches.v1'

function readSavedIds(): string[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (Array.isArray(parsed) && parsed.every((item) => typeof item === 'string')) {
      return parsed
    }
    return []
  } catch {
    return []
  }
}

interface SavedBranchesContextValue {
  savedIds: readonly string[]
  isSaved: (branchId: string) => boolean
  toggleSaved: (branchId: string) => void
}

const SavedBranchesContext = createContext<SavedBranchesContextValue | null>(null)

export function SavedBranchesProvider({ children }: { children: ReactNode }) {
  const [savedIds, setSavedIds] = useState<string[]>(() => readSavedIds())

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(savedIds))
    } catch {
      // Ignore storage failures (for example in private browsing modes).
    }
  }, [savedIds])

  const isSaved = useCallback((branchId: string) => savedIds.includes(branchId), [savedIds])

  const toggleSaved = useCallback((branchId: string) => {
    setSavedIds((current) =>
      current.includes(branchId)
        ? current.filter((id) => id !== branchId)
        : [...current, branchId],
    )
  }, [])

  return (
    <SavedBranchesContext.Provider value={{ savedIds, isSaved, toggleSaved }}>
      {children}
    </SavedBranchesContext.Provider>
  )
}

export function useSavedBranches(): SavedBranchesContextValue {
  const ctx = useContext(SavedBranchesContext)
  if (!ctx) {
    throw new Error('useSavedBranches must be used within SavedBranchesProvider')
  }
  return ctx
}
