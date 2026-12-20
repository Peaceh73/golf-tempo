import { useEffect, useRef, useState, type PointerEvent as RPointerEvent } from 'react'
import { FOLLOW_SEC, HOLD_SEC } from '../lib/audio'
import {
  CHECK_NAMES,
  CHECK_ORDER,
  GEO,
  SIM_PRESETS,
  analyze,
  coaching,
  handsAhead,
  headOutside,
  hipEdge,
  hipReached,
  shiftAt,
  tempoVerdict,
  type Analysis,
  type CheckId,
  type SimPreset,
} from '../lib/analysis'
import { CELL_H, CELL_W, FRAMES, framesAt } from '../lib/sprite'
import { FPS } from '../lib/tempo'
import { SpriteFrame } from './Sprite'
import { Sheet } from './ui'

const PREROLL = 0.4
const VIEW = { x: -30, y: -6, w: CELL_W + 60, h: CELL_H + 12 }
const FRAME_NAMES = ['Address', 'Takeaway', 'Halfway back', 'Three-quarter', 'Top of backswing', 'Downswing', 'Impact', 'Finish']
const OK = '#22C55E'
const WARN = '#F59E0B'
const BAD = '#F87171'
const IDLE = '#94A3B8'
type Marker = 'start' | 'top' | 'impact'
const MARKERS: { id: Marker; tag: string; text: string }[] = [
  { id: 'start', tag: 'START', text: 'text-sky-300' },
  { id: 'top', tag: 'TOP', text: 'text-amber' },
  { id: 'impact', tag: 'IMPACT', text: 'text-neon' },
]
const SIM_MARKERS: Record<Marker, number> = { start: 0, top: 4, impact: 6 }

const ms = (s: number) => `${Math.round(s * 1000)} ms`
const ratioText = (b: number, d: number) => `${(b / d).toFixed(2).replace(/\.?0+$/, '')}:1`

interface VideoState {
  url: string
  name: string
  frames: number
  frame: number
}

