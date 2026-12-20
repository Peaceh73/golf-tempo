import { useEffect, useRef } from 'react'
import { FOLLOW_SEC, HOLD_SEC, RESET_SEC, type CycleFrame, type TempoEngine } from '../lib/audio'
import type { Mode } from '../lib/tempo'
import spriteUrl from '../assets/swing-sprite.webp'

export type Phase = 'idle' | 'back' | 'down' | 'follow'

/** Sprite strip: 8 aligned frames, 336×378 each (1 Address … 5 Top … 7 Impact, 8 Finish). */
const CELL_W = 336
const CELL_H = 378
const FRAMES = 8
const SPRITE_X = 22
const SPRITE_Y = 12
const BALL: [number, number] = [SPRITE_X + 176, SPRITE_Y + 357]
const CENTER: [number, number] = [BALL[0], 190]
const R = BALL[1] - CENTER[1]
const FINISH_SEC = 0.25

interface Timeline {
  back: number[]
  down: number[]
  follow: number[]
  /** Clock-face angle (deg, 0 = 12 o'clock, clockwise) of the top checkpoint. */
  topAngle: number
}

const TIMELINES: Record<Mode, Timeline> = {
  full: { back: [0, 1, 2, 3, 4], down: [4, 5, 6], follow: [6, 7], topAngle: 330 },
  short: { back: [0, 1], down: [1, 6], follow: [6, 6], topAngle: 229 },
}

const clamp01 = (p: number) => Math.min(1, Math.max(0, p))
const smooth = (p: number) => {
  const s = clamp01(p)
  return s * s * (3 - 2 * s)
}
const easeInOutSine = (p: number) => -(Math.cos(Math.PI * p) - 1) / 2
const easeInQuad = (p: number) => p * p

const onCircle = (deg: number): [number, number] => {
  const a = (deg * Math.PI) / 180
  return [CENTER[0] + R * Math.sin(a), CENTER[1] - R * Math.cos(a)]
}

function arcD(a0: number, a1: number): string {
  if (Math.abs(a1 - a0) < 0.5) return ''
  const [x0, y0] = onCircle(a0)
  const [x1, y1] = onCircle(a1)
  const large = Math.abs(a1 - a0) > 180 ? 1 : 0
  const sweep = a1 > a0 ? 1 : 0
  return `M${x0.toFixed(1)} ${y0.toFixed(1)} A${R} ${R} 0 ${large} ${sweep} ${x1.toFixed(1)} ${y1.toFixed(1)}`
}

/** Frame pair + blend for a position along a frame sequence; crossfades only near the end of each step. */
function step(seq: number[], p: number, fadeFrom = 0.7): [number, number, number] {
  const s = clamp01(p) * (seq.length - 1)
  const i = Math.min(seq.length - 1, Math.floor(s))
  const next = seq[Math.min(seq.length - 1, i + 1)]
  return [seq[i], next, smooth((s - i - fadeFrom) / (1 - fadeFrom))]
}

interface Props {
  engine: TempoEngine
  mode: Mode
  leftHanded: boolean
  onPhase?: (p: Phase) => void
}

