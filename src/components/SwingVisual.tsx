import { useEffect, useMemo, useRef } from 'react'
import { FOLLOW_SEC, HOLD_SEC, RESET_SEC, type CycleFrame, type TempoEngine } from '../lib/audio'
import type { Mode } from '../lib/tempo'

export type Phase = 'idle' | 'back' | 'down' | 'follow'
type Seg = 'back' | 'down' | 'follow'

/** Rig pose: torso turn θ, arm swing α (0 = hanging, + = backswing side), wrist hinge h. Degrees. */
interface Pose {
  turn: number
  arm: number
  hinge: number
}

interface Keyframes {
  top: Pose
  finish: Pose
}

const KEYFRAMES: Record<Mode, Keyframes> = {
  full: { top: { turn: 88, arm: 122, hinge: 92 }, finish: { turn: -95, arm: -128, hinge: -88 } },
  short: { top: { turn: 26, arm: 40, hinge: 14 }, finish: { turn: -26, arm: -40, hinge: -10 } },
}

const CX = 180
const SHOULDER_Y = 168
const SHOULDER_R = 31
const CHEST_DEPTH = 19
const HAND_R = 87
const HAND_FOLD = 22
const UPPER_ARM = 47
const FOREARM = 47
const CLUB_LEN = 119
const BALL: [number, number] = [CX, SHOULDER_Y + HAND_R + CLUB_LEN]
const SAMPLES = 64
const RAD = Math.PI / 180

const clamp01 = (p: number) => Math.min(1, Math.max(0, p))
const smooth = (p: number) => {
  const s = clamp01(p)
  return s * s * (3 - 2 * s)
}
const easeInOutSine = (p: number) => -(Math.cos(Math.PI * p) - 1) / 2
const easeInQuad = (p: number) => p * p
const easeOutCubic = (p: number) => 1 - Math.pow(1 - p, 3)

function poseAt(k: Keyframes, seg: Seg, u: number): Pose {
  const { top, finish } = k
  if (seg === 'back') {
    return { turn: top.turn * u, arm: top.arm * Math.pow(u, 0.8), hinge: top.hinge * smooth(u / 0.6) }
  }
  if (seg === 'down') {
    const v = 1 - u
    return { turn: top.turn * Math.pow(v, 1.5), arm: top.arm * Math.pow(v, 0.8), hinge: top.hinge * (1 - Math.pow(u, 2.5)) }
  }
  return { turn: finish.turn * u, arm: finish.arm * u, hinge: finish.hinge * smooth((u - 0.15) / 0.85) }
}

type Pt = [number, number]

interface Rig {
  turn: number
  trailShoulder: Pt
  leadShoulder: Pt
  hands: Pt
  clubAngle: number
  head: Pt
}

function solve(p: Pose): Rig {
  const t = p.turn * RAD
  const a = p.arm * RAD
  const r = HAND_R - HAND_FOLD * Math.min(1, Math.abs(p.arm) / 122)
  const hands: Pt = [CX - Math.sin(a) * r, SHOULDER_Y + Math.cos(a) * r]
  const radial = Math.atan2(Math.cos(a), -Math.sin(a))
  const clubAngle = radial + p.hinge * RAD
  return {
    turn: t,
    trailShoulder: [CX - SHOULDER_R * Math.cos(t), SHOULDER_Y - 4 * Math.sin(t)],
    leadShoulder: [CX + SHOULDER_R * Math.cos(t), SHOULDER_Y + 6 * Math.sin(t)],
    hands,
    clubAngle,
    head: [hands[0] + Math.cos(clubAngle) * CLUB_LEN, hands[1] + Math.sin(clubAngle) * CLUB_LEN],
  }
}