export function AnalyzeView({ leftHanded }: { leftHanded: boolean }) {
  const [result, setResult] = useState<Analysis | null>(null)
  const [playing, setPlaying] = useState<SimPreset | null>(null)
  const [live, setLive] = useState<{ frames: [number, number, number]; t: number; headLeft: boolean }>({
    frames: [0, 0, 0],
    t: 0,
    headLeft: false,
  })
  const [sel, setSel] = useState(0)
  const [guides, setGuides] = useState(true)
  const [card, setCard] = useState<CheckId | null>(null)
  const [video, setVideo] = useState<VideoState | null>(null)
  const [marks, setMarks] = useState<Record<Marker, number | null>>({ start: null, top: null, impact: null })
  const [head, setHead] = useState({ ...GEO.head })
  const [hipX, setHipX] = useState(GEO.hipLine)
  const startRef = useRef(0)
  const videoRef = useRef<HTMLVideoElement>(null)
  const svgRef = useRef<SVGSVGElement>(null)
  const drag = useRef<null | 'head' | 'radius' | 'hip'>(null)

  useEffect(() => {
    if (!playing) return
    const back = playing.back / FPS
    const down = playing.down / FPS
    const end = back + down + FOLLOW_SEC + HOLD_SEC
    let raf = 0
    let left = false
    const loop = (now: number) => {
      if (!startRef.current) startRef.current = now
      const t = (now - startRef.current) / 1000 - PREROLL
      if (t >= end) {
        setResult(analyze(playing))
        setSel(0)
        setPlaying(null)
        return
      }
      const frames: [number, number, number] = t < 0 ? [0, 0, 0] : framesAt('full', { t, back, down })
      if (t <= back + down && headOutside(frames[0], shiftAt(playing.fault, t, back, down))) left = true
      setLive({ frames, t: Math.max(0, t), headLeft: left })
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [playing])

  useEffect(() => () => (video ? URL.revokeObjectURL(video.url) : undefined), [video?.url]) // eslint-disable-line react-hooks/exhaustive-deps

  const simulate = (p: SimPreset) => {
    closeVideo()
    startRef.current = 0
    setResult(null)
    setSel(0)
    setCard(null)
    setLive({ frames: [0, 0, 0], t: 0, headLeft: false })
    setPlaying(p)
  }

  const openVideo = (file: File | undefined) => {
    if (!file) return
    setPlaying(null)
    setResult(null)
    setMarks({ start: null, top: null, impact: null })
    setVideo({ url: URL.createObjectURL(file), name: file.name, frames: 1, frame: 0 })
  }
  const closeVideo = () => {
    setVideo(null)
    setHead({ ...GEO.head })
    setHipX(GEO.hipLine)
  }
  const seekVideo = (frame: number) => {
    const v = videoRef.current
    if (!v || !video) return
    v.pause()
    const f = Math.max(0, Math.min(video.frames - 1, frame))
    v.currentTime = (f + 0.5) / FPS
    setVideo({ ...video, frame: f })
  }

  // Current sprite pose and fault shift.
  const reviewing = !playing && !!result
  const preset = playing ?? result?.preset
  const frames: [number, number, number] = reviewing ? [sel, sel, 0] : live.frames
  const f = frames[0]
  const clock = reviewing ? result.times[sel] : live.t
  const dx = preset
    ? shiftAt(preset.fault, clock, preset.back / FPS, preset.down / FPS)
    : 0

  // Guide colours.
  const headNow = !video && headOutside(f, dx)
  const headFault = playing ? live.headLeft : result ? !result.checks.head.ok : false
  const headColor = video ? IDLE : headNow ? BAD : headFault ? WARN : preset ? OK : IDLE
  const atImpact = !video && preset && f >= 6
  const hipColor = atImpact ? (hipReached(f, dx) ? OK : WARN) : IDLE
  const showHands = !video && preset && f === 6
  const handsColor = handsAhead(dx) ? OK : WARN

  const svgPoint = (e: RPointerEvent) => {
    const m = svgRef.current?.getScreenCTM()
    if (!m) return { x: 0, y: 0 }
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse())
    return { x: p.x, y: p.y }
  }
  const startDrag = (what: 'head' | 'radius' | 'hip') => (e: RPointerEvent) => {
    if (!video) return
    drag.current = what
    ;(e.target as Element).setPointerCapture(e.pointerId)
    e.stopPropagation()
  }
  const onMove = (e: RPointerEvent) => {
    if (!drag.current) return
    const p = svgPoint(e)
    if (drag.current === 'head') setHead((h) => ({ ...h, x: p.x, y: p.y }))
    else if (drag.current === 'radius') setHead((h) => ({ ...h, r: Math.max(10, Math.min(120, Math.hypot(p.x - h.x, p.y - h.y))) }))
    else setHipX(p.x)
  }
  const tap = (id: CheckId) => () => {
    if (!video && result) setCard(id)
  }
  const tappable = !video && !!result

  // Scrubber model (sprite frames or video frames).
  const count = video ? video.frames : FRAMES
  const index = video ? video.frame : sel
  const setIndex = video ? seekVideo : (i: number) => setSel(Math.max(0, Math.min(FRAMES - 1, i)))
  const scrubEnabled = video ? video.frames > 1 : reviewing
  const markerAt = (i: number) => MARKERS.find((m) => (video ? marks[m.id] === i : SIM_MARKERS[m.id] === i && reviewing))

  const videoTempo =
    marks.start !== null && marks.top !== null && marks.impact !== null && marks.top > marks.start && marks.impact > marks.top
      ? { back: (marks.top - marks.start) / FPS, down: (marks.impact - marks.top) / FPS }
      : null
  const tempo = video ? videoTempo : result && { back: result.back, down: result.down }
  const verdict = tempo && tempoVerdict(tempo.back, tempo.down)
  const priority = result && CHECK_ORDER.find((id) => !result.checks[id].ok)

  return (
    <div className="no-scrollbar flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 pt-3 pb-[calc(env(safe-area-inset-bottom)+16px)]">
      {/* Viewfinder */}
      <div className="relative h-[46vh] max-h-[400px] min-h-[260px] shrink-0 overflow-hidden rounded-2xl border border-line bg-[#0d141c]">
        {video && (
          <video
            ref={videoRef}
            src={video.url}
            playsInline
            muted
            preload="auto"
            className="absolute inset-0 h-full w-full object-contain"
            onLoadedMetadata={(e) => {
              const v = e.currentTarget
              setVideo((s) => s && { ...s, frames: Math.max(1, Math.floor(v.duration * FPS)), frame: 0 })
              v.currentTime = 0.5 / FPS
            }}
            onTimeUpdate={(e) => {
              const fr = Math.floor(e.currentTarget.currentTime * FPS)
              setVideo((s) => (s && s.frame !== fr ? { ...s, frame: Math.min(s.frames - 1, fr) } : s))
            }}
            onClick={(e) => (e.currentTarget.paused ? e.currentTarget.play() : e.currentTarget.pause())}
          />
        )}
        <svg
          ref={svgRef}
          viewBox={`${VIEW.x} ${VIEW.y} ${VIEW.w} ${VIEW.h}`}
          className={`absolute inset-0 h-full w-full ${video ? 'pointer-events-none' : ''}`}
          style={{ transform: leftHanded && !video ? 'scaleX(-1)' : undefined }}
          onPointerMove={onMove}
          onPointerUp={() => (drag.current = null)}
          onPointerCancel={() => (drag.current = null)}
          aria-label={video ? 'Uploaded swing video' : `Simulated camera, sprite frame ${f + 1} of ${FRAMES}`}
        >
          {!video && (
            <>
              <circle cx={GEO.ball.x} cy={GEO.ball.y} r="5" fill="#f8fafc" opacity="0.9" />
              <g style={{ transform: `translateX(${dx}px)` }}>
                <SpriteFrame frame={frames[0]} next={frames[1]} blend={frames[2]} />
              </g>
            </>
          )}
          {guides && (
            <g className={video ? 'pointer-events-auto' : ''}>
              {/* Lead hip line */}
              <g onClick={tap('hips')} onPointerDown={startDrag('hip')} style={{ cursor: video ? 'ew-resize' : tappable ? 'pointer' : undefined }}>
                <rect x={hipX - 12} y={GEO.hipY - 75} width="24" height="150" fill="transparent" />
                <line x1={hipX} x2={hipX} y1={GEO.hipY - 70} y2={GEO.hipY + 70} stroke={hipColor} strokeWidth="2" strokeDasharray="6 5" />
                {!video && preset && (
                  <circle cx={hipEdge(f, dx)} cy={GEO.hipY} r="3.5" fill={hipColor} opacity={atImpact ? 1 : 0.6} />
                )}
                {video && <circle cx={hipX} cy={GEO.hipY - 70} r="6" fill={IDLE} />}
              </g>
              {/* Head stability circle */}
              <g onClick={tap('head')} style={{ cursor: video ? 'move' : tappable ? 'pointer' : undefined }}>
                <circle
                  cx={head.x}
                  cy={head.y}
                  r={head.r}
                  fill={video ? 'rgba(148,163,184,0.06)' : 'transparent'}
                  stroke={headColor}
                  strokeWidth="2"
                  strokeDasharray="5 4"
                  onPointerDown={startDrag('head')}
                  style={{ filter: headNow ? `drop-shadow(0 0 4px ${BAD})` : undefined }}
                />
                {video && <circle cx={head.x + head.r} cy={head.y} r="6" fill={IDLE} onPointerDown={startDrag('radius')} style={{ cursor: 'ew-resize' }} />}
              </g>
              {/* Impact hands vs ball */}
              {showHands && (
                <g onClick={tap('hands')} style={{ cursor: tappable ? 'pointer' : undefined, filter: `drop-shadow(0 0 5px ${handsColor})` }}>
                  <line x1={GEO.ball.x} x2={GEO.ball.x} y1={GEO.ball.y - 6} y2={GEO.hands.y} stroke={IDLE} strokeWidth="1.5" strokeDasharray="3 4" />
                  <line x1={GEO.ball.x} x2={GEO.hands.x + dx} y1={GEO.hands.y} y2={GEO.hands.y} stroke={handsColor} strokeWidth="2" />
                  <circle cx={GEO.hands.x + dx} cy={GEO.hands.y} r="11" fill="none" stroke={handsColor} strokeWidth="2.5" />
                </g>
              )}
            </g>
          )}
        </svg>
        {(['top-3 left-3 border-t-2 border-l-2', 'top-3 right-3 border-t-2 border-r-2', 'bottom-3 left-3 border-b-2 border-l-2', 'bottom-3 right-3 border-b-2 border-r-2'] as const).map((c) => (
          <span key={c} className={`pointer-events-none absolute h-5 w-5 rounded-[3px] border-slate-400/50 ${c}`} />
        ))}
        <span className="pointer-events-none absolute top-5 left-6 flex items-center gap-1.5 rounded-full bg-black/40 px-2 py-0.5 text-[9px] font-bold tracking-wider text-slate-300">
          <span className={`h-1.5 w-1.5 rounded-full ${video ? 'bg-sky-400' : 'bg-red-500'} ${playing ? 'animate-pulse' : ''}`} />
          {video ? 'VIDEO' : 'SIMULATED FEED'}
        </span>
        <span className="pointer-events-none absolute top-5 right-6 rounded bg-black/40 px-1.5 py-0.5 font-mono text-[10px] text-slate-300 tabular-nums">
          {(video ? video.frame / FPS : clock).toFixed(3)}s
        </span>
        <span className="pointer-events-none absolute bottom-5 left-6 rounded bg-black/40 px-1.5 py-0.5 text-[10px] font-semibold text-slate-300">
          {FPS} FPS · Frame {index + 1}/{count}
        </span>
        {markerAt(index) && (
          <span className={`pointer-events-none absolute right-6 bottom-5 rounded-full border border-current px-2 py-0.5 text-[10px] font-bold tracking-wider ${markerAt(index)!.text}`}>
            {markerAt(index)!.tag}
          </span>
        )}
        {!video && !playing && !result && (
          <span className="pointer-events-none absolute inset-x-0 bottom-12 text-center text-xs text-slate-500">Tap a test swing below</span>
        )}
        {video && (
          <span className="pointer-events-none absolute inset-x-0 top-12 text-center text-[10px] text-slate-400">
            Drag the circle onto the head and the line to the lead hip at address
          </span>
        )}
      </div>

      {/* Toolbar */}
      <div className="flex items-center gap-2">
        <button
          onClick={() => setGuides((g) => !g)}
          aria-pressed={guides}
          className={`rounded-full border px-3 py-1.5 text-[11px] font-semibold tracking-wide ${
            guides ? 'border-neon/60 bg-emerald/10 text-neon' : 'border-line bg-panel-2 text-slate-400'
          }`}
        >
          GUIDES {guides ? 'ON' : 'OFF'}
        </button>
        <label className="cursor-pointer rounded-full border border-line bg-panel-2 px-3 py-1.5 text-[11px] font-semibold tracking-wide text-slate-200">
          ⬆ UPLOAD VIDEO
          <input
            type="file"
            accept="video/*"
            className="hidden"
            onChange={(e) => {
              openVideo(e.target.files?.[0])
              e.target.value = ''
            }}
          />
        </label>
        {video && (
          <button onClick={closeVideo} className="ml-auto truncate rounded-full px-2 py-1.5 text-[11px] font-semibold text-slate-400" title={video.name}>
            ✕ Close video
          </button>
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
              !video && preset?.id === p.id ? 'border-neon/70 bg-emerald/10' : 'border-line bg-panel-2'
            }`}
          >
            <div className="text-[11px] leading-tight font-bold text-slate-100">{p.label}</div>
            <div className="mt-0.5 text-[10px] text-slate-400 tabular-nums">
              {p.back}/{p.down} · {ratioText(p.back, p.down)}
            </div>
          </button>
        ))}
      </div>

      {/* Measured tempo */}
      <div className="rounded-2xl border border-line bg-panel-2 px-3 py-2.5" aria-live="polite">
        <div className="grid grid-cols-3 text-center">
          <Metric label="TEMPO RATIO" value={tempo ? `${(tempo.back / tempo.down).toFixed(2)}:1` : '-'} sub={tempo ? 'target 3:1' : ''} tone={verdict ? (verdict.ok ? 'text-neon' : 'text-amber') : undefined} />
          <Metric label="BACKSWING" value={tempo ? `${tempo.back.toFixed(3)}s` : '-'} sub={tempo ? `${Math.round(tempo.back * FPS)}f` : ''} />
          <Metric label="DOWNSWING" value={tempo ? `${tempo.down.toFixed(3)}s` : '-'} sub={tempo ? `${Math.round(tempo.down * FPS)}f` : ''} />
        </div>
        <div className={`mt-1.5 truncate text-center text-[11px] font-semibold ${verdict ? (verdict.ok ? 'text-neon' : 'text-amber') : 'text-slate-500'}`}>
          {playing
            ? 'Recording simulated swing…'
            : verdict
              ? verdict.text
              : video
                ? 'Mark the Start, Top and Impact frames below'
                : 'No swing recorded yet'}
        </div>
      </div>

      {/* Frame-by-frame scrubber */}
      <div className={`space-y-2 ${scrubEnabled ? '' : 'pointer-events-none opacity-40'}`}>
        <div className="flex items-center gap-2">
          <button onClick={() => setIndex(index - 1)} className="rounded-full border border-line bg-panel-2 px-3 py-2 text-xs font-semibold whitespace-nowrap text-slate-200">
            ‹ Prev Frame
          </button>
          <div className="min-w-0 flex-1 text-center leading-tight">
            <div className="text-sm font-bold whitespace-nowrap text-slate-100 tabular-nums">
              Frame {index + 1} / {count}
            </div>
            <div className="truncate text-[10px] text-slate-400 tabular-nums">
              {video
                ? `${(index / FPS).toFixed(3)}s (${ms(index / FPS)})`
                : `${FRAME_NAMES[sel]} · ${result ? `${result.times[sel].toFixed(3)}s (${ms(result.times[sel])})` : '-'}`}
            </div>
          </div>
          <button onClick={() => setIndex(index + 1)} className="rounded-full border border-line bg-panel-2 px-3 py-2 text-xs font-semibold whitespace-nowrap text-slate-200">
            Next Frame ›
          </button>
        </div>
        <input
          type="range"
          aria-label="Review frame"
          className="slider w-full"
          style={{ ['--fill' as string]: `${(index / Math.max(1, count - 1)) * 100}%` }}
          min={0}
          max={Math.max(0, count - 1)}
          step={1}
          value={index}
          onChange={(e) => setIndex(Number(e.target.value))}
        />
        {video ? (
          <div className="grid grid-cols-3 gap-2">
            {MARKERS.map((m) => (
              <button
                key={m.id}
                onClick={() => setMarks((s) => ({ ...s, [m.id]: index }))}
                className={`rounded-xl border border-line bg-panel-2 py-1.5 text-center leading-tight ${m.text}`}
              >
                <div className="text-[10px] font-bold tracking-wider">SET {m.tag}</div>
                <div className="text-[10px] text-slate-400 tabular-nums">
                  {marks[m.id] === null ? 'not set' : `f${marks[m.id]! + 1} · ${ms(marks[m.id]! / FPS)}`}
                </div>
              </button>
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-8 text-center">
            {Array.from({ length: FRAMES }, (_, i) => {
              const m = MARKERS.find((k) => SIM_MARKERS[k.id] === i)
              return (
                <button key={i} onClick={() => setSel(i)} className="flex flex-col items-center gap-0.5">
                  <span className={`text-[10px] tabular-nums ${i === sel ? 'font-bold text-slate-100' : 'text-slate-500'}`}>{i + 1}</span>
                  <span className={`text-[8px] font-bold ${m ? m.text : 'text-transparent'}`}>{m ? m.tag : '·'}</span>
                  <span className={`h-3 text-[8px] leading-3 tabular-nums ${m ? m.text : ''}`}>{m && result ? ms(result.times[i]) : ''}</span>
                </button>
              )
            })}
          </div>
        )}
      </div>

      {/* Traffic-light status + coach tip */}
      {!video && (
        <>
          <div className="grid grid-cols-3 gap-2">
            {CHECK_ORDER.map((id) => {
              const c = result?.checks[id]
              return (
                <button
                  key={id}
                  onClick={() => c && setCard(id)}
                  disabled={!c}
                  className={`flex items-center justify-center gap-1.5 rounded-full border px-2 py-1.5 text-[10px] font-bold tracking-wide ${
                    !c ? 'border-line text-slate-500' : c.ok ? 'border-neon/50 bg-emerald/10 text-neon' : 'border-amber/60 bg-amber/10 text-amber'
                  }`}
                >
                  <span aria-hidden>{!c ? '○' : c.ok ? '✓' : '⚠'}</span>
                  {CHECK_NAMES[id]}
                </button>
              )
            })}
          </div>
          <button
            onClick={() => result && setCard(priority ?? 'head')}
            disabled={!result}
            className={`min-h-[92px] w-full rounded-2xl border px-4 py-3 text-left ${
              !result ? 'border-line border-dashed' : priority ? 'border-amber/50 bg-amber/[0.07]' : 'border-neon/40 bg-emerald/[0.07]'
            }`}
          >
            <div className={`text-[10px] font-bold tracking-widest ${!result ? 'text-slate-500' : priority ? 'text-amber' : 'text-neon'}`}>
              COACH TIP{result && priority ? ` · #1 FOCUS: ${CHECK_NAMES[priority].toUpperCase()}` : ''}
            </div>
            <div className={`mt-1 text-sm font-semibold ${result ? 'text-slate-100' : 'text-slate-500'}`}>
              {!result
                ? playing
                  ? 'Analyzing swing…'
                  : 'Run a test swing to get your #1 focus'
                : priority
                  ? coaching(priority, result.checks[priority]).what
                  : 'Head, hips and hands all on point. Keep this feel.'}
            </div>
            {result && priority && <div className="mt-0.5 text-xs text-slate-400">{coaching(priority, result.checks[priority]).fix}</div>}
          </button>
        </>
      )}

      <Sheet open={!!card && !!result} onClose={() => setCard(null)} title={card ? CHECK_NAMES[card] : ''}>
        {card && result && <CoachCard id={card} analysis={result} />}
      </Sheet>
    </div>
  )
}

