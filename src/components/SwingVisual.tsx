import { useEffect, useMemo, useRef } from 'react'
import { FOLLOW_SEC, HOLD_SEC, RESET_SEC, type CycleFrame, type TempoEngine } from '../lib/audio'
import type { Mode } from '../lib/tempo'

export type Phase = 'idle' | 'back' | 'down' | 'follow'

interface Geometry {
  back: string
  down: string
  follow: string
  /** Hand (grip) paths, traversed at the same progress as the club-head paths. */
  hands: { back: string; down: string; follow: string }
  ball: [number, number]
  top: [number, number]
}

const GEOMETRY: Record<Mode, Geometry> = {
  full: {
    back: 'M258 350 C200 330 110 290 60 236 C30 196 62 100 118 66',
    down: 'M118 66 C130 130 158 200 258 350',
    follow: 'M258 350 C300 364 332 250 304 152 C290 102 258 66 226 50',
    hands: {
      back: 'M171 242 C152 238 124 216 116 184 C110 152 120 116 136 98',
      down: 'M136 98 C132 140 146 204 171 242',
      follow: 'M171 242 C200 236 214 196 204 158 C196 128 174 104 150 94',
    },
    ball: [258, 350],
    top: [118, 66],
  },
  short: {
    back: 'M258 350 C200 384 100 330 66 262',
    down: 'M66 262 C110 320 190 340 258 350',
    follow: 'M258 350 C288 354 314 338 328 312',
    hands: {
      back: 'M171 242 C164 242 156 240 148 234',
      down: 'M148 234 C156 240 164 243 171 242',
      follow: 'M171 242 C180 243 190 241 198 236',
    },
    ball: [258, 350],
    top: [66, 262],
  },
}

const SHOULDER: [number, number] = [152, 142]
const FAR_SHOULDER: [number, number] = [166, 140]
const UPPER_ARM = 50
const FOREARM = 52
const DEG = 180 / Math.PI

/** Two-bone IK: elbow position for a shoulder→hand reach, bending downward. */
function elbowFor(sx: number, sy: number, hx: number, hy: number): [number, number] {
  const dx = hx - sx
  const dy = hy - sy
  const d = Math.min(UPPER_ARM + FOREARM - 0.01, Math.max(1, Math.hypot(dx, dy)))
  const a = (UPPER_ARM * UPPER_ARM - FOREARM * FOREARM + d * d) / (2 * d)
  const h = Math.sqrt(Math.max(0, UPPER_ARM * UPPER_ARM - a * a))
  const ux = dx / d
  const uy = dy / d
  const mx = sx + ux * a
  const my = sy + uy * a
  const e1: [number, number] = [mx - uy * h, my + ux * h]
  const e2: [number, number] = [mx + uy * h, my - ux * h]
  return e1[1] >= e2[1] ? e1 : e2
}

const boneT = (x1: number, y1: number, x2: number, y2: number) =>
  `translate(${x1} ${y1}) rotate(${Math.atan2(y2 - y1, x2 - x1) * DEG - 90})`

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
  const hBackRef = useRef<SVGPathElement>(null)
  const hDownRef = useRef<SVGPathElement>(null)
  const hFollowRef = useRef<SVGPathElement>(null)
  const downRef = useRef<SVGPathElement>(null)
  const followRef = useRef<SVGPathElement>(null)
  const trailRef = useRef<SVGPathElement>(null)
  const dotRef = useRef<SVGGElement>(null)
  const dotCoreRef = useRef<SVGCircleElement>(null)
  const farUpperRef = useRef<SVGGElement>(null)
  const farForeRef = useRef<SVGGElement>(null)
  const upperRef = useRef<SVGGElement>(null)
  const foreRef = useRef<SVGGElement>(null)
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
    const hPaths = { back: hBackRef.current!, down: hDownRef.current!, follow: hFollowRef.current! }
    const hLens = { back: hPaths.back.getTotalLength(), down: hPaths.down.getTotalLength(), follow: hPaths.follow.getTotalLength() }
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

      const hp = hPaths[key].getPointAtLength(u * hLens[key])
      const hx = hp.x
      const hy = hp.y
      const [ex, ey] = elbowFor(SHOULDER[0], SHOULDER[1], hx, hy)
      set(upperRef.current, { transform: boneT(SHOULDER[0], SHOULDER[1], ex, ey) })
      set(foreRef.current, { transform: boneT(ex, ey, hx, hy) })
      const [fex, fey] = elbowFor(FAR_SHOULDER[0], FAR_SHOULDER[1], hx, hy)
      set(farUpperRef.current, { transform: boneT(FAR_SHOULDER[0], FAR_SHOULDER[1], fex, fey) })
      set(farForeRef.current, { transform: boneT(fex, fey, hx, hy) })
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
        <linearGradient id="amberArcShort" gradientUnits="userSpaceOnUse" x1="190" y1="392" x2="72" y2="288">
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
      <path ref={hBackRef} d={g.hands.back} fill="none" stroke="none" />
      <path ref={hDownRef} d={g.hands.down} fill="none" stroke="none" />
      <path ref={hFollowRef} d={g.hands.follow} fill="none" stroke="none" />
      <path ref={followRef} d={g.follow} fill="none" stroke="url(#followArc)" strokeWidth="2.5" strokeLinecap="round" />
      {mode === 'full' ? (
        <>
          <path d="M46 256 C40 196 62 128 104 84" fill="none" stroke="url(#amberArc)" strokeWidth="3" strokeLinecap="round" markerEnd="url(#amberHead)" filter="url(#glow)" />
          <path d="M34 268 C60 330 140 370 226 362" fill="none" stroke="url(#greyArc)" strokeWidth="2.5" strokeLinecap="round" markerEnd="url(#greyHead)" />
        </>
      ) : (
        <>
          <path d="M190 392 C130 392 86 344 72 288" fill="none" stroke="url(#amberArcShort)" strokeWidth="2.5" strokeLinecap="round" markerEnd="url(#amberHead)" filter="url(#glow)" />
        </>
      )}
      <path d={g.down} fill="none" stroke="#22C55E" strokeOpacity="0.35" strokeWidth="9" strokeLinecap="round" filter="url(#softGlow)" />
      <path ref={downRef} d={g.down} fill="none" stroke="#22C55E" strokeWidth="2.75" strokeLinecap="round" filter="url(#glow)" />

      {/* Golfer: down-the-line profile, facing the ball */}
      <Golfer />

      {/* Arms + club (animated) */}
      <g ref={farUpperRef}>
        <UpperArm far />
      </g>
      <g ref={farForeRef}>
        <Forearm far />
      </g>
      <line ref={shaftRef} stroke="#CBD5E1" strokeWidth="2" strokeLinecap="round" />
      <line ref={gripRef} stroke="#334155" strokeWidth="4" strokeLinecap="round" />
      <path ref={headRef} d="M-3 -2 L3 -2 L5 9 Q0 12 -6 9 Z" fill="#E2E8F0" stroke="#64748B" strokeWidth="0.8" />
      <g ref={upperRef}>
        <UpperArm />
      </g>
      <g ref={foreRef}>
        <Forearm />
      </g>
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

