import { useEffect, useMemo, useRef, useState } from 'react'
import { loadVideo, useHistory, type SwingEntry } from '../lib/history'
import { REF_EVENTS } from '../lib/reference'
import { FPS, type Mode } from '../lib/tempo'

type Events = { start: number; top: number; impact: number }


export interface CompareSide {
  label: string
  blob: Blob
  events: Events
  entryId?: string
}

/** Swing phase -> clip time: 0 = Start, 100 = Top, 200 = Impact (piecewise linear). */
function timeAt(e: Events, p: number) {
  const back = e.top - e.start
  const down = e.impact - e.top
  if (p <= 100) return Math.max(0, e.start + (p / 100) * back)
  if (p <= 200) return e.top + ((p - 100) / 100) * down
  return e.impact + ((p - 200) / 100) * down
}

const PHASES = [
  { p: 0, tag: 'Start', cls: 'text-sky-300' },
  { p: 100, tag: 'Top', cls: 'text-amber' },
  { p: 200, tag: 'Impact', cls: 'text-neon' },
]

interface Option {
  id: string
  label: string
  load: () => Promise<CompareSide | null>
}

export function CompareView({ a, want, mode, onClose }: { a: CompareSide; want: number; mode: Mode; onClose: () => void }) {
  const history = useHistory()
  const options = useMemo<Option[]>(() => {
    const score = (x: SwingEntry) => (x.starred ? -1 : 0) + Math.abs(x.back / x.down - want)
    const saved = history
      .filter((x) => x.hasVideo && x.mode === mode && x.id !== a.entryId)
      .sort((p, q) => score(p) - score(q))
      .slice(0, 12)
      .map<Option>((x, i) => ({
        id: x.id,
        label: `${x.starred ? '★ ' : i === 0 && Math.abs(x.back / x.down - want) <= want * 0.1 ? 'Best · ' : ''}${(x.back / x.down).toFixed(2)}:1 · ${new Date(x.at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`,
        load: async () => {
          const blob = await loadVideo(x.id)
          return blob && { label: x.name, blob, events: x.events, entryId: x.id }
        },
      }))
    const ref: Option = {
      id: 'ref',
      label: 'Reference 21/7',
      load: async () => {
        const res = await fetch(`${import.meta.env.BASE_URL}test-swing.mp4`).catch(() => null)
        return res?.ok ? { label: 'Reference 21/7', blob: await res.blob(), events: REF_EVENTS } : null
      },
    }
    return mode === 'full' ? [...saved.slice(0, 1), ref, ...saved.slice(1)] : saved
  }, [history, mode, want, a.entryId])

  const [pick, setPick] = useState<string | null>(options[0]?.id ?? null)
  const [b, setB] = useState<CompareSide | null>(null)
  const [phase, setPhase] = useState(200)
  const [playing, setPlaying] = useState(false)
  const va = useRef<HTMLVideoElement>(null)
  const vb = useRef<HTMLVideoElement>(null)
  const urlA = useMemo(() => URL.createObjectURL(a.blob), [a.blob])
  const urlB = useMemo(() => (b ? URL.createObjectURL(b.blob) : null), [b])
  useEffect(() => () => URL.revokeObjectURL(urlA), [urlA])
  useEffect(() => () => (urlB ? URL.revokeObjectURL(urlB) : undefined), [urlB])

  useEffect(() => {
    const o = options.find((x) => x.id === pick)
    if (!o) return
    let live = true
    o.load().then((side) => live && setB(side))
    return () => {
      live = false
    }
  }, [pick]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (playing) return
    if (va.current) va.current.currentTime = timeAt(a.events, phase)
    if (vb.current && b) vb.current.currentTime = timeAt(b.events, phase)
  }, [phase, a.events, b, playing])

  /** Plays both from just before Start at real speed, so the faster swing reaches impact first. */
  const play = () => {
    const pairs = [
      [va.current, a.events],
      [vb.current, b?.events],
    ] as const
    setPlaying(true)
    let raf = 0
    const ends: boolean[] = []
    pairs.forEach(([v, e], i) => {
      if (!v || !e) return (ends[i] = true)
      v.currentTime = Math.max(0, e.start - 0.3)
      v.playbackRate = 0.5
      void v.play()
    })
    const tick = () => {
      pairs.forEach(([v, e], i) => {
        if (v && e && !ends[i] && v.currentTime >= e.impact + 0.4) {
          v.pause()
          ends[i] = true
        }
      })
      if (ends[0] && ends[1]) {
        setPlaying(false)
        setPhase(200)
        return
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }

  const side = (s: CompareSide | null, url: string | null, ref: React.RefObject<HTMLVideoElement | null>, tone: string) => (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="relative aspect-[9/14] overflow-hidden rounded-xl border border-line bg-black">
        {url && <video
            ref={ref}
            src={url}
            muted
            playsInline
            preload="auto"
            onLoadedMetadata={(e) => s && (e.currentTarget.currentTime = timeAt(s.events, phase))}
            className="absolute inset-0 h-full w-full object-contain"
          />}
        {!url && <div className="absolute inset-0 grid place-items-center text-xs text-slate-500">No saved swing</div>}
      </div>
      {s && (
        <div className="text-center leading-tight">
          <div className={`truncate text-[11px] font-bold ${tone}`}>{s.label}</div>
          <div className="text-[11px] text-slate-300 tabular-nums">
            {((s.events.top - s.events.start) / (s.events.impact - s.events.top)).toFixed(2)}:1 · {Math.round((s.events.top - s.events.start) * FPS)}/
            {Math.round((s.events.impact - s.events.top) * FPS)}f
          </div>
        </div>
      )}
    </div>
  )

  return (
    <div className="fixed inset-0 z-40 flex justify-center bg-black/70" role="dialog" aria-label="Compare swings">
      <div className="flex h-full w-full max-w-md flex-col gap-3 overflow-y-auto bg-panel px-4 pt-[calc(env(safe-area-inset-top)+14px)] pb-[calc(env(safe-area-inset-bottom)+16px)]">
        <div className="flex items-center justify-between">
          <div className="text-sm font-extrabold tracking-wide text-slate-50">COMPARE SWINGS</div>
          <button onClick={onClose} className="rounded-full px-2 py-1 text-sm font-semibold text-slate-400">
            ✕
          </button>
        </div>
        <div className="no-scrollbar flex gap-1.5 overflow-x-auto">
          {options.map((o) => (
            <button
              key={o.id}
              onClick={() => setPick(o.id)}
              className={`shrink-0 rounded-full border px-2.5 py-1 text-[11px] font-semibold tabular-nums ${
                pick === o.id ? 'border-sky-400 bg-sky-400/15 text-sky-200' : 'border-line bg-panel-2 text-slate-300'
              }`}
            >
              {o.label}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-2">
          {side(a, urlA, va, 'text-neon')}
          {side(b, urlB, vb, 'text-sky-300')}
        </div>
        <div className="space-y-2">
          <input
            type="range"
            aria-label="Swing phase"
            className="slider w-full"
            style={{ ['--fill' as string]: `${((phase + 50) / 300) * 100}%` }}
            min={-50}
            max={250}
            value={phase}
            disabled={playing}
            onChange={(e) => setPhase(Number(e.target.value))}
          />
          <div className="flex gap-1.5">
            {PHASES.map((p) => (
              <button
                key={p.tag}
                onClick={() => setPhase(p.p)}
                disabled={playing}
                className={`flex-1 rounded-full border px-2 py-1.5 text-[11px] font-bold ${phase === p.p ? 'border-current bg-white/5' : 'border-line bg-panel-2'} ${p.cls}`}
              >
                {p.tag}
              </button>
            ))}
            <button
              onClick={play}
              disabled={playing || !b}
              className="flex-1 rounded-full border border-neon/60 bg-emerald/10 px-2 py-1.5 text-[11px] font-bold text-neon disabled:opacity-40"
            >
              ▶ ½ speed
            </button>
          </div>
          <p className="text-xs leading-relaxed text-slate-500">
            The slider lines both swings up at Start, Top and Impact so you can compare positions. Play runs both at half speed from their own start, so the
            quicker swing reaches impact first.
          </p>
        </div>
      </div>
    </div>
  )
}