/** Two-bone IK: elbow position for a shoulder→hand reach, bending downward. */
function elbowFor([sx, sy]: Pt, [hx, hy]: Pt): Pt {
  const dx = hx - sx
  const dy = hy - sy
  const d = Math.min(UPPER_ARM + FOREARM - 0.01, Math.max(1, Math.hypot(dx, dy)))
  const a = (UPPER_ARM * UPPER_ARM - FOREARM * FOREARM + d * d) / (2 * d)
  const h = Math.sqrt(Math.max(0, UPPER_ARM * UPPER_ARM - a * a))
  const ux = dx / d
  const uy = dy / d
  const e1: Pt = [sx + ux * a - uy * h, sy + uy * a + ux * h]
  const e2: Pt = [sx + ux * a + uy * h, sy + uy * a - ux * h]
  return e1[1] >= e2[1] ? e1 : e2
}

const boneT = ([x1, y1]: Pt, [x2, y2]: Pt) => `translate(${x1.toFixed(2)} ${y1.toFixed(2)}) rotate(${(Math.atan2(y2 - y1, x2 - x1) / RAD - 90).toFixed(2)})`

const polyline = (pts: Pt[]) => (pts.length ? 'M' + pts.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join(' L') : '')

function samplePath(k: Keyframes, seg: Seg): Pt[] {
  return Array.from({ length: SAMPLES + 1 }, (_, i) => solve(poseAt(k, seg, i / SAMPLES)).head)
}

function partial(samples: Pt[], u: number, current: Pt): string {
  const n = Math.floor(u * SAMPLES)
  return polyline([...samples.slice(0, n + 1), current])
}

function torsoPath(turn: number, trail: Pt, lead: Pt): string {
  const w = Math.hypot(SHOULDER_R * Math.cos(turn), CHEST_DEPTH * Math.sin(turn))
  const hip = 0.45 * turn
  const wb = 24 * Math.hypot(Math.cos(hip), 0.75 * Math.sin(hip))
  const ly = trail[1] - SHOULDER_Y
  const ry = lead[1] - SHOULDER_Y
  const f = (n: number) => n.toFixed(1)
  return [
    `M${f(CX - wb)} 230`,
    `C${f(CX - wb - 2)} 214 ${f(CX - w - 3)} 204 ${f(CX - w - 3)} ${f(194 + ly)}`,
    `C${f(CX - w - 8)} ${f(178 + ly)} ${f(CX - w - 6)} ${f(166 + ly)} ${f(CX - w + 2)} ${f(161 + ly)}`,
    `Q${f(CX - 14)} ${f(156 + ly * 0.4)} ${f(CX - 8)} 156`,
    `L${f(CX + 8)} 156`,
    `Q${f(CX + 14)} ${f(156 + ry * 0.4)} ${f(CX + w - 2)} ${f(161 + ry)}`,
    `C${f(CX + w + 6)} ${f(166 + ry)} ${f(CX + w + 8)} ${f(178 + ry)} ${f(CX + w + 3)} ${f(194 + ry)}`,
    `C${f(CX + w + 3)} 204 ${f(CX + wb + 2)} 214 ${f(CX + wb)} 230 Z`,
  ].join(' ')
}

interface Props {
  engine: TempoEngine
  mode: Mode
  leftHanded: boolean
  onPhase?: (p: Phase) => void
}

