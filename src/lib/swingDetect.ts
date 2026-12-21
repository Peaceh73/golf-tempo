import type { Checks } from './analysis'
import { LM, type PoseSample, type Pt } from './landmarks'

/** Assumed shoulder-to-hip (torso) length of an adult, used to turn pixels into centimetres. */
const TORSO_CM = 50
const HEAD_TOL_CM = 7
const HIP_NEED_CM = 3
const HANDS_NEED_CM = 5

export interface SwingEvents {
  start: number
  top: number
  impact: number
  impactFrom: 'sound' | 'motion'
}

export type SwingMark = 'start' | 'top' | 'impact'

export interface SwingResult {
  events: SwingEvents
  /** Points the tracker is unsure about (gaps in tracking, impact without a strike sound, long pause at the top). */
  unsure: SwingMark[]
  back: number
  down: number
  ratio: number
  /** True when the golfer faces the camera, so head / hips / hands can be judged. */
  faceOn: boolean
  checks: Checks | null
  /** Address reference positions in video pixels. */
  ref: { head: { x: number; y: number; r: number }; hipX: number; hipY: number; hands: { x: number; y: number }; torso: number }
  /** Hand path from start to just after impact (video pixels). */
  path: { t: number; x: number; y: number }[]
}

interface Row {
  t: number
  hx: number
  hy: number
  headX: number
  headY: number
  hipY: number
  lHipX: number
  rHipX: number
  torso: number
  shoulderW: number
}

const mid = (a: Pt, b: Pt) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b)
  return s.length ? s[Math.floor(s.length / 2)] : NaN
}

function rows(samples: PoseSample[]): Row[] {
  const out: Row[] = []
  for (const { t, pts } of samples) {
    if (!pts) continue
    const need = [LM.lShoulder, LM.rShoulder, LM.lHip, LM.rHip]
    if (need.some((i) => pts[i][2] < 0.3)) continue
    const [hx, hy] = mid(pts[LM.lWrist], pts[LM.rWrist])
    const sh = mid(pts[LM.lShoulder], pts[LM.rShoulder])
    const hip = mid(pts[LM.lHip], pts[LM.rHip])
    out.push({
      t,
      hx,
      hy,
      headX: pts[LM.nose][0],
      headY: pts[LM.nose][1],
      hipY: hip[1],
      lHipX: pts[LM.lHip][0],
      rHipX: pts[LM.rHip][0],
      torso: Math.hypot(sh[0] - hip[0], sh[1] - hip[1]),
      shoulderW: Math.abs(pts[LM.lShoulder][0] - pts[LM.rShoulder][0]),
    })
  }
  return out
}

/** 3-point median followed by a [1 2 1] blur. */
function smooth(xs: number[]) {
  const m = xs.map((_, i) => median([xs[Math.max(0, i - 1)], xs[i], xs[Math.min(xs.length - 1, i + 1)]]))
  return m.map((_, i) => (m[Math.max(0, i - 1)] + 2 * m[i] + m[Math.min(m.length - 1, i + 1)]) / 4)
}

/** Linear interpolation of a series at time t. */
function at(ts: number[], xs: number[], t: number) {
  if (t <= ts[0]) return xs[0]
  for (let i = 1; i < ts.length; i++)
    if (ts[i] >= t) return xs[i - 1] + ((xs[i] - xs[i - 1]) * (t - ts[i - 1])) / (ts[i] - ts[i - 1] || 1)
  return xs[xs.length - 1]
}

export type DetectError = 'no-body' | 'no-swing'

/**
 * Finds Start, Top and Impact from the tracked hand path, refines Impact with the strike sound
 * when one lines up, and measures head, hip and hand positions against address.
 */
