import { Capacitor } from '@capacitor/core'
import { KeepAwake } from '@capacitor-community/keep-awake'
import { useCallback, useEffect, useRef, useState } from 'react'

export function usePersistentState<T>(key: string, initial: T) {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key)
      return raw ? { ...initial, ...JSON.parse(raw) } : initial
    } catch {
      return initial
    }
  })
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(value))
    } catch {
      /* storage unavailable */
    }
  }, [key, value])
  return [value, setValue] as const
}

/** Keeps the screen on while `active` (re-acquired after the page becomes visible again). */
export function useWakeLock(active: boolean) {
  const sentinel = useRef<WakeLockSentinel | null>(null)
  const [locked, setLocked] = useState(false)

  const request = useCallback(async () => {
    if (Capacitor.isNativePlatform()) {
      await KeepAwake.keepAwake().catch(() => {})
      setLocked(true)
      return
    }
    if (!('wakeLock' in navigator) || sentinel.current) return
    try {
      const s = await navigator.wakeLock.request('screen')
      sentinel.current = s
      setLocked(true)
      s.addEventListener('release', () => {
        if (sentinel.current === s) sentinel.current = null
        setLocked(false)
      })
    } catch {
      setLocked(false)
    }
  }, [])

  useEffect(() => {
    if (!active) {
      if (Capacitor.isNativePlatform()) {
        KeepAwake.allowSleep().catch(() => {})
        setLocked(false)
      }
      sentinel.current?.release().catch(() => {})
      sentinel.current = null
      return
    }
    request()
    const onVis = () => {
      if (document.visibilityState === 'visible') request()
    }
    document.addEventListener('visibilitychange', onVis)
    return () => document.removeEventListener('visibilitychange', onVis)
  }, [active, request])

  return locked
}
