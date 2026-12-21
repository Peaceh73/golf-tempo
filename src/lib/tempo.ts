export const FPS = 30
export const FRAME_MS = 1000 / FPS

export type Mode = 'full' | 'short'

export interface Tempo {
  back: number
  down: number
}

export interface Preset extends Tempo {
  id: string
}

export const PRESETS: Record<Mode, Preset[]> = {
  full: [
    { id: '18/6', back: 18, down: 6 },
    { id: '21/7', back: 21, down: 7 },
    { id: '24/8', back: 24, down: 8 },
    { id: '27/9', back: 27, down: 9 },
    { id: '30/10', back: 30, down: 10 },
  ],
  short: [
    { id: '14/7', back: 14, down: 7 },
    { id: '16/8', back: 16, down: 8 },
    { id: '18/9', back: 18, down: 9 },
    { id: '20/10', back: 20, down: 10 },
  ],
}

export const DEFAULT_PRESET: Record<Mode, string> = { full: '24/8', short: '16/8' }
export const MODE_RATIO: Record<Mode, number> = { full: 3, short: 2 }

export const CUSTOM_LIMITS = { back: [10, 45], down: [4, 20] } as const

export const framesToSec = (frames: number) => (frames * FRAME_MS) / 1000
export const fmtSec = (s: number, digits = 2) => `${s.toFixed(digits)}s`

export function ratioLabel({ back, down }: Tempo) {
  const r = back / down
  const rounded = Math.round(r * 10) / 10
  return Number.isInteger(rounded) ? `${rounded}:1` : `${rounded.toFixed(1)}:1`
}

export const LOOP_OPTIONS = [
  { id: 'single', label: 'Single', seconds: null },
  { id: '3', label: '3s', seconds: 3 },
  { id: '5', label: '5s', seconds: 5 },
  { id: '8', label: '8s', seconds: 8 },
  { id: '10', label: '10s', seconds: 10 },
] as const
export type LoopId = (typeof LOOP_OPTIONS)[number]['id']

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
