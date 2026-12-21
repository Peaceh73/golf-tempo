import { FPS, PRESETS, type Preset, type Tempo } from './tempo'

/** One measured swing, in seconds. */
export interface SwingTime {
  back: number
  down: number
}

export const BASELINE_SWINGS = 5
const RATIO_LO = 2.7
const RATIO_HI = 3.3

const fmt = (n: number) => (Math.round(n * 10) / 10).toString()
const closest = (score: (p: Preset) => number) => PRESETS.full.reduce((a, b) => (score(b) < score(a) ? b : a))

/** Grades a swing on 3:1 ratio accuracy first, then on pace against the target preset. */
export function gradeTempo(back: number, down: number, target: Tempo) {
  const ratio = back / down
  const ok = ratio >= RATIO_LO && ratio <= RATIO_HI
  const pace = ((back + down) * FPS) / (target.back + target.down)
  const tid = `${target.back}/${target.down}`
  const paceOk = Math.abs(pace - 1) <= 0.1
  const ratioText = ok ? 'On 3:1' : ratio > RATIO_HI ? 'Slow backswing' : 'Rushed backswing'
  const paceText = paceOk
    ? `pace matches ${tid}`
    : `${Math.round(Math.abs(pace - 1) * 100)}% ${pace < 1 ? 'faster' : 'slower'} than ${tid}`
  return { ok, paceOk, ratio, text: `${ratioText} · ${paceText}` }
}

export interface BaselineSummary {
  back: number
  down: number
  ratio: number
  rec: Preset
  title: string
  why: string
}

/** Averages the swings (in 30 fps frames) and recommends the nearest standard 3:1 preset. */
export function summarize(swings: SwingTime[]): BaselineSummary {
  const back = (swings.reduce((s, w) => s + w.back, 0) / swings.length) * FPS
  const down = (swings.reduce((s, w) => s + w.down, 0) / swings.length) * FPS
  const ratio = back / down
  const you = `${fmt(back)}/${fmt(down)} = ${ratio.toFixed(1)}:1`
  if (ratio > RATIO_HI) {
    const rec = closest((p) => Math.abs(p.down - down))
    return {
      back, down, ratio, rec,
      title: 'Backswing a little slow',
      why: `Your average is ${you}. The backswing is slow compared with your downswing. Speed the backswing up slightly to ${rec.id} to build a cleaner 3:1 rhythm while keeping your natural downswing speed.`,
    }
  }
  if (ratio < RATIO_LO) {
    const rec = closest((p) => Math.abs(p.down - down))
    return {
      back, down, ratio, rec,
      title: 'Backswing rushed',
      why: `Your average is ${you}. The backswing is rushed or short compared with your downswing. Smooth out the takeaway to ${rec.id} so the club has time to load at the top.`,
    }
  }
  const rec = closest((p) => Math.abs(p.back + p.down - (back + down)))
  const pace: Record<number, [string, string]> = {
    6: ['Very fast, compact pace', `matches the quickest tour tempo, ${rec.id}, so you can groove that speed with a clean 3:1 rhythm`],
    7: ['Athletic, tour-level speed', `has an athletic tour-level speed. ${rec.id} matches that natural acceleration`],
    8: ['Classic tour pace', `sits right on the classic tour average. ${rec.id} matches your natural rhythm`],
    9: ['Smooth, controlled pace', `has a smooth, controlled pace. ${rec.id} matches that natural rhythm without rushing`],
  }
  const [title, text] = pace[rec.down]
  return { back, down, ratio, rec, title, why: `Your average is ${you}, already close to 3:1. Your swing ${text}.` }
}

/** Five swings around a random natural tempo, for testing the baseline flow. */
export function simulateSwings(): SwingTime[] {
  const back = 19 + Math.random() * 11
  const down = 6.3 + Math.random() * 3
  const jitter = (v: number, f: number) => (v + (Math.random() - 0.5) * 2 * f) / FPS
  return Array.from({ length: BASELINE_SWINGS }, () => ({ back: jitter(back, 1.2), down: jitter(down, 0.4) }))
}