export function detectSwing(
  samples: PoseSample[],
  strikes: number[],
  leftHanded: boolean,
  short = false,
): SwingResult | DetectError {
  const r = rows(samples)
  if (r.length < 12) return 'no-body'
  const ts = r.map((x) => x.t)
  const L = median(r.map((x) => x.torso))
  const hx = smooth(r.map((x) => x.hx))
  const hy = smooth(r.map((x) => x.hy))
  const hipY = smooth(r.map((x) => x.hipY))
  // Hand height above the hips, in torso lengths.
  const h = hy.map((y, i) => (hipY[i] - y) / L)
  const n = r.length
  const vel = h.map((_, i) => {
    const a = Math.max(0, i - 1)
    const b = Math.min(n - 1, i + 1)
    return (h[b] - h[a]) / (ts[b] - ts[a] || 1)
  })
  const speed = hx.map((_, i) => {
    const a = Math.max(0, i - 1)
    const b = Math.min(n - 1, i + 1)
    return Math.hypot(hx[b] - hx[a], hy[b] - hy[a]) / L / (ts[b] - ts[a] || 1)
  })
  const idxIn = (t0: number, t1: number) => {
    const out: number[] = []
    for (let i = 0; i < n; i++) if (ts[i] >= t0 && ts[i] <= t1) out.push(i)
    return out
  }

  /** True when tracking has a hole (lost body or dropped frames) around t. */
  const holeNear = (t: number) => {
    const w = idxIn(t - 0.12, t + 0.12)
    if (w.length < 2) return true
    const near = idxIn(t - 0.4, t + 0.4)
    const step = median(near.slice(1).map((i) => ts[i] - ts[i - 1]))
    return Math.max(ts[w[0]] - (t - 0.12), t + 0.12 - ts[w[w.length - 1]], ...w.slice(1).map((i) => ts[i] - ts[i - 1])) > 2.6 * step
  }

  const finish = (tStart: number, tTop: number, tImpact: number, impactFrom: SwingEvents['impactFrom'], ax: number, ay: number, topPause = 0): SwingResult => {
    const back = tTop - tStart
    const down = tImpact - tTop
    const unsure: SwingMark[] = []
    if (holeNear(tStart)) unsure.push('start')
    if (holeNear(tTop) || topPause > 0.3) unsure.push('top')
    if (impactFrom === 'motion' || holeNear(tImpact)) unsure.push('impact')
    // Body checks (face-on only).
    const addr = idxIn(tStart - 0.3, tStart)
    const pick = (f: (x: Row) => number) => median(addr.map((i) => f(r[i])))
    const faceOn = pick((x) => x.shoulderW) / L > 0.45
    const dir = leftHanded ? -1 : 1
    const toCm = (px: number) => (px / L) * TORSO_CM
    const head0 = { x: pick((x) => x.headX), y: pick((x) => x.headY) }
    // The lead hip is the one further toward the target at address.
    const leadKey: 'lHipX' | 'rHipX' = pick((x) => x.lHipX) * dir > pick((x) => x.rHipX) * dir ? 'lHipX' : 'rHipX'
    const hip0 = pick((x) => x[leadKey])
    const headX = r.map((x) => x.headX)
    let worst = 0
    for (const i of idxIn(tStart, tImpact)) {
      const d = (headX[i] - head0.x) * dir
      if (Math.abs(d) > Math.abs(worst)) worst = d
    }
    const hipShift = (at(ts, r.map((x) => x[leadKey]), tImpact) - hip0) * dir
    const handsLead = (at(ts, r.map((x) => x.hx), tImpact) - ax) * dir
    const checks: Checks | null = faceOn && !short
      ? {
          head: { ok: Math.abs(toCm(worst)) <= HEAD_TOL_CM, cm: toCm(worst) },
          hips: { ok: toCm(hipShift) >= HIP_NEED_CM, cm: toCm(hipShift) },
          hands: { ok: toCm(handsLead) >= HANDS_NEED_CM, cm: toCm(handsLead) },
        }
      : null

    return {
      events: { start: tStart, top: tTop, impact: tImpact, impactFrom },
      unsure,
      back,
      down,
      ratio: back / down,
      faceOn,
      checks,
      ref: {
        head: { ...head0, r: 0.22 * L },
        hipX: hip0 + dir * 0.1 * L,
        hipY: pick((x) => x.hipY),
        hands: { x: ax, y: ay },
        torso: L,
      },
      path: idxIn(tStart - 0.05, tImpact + 0.05).map((i) => ({ t: ts[i], x: hx[i], y: hy[i] })),
    }
  }

  if (short) {
    // Chips and putts: hands move back and return to the ball, often without rising much.
    let fastest = 0
    for (let i = 0; i < n; i++) if (speed[i] > speed[fastest]) fastest = i
    const impacts: [number, SwingEvents['impactFrom']][] = strikes.length ? strikes.map((s) => [s, 'sound']) : [[ts[fastest], 'motion']]
    for (const [tImpact, impactFrom] of impacts) {
      const win = idxIn(tImpact - 2.2, tImpact - 0.08)
      if (win.length < 4) continue
      const ix = at(ts, hx, tImpact)
      const iy = at(ts, hy, tImpact)
      const dist = (i: number) => Math.hypot(hx[i] - ix, hy[i] - iy) / L
      let top = win[0]
      for (const i of win) if (dist(i) >= dist(top)) top = i
      const reach = dist(top)
      if (reach < 0.12) continue
      let a = top
      while (a > 1 && !(speed[a] < 0.3 && speed[a - 1] < 0.3)) a--
      const still = idxIn(ts[a] - 0.25, ts[a])
      const ax = median(still.map((i) => hx[i]))
      const ay = median(still.map((i) => hy[i]))
      const away = (i: number) => Math.hypot(hx[i] - ax, hy[i] - ay) / L
      const cross = (thr: number) => {
        let s = a
        while (s < top && away(s) < thr) s++
        return s > a ? ts[s - 1] + ((ts[s] - ts[s - 1]) * (thr - away(s - 1))) / (away(s) - away(s - 1) || 1) : ts[s]
      }
      const t1 = cross(0.1 * reach)
      const t2 = cross(0.3 * reach)
      const tStart = Math.max(ts[a], t1 - (t2 - t1) / 2)
      const tTop = ts[top]
      const back = tTop - tStart
      const down = tImpact - tTop
      if (back < 0.2 || back > 2.5 || down < 0.08 || down > 1.2) continue
      return finish(tStart, tTop, tImpact, impactFrom, ax, ay)
    }
    return 'no-swing'
  }

  // The downswing is the fastest downward hand motion in the clip.
  const order = vel.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]).map((x) => x[1])
  for (const k of order.slice(0, 6)) {
    if (vel[k] > -2) break
    const before = idxIn(ts[k] - 2.5, ts[k])
    let top = before[0]
    for (const i of before) if (h[i] > h[top]) top = i
    const lowBefore = Math.min(...idxIn(ts[top] - 3, ts[top]).map((i) => h[i]))
    if (h[top] - lowBefore < 0.5) continue

    // Top: the end of the hands' highest stretch, where they turn down (the club keeps setting until then).
    let a1 = top
    while (a1 < k && h[a1 + 1] >= h[top] - 0.04) a1++
    const tTop =
      a1 < n - 1 ? ts[a1] + ((ts[a1 + 1] - ts[a1]) * (h[a1] - (h[top] - 0.04))) / (h[a1] - h[a1 + 1] || 1) : ts[a1]

    // Start: walk back from mid-backswing to the last still moment, then find the first movement away from it.
    let m = top
    while (m > 0 && h[m] > (h[top] + lowBefore) / 2) m--
    let a = m
    while (a > 1 && !(speed[a] < 0.3 && speed[a - 1] < 0.3)) a--
    const still = idxIn(ts[a] - 0.25, ts[a])
    const ax = median(still.map((i) => hx[i]))
    const ay = median(still.map((i) => hy[i]))
    const away = (i: number) => Math.hypot(hx[i] - ax, hy[i] - ay) / L
    // Extrapolate the early takeaway (3% to 10% of a torso length away) back to zero movement.
    const cross = (thr: number) => {
      let s = a
      while (s < top && away(s) < thr) s++
      return s > a ? ts[s - 1] + ((ts[s] - ts[s - 1]) * (thr - away(s - 1))) / (away(s) - away(s - 1) || 1) : ts[s]
    }
    const t1 = cross(0.03)
    const t2 = cross(0.1)
    const tStart = Math.max(ts[a], t1 - ((t2 - t1) * 0.03) / 0.07)

    // Impact from motion: hands back down to address height (or their lowest point).
    const hAddr = (median(still.map((i) => hipY[i])) - ay) / L
    let tImpact = NaN
    for (let i = k + 1; i < n && ts[i] <= ts[k] + 0.5; i++) {
      if (h[i] <= hAddr) {
        tImpact = ts[i - 1] + ((ts[i] - ts[i - 1]) * (h[i - 1] - hAddr)) / (h[i - 1] - h[i] || 1)
        break
      }
    }
    if (Number.isNaN(tImpact)) {
      // First low point of the hands after the fastest downswing sample.
      let lo = k
      while (lo < n - 1 && ts[lo + 1] <= ts[k] + 0.4 && h[lo + 1] < h[lo]) lo++
      tImpact = ts[lo]
    }
    let impactFrom: SwingEvents['impactFrom'] = 'motion'
    const strike = strikes.filter((x) => x > tTop && Math.abs(x - tImpact) < 0.25).sort((p, q) => Math.abs(p - tImpact) - Math.abs(q - tImpact))[0]
    if (strike !== undefined) {
      tImpact = strike
      impactFrom = 'sound'
    }
    const back = tTop - tStart
    const down = tImpact - tTop
    if (back < 0.3 || back > 3 || down < 0.1 || down > 1) continue
    return finish(tStart, tTop, tImpact, impactFrom, ax, ay, ts[a1] - ts[top])
  }
  return 'no-swing'
}
