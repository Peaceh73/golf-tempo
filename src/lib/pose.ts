import { PoseLandmarker } from '@mediapipe/tasks-vision'

import type { Pt, PoseSample } from './landmarks'

export { LM, type Pt, type PoseSample } from './landmarks'

const base = `${import.meta.env.BASE_URL}`
let loading: Promise<PoseLandmarker> | null = null
let clock = 0

export function loadPose(): Promise<PoseLandmarker> {
  if (!loading) {
    const fileset = {
      wasmLoaderPath: `${base}mediapipe/vision_wasm_internal.js`,
      wasmBinaryPath: `${base}mediapipe/vision_wasm_internal.wasm`,
    }
    const make = (delegate: 'GPU' | 'CPU') =>
      PoseLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: `${base}models/pose_landmarker_full.task`, delegate },
        runningMode: 'VIDEO',
        numPoses: 1,
      })
    // CPU by default: a WebGL failure inside the Android WebView can take the whole app down,
    // while the CPU path is fast enough for a few hundred frames.
    const gpu = typeof localStorage !== 'undefined' && localStorage.getItem('poseGpu') === '1'
    loading = gpu ? make('GPU').catch(() => make('CPU')) : make('CPU')
    loading.catch(() => (loading = null))
  }
  return loading
}

/**
 * Seeks to `t` and resolves once the new frame is actually presented (some WebViews fire
 * `seeked` before the frame is painted), with that frame's media time when known.
 */
function seek(v: HTMLVideoElement, t: number): Promise<number | null> {
  return new Promise((resolve) => {
    let seeked = false
    let painted: number | null | undefined
    let timer = 0
    const finish = () => {
      if (!seeked || painted === undefined) return
      clearTimeout(timer)
      resolve(painted)
    }
    if (typeof v.requestVideoFrameCallback === 'function')
      v.requestVideoFrameCallback((_, meta) => {
        painted = meta.mediaTime
        finish()
      })
    else painted = null
    v.addEventListener(
      'seeked',
      () => {
        seeked = true
        if (painted === undefined)
          timer = window.setTimeout(() => {
            painted = null
            finish()
          }, 300)
        finish()
      },
      { once: true },
    )
    v.currentTime = t
  })
}

/** Measures the clip's frame duration by playing a few frames (falls back to 30 fps). */
export async function frameDuration(v: HTMLVideoElement): Promise<number> {
  if (typeof v.requestVideoFrameCallback !== 'function') return 1 / 30
  const times: number[] = []
  await new Promise<void>((resolve) => {
    const done = () => {
      v.pause()
      resolve()
    }
    const onFrame: VideoFrameRequestCallback = (_, meta) => {
      times.push(meta.mediaTime)
      if (times.length >= 12) done()
      else v.requestVideoFrameCallback(onFrame)
    }
    v.requestVideoFrameCallback(onFrame)
    v.play().catch(done)
    setTimeout(done, 1500)
  })
  const diffs = times.slice(1).map((x, i) => x - times[i]).filter((d) => d > 1e-4).sort((a, b) => a - b)
  if (diffs.length < 3) return 1 / 30
  // Slow decoders drop frames during playback, which only lengthens gaps: take the shortest
  // gap seen twice and snap it to a standard camera rate.
  const d = diffs.find((x, i) => i + 1 < diffs.length && diffs[i + 1] - x < 0.002) ?? diffs[0]
  const fps = [24, 25, 30, 50, 60, 120, 240].reduce((a, b) => (Math.abs(1 / b - d) < Math.abs(1 / a - d) ? b : a))
  return 1 / fps
}

/** Makes MediaRecorder WebM clips (no duration header) seekable and returns the duration. */
export async function ensureDuration(v: HTMLVideoElement): Promise<number> {
  if (Number.isFinite(v.duration) && v.duration > 0) return v.duration
  await new Promise<void>((resolve) => {
    const onChange = () => {
      if (Number.isFinite(v.duration)) {
        v.removeEventListener('durationchange', onChange)
        resolve()
      }
    }
    v.addEventListener('durationchange', onChange)
    v.currentTime = 1e7
  })
  await seek(v, 0)
  return v.duration
}

/**
 * Runs the pose tracker over [from, to] of a paused video, every `stride` frames.
 * Samples are stamped with the frame's presentation time.
 */
export async function trackVideo(
  v: HTMLVideoElement,
  {
    from,
    to,
    frame,
    stride = 1,
    onProgress,
    signal,
  }: { from: number; to: number; frame: number; stride?: number; onProgress?: (p: number) => void; signal?: AbortSignal },
): Promise<PoseSample[]> {
  const pose = await loadPose()
  v.pause()
  const out: PoseSample[] = []
  const k0 = Math.max(0, Math.floor(from / frame))
  const k1 = Math.floor(to / frame)
  for (let k = k0; k <= k1; k += stride) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    const shown = await seek(v, (k + 0.5) * frame)
    onProgress?.((k - k0) / Math.max(1, k1 - k0))
    clock += 40
    const res = pose.detectForVideo(v, clock)
    const lm = res.landmarks[0]
    out.push({
      t: shown != null && Math.abs(shown - k * frame) < frame ? shown : k * frame,
      pts: lm ? lm.map((p) => [p.x * v.videoWidth, p.y * v.videoHeight, p.visibility ?? 1] as Pt) : null,
    })
  }
  return out
}