const OUTLINE = '#A3B1C4'
const FILL = '#1A2430'
const FILL_DARK = '#141C26'
const DETAIL = '#566679'

function UpperArm({ far = false }: { far?: boolean }) {
  const stroke = far ? '#5B6B80' : OUTLINE
  const fill = far ? FILL_DARK : FILL
  return (
    <g strokeLinejoin="round" strokeLinecap="round">
      <path d={`M-6.5 24 L-6 ${UPPER_ARM - 1} A6 6 0 0 0 6 ${UPPER_ARM - 1} L6.5 24 Z`} fill={fill} stroke={stroke} strokeWidth="1.2" />
      <path d="M-10 -5 C-11.5 8 -10.5 19 -9 29 Q0 32 9 29 C10.5 19 11.5 8 10 -5 C4 -10 -4 -10 -10 -5 Z" fill={fill} stroke={stroke} strokeWidth="1.3" />
      {!far && (
        <>
          <path d="M-7.5 26 Q0 28.5 7.5 26" fill="none" stroke={DETAIL} strokeWidth="0.9" />
          <path d="M-3 6 C-2 14 -2 20 -3 25" fill="none" stroke={DETAIL} strokeWidth="0.8" />
        </>
      )}
    </g>
  )
}

function Forearm({ far = false }: { far?: boolean }) {
  const stroke = far ? '#5B6B80' : OUTLINE
  const fill = far ? FILL_DARK : FILL
  return (
    <g strokeLinejoin="round" strokeLinecap="round">
      <path d={`M-6 0 A6 6 0 0 1 6 0 L4.8 ${FOREARM - 12} L-4.8 ${FOREARM - 12} Z`} fill={fill} stroke={stroke} strokeWidth="1.2" />
      <path
        d={`M-6.5 ${FOREARM - 15} C-8 ${FOREARM - 7} -6.5 ${FOREARM + 2} 0 ${FOREARM + 5} C6.5 ${FOREARM + 2} 8 ${FOREARM - 7} 6.5 ${FOREARM - 15} Z`}
        fill={far ? FILL_DARK : '#253141'}
        stroke={stroke}
        strokeWidth="1.2"
      />
      {!far && (
        <path d={`M-5 ${FOREARM - 8} Q0 ${FOREARM - 6} 5 ${FOREARM - 8} M-4.5 ${FOREARM - 2.5} Q0 ${FOREARM - 0.5} 4.5 ${FOREARM - 2.5}`} fill="none" stroke={DETAIL} strokeWidth="0.8" />
      )}
    </g>
  )
}

