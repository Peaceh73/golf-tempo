import { useMemo, useState } from 'react'
import { clearHistory, removeSwing, stats, updateSwing, useHistory, type Stats, type SwingEntry } from '../lib/history'
import { FPS, MODE_RATIO, type Mode } from '../lib/tempo'
import { Segmented } from './ui'

const dayKey = (ms: number) => new Date(ms).toDateString()
const dayLabel = (ms: number) => {
  const today = dayKey(Date.now())
  const yesterday = dayKey(Date.now() - 864e5)
  const k = dayKey(ms)
  return k === today ? 'Today' : k === yesterday ? 'Yesterday' : new Date(ms).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })
}
const frames = (s: number) => Math.round(s * FPS)

export function HistoryView({ mode: initialMode, onOpen }: { mode: Mode; onOpen: (e: SwingEntry) => void }) {
  const all = useHistory()
  const [mode, setMode] = useState<Mode>(initialMode)
  const want = MODE_RATIO[mode]
  const list = useMemo(() => all.filter((x) => x.mode === mode), [all, mode])
  const today = list.filter((x) => dayKey(x.at) === dayKey(Date.now()))
  const days = useMemo(() => {
    const out: { key: string; items: SwingEntry[] }[] = []
    for (const x of list) {
      const k = dayKey(x.at)
      if (out[out.length - 1]?.key !== k) out.push({ key: k, items: [] })
      out[out.length - 1].items.push(x)
    }
    return out
  }, [list])
  const [open, setOpen] = useState<string | null>(dayKey(Date.now()))

  return (
    <div className="no-scrollbar flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 pt-3 pb-[calc(env(safe-area-inset-bottom)+16px)]">
      <div className="flex justify-center">
        <Segmented
          label="Swing type"
          value={mode}
          onChange={setMode}
          options={[
            { id: 'full', label: 'FULL SWING 3:1' },
            { id: 'short', label: 'SHORT GAME 2:1' },
          ]}
        />
      </div>

      {!list.length ? (
        <div className="rounded-2xl border border-dashed border-line px-4 py-8 text-center text-sm text-slate-400">
          No {mode === 'full' ? 'full swings' : 'short-game swings'} saved yet. Swings you record, upload or capture hands-free in ANALYZE are saved here
          automatically.
        </div>
      ) : (
        <>
          <div className="grid grid-cols-3 gap-2">
            <StatCard title="TODAY" s={stats(today, want)} want={want} />
            <StatCard title="LAST 20" s={stats(list.slice(0, 20), want)} want={want} />
            <StatCard title={`ALL · ${list.length}`} s={stats(list, want)} want={want} />
          </div>
          <Trend list={list.slice(0, 60).reverse()} want={want} />
          <div className="space-y-2">
            {days.map((d) => {
              const s = stats(d.items, want)!
              const isOpen = open === d.key
              return (
                <div key={d.key} className="overflow-hidden rounded-2xl border border-line bg-panel-2">
                  <button onClick={() => setOpen(isOpen ? null : d.key)} className="flex w-full items-center justify-between px-3 py-2.5 text-left">
                    <div>
                      <div className="text-sm font-bold text-slate-100">{dayLabel(d.items[0].at)}</div>
                      <div className="text-[11px] text-slate-400 tabular-nums">
                        {s.n} swing{s.n > 1 ? 's' : ''} · avg {frames(s.back)}/{frames(s.down)}f · {Math.round(s.onTarget * 100)}% on {want}:1
                      </div>
                    </div>
                    <div className="text-right">
                      <div className={`text-base font-extrabold tabular-nums ${inBand(s.ratio, want) ? 'text-neon' : 'text-amber'}`}>{s.ratio.toFixed(2)}:1</div>
                      <div className="text-[10px] text-slate-500 tabular-nums">± {s.spread.toFixed(2)}</div>
                    </div>
                  </button>
                  {isOpen && (
                    <ul className="divide-y divide-line/60 border-t border-line/60">
                      {d.items.map((x) => (
                        <SwingRow key={x.id} x={x} want={want} onOpen={onOpen} />
                      ))}
                    </ul>
                  )}
                </div>
              )
            })}
          </div>
          <button
            onClick={() => confirm('Delete all saved swings and their videos?') && clearHistory()}
            className="self-center rounded-full px-3 py-1.5 text-[11px] font-semibold text-slate-500"
          >
            Clear history
          </button>
        </>
      )}
    </div>
  )
}

const inBand = (r: number, want: number) => r >= want * 0.9 && r <= want * 1.1

