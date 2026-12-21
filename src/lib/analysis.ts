import { framesAt, frameOnsets, smooth } from './sprite'
import { FPS } from './tempo'

/** Reference geometry measured on the sprite cells (cell pixels, right-handed face-on). */
export const GEO = {
  head: { x: 169, y: 93, r: 28 },
  hipLine: 205,
  hipY: 205,
  hands: { x: 193, y: 215 },
  ball: { x: 176, y: 357 },
}
/** Head centre and lead-hip outer edge of each sprite frame. */
const HEAD_X = [169, 168.2, 168.5, 167.9, 167.6, 168.7, 166, 168.7]
const HIP_X = [205, 205, 203, 203, 202, 207, 215, 214]
const HEAD_TOL = 11
const HIP_NEED = 5
const HANDS_NEED = 12
const CM_PER_PX = 0.64

export type Fault = 'none' | 'sway' | 'hang'
export type CheckId = 'head' | 'hips' | 'hands'
export const CHECK_ORDER: CheckId[] = ['head', 'hips', 'hands']
export const CHECK_NAMES: Record<CheckId, string> = { head: 'Head Stability', hips: 'Hip Shift', hands: 'Impact Hands' }

export interface SimPreset {
  id: string
  label: string
  back: number
  down: number
  fault: Fault
}

export const SIM_PRESETS: SimPreset[] = [
  { id: 'perfect', label: 'Perfect Swing', back: 24, down: 8, fault: 'none' },
  { id: 'sway', label: 'Head Sway', back: 30, down: 8, fault: 'sway' },
  { id: 'hang', label: 'Hanging Back', back: 24, down: 6, fault: 'hang' },
]

/** Horizontal body shift (cell px, negative = away from target) a fault applies at time t. */
export function shiftAt(fault: Fault, t: number, back: number, down: number) {
  if (fault === 'sway') {
    if (t <= 0 || t >= back + down) return 0
    return t < back ? -14 * smooth(t / back) : -14 * (1 - smooth((t - back) / down))
  }
  if (fault === 'hang') {
    if (t <= back) return 0
    return -7 * smooth((t - back) / down)
  }
  return 0
}

export const headOffset = (frame: number, dx: number) => HEAD_X[frame] + dx - GEO.head.x
export const headOutside = (frame: number, dx: number) => Math.abs(headOffset(frame, dx)) > HEAD_TOL
export const hipShift = (frame: number, dx: number) => HIP_X[frame] + dx - GEO.hipLine
export const hipEdge = (frame: number, dx: number) => HIP_X[frame] + dx
export const hipReached = (frame: number, dx: number) => hipShift(frame, dx) >= HIP_NEED
export const handsLead = (dx: number) => GEO.hands.x + dx - GEO.ball.x
export const handsAhead = (dx: number) => handsLead(dx) >= HANDS_NEED

export interface Check {
  ok: boolean
  /** Signed distance in cm behind the message (positive = toward the target). */
  cm: number
}
export type Checks = Record<CheckId, Check>

export interface Analysis {
  preset: SimPreset
  /** Capture-frame-quantised onset of each sprite frame, seconds from the start. */
  times: number[]
  back: number
  down: number
  ratio: number
  checks: Checks
}

/** Snaps a time to the 30 fps capture frame on which the pose would first be recorded. */
const toCapture = (t: number) => Math.ceil(t * FPS - 1e-6) / FPS

export function analyze(preset: SimPreset): Analysis {
  const b = preset.back / FPS
  const d = preset.down / FPS
  const times = frameOnsets(b, d).map(toCapture)
  let worst = 0
  for (let t = 0; t <= b + d; t += 1 / 120) {
    const off = headOffset(framesAt('full', { t, back: b, down: d })[0], shiftAt(preset.fault, t, b, d))
    if (Math.abs(off) > Math.abs(worst)) worst = off
  }
  const dxImpact = shiftAt(preset.fault, b + d, b, d)
  const back = times[4] - times[0]
  const down = times[6] - times[4]
  return {
    preset,
    times,
    back,
    down,
    ratio: back / down,
    checks: {
      head: { ok: Math.abs(worst) <= HEAD_TOL, cm: worst * CM_PER_PX },
      hips: { ok: hipReached(6, dxImpact), cm: hipShift(6, dxImpact) * CM_PER_PX },
      hands: { ok: handsAhead(dxImpact), cm: handsLead(dxImpact) * CM_PER_PX },
    },
  }
}

export function tempoVerdict(back: number, down: number, tolerance = 0.15) {
  const ratio = back / down
  if (Math.abs(ratio - 3) <= tolerance) return { text: 'Tempo on target: 3:1', ok: true }
  if (down * FPS < 7.5) return { text: 'Downswing rushed: smooth the transition', ok: false }
  if (back * FPS > 24.5) return { text: 'Backswing too slow: speed up the takeaway', ok: false }
  return { text: ratio > 3 ? 'Downswing too quick' : 'Backswing too quick', ok: false }
}

/** What happened / ball flight / feel, for a check result. */
export function coaching(id: CheckId, { ok, cm }: Check): { what: string; flight: string; fix: string } {
  const n = Math.round(Math.abs(cm))
  if (id === 'head')
    return ok
      ? {
          what: `Head stayed within ${n} cm of its address position`,
          flight: 'A steady centre keeps the low point consistent for solid contact',
          fix: 'Keep turning around your spine with the same quiet head',
        }
      : {
          what: `Head moved ${n} cm ${cm < 0 ? 'away from' : 'toward'} the target during the swing`,
          flight: 'Causes inconsistent low-point control (fat or thin shots)',
          fix: 'Feel your lead shoulder turn down under your chin while keeping your head centered',
        }
  if (id === 'hips')
    return ok
      ? {
          what: `Lead hip shifted ${n} cm past the hip line at impact`,
          flight: 'Weight on the lead side puts the low point in front of the ball',
          fix: 'Keep the bump-then-turn feel as you start down',
        }
      : {
          what:
            cm > 0 ? `Lead hip moved only ${n} cm past the hip line at impact` : `Lead hip finished ${n} cm short of the hip line at impact`,
          flight: 'Weight stays back: low point behind the ball, thin or fat shots and a high, weak flight',
          fix: 'Start the downswing with a small bump of the lead hip toward the target, then rotate',
        }
  return ok
    ? {
        what: `Hands ${n} cm ahead of the ball at impact (forward shaft lean)`,
        flight: 'Compresses the ball for a penetrating, controlled flight',
        fix: 'Keep the handle leading the clubhead through the strike',
      }
    : {
        what: cm > 0 ? `Hands only ${n} cm ahead of the ball at impact` : `Hands ${n} cm behind the ball at impact`,
        flight: 'Adds loft and flips the face: high, weak shots and poor distance control',
        fix: 'Feel a flat lead wrist and the handle leading the clubhead into the ball',
      }
}
