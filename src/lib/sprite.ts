import { FOLLOW_SEC, HOLD_SEC, RESET_SEC, type CycleFrame } from './audio'
import type { Mode } from './tempo'

/** Sprite strip geometry (eight cells side by side). */
export const CELL_W = 336
export const CELL_H = 378
export const FRAMES = 8

/** Seconds from impact to the finish frame. */
export const FINISH_SEC = 0.25

export interface Timeline {
  back: number[]
  down: number[]
  follow: number[]
  /** Clock-face angle (deg, 0 = 12 o'clock, clockwise) of the top checkpoint. */
  topAngle: number
}

export const TIMELINES: Record<Mode, Timeline> = {
  full: { back: [0, 1, 2, 3, 4], down: [4, 5, 6], follow: [6, 7], topAngle: 330 },
  short: { back: [0, 1], down: [1, 6], follow: [6, 6], topAngle: 229 },
}

export const clamp01 = (p: number) => Math.min(1, Math.max(0, p))
export const smooth = (p: number) => {
  const s = clamp01(p)
  return s * s * (3 - 2 * s)
}

/** Frame pair + blend for a position along a frame sequence; crossfades only near the end of each step. */
function step(seq: number[], p: number, fadeFrom = 0.7): [number, number, number] {
  const s = clamp01(p) * (seq.length - 1) + 1e-6
  const i = Math.min(seq.length - 1, Math.floor(s))
  const next = seq[Math.min(seq.length - 1, i + 1)]
  return [seq[i], next, smooth((s - i - fadeFrom) / (1 - fadeFrom))]
}

/** Sprite frames (current, next, blend) for a cycle position. */
export function framesAt(mode: Mode, { t, back, down }: CycleFrame): [number, number, number] {
  const tl = TIMELINES[mode]
  if (t < back) return step(tl.back, t / back)
  if (t < back + down) return step(tl.down, (t - back) / down)
  const ft = t - back - down
  if (ft < FOLLOW_SEC + HOLD_SEC) return step(tl.follow, ft / FINISH_SEC, 0.5)
  return [tl.follow[tl.follow.length - 1], 0, smooth((ft - FOLLOW_SEC - HOLD_SEC - RESET_SEC + 0.15) / 0.15)]
}

/** Sprite frame index (0-based) at which each frame first shows, as seconds from the start tone. */
export function frameOnsets(back: number, down: number): number[] {
  return [0, back / 4, back / 2, (3 * back) / 4, back, back + down / 2, back + down, back + down + FINISH_SEC]
}
