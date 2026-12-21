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

/** Phone tilt while held upright: `roll` is the left/right lean, `pitch` the forward/back lean from vertical (degrees). */
export function useLevel(active: boolean) {
  const [level, setLevel] = useState<{ roll: number; pitch: number } | null>(null)
  useEffect(() => {
    if (!active) return
    const on = (e: DeviceMotionEvent) => {
      const g = e.accelerationIncludingGravity
      if (!g || g.x === null || g.y === null || g.z === null) return
      const roll = (Math.atan2(g.x, g.y) * 180) / Math.PI
      const pitch = (Math.atan2(g.z, Math.hypot(g.x, g.y)) * 180) / Math.PI
      setLevel((l) => (l && Math.abs(l.roll - roll) < 0.5 && Math.abs(l.pitch - pitch) < 0.5 ? l : { roll, pitch }))
    }
    window.addEventListener('devicemotion', on)
    return () => {
      window.removeEventListener('devicemotion', on)
      setLevel(null)
    }
  }, [active])
  return level
}
