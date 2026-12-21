import { useRef, type PointerEvent as RPointerEvent } from 'react'
import type { CheckId } from '../lib/analysis'
import { LM, type PoseSample } from '../lib/pose'
import type { SwingResult } from '../lib/swingDetect'
import { FPS } from '../lib/tempo'

const OK = '#22C55E'
const WARN = '#F59E0B'
const BAD = '#F87171'
const IDLE = '#94A3B8'
const BONES: [number, number][] = [
  [LM.lShoulder, LM.rShoulder],
  [LM.lHip, LM.rHip],
  [LM.lShoulder, LM.lHip],
  [LM.rShoulder, LM.rHip],
  [LM.lShoulder, 13],
  [13, LM.lWrist],
  [LM.rShoulder, 14],
  [14, LM.rWrist],
  [LM.lHip, 25],
  [25, LM.lAnkle],
  [LM.rHip, 26],
  [26, LM.rAnkle],
]

interface Props {
  w: number
  h: number
  time: number
  guides: boolean
  head: { x: number; y: number; r: number }
  hipX: number
  result: SwingResult | null
  samples: PoseSample[] | null
  onHead: (h: { x: number; y: number; r: number }) => void
  onHip: (x: number) => void
  onTap: (id: CheckId) => void
}

/** Guides, tracked body and hand path drawn in video pixel space (aligned with an object-contain video). */
export function VideoOverlay({ w, h, time, guides, head, hipX, result, samples, onHead, onHip, onTap }: Props) {
  const svgRef = useRef<SVGSVGElement>(null)
  const drag = useRef<null | 'head' | 'radius' | 'hip'>(null)
  const u = Math.max(w, h) / 400

  const pt = (e: RPointerEvent) => {
    const m = svgRef.current?.getScreenCTM()
    if (!m) return { x: 0, y: 0 }
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse())
    return { x: p.x, y: p.y }
  }
  const startDrag = (what: 'head' | 'radius' | 'hip') => (e: RPointerEvent) => {
    drag.current = what
    ;(e.target as Element).setPointerCapture(e.pointerId)
    e.stopPropagation()
  }
  const onMove = (e: RPointerEvent) => {
    if (!drag.current) return
    const p = pt(e)
    if (drag.current === 'head') onHead({ ...head, x: p.x, y: p.y })
    else if (drag.current === 'radius') onHead({ ...head, r: Math.max(4 * u, Math.hypot(p.x - head.x, p.y - head.y)) })
    else onHip(p.x)
  }

  // Tracked pose nearest the shown frame.
  let pose: PoseSample | null = null
  if (samples)
    for (const s of samples)
      if (s.pts && Math.abs(s.t - time) < 0.75 / FPS && (!pose || Math.abs(s.t - time) < Math.abs(pose.t - time))) pose = s

  const ev = result?.events
  const inSwing = !!ev && time >= ev.start && time <= ev.impact + 0.5 / FPS
  const atImpact = !!ev && Math.abs(time - ev.impact) < 1 / FPS
  const checks = result?.checks
  const headNow = pose?.pts ? Math.hypot(pose.pts[LM.nose][0] - head.x, pose.pts[LM.nose][1] - head.y) > head.r : false
  const headColor = !checks ? IDLE : headNow && inSwing ? BAD : checks.head.ok ? OK : WARN
  const hipColor = checks && ev && time >= ev.impact - 0.5 / FPS ? (checks.hips.ok ? OK : WARN) : IDLE
  const handsColor = checks?.hands.ok ? OK : WARN
  const hipY = result?.ref.hipY ?? h * 0.55
  const hipLen = result ? result.ref.torso * 0.6 : h * 0.12
  const path = result?.path ?? []
  const toPts = (xs: typeof path) => xs.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')
  const handsAt = pose?.pts ? [(pose.pts[LM.lWrist][0] + pose.pts[LM.rWrist][0]) / 2, (pose.pts[LM.lWrist][1] + pose.pts[LM.rWrist][1]) / 2] : null

  return (
    <svg
      ref={svgRef}
      viewBox={`0 0 ${w} ${h}`}
      className="pointer-events-none absolute inset-0 h-full w-full"
      onPointerMove={onMove}
      onPointerUp={() => (drag.current = null)}
      onPointerCancel={() => (drag.current = null)}
      aria-hidden
    >
      {/* Hand path: amber back, green down */}
      {path.length > 1 && ev && (
        <g fill="none" strokeLinecap="round" strokeLinejoin="round" opacity="0.85">
          <polyline points={toPts(path.filter((p) => p.t <= ev.top + 0.02))} stroke={WARN} strokeWidth={2.5 * u} />
          <polyline points={toPts(path.filter((p) => p.t >= ev.top - 0.02))} stroke={OK} strokeWidth={2.5 * u} />
        </g>
      )}
      {/* Tracked body */}
      {pose?.pts && (
        <g stroke="#e2e8f0" strokeWidth={1.5 * u} opacity="0.7" strokeLinecap="round">
          {BONES.map(([a, b]) => {
            const p = pose.pts!
            if (p[a][2] < 0.3 || p[b][2] < 0.3) return null
            return <line key={`${a}-${b}`} x1={p[a][0]} y1={p[a][1]} x2={p[b][0]} y2={p[b][1]} />
          })}
          <circle cx={pose.pts[LM.nose][0]} cy={pose.pts[LM.nose][1]} r={2.5 * u} fill="#e2e8f0" stroke="none" />
        </g>
      )}
      {guides && (
        <g className="pointer-events-auto">
          <g onClick={() => onTap('hips')}>
            <rect x={hipX - 8 * u} y={hipY - hipLen} width={16 * u} height={hipLen * 2} fill="transparent" onPointerDown={startDrag('hip')} style={{ cursor: 'ew-resize' }} />
            <line x1={hipX} x2={hipX} y1={hipY - hipLen} y2={hipY + hipLen} stroke={hipColor} strokeWidth={2 * u} strokeDasharray={`${6 * u} ${5 * u}`} pointerEvents="none" />
            <circle cx={hipX} cy={hipY - hipLen} r={5 * u} fill={IDLE} onPointerDown={startDrag('hip')} style={{ cursor: 'ew-resize' }} />
          </g>
          <g onClick={() => onTap('head')}>
            <circle
              cx={head.x}
              cy={head.y}
              r={head.r}
              fill="rgba(148,163,184,0.06)"
              stroke={headColor}
              strokeWidth={2 * u}
              strokeDasharray={`${5 * u} ${4 * u}`}
              onPointerDown={startDrag('head')}
              style={{ cursor: 'move', filter: headNow && inSwing ? `drop-shadow(0 0 4px ${BAD})` : undefined }}
            />
            <circle cx={head.x + head.r} cy={head.y} r={5 * u} fill={IDLE} onPointerDown={startDrag('radius')} style={{ cursor: 'ew-resize' }} />
          </g>
          {atImpact && result && handsAt && checks && (
            <g onClick={() => onTap('hands')} style={{ filter: `drop-shadow(0 0 5px ${handsColor})` }}>
              <line x1={result.ref.hands.x} x2={result.ref.hands.x} y1={result.ref.hands.y - 30 * u} y2={result.ref.hands.y + 60 * u} stroke={IDLE} strokeWidth={1.5 * u} strokeDasharray={`${3 * u} ${4 * u}`} />
              <line x1={result.ref.hands.x} x2={handsAt[0]} y1={handsAt[1]} y2={handsAt[1]} stroke={handsColor} strokeWidth={2 * u} />
              <circle cx={handsAt[0]} cy={handsAt[1]} r={9 * u} fill="transparent" stroke={handsColor} strokeWidth={2.5 * u} />
            </g>
          )}
        </g>
      )}
    </svg>
  )
}
