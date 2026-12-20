import { useEffect, useRef, useState } from 'react'
import { FOLLOW_SEC, HOLD_SEC } from '../lib/audio'
import { CELL_H, CELL_W, FRAMES, framesAt, frameOnsets } from '../lib/sprite'
import { FPS } from '../lib/tempo'
import { SpriteFrame } from './Sprite'

interface SimPreset {
  id: string
  label: string
  back: number
  down: number
}

const SIM_PRESETS: SimPreset[] = [
  { id: 'perfect', label: 'Perfect', back: 24, down: 8 },
  { id: 'slow', label: 'Too Slow Backswing', back: 30, down: 8 },
  { id: 'rushed', label: 'Rushed Downswing', back: 24, down: 6 },
]
const TARGET = { back: 24, down: 8, ratio: 3 }
const PREROLL = 0.4
const FRAME_NAMES = ['Address', 'Takeaway', 'Halfway back', 'Three-quarter', 'Top of backswing', 'Downswing', 'Impact', 'Finish']
const KEY: Record<number, { tag: string; color: string; text: string }> = {
  0: { tag: 'START', color: 'bg-sky-400', text: 'text-sky-300' },
  4: { tag: 'TOP', color: 'bg-amber', text: 'text-amber' },
  6: { tag: 'IMPACT', color: 'bg-neon', text: 'text-neon' },
}

interface Analysis {
  preset: SimPreset
  /** Camera-frame-quantized onset of each sprite frame, seconds from the start. */
  times: number[]
  back: number
  down: number
  ratio: number
  verdict: { text: string; tone: string }
}

/** Snaps a time to the 30 fps capture frame on which the pose would first be recorded. */
const toCapture = (t: number) => Math.ceil(t * FPS - 1e-6) / FPS
const ms = (s: number) => `${Math.round(s * 1000)} ms`

function analyze(preset: SimPreset): Analysis {
  const times = frameOnsets(preset.back / FPS, preset.down / FPS).map(toCapture)
  const back = times[4] - times[0]
  const down = times[6] - times[4]
  const ratio = back / down
  let verdict = { text: 'On tempo: 3:1', tone: 'text-neon' }
  if (Math.abs(ratio - TARGET.ratio) > 0.15) {
    if (down * FPS < TARGET.down - 0.5) verdict = { text: 'Downswing rushed: smooth the transition', tone: 'text-amber' }
    else if (back * FPS > TARGET.back + 0.5) verdict = { text: 'Backswing too slow: speed up the takeaway', tone: 'text-amber' }
    else verdict = { text: ratio > TARGET.ratio ? 'Downswing too quick' : 'Backswing too quick', tone: 'text-amber' }
  }
  return { preset, times, back, down, ratio, verdict }
}