function CoachCard({ id, analysis }: { id: CheckId; analysis: Analysis }) {
  const check = analysis.checks[id]
  const c = coaching(id, check)
  const rows = [
    { label: 'What happened', text: c.what },
    { label: 'Impact on ball flight', text: c.flight },
    { label: 'Swing feel / fix', text: c.fix },
  ]
  return (
    <div className="space-y-3">
      <div
        className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-bold ${
          check.ok ? 'bg-emerald/15 text-neon' : 'bg-amber/15 text-amber'
        }`}
      >
        {check.ok ? '✓ Looks good' : '⚠ Needs work'} · {analysis.preset.label}
      </div>
      <ul className="space-y-2.5">
        {rows.map((r) => (
          <li key={r.label} className="flex gap-2.5">
            <span className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${check.ok ? 'bg-neon' : 'bg-amber'}`} />
            <div>
              <div className="text-[10px] font-bold tracking-wider text-slate-400 uppercase">{r.label}</div>
              <div className="text-sm text-slate-100">{r.text}</div>
            </div>
          </li>
        ))}
      </ul>
    </div>
  )
}

function Metric({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: string }) {
  return (
    <div>
      <div className="text-[9px] font-semibold tracking-wider text-slate-500">{label}</div>
      <div className={`text-lg leading-tight font-extrabold tabular-nums ${tone ?? 'text-slate-100'}`}>{value}</div>
      <div className="h-[15px] text-[10px] text-slate-500 tabular-nums">{sub}</div>
    </div>
  )
}