export function SwingVisual({ engine, mode, leftHanded, onPhase }: Props) {
  const k = KEYFRAMES[mode]
  const samples = useMemo(() => ({ back: samplePath(k, 'back'), down: samplePath(k, 'down'), follow: samplePath(k, 'follow') }), [k])
  const top = samples.back[SAMPLES]

  const torsoRef = useRef<SVGPathElement>(null)
  const placketRef = useRef<SVGGElement>(null)
  const beltRef = useRef<SVGGElement>(null)
  const headRef = useRef<SVGGElement>(null)
  const trailUpperRef = useRef<SVGGElement>(null)
  const trailForeRef = useRef<SVGGElement>(null)
  const trailFrontRef = useRef<SVGGElement>(null)
  const trailUpperFrontRef = useRef<SVGGElement>(null)
  const trailForeFrontRef = useRef<SVGGElement>(null)
  const leadUpperRef = useRef<SVGGElement>(null)
  const leadForeRef = useRef<SVGGElement>(null)
  const handsRef = useRef<SVGGElement>(null)
  const clubRef = useRef<SVGGElement>(null)
  const amberRef = useRef<SVGPathElement>(null)
  const greenRef = useRef<SVGPathElement>(null)
  const followTrailRef = useRef<SVGPathElement>(null)
  const dotRef = useRef<SVGGElement>(null)
  const impactRef = useRef<SVGCircleElement>(null)
  const ballGlowRef = useRef<SVGCircleElement>(null)
  const topRingRef = useRef<SVGCircleElement>(null)
  const onPhaseRef = useRef(onPhase)
  onPhaseRef.current = onPhase

  useEffect(() => {
    let raf = 0
    let lastPhase: Phase | null = null
    const set = (el: Element | null, attrs: Record<string, string | number>) => {
      if (!el) return
      for (const a in attrs) el.setAttribute(a, String(attrs[a]))
    }

    const render = (f: CycleFrame | null) => {
      let phase: Phase = 'idle'
      let seg: Seg = 'back'
      let u = 0
      let impact = 0
      let topPulse = 0
      let amber = { d: '', o: 0 }
      let green = { d: '', o: 0 }
      let follow = { d: '', o: 0 }

      if (f) {
        const { t, back, down } = f
        const impactT = back + down
        topPulse = clamp01(1 - Math.abs(t - back) / 0.18)
        if (t < back) {
          phase = 'back'
          u = easeInOutSine(t / back)
        } else if (t < impactT) {
          phase = 'down'
          seg = 'down'
          u = easeInQuad((t - back) / down)
        } else {
          phase = 'follow'
          seg = 'follow'
          const ft = t - impactT
          impact = clamp01(1 - ft / 0.3)
          if (ft < FOLLOW_SEC) u = easeOutCubic(ft / FOLLOW_SEC)
          else if (ft < FOLLOW_SEC + HOLD_SEC) u = 1
          else u = 1 - easeInOutSine(clamp01((ft - FOLLOW_SEC - HOLD_SEC) / RESET_SEC))
        }
        const fade = clamp01(1 - (t - impactT) / (FOLLOW_SEC + 0.15))
        const head = solve(poseAt(k, seg, u)).head
        if (seg === 'back') amber = { d: partial(samples.back, u, head), o: 1 }
        else if (seg === 'down') {
          amber = { d: polyline(samples.back), o: 1 - 0.7 * u }
          green = { d: partial(samples.down, u, head), o: 1 }
        } else if (fade > 0) {
          amber = { d: polyline(samples.back), o: 0.3 * fade }
          green = { d: polyline(samples.down), o: fade }
          follow = { d: partial(samples.follow, Math.min(u, 1), head), o: fade }
        }
      }

      const rig = solve(poseAt(k, seg, u))
      const [hx, hy] = rig.hands
      const [x, y] = rig.head

      set(torsoRef.current, { d: torsoPath(rig.turn, rig.trailShoulder, rig.leadShoulder) })
      const sinT = Math.sin(rig.turn)
      set(placketRef.current, { transform: `translate(${(-22 * sinT).toFixed(2)} 0)` })
      set(beltRef.current, { transform: `translate(${(-12 * Math.sin(0.45 * rig.turn)).toFixed(2)} 0)` })
      set(headRef.current, { transform: `translate(${(-2 * sinT).toFixed(2)} 0) rotate(${(-4 * sinT).toFixed(2)} ${CX} 150)` })

      const te = elbowFor(rig.trailShoulder, rig.hands)
      const le = elbowFor(rig.leadShoulder, rig.hands)
      const tu = boneT(rig.trailShoulder, te)
      const tf = boneT(te, rig.hands)
      set(trailUpperRef.current, { transform: tu })
      set(trailForeRef.current, { transform: tf })
      set(trailUpperFrontRef.current, { transform: tu })
      set(trailForeFrontRef.current, { transform: tf })
      set(trailFrontRef.current, { opacity: rig.turn < -0.05 ? 1 : 0 })
      set(leadUpperRef.current, { transform: boneT(rig.leadShoulder, le) })
      set(leadForeRef.current, { transform: boneT(le, rig.hands) })
      const clubT = `translate(${hx.toFixed(2)} ${hy.toFixed(2)}) rotate(${(rig.clubAngle / RAD - 90).toFixed(2)})`
      set(handsRef.current, { transform: clubT })
      set(clubRef.current, { transform: clubT })

      set(amberRef.current, { d: amber.d, opacity: amber.o })
      set(greenRef.current, { d: green.d, opacity: green.o })
      set(followTrailRef.current, { d: follow.d, opacity: follow.o })
      set(dotRef.current, { transform: `translate(${x.toFixed(2)} ${y.toFixed(2)})`, opacity: phase === 'idle' ? 0 : 1 })
      set(impactRef.current, { r: 8 + (1 - impact) * 34, opacity: impact })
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
  }, [engine, k, samples])

  const [bx, by] = BALL
  const [tx, ty] = top
  const guide = useMemo(() => polyline([...samples.follow].reverse().concat(samples.back)), [samples])

  return (
    <svg
      viewBox="0 0 360 400"
      className="h-full w-full select-none"
      style={{ transform: leftHanded ? 'scaleX(-1)' : 'scaleX(1)', transition: 'transform 450ms cubic-bezier(.4,0,.2,1)' }}
      role="img"
      aria-label={`${leftHanded ? 'Left' : 'Right'}-handed golfer, face-on view, with clubhead swing path`}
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
        <linearGradient id="amberTrail" gradientUnits="userSpaceOnUse" x1={bx} y1={by} x2={tx} y2={ty}>
          <stop offset="0%" stopColor="#F59E0B" stopOpacity="0.15" />
          <stop offset="100%" stopColor="#FBBF24" stopOpacity="1" />
        </linearGradient>
        <linearGradient id="greenTrail" gradientUnits="userSpaceOnUse" x1={tx} y1={ty} x2={bx} y2={by}>
          <stop offset="0%" stopColor="#22C55E" stopOpacity="0.35" />
          <stop offset="100%" stopColor="#4ADE80" stopOpacity="1" />
        </linearGradient>
        <filter id="glow" x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation="3.5" result="b" />
          <feMerge>
            <feMergeNode in="b" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
        <filter id="softGlow" x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation="7" />
        </filter>
      </defs>

      <circle cx={CX} cy="210" r="190" fill="url(#halo)" />
      <ellipse cx={CX} cy="376" rx="96" ry="9" fill="url(#shadow)" />

      {/* Faint clubhead path guide */}
      <path d={guide} fill="none" stroke="#475569" strokeOpacity="0.35" strokeWidth="1.5" strokeDasharray="2 5" strokeLinecap="round" />

      {/* Trails */}
      <path ref={followTrailRef} fill="none" stroke="#22C55E" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" opacity="0" filter="url(#glow)" />
      <path ref={amberRef} fill="none" stroke="url(#amberTrail)" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" opacity="0" filter="url(#glow)" />
      <path ref={greenRef} fill="none" stroke="url(#greenTrail)" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" opacity="0" filter="url(#glow)" />

      {/* Golfer rig, back to front */}
      <Legs />
      <g ref={trailUpperRef}>
        <UpperArm />
      </g>
      <g ref={trailForeRef}>
        <Forearm />
      </g>
      <path ref={torsoRef} d={torsoPath(0, [CX - SHOULDER_R, SHOULDER_Y], [CX + SHOULDER_R, SHOULDER_Y])} fill={FILL} stroke={OUTLINE} strokeWidth="1.4" strokeLinejoin="round" />
      <g ref={placketRef}>
        <Placket />
      </g>
      <g ref={beltRef}>
        <Belt />
      </g>
      <g ref={clubRef}>
        <Club />
      </g>
      <g ref={leadUpperRef}>
        <UpperArm />
      </g>
      <g ref={leadForeRef}>
        <Forearm />
      </g>
      <g ref={trailFrontRef} opacity="0">
        <g ref={trailUpperFrontRef}>
          <UpperArm />
        </g>
        <g ref={trailForeFrontRef}>
          <Forearm />
        </g>
      </g>
      <g ref={handsRef}>
        <Hands />
      </g>
      <g ref={headRef}>
        <Head />
      </g>

      {/* Checkpoints */}
      <circle ref={topRingRef} cx={tx} cy={ty} r="8" fill="none" stroke="#F59E0B" strokeWidth="1.5" />
      <circle cx={tx} cy={ty} r="4" fill="#FBBF24" filter="url(#glow)" />
      <circle ref={ballGlowRef} cx={bx} cy={by} r="12" fill="#22C55E" opacity="0.4" filter="url(#softGlow)" />
      <circle ref={impactRef} cx={bx} cy={by} r="8" fill="none" stroke="#A7F3D0" strokeWidth="2.5" opacity="0" />
      <circle cx={bx} cy={by} r="5" fill="#F8FAFC" />

      {/* Clubhead tracer */}
      <g ref={dotRef} opacity="0">
        <circle r="9" fill="#FDE68A" opacity="0.35" filter="url(#softGlow)" />
        <circle r="3.5" fill="#F8FAFC" />
      </g>
    </svg>
  )
}

const OUTLINE = '#A3B1C4'
const FILL = '#1A2430'
const DETAIL = '#566679'

function Legs() {
  const leg = 'M156 228 C153 256 151 280 152 302 C151 322 150 340 150 358 L167 358 C167 340 168 322 170 302 C173 286 176 274 180 266'
  const shoe = 'M168 357 L148 357 C144 362 138 366 134 368 C130 371 132 376 137 376 L167 376 C170 376 171 370 170 364 Z'
  return (
    <g strokeLinejoin="round" strokeLinecap="round">
      <path d={`${leg} C184 274 187 286 190 302 C192 322 193 340 193 358 L210 358 C210 340 209 322 208 302 C209 280 207 256 204 228 Z`} fill={FILL} stroke={OUTLINE} strokeWidth="1.3" />
      <path d={shoe} fill={FILL} stroke={OUTLINE} strokeWidth="1.3" />
      <path d={shoe} transform={`translate(${2 * CX} 0) scale(-1 1)`} fill={FILL} stroke={OUTLINE} strokeWidth="1.3" />
      <path d="M180 236 L180 264" fill="none" stroke={DETAIL} strokeWidth="0.9" />
      <path d="M160 296 Q161 304 164 310 M200 296 Q199 304 196 310" fill="none" stroke={DETAIL} strokeWidth="0.9" />
      <path d="M162 250 C164 270 164 284 162 296 M198 250 C196 270 196 284 198 296" fill="none" stroke={DETAIL} strokeWidth="0.8" />
      <path d="M134 372 L170 372 M190 372 L226 372" fill="none" stroke={DETAIL} strokeWidth="0.8" />
    </g>
  )
}

function Belt() {
  return (
    <g strokeLinejoin="round">
      <path d="M155 224 Q180 228 205 224 L205.5 232 Q180 236 154.5 232 Z" fill="#0E151E" stroke={OUTLINE} strokeWidth="1.1" />
      <rect x="175" y="226" width="10" height="7" rx="1.2" fill="none" stroke={OUTLINE} strokeWidth="1" />
    </g>
  )
}

function Placket() {
  return (
    <g fill="none" strokeLinecap="round" strokeLinejoin="round">
      <path d="M172 156 L180 168 L188 156" stroke={OUTLINE} strokeWidth="1.2" />
      <path d="M180 168 L180 186" stroke={DETAIL} strokeWidth="1" />
      <circle cx="182" cy="173" r="1" fill={DETAIL} />
      <circle cx="182" cy="181" r="1" fill={DETAIL} />
    </g>
  )
}

function UpperArm() {
  return (
    <g strokeLinejoin="round" strokeLinecap="round">
      <path d={`M-6.5 22 L-5.8 ${UPPER_ARM - 1} A5.8 5.8 0 0 0 5.8 ${UPPER_ARM - 1} L6.5 22 Z`} fill={FILL} stroke={OUTLINE} strokeWidth="1.2" />
      <path d="M-10 -4 C-11.5 7 -10.5 17 -9 26 Q0 29 9 26 C10.5 17 11.5 7 10 -4 C4 -9 -4 -9 -10 -4 Z" fill={FILL} stroke={OUTLINE} strokeWidth="1.3" />
      <path d="M-7.5 23.5 Q0 26 7.5 23.5" fill="none" stroke={DETAIL} strokeWidth="0.9" />
    </g>
  )
}

function Forearm() {
  return (
    <path d={`M-5.8 0 A5.8 5.8 0 0 1 5.8 0 L4.6 ${FOREARM - 4} L-4.6 ${FOREARM - 4} Z`} fill={FILL} stroke={OUTLINE} strokeWidth="1.2" strokeLinejoin="round" />
  )
}

function Hands() {
  return (
    <g strokeLinejoin="round" strokeLinecap="round" strokeWidth="1.1">
      <path d="M-6 -8 C-7.5 -3 -7.5 3 -5.5 6 L5.5 6 C7.5 3 7.5 -3 6 -8 C3 -10.5 -3 -10.5 -6 -8 Z" fill="#E2E8F0" stroke="#94A3B8" />
      <path d="M-4 -4 L4 -4 M-4.5 0 L4.5 0" stroke="#94A3B8" strokeWidth="0.8" />
      <path d="M-5.5 5 C-7 9 -6 14 -3.5 16 L3.5 16 C6 14 7 9 5.5 5 Z" fill="#2A3646" stroke={OUTLINE} />
    </g>
  )
}

function Club() {
  return (
    <g strokeLinecap="round">
      <line x1="0" y1="-12" x2="0" y2={CLUB_LEN - 6} stroke="#CBD5E1" strokeWidth="2" />
      <line x1="0" y1="-12" x2="0" y2="20" stroke="#334155" strokeWidth="4" />
      <path d={`M-2 ${CLUB_LEN - 9} L2 ${CLUB_LEN - 9} L2.5 ${CLUB_LEN - 2} L-12 ${CLUB_LEN + 3} Q-15 ${CLUB_LEN + 1} -13 ${CLUB_LEN - 3} Z`} fill="#E2E8F0" stroke="#64748B" strokeWidth="0.8" strokeLinejoin="round" />
    </g>
  )
}

function Head() {
  return (
    <g strokeLinejoin="round" strokeLinecap="round">
      <path d="M173 142 L173 157 L187 157 L187 142 Z" fill={FILL} stroke={OUTLINE} strokeWidth="1.2" />
      <ellipse cx="166.5" cy="136" rx="2.5" ry="4" fill={FILL} stroke={OUTLINE} strokeWidth="1" />
      <ellipse cx="193.5" cy="136" rx="2.5" ry="4" fill={FILL} stroke={OUTLINE} strokeWidth="1" />
      <path d="M167 128 C167 120 172 116 180 116 C188 116 193 120 193 128 L193 140 C192 148 186 153 180 153 C174 153 168 148 167 140 Z" fill="#141C26" stroke={OUTLINE} strokeWidth="1.3" />
      <path d="M175 146 Q180 148 185 146" fill="none" stroke={DETAIL} strokeWidth="0.8" />
      <path d="M166 127 C165 115 171 108 180 108 C189 108 195 115 194 127 Z" fill="#202C3B" stroke={OUTLINE} strokeWidth="1.3" />
      <path d="M163 127 Q180 122 197 127 Q198 132 180 132 Q162 132 163 127 Z" fill="#202C3B" stroke={OUTLINE} strokeWidth="1.2" />
      <path d="M180 108 L180 124" fill="none" stroke={DETAIL} strokeWidth="0.8" />
      <circle cx="180" cy="108.5" r="1.3" fill={DETAIL} />
    </g>
  )
}