export function SwingVisual({ engine, mode, leftHanded, onPhase }: Props) {
  const tl = TIMELINES[mode]
  const [tx, ty] = onCircle(tl.topAngle)

  const baseRef = useRef<SVGSVGElement>(null)
  const nextRef = useRef<SVGSVGElement>(null)
  const amberRef = useRef<SVGPathElement>(null)
  const greenRef = useRef<SVGPathElement>(null)
  const followRef = useRef<SVGPathElement>(null)
  const impactRef = useRef<SVGCircleElement>(null)
  const ballGlowRef = useRef<SVGCircleElement>(null)
  const topRingRef = useRef<SVGCircleElement>(null)
  const topDotRef = useRef<SVGCircleElement>(null)
  const onPhaseRef = useRef(onPhase)
  onPhaseRef.current = onPhase

  useEffect(() => {
    let raf = 0
    let lastPhase: Phase | null = null
    const set = (el: Element | null, attrs: Record<string, string | number>) => {
      if (!el) return
      for (const a in attrs) el.setAttribute(a, String(attrs[a]))
    }
    const viewBox = (frame: number) => `${frame * CELL_W} 0 ${CELL_W} ${CELL_H}`
    const backArc = tl.topAngle - 180

    const render = (f: CycleFrame | null) => {
      let phase: Phase = 'idle'
      let frames: [number, number, number] = [0, 0, 0]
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
          frames = step(tl.back, t / back)
          amber = { d: arcD(180, 180 + backArc * easeInOutSine(t / back)), o: 1 }
        } else if (t < impactT) {
          phase = 'down'
          const u = (t - back) / down
          frames = step(tl.down, u)
          amber = { d: arcD(180, tl.topAngle), o: 1 - 0.7 * u }
          green = { d: arcD(tl.topAngle - backArc * easeInQuad(u), tl.topAngle), o: 1 }
        } else {
          phase = 'follow'
          const ft = t - impactT
          impact = clamp01(1 - ft / 0.3)
          const fade = clamp01(1 - ft / (FOLLOW_SEC + 0.15))
          const fu = clamp01(ft / FINISH_SEC)
          if (ft < FOLLOW_SEC + HOLD_SEC) frames = step(tl.follow, fu, 0.5)
          else {
            const last = tl.follow[tl.follow.length - 1]
            frames = [last, 0, smooth((ft - FOLLOW_SEC - HOLD_SEC - RESET_SEC + 0.15) / 0.15)]
          }
          if (fade > 0) {
            amber = { d: arcD(180, tl.topAngle), o: 0.3 * fade }
            green = { d: arcD(180, tl.topAngle), o: fade }
            follow = { d: arcD(180 - (backArc * 0.4) * (1 - Math.pow(1 - fu, 3)), 180), o: fade }
          }
        }
      }

      const [a, b, blend] = frames
      set(baseRef.current, { viewBox: viewBox(a) })
      set(nextRef.current, { viewBox: viewBox(b), opacity: b === a ? 0 : blend.toFixed(3) })

      set(amberRef.current, { d: amber.d, opacity: amber.o })
      set(greenRef.current, { d: green.d, opacity: green.o })
      set(followRef.current, { d: follow.d, opacity: follow.o })
      set(impactRef.current, { r: 8 + (1 - impact) * 34, opacity: impact })
      set(ballGlowRef.current, { opacity: 0.35 + impact * 0.65, r: 12 + impact * 10 })
      set(topRingRef.current, { r: 7 + topPulse * 9, opacity: 0.25 + topPulse * 0.75 })
      set(topDotRef.current, { opacity: 0.45 + topPulse * 0.55 })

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
  }, [engine, tl])

  const [bx, by] = BALL
  const sprite = <image href={spriteUrl} width={CELL_W * FRAMES} height={CELL_H} />

  return (
    <svg
      viewBox="0 0 396 400"
      className="h-full w-full select-none"
      style={{ transform: leftHanded ? 'scaleX(-1)' : 'scaleX(1)', transition: 'transform 450ms cubic-bezier(.4,0,.2,1)' }}
      role="img"
      aria-label={`${leftHanded ? 'Left' : 'Right'}-handed golfer, face-on view, with swing arc`}
    >
      <defs>
        <radialGradient id="halo" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#1E293B" stopOpacity="0.9" />
          <stop offset="70%" stopColor="#131B24" stopOpacity="0.3" />
          <stop offset="100%" stopColor="#131B24" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="amberTrail" gradientUnits="userSpaceOnUse" x1={bx} y1={by} x2={tx} y2={ty}>
          <stop offset="0%" stopColor="#F59E0B" stopOpacity="0.2" />
          <stop offset="100%" stopColor="#FBBF24" stopOpacity="1" />
        </linearGradient>
        <linearGradient id="greenTrail" gradientUnits="userSpaceOnUse" x1={tx} y1={ty} x2={bx} y2={by}>
          <stop offset="0%" stopColor="#22C55E" stopOpacity="0.4" />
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

      <circle cx={CENTER[0]} cy={CENTER[1]} r={R + 10} fill="url(#halo)" />
      <circle cx={CENTER[0]} cy={CENTER[1]} r={R} fill="none" stroke="#334155" strokeOpacity="0.55" strokeWidth="1.5" />

      <path ref={followRef} fill="none" stroke="#22C55E" strokeWidth="3" strokeLinecap="round" opacity="0" filter="url(#glow)" />
      <path ref={amberRef} fill="none" stroke="url(#amberTrail)" strokeWidth="3.5" strokeLinecap="round" opacity="0" filter="url(#glow)" />
      <path ref={greenRef} fill="none" stroke="url(#greenTrail)" strokeWidth="4" strokeLinecap="round" opacity="0" filter="url(#glow)" />

      <svg ref={baseRef} x={SPRITE_X} y={SPRITE_Y} width={CELL_W} height={CELL_H} viewBox={`0 0 ${CELL_W} ${CELL_H}`}>
        {sprite}
      </svg>
      <svg ref={nextRef} x={SPRITE_X} y={SPRITE_Y} width={CELL_W} height={CELL_H} viewBox={`0 0 ${CELL_W} ${CELL_H}`} opacity="0">
        {sprite}
      </svg>

      <circle ref={topRingRef} cx={tx} cy={ty} r="8" fill="none" stroke="#F59E0B" strokeWidth="1.5" opacity="0.25" />
      <circle ref={topDotRef} cx={tx} cy={ty} r="4.5" fill="#F59E0B" filter="url(#glow)" opacity="0.45" />
      <circle ref={ballGlowRef} cx={bx} cy={by} r="12" fill="#22C55E" opacity="0.35" filter="url(#softGlow)" />
      <circle ref={impactRef} cx={bx} cy={by} r="8" fill="none" stroke="#A7F3D0" strokeWidth="2.5" opacity="0" />
      <circle cx={bx} cy={by} r="5" fill="#F8FAFC" />
    </svg>
  )
}
