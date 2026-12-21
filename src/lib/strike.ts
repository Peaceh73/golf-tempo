/** Ball-strike detection from audio: a short, loud, broadband click. */

const HOP = 0.0025

/** Finds strike-like transients in a recorded clip; returns their onset times in seconds. */
export async function findStrikes(blob: Blob): Promise<number[]> {
  if (blob.size > 400e6) return []
  let audio: AudioBuffer
  try {
    const ctx = new OfflineAudioContext(1, 1, 48000)
    audio = await ctx.decodeAudioData(await blob.arrayBuffer())
  } catch {
    return []
  }
  const x = audio.getChannelData(0)
  const sr = audio.sampleRate
  const hop = Math.max(1, Math.round(HOP * sr))
  const n = Math.floor(x.length / hop)
  if (n < 10) return []
  // High-passed energy (first difference) per hop.
  const e = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    let s = 0
    for (let j = i * hop + 1; j < (i + 1) * hop; j++) {
      const d = x[j] - x[j - 1]
      s += d * d
    }
    e[i] = s / hop
  }
  const sorted = Float32Array.from(e).sort()
  const floor = sorted[Math.floor(n * 0.5)] + 1e-9
  const loud = sorted[Math.floor(n * 0.999)]
  const back = Math.round(0.1 / HOP)
  const gap = Math.round(0.4 / HOP)
  const cand: { i: number; score: number }[] = []
  for (let i = 1; i < n - 1; i++) {
    if (e[i] < e[i - 1] || e[i] < e[i + 1]) continue
    if (e[i] < floor * 60 || e[i] < loud * 0.25) continue
    let before = 0
    for (let j = Math.max(0, i - back); j < i - 2; j++) before += e[j]
    before = before / Math.max(1, i - 2 - Math.max(0, i - back)) + floor
    const score = e[i] / before
    if (score > 25) cand.push({ i, score })
  }
  cand.sort((a, b) => b.score - a.score)
  const picked: number[] = []
  for (const c of cand) if (picked.every((p) => Math.abs(p - c.i) > gap)) picked.push(c.i)
  // Onset: first sample before the peak where the click rises above a fifth of its peak level.
  return picked
    .map((i) => {
      const peak = e[i]
      let k = i
      while (k > 0 && e[k - 1] > peak * 0.2 && i - k < 8) k--
      const start = k * hop
      let thr = 0
      for (let j = start; j < (i + 1) * hop; j++) thr = Math.max(thr, Math.abs(x[j] - x[j - 1] || 0))
      let s = start
      while (s < (i + 1) * hop && Math.abs(x[s] - x[s - 1] || 0) < thr * 0.3) s++
      return s / sr
    })
    .sort((a, b) => a - b)
}

/** Live mic monitor that calls `onStrike` when a strike-like transient arrives. */
export function watchStrikes(stream: MediaStream, onStrike: () => void): () => void {
  const ctx = new AudioContext()
  const src = ctx.createMediaStreamSource(stream)
  const an = ctx.createAnalyser()
  an.fftSize = 1024
  src.connect(an)
  const buf = new Float32Array(an.fftSize)
  let avg = 0
  let raf = 0
  let armedAt = performance.now() + 800
  const loop = () => {
    an.getFloatTimeDomainData(buf)
    let peak = 0
    let s = 0
    for (let i = 1; i < buf.length; i++) {
      const d = buf[i] - buf[i - 1]
      s += d * d
      peak = Math.max(peak, Math.abs(buf[i]))
    }
    const rms = Math.sqrt(s / buf.length)
    const now = performance.now()
    if (now > armedAt && peak > 0.3 && rms > avg * 12 + 0.01) {
      armedAt = now + 1500
      onStrike()
    }
    avg = avg * 0.97 + rms * 0.03
    raf = requestAnimationFrame(loop)
  }
  raf = requestAnimationFrame(loop)
  return () => {
    cancelAnimationFrame(raf)
    src.disconnect()
    ctx.close().catch(() => {})
  }
}
