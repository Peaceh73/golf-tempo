import { useEffect, useMemo, useRef } from 'react'
import { FOLLOW_SEC, HOLD_SEC, RESET_SEC, type CycleFrame, type TempoEngine } from '../lib/audio'
import type { Mode } from '../lib/tempo'

export type Phase = 'idle' | 'back' | 'down' | 'follow'

interface Geometry {
  back: string
  down: string
  follow: string
  ball: [number, number]
  top: [number, number]
}

const GEOMETRY: Record<Mode, Geometry> = {
  full: {
    back: 'M258 350 C168 398 22 330 40 196 C46 134 66 76 100 52',
    down: 'M100 52 C150 96 216 238 258 350',
    follow: 'M258 350 C300 364 332 250 304 152 C290 102 258 66 226 50',
    ball: [258, 350],
    top: [100, 52],
  },
  short: {
    back: 'M258 350 C222 372 162 318 150 252',
    down: 'M150 252 C176 290 222 338 258 350',
    follow: 'M258 350 C296 362 330 330 340 272',
    ball: [258, 350],
    top: [150, 252],
  },
}

const SHOULDER: [number, number] = [180, 140]
const HAND_FRACTION = 0.45

const easeInOutSine = (p: number) => -(Math.cos(Math.PI * p) - 1) / 2
const easeInQuad = (p: number) => p * p
const easeOutCubic = (p: number) => 1 - Math.pow(1 - p, 3)
const clamp01 = (p: number) => Math.min(1, Math.max(0, p))

interface Props {
  engine: TempoEngine
  mode: Mode
  leftHanded: boolean
  onPhase?: (p: Phase) => void
}

