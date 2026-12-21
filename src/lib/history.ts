import { useSyncExternalStore } from 'react'
import type { Mode } from './tempo'
import type { SwingMark } from './swingDetect'

/** One analyzed swing, kept on the phone. Times are in seconds of video. */
export interface SwingEntry {
  id: string
  at: number
  mode: Mode
  /** Target preset id when it was graded, e.g. '24/8'. */
  target: string
  back: number
  down: number
  events: { start: number; top: number; impact: number }
  impactFrom: 'sound' | 'motion' | 'manual'
  unsure: SwingMark[]
  checks: { head: boolean; hips: boolean; hands: boolean } | null
  source: 'camera' | 'session' | 'upload'
  name: string
  hasVideo: boolean
  starred: boolean
}

const KEY = 'golf-tempo:history'
const MAX_ENTRIES = 1000
/** Videos kept for the most recent swings (starred ones are always kept). */
const MAX_VIDEOS = 40

let entries: SwingEntry[] = load()
const listeners = new Set<() => void>()

function load(): SwingEntry[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '[]')
  } catch {
    return []
  }
}
function commit(next: SwingEntry[]) {
  entries = next
  try {
    localStorage.setItem(KEY, JSON.stringify(next))
  } catch {
    /* storage full */
  }
  listeners.forEach((l) => l())
}

export function useHistory() {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => entries,
  )
}

export async function addSwing(e: Omit<SwingEntry, 'id' | 'at' | 'hasVideo' | 'starred'>, video?: Blob) {
  const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
  const hasVideo = !!video && (await putVideo(id, video))
  let next = [{ ...e, id, at: Date.now(), hasVideo, starred: false }, ...entries].slice(0, MAX_ENTRIES)
  const withVideo = next.filter((x) => x.hasVideo && !x.starred)
  const drop = new Set(withVideo.slice(MAX_VIDEOS).map((x) => x.id))
  drop.forEach((d) => void deleteVideo(d))
  next = next.map((x) => (drop.has(x.id) ? { ...x, hasVideo: false } : x))
  commit(next)
  return id
}

export function updateSwing(id: string, patch: Partial<SwingEntry>) {
  if (!entries.some((x) => x.id === id)) return
  commit(entries.map((x) => (x.id === id ? { ...x, ...patch } : x)))
}

export function removeSwing(id: string) {
  void deleteVideo(id)
  commit(entries.filter((x) => x.id !== id))
}

export function clearHistory() {
  entries.forEach((x) => x.hasVideo && void deleteVideo(x.id))
  commit([])
}

// Video clips live in IndexedDB (too large for localStorage).
let dbp: Promise<IDBDatabase> | null = null
function db() {
  dbp ??= new Promise((resolve, reject) => {
    const req = indexedDB.open('golf-tempo', 1)
    req.onupgradeneeded = () => req.result.createObjectStore('videos')
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  return dbp
}
async function tx<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db()
  return new Promise((resolve, reject) => {
    const req = run(d.transaction('videos', mode).objectStore('videos'))
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}
async function putVideo(id: string, blob: Blob) {
  try {
    await tx('readwrite', (s) => s.put(blob, id))
    return true
  } catch {
    return false
  }
}
async function deleteVideo(id: string) {
  await tx('readwrite', (s) => s.delete(id)).catch(() => {})
}
export async function loadVideo(id: string): Promise<Blob | null> {
  return (await tx<Blob | undefined>('readonly', (s) => s.get(id)).catch(() => undefined)) ?? null
}

export interface Stats {
  n: number
  ratio: number
  /** Standard deviation of the ratio. */
  spread: number
  back: number
  down: number
  /** Share of swings inside the ratio band. */
  onTarget: number
}

export function stats(list: SwingEntry[], want: number): Stats | null {
  if (!list.length) return null
  const rs = list.map((x) => x.back / x.down)
  const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length
  const ratio = mean(rs)
  const spread = Math.sqrt(mean(rs.map((r) => (r - ratio) ** 2)))
  const on = rs.filter((r) => r >= want * 0.9 && r <= want * 1.1).length
  return { n: list.length, ratio, spread, back: mean(list.map((x) => x.back)), down: mean(list.map((x) => x.down)), onTarget: on / list.length }
}