function Leg({ far = false }: { far?: boolean }) {
  const stroke = far ? '#64748B' : OUTLINE
  const fill = far ? FILL_DARK : FILL
  return (
    <g>
      <path d="M88 207 C80 222 81 239 91 252 C101 264 112 272 118 283 C114 302 114 326 119 350 L146 350 C146 326 149 302 152 278 C154 256 151 236 147 220 Z" fill={fill} stroke={stroke} strokeWidth="1.3" />
      <path d="M113 348 L147 348 C150 354 157 359 166 362 C176 365 180 371 176 375 C173 377 168 378 160 378 L112 378 C106 378 103 374 104 368 C105 360 108 352 113 348 Z" fill={fill} stroke={stroke} strokeWidth="1.3" />
      {!far && (
        <>
          <path d="M133 226 C140 244 144 260 146 276" fill="none" stroke={DETAIL} strokeWidth="0.9" />
          <path d="M122 276 C131 280 141 281 151 278" fill="none" stroke={DETAIL} strokeWidth="0.9" />
          <path d="M100 246 C108 252 114 258 118 266" fill="none" stroke={DETAIL} strokeWidth="0.8" />
          <path d="M131 300 C133 318 134 332 133 346" fill="none" stroke={DETAIL} strokeWidth="0.8" />
          <path d="M105 372 L176 372" stroke={DETAIL} strokeWidth="0.9" />
          <path d="M146 352 C150 358 156 360 160 362" fill="none" stroke={DETAIL} strokeWidth="0.8" />
        </>
      )}
    </g>
  )
}

function FarLeg() {
  return (
    <g strokeLinejoin="round" strokeLinecap="round">
      <path d="M138 214 C150 234 160 254 166 276 C164 300 162 322 162 344 L175 345 C177 322 180 300 180 276 C178 252 168 230 154 212 Z" fill={FILL_DARK} stroke={OUTLINE} strokeOpacity="0.75" strokeWidth="1.2" />
      <path d="M160 270 C166 272 172 274 178 273" fill="none" stroke={DETAIL} strokeWidth="0.8" />
      <path d="M158 343 L175 344 C179 350 186 353 194 355 C202 357 204 364 199 366 L162 366 C156 366 153 361 154 355 C155 349 156 345 158 343 Z" fill={FILL_DARK} stroke={OUTLINE} strokeOpacity="0.75" strokeWidth="1.2" />
      <path d="M156 360 L201 360" stroke={DETAIL} strokeWidth="0.8" />
    </g>
  )
}

function Golfer() {
  return (
    <g strokeLinejoin="round" strokeLinecap="round">
      <FarLeg />
      <Leg />
      {/* neck */}
      <path d="M174 128 L171 142 L188 142 L190 130 Z" fill={FILL} stroke={OUTLINE} strokeWidth="1.2" />
      {/* polo shirt torso: hips back, spine tilted toward the ball */}
      <path d="M170 134 C152 136 128 148 112 168 C100 182 92 194 88 204 L148 216 C158 201 172 184 180 166 C186 154 190 146 188 139 Z" fill={FILL} stroke={OUTLINE} strokeWidth="1.3" />
      <path d="M167 134 L176 145 L189 139 L186 131" fill={FILL} stroke={OUTLINE} strokeWidth="1.1" />
      <path d="M180 144 L176 160" fill="none" stroke={DETAIL} strokeWidth="0.9" />
      <path d="M118 176 C132 171 146 166 160 156" fill="none" stroke={DETAIL} strokeWidth="0.9" />
      <path d="M104 194 C118 192 134 194 150 200" fill="none" stroke={DETAIL} strokeWidth="0.9" />
      <path d="M128 150 C122 160 118 168 116 176" fill="none" stroke={DETAIL} strokeWidth="0.8" />
      {/* belt */}
      <path d="M88 204 L148 216 L146 223 L87 211 Z" fill="#0E151E" stroke={OUTLINE} strokeWidth="1.1" />
      <rect x="132" y="212" width="7" height="7" rx="1" transform="rotate(11 135 215)" fill="none" stroke={OUTLINE} strokeWidth="0.9" />
    </g>
  )
}

function GolferHead() {
  return (
    <g strokeLinejoin="round" strokeLinecap="round">
      <path d="M171 118 C170 108 178 101 188 101 C196 101 200 108 199 115 L203 124 L199 126 C199 131 196 135 190 136 C182 137 173 129 171 118 Z" fill={FILL} stroke={OUTLINE} strokeWidth="1.3" />
      <path d="M180 117 C177 118 177 124 181 125" fill="none" stroke={DETAIL} strokeWidth="1" />
      <path d="M194 128 Q197 129 199 127" fill="none" stroke={DETAIL} strokeWidth="0.8" />
      <path d="M168 114 C166 101 176 92 188 93 C196 94 201 100 201 107 L168 115 Z" fill="#202C3B" stroke={OUTLINE} strokeWidth="1.3" />
      <path d="M197 103 L216 111 Q219 116 213 116 L197 110 Z" fill="#202C3B" stroke={OUTLINE} strokeWidth="1.2" />
      <path d="M184 93 C189 99 191 105 191 110" fill="none" stroke={DETAIL} strokeWidth="0.9" />
      <circle cx="186" cy="93.5" r="1.4" fill={DETAIL} />
    </g>
  )
}
