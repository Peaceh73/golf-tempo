import { ensureDuration, frameDuration, trackVideo, type PoseSample } from './pose'
import { findStrikes } from './strike'
import { detectSwing, type SwingResult } from './swingDetect'

export interface ClipAnalysis {
  result: SwingResult
  samples: PoseSample[]
}

/** Analysis failure; `message` is a reason key ('no-body', 'no-swing', 'engine'). */
export class ClipError extends Error {
  samples: PoseSample[]
  constructor(reason: string, samples: PoseSample[]) {
    super(reason)
    this.samples = samples
  }
}

interface Options {
  leftHanded: boolean
  short: boolean
  signal: AbortSignal
  onProgress?: (step: string, progress: number) => void
  /** Called once the clip's frame rate and frame count are known. */
  onFrames?: (fps: number, frames: number) => void
}

/** Finds the swing in a clip: strike sound, a coarse pose pass, then every frame across the swing. */
export async function analyzeClip(v: HTMLVideoElement, blob: Blob, o: Options): Promise<ClipAnalysis> {
  const say = (step: string, p: number) => !o.signal.aborted && o.onProgress?.(step, p)
  let samples: PoseSample[] = []
  try {
    say('Listening for the strike', 0)
    const [dur, strikes] = await Promise.all([ensureDuration(v), findStrikes(blob)])
    const frame = await frameDuration(v)
    o.onFrames?.(1 / frame, Math.max(1, Math.round(dur / frame)))
    const from = strikes.length ? Math.max(0, strikes[0] - 3.5) : 0
    const to = strikes.length ? Math.min(dur, strikes[strikes.length - 1] + 1) : dur
    const coarseStep = to - from > 20 ? 0.15 : 0.1
    say('Finding your swing', 0)
    const coarse = await trackVideo(v, {
      from,
      to,
      frame,
      stride: Math.max(1, Math.round(coarseStep / frame)),
      signal: o.signal,
      onProgress: (p) => say('Finding your swing', p * 0.4),
    })
    samples = coarse
    const rough = detectSwing(coarse, strikes, o.leftHanded, o.short)
    if (typeof rough === 'string') throw new ClipError(rough, samples)
    const f0 = Math.max(0, rough.events.start - 0.6)
    const f1 = Math.min(dur, rough.events.impact + 0.4)
    const fine = await trackVideo(v, {
      from: f0,
      to: f1,
      frame,
      stride: Math.max(1, Math.round(1 / 120 / frame)),
      signal: o.signal,
      onProgress: (p) => say('Tracking your body', 0.4 + p * 0.6),
    })
    samples = [...coarse.filter((s) => s.t < f0 || s.t > f1), ...fine].sort((a, b) => a.t - b.t)
    const result = detectSwing(samples, strikes, o.leftHanded, o.short)
    if (typeof result === 'string') throw new ClipError(result, samples)
    return { result, samples }
  } catch (e) {
    if (e instanceof ClipError) throw e
    if (import.meta.env.DEV) console.warn('Swing analysis failed', e)
    throw new ClipError(o.signal.aborted ? 'aborted' : 'engine', samples)
  }
}