export function AnalyzeView({ leftHanded }: { leftHanded: boolean }) {
  const [result, setResult] = useState<Analysis | null>(null)
  const [playing, setPlaying] = useState<SimPreset | null>(null)
  const [live, setLive] = useState<{ frames: [number, number, number]; t: number }>({ frames: [0, 0, 0], t: 0 })
  const [sel, setSel] = useState(0)
  const startRef = useRef(0)

  useEffect(() => {
    if (!playing) return
    const back = playing.back / FPS
    const down = playing.down / FPS
    const end = back + down + FOLLOW_SEC + HOLD_SEC
    let raf = 0
    const loop = (now: number) => {
      if (!startRef.current) startRef.current = now
      const t = (now - startRef.current) / 1000 - PREROLL
      if (t >= end) {
        setResult(analyze(playing))
        setSel(0)
        setPlaying(null)
        return
      }
      setLive({ frames: t < 0 ? [0, 0, 0] : framesAt('full', { t, back, down }), t: Math.max(0, t) })
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [playing])

  const simulate = (p: SimPreset) => {
    startRef.current = 0
    setResult(null)
    setSel(0)
    setLive({ frames: [0, 0, 0], t: 0 })
    setPlaying(p)
  }

  const reviewing = !playing && result
  const frames: [number, number, number] = reviewing ? [sel, sel, 0] : live.frames
  const clock = reviewing ? result.times[sel] : live.t
  const key = reviewing ? KEY[sel] : undefined

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 px-4 pt-3 pb-[calc(env(safe-area-inset-bottom)+12px)]">
      {/* Viewfinder */}
      <div className="relative min-h-0 flex-1 overflow-hidden rounded-2xl border border-line bg-[#0d141c]">
        <svg
          viewBox={`-30 -6 ${CELL_W + 60} ${CELL_H + 12}`}
          className="h-full w-full"
          style={{ transform: leftHanded ? 'scaleX(-1)' : undefined }}
          aria-label={`Simulated camera, sprite frame ${frames[0] + 1} of ${FRAMES}`}
        >
          <SpriteFrame frame={frames[0]} next={frames[1]} blend={frames[2]} />
        </svg>
        {(['top-3 left-3 border-t-2 border-l-2', 'top-3 right-3 border-t-2 border-r-2', 'bottom-3 left-3 border-b-2 border-l-2', 'bottom-3 right-3 border-b-2 border-r-2'] as const).map((c) => (
          <span key={c} className={`pointer-events-none absolute h-5 w-5 rounded-[3px] border-slate-400/50 ${c}`} />
        ))}
        <span className="absolute top-5 left-6 flex items-center gap-1.5 rounded-full bg-black/40 px-2 py-0.5 text-[9px] font-bold tracking-wider text-slate-300">
          <span className={`h-1.5 w-1.5 rounded-full bg-red-500 ${playing ? 'animate-pulse' : ''}`} />
          SIMULATED FEED
        </span>
        <span className="absolute top-5 right-6 rounded bg-black/40 px-1.5 py-0.5 font-mono text-[10px] text-slate-300 tabular-nums">
          {clock.toFixed(3)}s
        </span>
        <span className="absolute bottom-5 left-6 rounded bg-black/40 px-1.5 py-0.5 text-[10px] font-semibold text-slate-300">
          {FPS} FPS · Frame {frames[0] + 1}/{FRAMES}
        </span>
        {key && (
          <span className={`absolute right-6 bottom-5 rounded-full border border-current px-2 py-0.5 text-[10px] font-bold tracking-wider ${key.text}`}>
            {key.tag}
          </span>
        )}
        {!playing && !result && (
          <span className="absolute inset-x-0 bottom-12 text-center text-xs text-slate-500">Tap a test swing below</span>
        )}
      </div>

      {/* Simulated swing presets */}
      <div className="grid grid-cols-3 gap-2">
        {SIM_PRESETS.map((p) => (
          <button
            key={p.id}
            onClick={() => simulate(p)}
            disabled={!!playing}
            className={`rounded-xl border px-1.5 py-2 text-center transition disabled:opacity-50 ${
              (playing ?? result?.preset)?.id === p.id ? 'border-neon/70 bg-emerald/10' : 'border-line bg-panel-2'
            }`}
          >
            <div className="text-[11px] leading-tight font-bold text-slate-100">{p.label}</div>
            <div className="mt-0.5 text-[10px] text-slate-400 tabular-nums">
              {p.back}/{p.down} · {(p.back / p.down).toFixed(2).replace(/0$/, '')}:1
            </div>
          </button>
        ))}
      </div>

      {/* Measured result */}
      <div className="rounded-2xl border border-line bg-panel-2 px-3 py-2.5" aria-live="polite">
        <div className="grid grid-cols-3 text-center">
          <Metric label="TEMPO RATIO" value={result ? `${result.ratio.toFixed(2)}:1` : '-'} tone={result?.verdict.tone} />
          <Metric label="BACKSWING" value={result ? `${result.back.toFixed(3)}s` : '-'} sub={result ? `${Math.round(result.back * FPS)}f` : ''} />
          <Metric label="DOWNSWING" value={result ? `${result.down.toFixed(3)}s` : '-'} sub={result ? `${Math.round(result.down * FPS)}f` : ''} />
        </div>
        <div className={`mt-1.5 text-center text-[11px] font-semibold ${result ? result.verdict.tone : 'text-slate-500'}`}>
          {playing ? 'Recording simulated swing…' : result ? result.verdict.text : 'No swing recorded yet'}
        </div>
      </div>

      {/* Frame-by-frame scrubber */}
      <div className={`space-y-2 ${result && !playing ? '' : 'pointer-events-none opacity-40'}`}>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setSel((s) => Math.max(0, s - 1))}
            className="rounded-full border border-line bg-panel-2 px-3 py-2 text-xs font-semibold text-slate-200"
          >
            ‹ Prev Frame
          </button>
          <div className="flex-1 text-center leading-tight">
            <div className="text-sm font-bold text-slate-100 tabular-nums">
              Frame {sel + 1} / {FRAMES}
            </div>
            <div className="text-[10px] text-slate-400 tabular-nums">
              {FRAME_NAMES[sel]} · {result ? `${result.times[sel].toFixed(3)}s (${ms(result.times[sel])})` : '-'}
            </div>
          </div>
          <button
            onClick={() => setSel((s) => Math.min(FRAMES - 1, s + 1))}
            className="rounded-full border border-line bg-panel-2 px-3 py-2 text-xs font-semibold text-slate-200"
          >
            Next Frame ›
          </button>
        </div>
        <input
          type="range"
          aria-label="Review frame"
          className="slider w-full"
          style={{ ['--fill' as string]: `${(sel / (FRAMES - 1)) * 100}%` }}
          min={0}
          max={FRAMES - 1}
          step={1}
          value={sel}
          onChange={(e) => setSel(Number(e.target.value))}
        />
        <div className="grid grid-cols-8 text-center">
          {Array.from({ length: FRAMES }, (_, i) => (
            <button key={i} onClick={() => setSel(i)} className="flex flex-col items-center gap-0.5">
              <span className={`text-[10px] tabular-nums ${i === sel ? 'font-bold text-slate-100' : 'text-slate-500'}`}>{i + 1}</span>
              {KEY[i] ? (
                <span className={`text-[8px] font-bold ${KEY[i].text}`}>{KEY[i].tag}</span>
              ) : (
                <span className="text-[8px] text-transparent">·</span>
              )}
              {KEY[i] && result && <span className={`text-[8px] tabular-nums ${KEY[i].text}`}>{ms(result.times[i])}</span>}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}

function Metric({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: string }) {
  return (
    <div>
      <div className="text-[9px] font-semibold tracking-wider text-slate-500">{label}</div>
      <div className={`text-lg leading-tight font-extrabold tabular-nums ${tone ?? 'text-slate-100'}`}>{value}</div>
      {sub !== undefined && <div className="text-[10px] text-slate-500 tabular-nums">{sub}</div>}
    </div>
  )
}
