import { useEffect, useRef, useState } from 'react'
import type { TempoEngine } from '../lib/audio'

const HITS = [
  { label: 'On Time', ms: 0 },
  { label: 'Early', ms: -45 },
  { label: 'Late', ms: 60 },
]
const TOLERANCE_MS = 20
const SCALE_MS = 100

function judge(offset: number) {
  if (Math.abs(offset) <= TOLERANCE_MS) return { text: 'ON TIME', color: '#22C55E' }
  return offset < 0 ? { text: 'EARLY', color: '#F59E0B' } : { text: 'LATE', color: '#F87171' }
}

/** Simulates a ball-strike detection relative to Tone 3 and shows timing feedback. */
export function SimMicPanel({ engine, onClose }: { engine: TempoEngine; onClose: () => void }) {
  const [hit, setHit] = useState<{ ms: number; n: number } | null>(null)
  const [pending, setPending] = useState(false)
  const timer = useRef(0)
  useEffect(() => () => clearTimeout(timer.current), [])

  const fire = async (offset: number) => {
    setPending(true)
    const wait = await engine.simHit(offset)
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => {
      setPending(false)
      setHit((h) => ({ ms: offset, n: (h?.n ?? 0) + 1 }))
    }, wait * 1000)
  }

  const j = hit && judge(hit.ms)
  const pos = (v: number) => `${50 + (Math.max(-SCALE_MS, Math.min(SCALE_MS, v)) / SCALE_MS) * 50}%`

  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between text-[11px] font-semibold tracking-wider text-slate-400">
        <span>SIM MIC HIT · BALL STRIKE vs TONE 3</span>
        <button onClick={onClose} className="rounded-full px-2 py-0.5 text-neon hover:bg-slate-800">
          EXIT
        </button>
      </div>
      <div
        key={hit?.n ?? 0}
        className={`rounded-2xl border bg-panel px-4 py-2.5 ${hit ? 'flash-in' : ''}`}
        style={{ borderColor: j ? `${j.color}80` : undefined, ['--flash' as string]: j?.color }}
        aria-live="polite"
      >
        <div className="flex items-baseline justify-between">
          <span className="text-sm font-extrabold tracking-wide" style={{ color: j?.color ?? '#64748b' }}>
            {pending ? 'LISTENING…' : (j?.text ?? 'NO HIT YET')}
          </span>
          <span className="font-mono text-lg font-bold tabular-nums" style={{ color: j?.color ?? '#64748b' }}>
            {hit ? `${hit.ms > 0 ? '+' : ''}${hit.ms} ms` : '-'}
          </span>
        </div>
        <div className="relative mt-2 h-2 rounded-full bg-slate-800">
          <div
            className="absolute inset-y-0 rounded-full bg-neon/25"
            style={{ left: pos(-TOLERANCE_MS), right: `calc(100% - ${pos(TOLERANCE_MS)})` }}
          />
          <div className="absolute inset-y-[-3px] left-1/2 w-px bg-neon" />
          {hit && (
            <div
              className="absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-slate-950 transition-[left] duration-300"
              style={{ left: pos(hit.ms), background: j!.color }}
            />
          )}
        </div>
        <div className="mt-1 flex justify-between text-[9px] text-slate-500 tabular-nums">
          <span>EARLY −{SCALE_MS}</span>
          <span>TONE 3 · ±{TOLERANCE_MS} ms</span>
          <span>+{SCALE_MS} LATE</span>
        </div>
      </div>
      <div className="flex gap-2">
        {HITS.map((h) => (
          <button
            key={h.label}
            onClick={() => fire(h.ms)}
            disabled={pending}
            className="flex-1 rounded-full border border-line bg-panel py-2.5 text-xs font-semibold text-slate-200 disabled:opacity-50"
          >
            {h.label} <span className="text-slate-400 tabular-nums">{h.ms > 0 ? `+${h.ms}` : h.ms}ms</span>
          </button>
        ))}
      </div>
    </div>
  )
}