export function SwingVisual({ engine, mode, leftHanded, onPhase }: Props) {
  const g = GEOMETRY[mode]
  const backRef = useRef<SVGPathElement>(null)
  const downRef = useRef<SVGPathElement>(null)
  const followRef = useRef<SVGPathElement>(null)
  const trailRef = useRef<SVGPathElement>(null)
  const dotRef = useRef<SVGGElement>(null)
  const dotCoreRef = useRef<SVGCircleElement>(null)
  const armFarRef = useRef<SVGLineElement>(null)
  const armRef = useRef<SVGLineElement>(null)
  const armInnerRef = useRef<SVGLineElement>(null)
  const handRef = useRef<SVGCircleElement>(null)
  const shaftRef = useRef<SVGLineElement>(null)
  const gripRef = useRef<SVGLineElement>(null)
  const headRef = useRef<SVGPathElement>(null)
  const impactRef = useRef<SVGCircleElement>(null)
  const ballGlowRef = useRef<SVGCircleElement>(null)
  const topRingRef = useRef<SVGCircleElement>(null)
  const onPhaseRef = useRef(onPhase)
  onPhaseRef.current = onPhase

  const trailD = useMemo(() => ({ back: g.back, down: g.down, follow: g.follow }), [g])

  useEffect(() => {
    const paths = { back: backRef.current!, down: downRef.current!, follow: followRef.current! }
    const lens = { back: paths.back.getTotalLength(), down: paths.down.getTotalLength(), follow: paths.follow.getTotalLength() }
    let raf = 0
    let lastPhase: Phase | null = null
    let lastTrail = ''

    const set = (el: Element | null, attrs: Record<string, string | number>) => {
      if (!el) return
      for (const k in attrs) el.setAttribute(k, String(attrs[k]))
    }

    const render = (f: CycleFrame | null) => {
      let phase: Phase = 'idle'
      let key: keyof typeof paths = 'back'
      let u = 0
      let trailLen = 0
      let color = '#E2E8F0'
      let impact = 0
      let topPulse = 0

      if (f) {
        const { t, back, down } = f
        const impactT = back + down
        topPulse = clamp01(1 - Math.abs(t - back) / 0.18)
        if (t < back) {
          phase = 'back'
          key = 'back'
          u = easeInOutSine(t / back)
          trailLen = 70
          color = '#F59E0B'
        } else if (t < impactT) {
          phase = 'down'
          key = 'down'
          u = easeInQuad((t - back) / down)
          trailLen = 60 + 120 * u
          color = '#22C55E'
        } else {
          phase = 'follow'
          const ft = t - impactT
          impact = clamp01(1 - ft / 0.3)
          key = 'follow'
          color = impact > 0.4 ? '#ECFDF5' : '#10B981'
          if (ft < FOLLOW_SEC) {
            u = easeOutCubic(ft / FOLLOW_SEC)
            trailLen = 160 * (1 - u) + 20
          } else if (ft < FOLLOW_SEC + HOLD_SEC) {
            u = 1
          } else {
            u = 1 - easeInOutSine(clamp01((ft - FOLLOW_SEC - HOLD_SEC) / RESET_SEC))
            color = '#94A3B8'
          }
        }
      }

      const len = lens[key]
      const s = u * len
      const pt = paths[key].getPointAtLength(s)
      const x = pt.x
      const y = pt.y

      set(dotRef.current, { transform: `translate(${x} ${y})` })
      set(dotCoreRef.current, { fill: color })
      dotRef.current?.style.setProperty('--dot', color)

      if (trailLen > 0 && phase !== 'idle') {
        const d = trailD[key]
        if (d !== lastTrail) {
          trailRef.current?.setAttribute('d', d)
          lastTrail = d
        }
        const start = Math.max(0, s - trailLen)
        set(trailRef.current, {
          'stroke-dasharray': `0 ${start} ${s - start} ${len + 10}`,
          stroke: color,
          opacity: 1,
        })
      } else {
        set(trailRef.current, { opacity: 0 })
      }

      const dx = x - SHOULDER[0]
      const dy = y - SHOULDER[1]
      const dist = Math.hypot(dx, dy) || 1
      const armLen = Math.min(100, Math.max(56, dist * HAND_FRACTION))
      const hx = SHOULDER[0] + (dx / dist) * armLen
      const hy = SHOULDER[1] + (dy / dist) * armLen
      set(armRef.current, { x2: hx, y2: hy })
      set(armInnerRef.current, { x2: hx, y2: hy })
      set(armFarRef.current, { x2: hx + 3, y2: hy - 2 })
      set(handRef.current, { cx: hx, cy: hy })
      set(shaftRef.current, { x1: hx, y1: hy, x2: x, y2: y })
      const gx = hx + (x - hx) * 0.22
      const gy = hy + (y - hy) * 0.22
      set(gripRef.current, { x1: hx, y1: hy, x2: gx, y2: gy })
      const ang = (Math.atan2(y - hy, x - hx) * 180) / Math.PI
      set(headRef.current, { transform: `translate(${x} ${y}) rotate(${ang - 90})` })

      set(impactRef.current, {
        r: 8 + (1 - impact) * 34,
        opacity: impact,
      })
      set(ballGlowRef.current, { opacity: 0.35 + impact * 0.65, r: 12 + impact * 10 })
      set(topRingRef.current, { r: 7 + topPulse * 9, opacity: 0.35 + topPulse * 0.65 })

      if (phase !== lastPhase) {
        lastPhase = phase
        onPhaseRef.current?.(phase)
      }
    }

    const loop = () => {
      engine.pump()
      render(engine.frame())
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [engine, trailD])

  const [bx, by] = g.ball
  const [tx, ty] = g.top

  return (
    <svg
      viewBox="0 0 360 400"
      className="h-full w-full select-none"
      style={{ transform: leftHanded ? 'scaleX(-1)' : 'scaleX(1)', transition: 'transform 450ms cubic-bezier(.4,0,.2,1)' }}
      role="img"
      aria-label={`${leftHanded ? 'Left' : 'Right'}-handed golfer, down-the-line view, with swing plane path`}
    >
      <defs>
        <radialGradient id="halo" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#1E293B" stopOpacity="0.9" />
          <stop offset="70%" stopColor="#131B24" stopOpacity="0.3" />
          <stop offset="100%" stopColor="#131B24" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="shadow" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#000" stopOpacity="0.55" />
          <stop offset="100%" stopColor="#000" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="amberArc" gradientUnits="userSpaceOnUse" x1="60" y1="330" x2="90" y2="60">
          <stop offset="0%" stopColor="#F59E0B" stopOpacity="0" />
          <stop offset="55%" stopColor="#F59E0B" stopOpacity="0.55" />
          <stop offset="100%" stopColor="#FBBF24" stopOpacity="0.95" />
        </linearGradient>
        <linearGradient id="amberArcShort" gradientUnits="userSpaceOnUse" x1="226" y1="382" x2="144" y2="282">
          <stop offset="0%" stopColor="#F59E0B" stopOpacity="0" />
          <stop offset="100%" stopColor="#FBBF24" stopOpacity="0.95" />
        </linearGradient>
        <linearGradient id="greyArc" gradientUnits="userSpaceOnUse" x1="40" y1="260" x2="240" y2="360">
          <stop offset="0%" stopColor="#CBD5E1" stopOpacity="0" />
          <stop offset="100%" stopColor="#CBD5E1" stopOpacity="0.75" />
        </linearGradient>
        <linearGradient id="followArc" gradientUnits="userSpaceOnUse" x1="258" y1="350" x2="226" y2="50">
          <stop offset="0%" stopColor="#22C55E" stopOpacity="0.6" />
          <stop offset="100%" stopColor="#22C55E" stopOpacity="0" />
        </linearGradient>
        <filter id="glow" x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation="4" result="b" />
          <feMerge>
            <feMergeNode in="b" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
        <filter id="softGlow" x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation="7" />
        </filter>
        <marker id="amberHead" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
          <path d="M0 0 L10 5 L0 10 L3 5 Z" fill="#FBBF24" />
        </marker>
        <marker id="greyHead" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
          <path d="M0 0 L10 5 L0 10 L3 5 Z" fill="#CBD5E1" />
        </marker>
      </defs>

      <circle cx="180" cy="210" r="190" fill="url(#halo)" />
      {[80, 130, 175].map((r) => (
        <circle key={r} cx="180" cy="210" r={r} fill="none" stroke="#1E293B" strokeOpacity="0.5" />
      ))}
      <ellipse cx="160" cy="374" rx="110" ry="12" fill="url(#shadow)" />

      {/* Swing plane guides */}
      <path ref={backRef} d={g.back} fill="none" stroke="none" />
      <path ref={followRef} d={g.follow} fill="none" stroke="url(#followArc)" strokeWidth="2.5" strokeLinecap="round" />
      {mode === 'full' ? (
        <>
          <path d="M44 250 C40 190 56 120 92 68" fill="none" stroke="url(#amberArc)" strokeWidth="3" strokeLinecap="round" markerEnd="url(#amberHead)" filter="url(#glow)" />
          <path d="M34 268 C60 330 140 370 226 362" fill="none" stroke="url(#greyArc)" strokeWidth="2.5" strokeLinecap="round" markerEnd="url(#greyHead)" />
        </>
      ) : (
        <>
          <path d="M226 382 C190 386 158 344 144 282" fill="none" stroke="url(#amberArcShort)" strokeWidth="2.5" strokeLinecap="round" markerEnd="url(#amberHead)" filter="url(#glow)" />
        </>
      )}
      <path d={g.down} fill="none" stroke="#22C55E" strokeOpacity="0.35" strokeWidth="9" strokeLinecap="round" filter="url(#softGlow)" />
      <path ref={downRef} d={g.down} fill="none" stroke="#22C55E" strokeWidth="2.75" strokeLinecap="round" filter="url(#glow)" />

      {/* Golfer: down-the-line profile, facing the ball */}
      <Golfer />

      {/* Arms + club (animated) */}
      <line ref={armFarRef} x1={SHOULDER[0] + 6} y1={SHOULDER[1] - 4} x2="0" y2="0" stroke="#0F172A" strokeWidth="11" strokeLinecap="round" />
      <line ref={shaftRef} stroke="#CBD5E1" strokeWidth="2" strokeLinecap="round" />
      <line ref={gripRef} stroke="#334155" strokeWidth="4" strokeLinecap="round" />
      <path ref={headRef} d="M-3 -2 L3 -2 L5 9 Q0 12 -6 9 Z" fill="#E2E8F0" stroke="#64748B" strokeWidth="0.8" />
      <line ref={armRef} x1={SHOULDER[0]} y1={SHOULDER[1]} stroke="#8A9AB0" strokeWidth="12.5" strokeLinecap="round" />
      <line ref={armInnerRef} x1={SHOULDER[0]} y1={SHOULDER[1]} stroke="#1B2633" strokeWidth="10" strokeLinecap="round" />
      <circle ref={handRef} r="5.5" fill="#1B2633" stroke="#94A3B8" strokeWidth="1.4" />
      <GolferHead />

      {/* Nodes */}
      <circle ref={topRingRef} cx={tx} cy={ty} r="8" fill="none" stroke="#F59E0B" strokeWidth="1.5" />
      <circle cx={tx} cy={ty} r="5" fill="#FBBF24" filter="url(#glow)" />
      <circle ref={ballGlowRef} cx={bx} cy={by} r="12" fill="#22C55E" opacity="0.4" filter="url(#softGlow)" />
      <circle ref={impactRef} cx={bx} cy={by} r="8" fill="none" stroke="#A7F3D0" strokeWidth="2.5" opacity="0" />
      <circle cx={bx} cy={by} r="5.5" fill="#F8FAFC" />

      {/* Tracer */}
      <path ref={trailRef} fill="none" strokeWidth="5" strokeLinecap="round" opacity="0" filter="url(#glow)" />
      <g ref={dotRef} transform={`translate(${bx} ${by})`}>
        <circle r="10" fill="var(--dot, #22C55E)" opacity="0.45" filter="url(#softGlow)" />
        <circle ref={dotCoreRef} r="4.5" fill="#E2E8F0" />
      </g>
    </svg>
  )
}

const OUTLINE = '#8A9AB0'
const FILL = '#1B2633'
const DETAIL = '#475569'

function Golfer() {
  return (
    <g strokeLinejoin="round" strokeLinecap="round">
      {/* far leg + shoe */}
      <g transform="translate(9 -3)">
        <path d="M104 214 C100 234 106 250 118 264 C130 276 140 286 146 294 C142 312 136 332 134 358 L148 362 C152 338 160 314 164 292 C164 272 158 252 150 232 Z" fill="#141D28" stroke={OUTLINE} strokeOpacity="0.7" strokeWidth="1.2" />
        <path d="M122 374 L176 374 Q182 373 180 367 Q170 358 156 357 L130 356 Q122 357 122 366 Z" fill="#141D28" stroke={OUTLINE} strokeOpacity="0.7" strokeWidth="1.2" />
      </g>
      {/* near leg + shoe */}
      <path d="M104 214 C100 234 106 250 118 264 C130 276 140 286 146 294 C142 312 136 332 134 358 L148 362 C152 338 160 314 164 292 C164 272 158 252 150 232 Z" fill={FILL} stroke={OUTLINE} strokeWidth="1.4" />
      <path d="M140 244 C150 260 156 274 158 288" fill="none" stroke={DETAIL} strokeWidth="1" />
      <path d="M120 374 L174 374 Q180 373 178 367 Q168 358 154 357 L128 356 Q120 357 120 366 Z" fill={FILL} stroke={OUTLINE} strokeWidth="1.4" />
      <path d="M128 366 L172 368" stroke={DETAIL} strokeWidth="1" />
      {/* torso */}
      <path d="M106 212 C112 182 134 150 164 122 Q180 114 194 124 C202 136 200 150 190 162 C178 180 164 204 150 232 Z" fill={FILL} stroke={OUTLINE} strokeWidth="1.4" />
      <path d="M105 214 L151 231" stroke="#0B1119" strokeWidth="5" />
      <path d="M106 210 L152 227" stroke={DETAIL} strokeWidth="1" />
      <path d="M124 178 C138 160 154 146 172 134" fill="none" stroke={DETAIL} strokeWidth="1" />
    </g>
  )
}

function GolferHead() {
  return (
    <g strokeLinejoin="round" strokeLinecap="round">
      <path d="M186 122 L192 132 L204 128 L200 116 Z" fill={FILL} stroke={OUTLINE} strokeWidth="1.2" />
      <path d="M189 104 C189 92 199 86 209 88 C219 90 224 100 222 110 L226 117 L221 119 C220 125 214 129 206 128 C196 127 189 116 189 104 Z" fill={FILL} stroke={OUTLINE} strokeWidth="1.4" />
      <circle cx="202" cy="108" r="3" fill="none" stroke={DETAIL} strokeWidth="1" />
      <path d="M187 104 C185 88 199 80 211 84 C219 87 223 94 223 100 L240 106 Q242 110 236 111 L188 106 Z" fill="#202C3B" stroke={OUTLINE} strokeWidth="1.4" />
      <path d="M199 84 C205 90 208 98 209 105" fill="none" stroke={DETAIL} strokeWidth="1" />
    </g>
  )
}
