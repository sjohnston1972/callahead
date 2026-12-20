import { useCallback, useEffect, useRef, useState } from 'react'
import type { LocationSelection } from '../../app/ExploreStateContext'

export type MyLocationStatus = 'idle' | 'locating' | 'denied' | 'unavailable'

/** Asks the browser where the diner is, only when told to. An answer that comes after `cancel` is ignored. */
export function useMyLocation(onFound: (location: LocationSelection) => void) {
  const [status, setStatus] = useState<MyLocationStatus>('idle')
  const attemptIdRef = useRef(0)

  const cancel = useCallback(() => {
    attemptIdRef.current += 1
    setStatus('idle')
  }, [])

  // Also ignore an answer that comes after the dialog has gone.
  useEffect(
    () => () => {
      attemptIdRef.current += 1
    },
    [],
  )

  function locate() {
    if (status === 'locating') return
    if (!('geolocation' in navigator) || !navigator.geolocation) {
      setStatus('unavailable')
      return
    }
    const attemptId = ++attemptIdRef.current
    setStatus('locating')
    navigator.geolocation.getCurrentPosition(
      (position) => {
        if (attemptIdRef.current !== attemptId) return
        setStatus('idle')
        onFound({
          mode: 'coordinates',
          latitude: position.coords.latitude,
          longitude: position.coords.longitude,
        })
      },
      (error) => {
        if (attemptIdRef.current !== attemptId) return
        setStatus(error.code === error.PERMISSION_DENIED ? 'denied' : 'unavailable')
      },
      { enableHighAccuracy: false, timeout: 10_000 },
    )
  }

  return { status, locate, cancel }
}