function StatCard({ title, s, want }: { title: string; s: Stats | null; want: number }) {
  return (
    <div className="rounded-2xl border border-line bg-panel-2 px-2 py-2 text-center">
      <div className="text-[9px] font-bold tracking-widest text-slate-500">{title}</div>
      <div className={`text-lg leading-tight font-extrabold tabular-nums ${!s ? 'text-slate-600' : inBand(s.ratio, want) ? 'text-neon' : 'text-amber'}`}>
        {s ? `${s.ratio.toFixed(2)}:1` : '-'}
      </div>
      <div className="text-[10px] text-slate-400 tabular-nums">{s ? `± ${s.spread.toFixed(2)} · ${Math.round(s.onTarget * 100)}% on` : 'no swings'}</div>
      <div className="text-[10px] text-slate-500 tabular-nums">{s ? `${frames(s.back)}/${frames(s.down)}f · n=${s.n}` : ''}</div>
    </div>
  )
}

/** Ratio of each swing (oldest left) with the target band and a 10-swing rolling average. */
function Trend({ list, want }: { list: SwingEntry[]; want: number }) {
  if (list.length < 2) return null
  const W = 320
  const H = 110
  const lo = want * 0.6
  const hi = want * 1.4
  const x = (i: number) => 8 + (i / (list.length - 1)) * (W - 16)
  const y = (r: number) => 6 + (1 - (Math.min(hi, Math.max(lo, r)) - lo) / (hi - lo)) * (H - 12)
  const rs = list.map((s) => s.back / s.down)
  const avg = rs.map((_, i) => {
    const w = rs.slice(Math.max(0, i - 9), i + 1)
    return w.reduce((a, b) => a + b, 0) / w.length
  })
  return (
    <div className="rounded-2xl border border-line bg-panel-2 px-2 pt-2 pb-1">
      <div className="flex justify-between px-1 text-[9px] font-bold tracking-widest text-slate-500">
        <span>RATIO TREND · LAST {list.length}</span>
        <span className="text-slate-400">
          <span className="text-neon">■</span> {(want * 0.9).toFixed(1)}–{(want * 1.1).toFixed(1)}:1 · <span className="text-sky-300">—</span> 10-swing avg
        </span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Tempo ratio trend">
        <rect x="0" y={y(want * 1.1)} width={W} height={y(want * 0.9) - y(want * 1.1)} fill="#22C55E" opacity="0.12" />
        <line x1="0" x2={W} y1={y(want)} y2={y(want)} stroke="#22C55E" strokeOpacity="0.4" strokeDasharray="4 4" />
        <polyline points={avg.map((r, i) => `${x(i)},${y(r)}`).join(' ')} fill="none" stroke="#7DD3FC" strokeWidth="2" />
        {rs.map((r, i) => (
          <circle key={i} cx={x(i)} cy={y(r)} r="2.8" fill={inBand(r, want) ? '#4ADE80' : '#F59E0B'} />
        ))}
      </svg>
    </div>
  )
}

function SwingRow({ x, want, onOpen }: { x: SwingEntry; want: number; onOpen: (e: SwingEntry) => void }) {
  const r = x.back / x.down
  const how = x.impactFrom === 'manual' ? 'marked by hand' : x.impactFrom === 'sound' ? 'impact by sound' : 'impact by motion'
  return (
    <li className="flex items-center gap-2 px-3 py-2">
      <button
        onClick={() => updateSwing(x.id, { starred: !x.starred })}
        aria-label={x.starred ? 'Unstar swing' : 'Star as best swing'}
        className={`text-base ${x.starred ? 'text-amber' : 'text-slate-600'}`}
      >
        ★
      </button>
      <div className="min-w-0 flex-1 leading-tight">
        <div className="flex items-baseline gap-2">
          <span className={`text-sm font-extrabold tabular-nums ${inBand(r, want) ? 'text-neon' : 'text-amber'}`}>{r.toFixed(2)}:1</span>
          <span className="text-[11px] text-slate-300 tabular-nums">
            {frames(x.back)}/{frames(x.down)}f
          </span>
          {x.unsure.length > 0 && <span className="text-[10px] font-bold text-amber">? unsure</span>}
        </div>
        <div className="truncate text-[10px] text-slate-500">
          {new Date(x.at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })} · target {x.target} · {how}
          {x.checks ? ` · ${[x.checks.head ? '' : 'head', x.checks.hips ? '' : 'hips', x.checks.hands ? '' : 'hands'].filter(Boolean).join(', ') || 'checks ✓'}` : ''}
        </div>
      </div>
      {x.hasVideo && (
        <button onClick={() => onOpen(x)} className="rounded-full border border-line bg-panel px-2.5 py-1 text-[11px] font-semibold text-slate-200">
          ▶ Open
        </button>
      )}
      <button onClick={() => confirm('Delete this swing?') && removeSwing(x.id)} aria-label="Delete swing" className="px-1 text-sm text-slate-500">
        ✕
      </button>
    </li>
  )
}
