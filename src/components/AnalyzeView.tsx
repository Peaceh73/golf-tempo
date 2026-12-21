import { useCallback, useEffect, useRef, useState, type PointerEvent as RPointerEvent } from 'react'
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
  type Analysis,
  type Check,
  type CheckId,
  type Checks,
  type SimPreset,
} from '../lib/analysis'
import { ensureDuration, type PoseSample } from '../lib/pose'
import { watchStrikes } from '../lib/strike'
import { type SwingMark, type SwingResult } from '../lib/swingDetect'
import { analyzeClip, ClipError } from '../lib/analyzeClip'
import { addSwing, updateSwing, type SwingEntry } from '../lib/history'
import { CompareView } from './CompareView'
import { REF_EVENTS } from '../lib/reference'
import { VideoOverlay } from './VideoOverlay'
import { CELL_H, CELL_W, FRAMES, framesAt } from '../lib/sprite'
import { FPS, MODE_RATIO, PRESETS, type Mode, type Tempo } from '../lib/tempo'
import { BASELINE_SWINGS, gradeTempo, simulateSwings, summarize, type SwingTime } from '../lib/baseline'
import { useLevel, usePersistentState } from '../lib/hooks'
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
const REF_NAME = 'Reference swing · 21/7 (face-on)'
const REF_TEMPO: Tempo = { back: 21, down: 7 }
type Source = 'camera' | 'upload' | 'ref' | 'history' | 'session'
type Events = { start: number; top: number; impact: number }

interface SessionClip {
  n: number
  blob: Blob
  status: 'analyzing' | 'done' | 'failed'
  ratio?: number
  ok?: boolean
  entryId?: string
}
/** Hands-free session: a segment with no strike for this long is dropped and recording restarts. */
const SESSION_SEGMENT_SEC = 45

const MARKERS: { id: Marker; tag: string; text: string; bg: string }[] = [
  { id: 'start', tag: 'START', text: 'text-sky-300', bg: 'bg-sky-400' },
  { id: 'top', tag: 'TOP', text: 'text-amber', bg: 'bg-amber' },
  { id: 'impact', tag: 'IMPACT', text: 'text-neon', bg: 'bg-neon' },
]
const SIM_MARKERS: Record<Marker, number> = { start: 0, top: 4, impact: 6 }

const ms = (s: number) => `${Math.round(s * 1000)} ms`
const ratioText = (b: number, d: number) => `${(b / d).toFixed(2).replace(/\.?0+$/, '')}:1`

interface VideoState {
  url: string
  name: string
  blob: Blob
  frames: number
  frame: number
  /** Source frame rate (measured once analysis starts). */
  fps: number
  w: number
  h: number
  source: Source
  /** History entry this clip is saved as. */
  entryId?: string
  /** Hand-corrected marks to restore after analysis (from history). */
  fixed?: Events
}

type AutoState =
  | { status: 'running'; step: string; progress: number }
  | { status: 'done'; result: SwingResult; samples: PoseSample[] }
  | { status: 'failed'; reason: string; samples: PoseSample[] }

interface CamState {
  stream: MediaStream
  rec: MediaRecorder | null
  startedAt: number
  elapsed: number
  stopping: boolean
  error?: string
}

const MAX_REC_SEC = 20
const AFTER_STRIKE_MS = 1500
const REC_TYPES = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4']

const FAIL_TEXT: Record<string, string> = {
  'no-body': 'No golfer found: keep your whole body in view',
  'no-swing': 'No swing found: mark Start, Top and Impact below',
  engine: 'Swing analysis unavailable: mark Start, Top and Impact below',
}

interface Props {
  leftHanded: boolean
  /** Full swing (3:1) or short game / putting (2:1), shared with TRAIN. */
  mode: Mode
  onMode: (m: Mode) => void
  /** Target preset id for the mode ('24/8', … or 'custom'), shared with TRAIN. */
  targetId: string
  target: Tempo
  custom: Tempo
  onTarget: (id: string) => void
  /** Saved swing to open (from HISTORY). */
  incoming: { blob: Blob; entry: SwingEntry } | null
  onIncoming: () => void
}

export function AnalyzeView({ leftHanded, mode, onMode, targetId, target, custom, onTarget, incoming, onIncoming }: Props) {
  const modeRef = useRef(mode)
  modeRef.current = mode
  const want = MODE_RATIO[mode]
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
  /** Marked times in seconds (video mode). */
  const [marks, setMarks] = useState<Record<Marker, number | null>>({ start: null, top: null, impact: null })
  const [head, setHead] = useState({ ...GEO.head })
  const [hipX, setHipX] = useState(GEO.hipLine)
  const [auto, setAuto] = useState<AutoState | null>(null)
  const [cam, setCam] = useState<CamState | null>(null)
  const [baseline, setBaseline] = usePersistentState<{ active: boolean; swings: SwingTime[] }>('golf-tempo:baseline', {
    active: false,
    swings: [],
  })
  /** Measured swing already counted toward the baseline (back/down key). */
  const [kept, setKept] = useState<string | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const stopWatchRef = useRef<(() => void) | null>(null)
  const startRef = useRef(0)
  const videoRef = useRef<HTMLVideoElement>(null)
  const svgRef = useRef<SVGSVGElement>(null)
  const drag = useRef<null | 'head' | 'radius' | 'hip'>(null)
  const [compare, setCompare] = useState(false)
  const [session, setSession] = useState<{ on: boolean; clips: SessionClip[] }>({ on: false, clips: [] })
  const sessionRef = useRef<{ on: boolean; rec: MediaRecorder | null; keep: boolean; timer: number; stopWatch: (() => void) | null; queue: Promise<void>; n: number }>({
    on: false,
    rec: null,
    keep: false,
    timer: 0,
    stopWatch: null,
    queue: Promise.resolve(),
    n: 0,
  })
  const sessionVideoRef = useRef<HTMLVideoElement>(null)
  const savedFor = useRef<string | null>(null)
  const level = useLevel(!!cam && !video)
  const leftyRef = useRef(leftHanded)
  leftyRef.current = leftHanded
  const targetRef = useRef({ id: targetId, tempo: target })
  targetRef.current = { id: targetId, tempo: target }
  useEffect(() => () => stopSession(), [])

  useEffect(() => {
    if (!incoming) return
    const { entry, blob } = incoming
    modeRef.current = entry.mode
    if (entry.mode !== mode) onMode(entry.mode)
    closeCamera()
    openVideo(blob, entry.name, 'history', { entryId: entry.id, fixed: entry.impactFrom === 'manual' ? entry.events : undefined })
    onIncoming()
  }, [incoming]) // eslint-disable-line react-hooks/exhaustive-deps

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

  // Camera: release the stream when it is replaced or the view unmounts.
  const stream = cam?.stream
  useEffect(
    () => () => {
      stream?.getTracks().forEach((tr) => tr.stop())
      stopWatchRef.current?.()
      stopWatchRef.current = null
    },
    [stream],
  )
  const recording = !!cam?.rec
  useEffect(() => {
    if (!recording) return
    const id = setInterval(() => setCam((c) => c && { ...c, elapsed: (performance.now() - c.startedAt) / 1000 }), 200)
    return () => clearInterval(id)
  }, [recording])
  useEffect(() => () => abortRef.current?.abort(), [])

  const runAuto = useCallback(async (v: HTMLVideoElement, blob: Blob, lefty: boolean, fixed?: Events) => {
    abortRef.current?.abort()
    const ac = new AbortController()
    abortRef.current = ac
    const { signal } = ac
    try {
      const { result: res, samples } = await analyzeClip(v, blob, {
        leftHanded: lefty,
        short: modeRef.current === 'short',
        signal,
        onProgress: (step, progress) => setAuto({ status: 'running', step, progress }),
        onFrames: (fps, n) => setVideo((s) => s && { ...s, fps, frames: n, frame: Math.min(n - 1, Math.floor(v.currentTime * fps)) }),
      })
      if (signal.aborted) return
      if (import.meta.env.DEV) Object.assign(window, { __swing: { samples, result: res } })
      setAuto({ status: 'done', result: res, samples })
      setMarks(fixed ?? { start: res.events.start, top: res.events.top, impact: res.events.impact })
      setHead(res.ref.head)
      setHipX(res.ref.hipX)
      v.currentTime = fixed?.impact ?? res.events.impact
    } catch (e) {
      if (signal.aborted) return
      const err = e instanceof ClipError ? e : new ClipError('engine', [])
      if (import.meta.env.DEV) Object.assign(window, { __swing: { samples: err.samples, error: String(e) } })
      setAuto({ status: 'failed', reason: FAIL_TEXT[err.message] ? err.message : 'engine', samples: err.samples })
      if (fixed) setMarks(fixed)
    }
  }, [])

  const simulate = (p: SimPreset) => {
    closeCamera()
    closeVideo()
    startRef.current = 0
    setResult(null)
    setSel(0)
    setCard(null)
    setLive({ frames: [0, 0, 0], t: 0, headLeft: false })
    setPlaying(p)
  }

  const openVideo = (blob: Blob | undefined, name = 'Video', source: Source = 'upload', extra: Pick<VideoState, 'entryId' | 'fixed'> = {}) => {
    if (!blob) return
    setCompare(false)
    abortRef.current?.abort()
    setPlaying(null)
    setResult(null)
    setCard(null)
    setAuto(null)
    setMarks({ start: null, top: null, impact: null })
    setVideo({ url: URL.createObjectURL(blob), name, blob, frames: 1, frame: 0, fps: FPS, w: 0, h: 0, source, ...extra })
  }
  const closeVideo = () => {
    abortRef.current?.abort()
    setCompare(false)
    setAuto(null)
    setCard(null)
    setVideo(null)
    setHead({ ...GEO.head })
    setHipX(GEO.hipLine)
  }
  const analyzing = auto?.status === 'running'
  const seekVideo = (frame: number) => {
    const v = videoRef.current
    if (!v || !video || analyzing) return
    v.pause()
    const f = Math.max(0, Math.min(video.frames - 1, frame))
    v.currentTime = (f + 0.5) / video.fps
    setVideo({ ...video, frame: f })
  }

  const openCamera = async () => {
    closeVideo()
    setPlaying(null)
    setResult(null)
    try {
      const video = { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 120 } }
      const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
      // Without a microphone, record video only (impact then comes from the hand path).
      const s = await navigator.mediaDevices
        .getUserMedia({ video, audio })
        .catch((e) => (e instanceof DOMException && e.name === 'NotAllowedError' ? Promise.reject(e) : navigator.mediaDevices.getUserMedia({ video })))
      setCam({ stream: s, rec: null, startedAt: 0, elapsed: 0, stopping: false })
    } catch (e) {
      const denied = e instanceof DOMException && e.name === 'NotAllowedError'
      setCam(null)
      alert(denied ? 'Golf Tempo needs camera and microphone access to record your swing.' : 'Could not open the camera.')
    }
  }
  const closeCamera = () => {
    stopSession()
    if (cam?.rec && cam.rec.state !== 'inactive') {
      cam.rec.ondataavailable = null
      cam.rec.onstop = null
      cam.rec.stop()
    }
    setCam(null)
  }
  const stopRecording = () => {
    setCam((c) => {
      if (c?.rec && c.rec.state === 'recording' && !c.stopping) {
        c.rec.stop()
        return { ...c, stopping: true }
      }
      return c
    })
  }
  const startRecording = () => {
    if (!cam || cam.rec) return
    const mimeType = REC_TYPES.find((m) => MediaRecorder.isTypeSupported(m))
    const rec = new MediaRecorder(cam.stream, { mimeType, videoBitsPerSecond: 8_000_000 })
    const chunks: Blob[] = []
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data)
    rec.onstop = () => {
      stopWatchRef.current?.()
      stopWatchRef.current = null
      const blob = new Blob(chunks, { type: rec.mimeType || 'video/webm' })
      setCam(null)
      openVideo(blob, 'Recorded swing', 'camera')
    }
    stopWatchRef.current?.()
    if (cam.stream.getAudioTracks().length) stopWatchRef.current = watchStrikes(cam.stream, () => setTimeout(stopRecording, AFTER_STRIKE_MS))
    rec.start(250)
    setTimeout(stopRecording, MAX_REC_SEC * 1000)
    setCam({ ...cam, rec, startedAt: performance.now(), elapsed: 0 })
  }

  /** Analyzes one hands-free clip in the background and saves it to history. */
  const analyzeSessionClip = (clip: SessionClip) => {
    const s = sessionRef.current
    s.queue = s.queue.then(async () => {
      const v = sessionVideoRef.current
      const patch = (p: Partial<SessionClip>) => setSession((x) => ({ ...x, clips: x.clips.map((c) => (c.n === clip.n ? { ...c, ...p } : c)) }))
      if (!v) return patch({ status: 'failed' })
      const url = URL.createObjectURL(clip.blob)
      try {
        v.src = url
        await new Promise((r) => (v.onloadedmetadata = r))
        const m = modeRef.current
        const { result: res } = await analyzeClip(v, clip.blob, { leftHanded: leftyRef.current, short: m === 'short', signal: new AbortController().signal })
        const g = gradeTempo(res.back, res.down, targetRef.current.tempo, MODE_RATIO[m])
        const entryId = await addSwing(
          {
            mode: m,
            target: targetRef.current.id,
            back: res.back,
            down: res.down,
            events: { start: res.events.start, top: res.events.top, impact: res.events.impact },
            impactFrom: res.events.impactFrom,
            unsure: res.unsure,
            checks: res.checks && { head: res.checks.head.ok, hips: res.checks.hips.ok, hands: res.checks.hands.ok },
            source: 'session',
            name: `Session swing ${clip.n}`,
          },
          clip.blob,
        )
        patch({ status: 'done', ratio: res.ratio, ok: g.ok, entryId })
        if (m === 'full')
          setBaseline((b) => (b.active && b.swings.length < BASELINE_SWINGS ? { ...b, swings: [...b.swings, { back: res.back, down: res.down }] } : b))
      } catch {
        patch({ status: 'failed' })
      } finally {
        v.removeAttribute('src')
        URL.revokeObjectURL(url)
      }
    })
  }
  const nextSegment = () => {
    const s = sessionRef.current
    if (!s.on || !cam) return
    const mimeType = REC_TYPES.find((m) => MediaRecorder.isTypeSupported(m))
    const rec = new MediaRecorder(cam.stream, { mimeType, videoBitsPerSecond: 8_000_000 })
    const chunks: Blob[] = []
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data)
    rec.onstop = () => {
      clearTimeout(s.timer)
      if (s.keep) {
        const clip: SessionClip = { n: ++s.n, blob: new Blob(chunks, { type: rec.mimeType || 'video/webm' }), status: 'analyzing' }
        setSession((x) => ({ ...x, clips: [clip, ...x.clips] }))
        analyzeSessionClip(clip)
      }
      s.rec = null
      nextSegment()
    }
    s.keep = false
    s.rec = rec
    rec.start(250)
    s.timer = window.setTimeout(() => rec.state === 'recording' && rec.stop(), SESSION_SEGMENT_SEC * 1000)
  }
  const startSession = () => {
    if (!cam || cam.rec) return
    const s = sessionRef.current
    s.on = true
    setSession({ on: true, clips: [] })
    s.n = 0
    if (cam.stream.getAudioTracks().length)
      s.stopWatch = watchStrikes(cam.stream, () => {
        const rec = s.rec
        if (!rec || s.keep) return
        s.keep = true
        clearTimeout(s.timer)
        s.timer = window.setTimeout(() => rec.state === 'recording' && rec.stop(), AFTER_STRIKE_MS)
      })
    nextSegment()
  }
  function stopSession() {
    const s = sessionRef.current
    if (!s.on) return
    s.on = false
    clearTimeout(s.timer)
    s.stopWatch?.()
    s.stopWatch = null
    if (s.rec && s.rec.state !== 'inactive') {
      s.rec.onstop = null
      s.rec.stop()
    }
    s.rec = null
    setSession((x) => ({ ...x, on: false }))
  }
  const openSessionClip = (c: SessionClip) => {
    if (c.status === 'analyzing') return
    closeCamera()
    openVideo(c.blob, `Session swing ${c.n}`, 'session', { entryId: c.entryId })
  }
  const changeMode = (m: Mode) => {
    if (m === mode) return
    onMode(m)
    modeRef.current = m
    if (m === 'short' && baseline.active) exitBaseline()
    const v = videoRef.current
    if (video && v && video.source !== 'ref') {
      setMarks({ start: null, top: null, impact: null })
      runAuto(v, video.blob, leftHanded)
    }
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
    if (!video || analyzing) return
    drag.current = what
    ;(e.target as Element).setPointerCapture(e.pointerId)
    e.stopPropagation()
  }
  const onMove = (e: RPointerEvent) => {
    if (!drag.current) return
    const p = svgPoint(e)
    if (drag.current === 'head') setHead((h) => ({ ...h, x: p.x, y: p.y }))
    else if (drag.current === 'radius') setHead((h) => ({ ...h, r: Math.max(10, Math.hypot(p.x - h.x, p.y - h.y)) }))
    else setHipX(p.x)
  }
  // Check results: simulated swing or automatic video analysis.
  const autoResult = auto?.status === 'done' ? auto.result : null
  const checks: Checks | null = video ? (autoResult?.checks ?? null) : (result?.checks ?? null)
  const sourceLabel = video ? video.name : (result?.preset.label ?? '')
  const tap = (id: CheckId) => () => {
    if (checks) setCard(id)
  }
  const tappable = !!checks

  // Scrubber model (sprite frames or video frames).
  const count = video ? video.frames : FRAMES
  const index = video ? video.frame : sel
  const setIndex = video ? seekVideo : (i: number) => setSel(Math.max(0, Math.min(FRAMES - 1, i)))
  const scrubEnabled = video ? video.frames > 1 : reviewing
  const vfps = video?.fps ?? FPS
  const frameOf = (t: number) => Math.floor(t * vfps)
  const markerAt = (i: number) =>
    MARKERS.find((m) => (video ? marks[m.id] !== null && frameOf(marks[m.id]!) === i : SIM_MARKERS[m.id] === i && reviewing))

  const videoTempo =
    marks.start !== null && marks.top !== null && marks.impact !== null && marks.top > marks.start && marks.impact > marks.top
      ? { back: marks.top - marks.start, down: marks.impact - marks.top }
      : null
  const tempo = video ? videoTempo : result && { back: result.back, down: result.down }
  // The bundled test clip is a 21/7 tour reference: grade it against 21/7 without touching the user's target.
  const isRef = video?.source === 'ref'
  const grading = isRef ? REF_TEMPO : target
  const verdict = tempo && gradeTempo(tempo.back, tempo.down, grading, isRef ? 3 : want)

  // History: save each analyzed recording or upload once; hand corrections update it.
  useEffect(() => {
    if (!video || !autoResult || video.entryId || (video.source !== 'camera' && video.source !== 'upload') || savedFor.current === video.url) return
    savedFor.current = video.url
    const url = video.url
    const res = autoResult
    void addSwing(
      {
        mode,
        target: targetId,
        back: res.back,
        down: res.down,
        events: { start: res.events.start, top: res.events.top, impact: res.events.impact },
        impactFrom: res.events.impactFrom,
        unsure: res.unsure,
        checks: res.checks && { head: res.checks.head.ok, hips: res.checks.hips.ok, hands: res.checks.hands.ok },
        source: video.source,
        name: video.source === 'camera' ? 'Recorded swing' : video.name,
      },
      video.blob,
    ).then((id) => setVideo((s) => (s && s.url === url ? { ...s, entryId: id } : s)))
  }, [video, autoResult, mode, targetId])
  const entryId = video?.entryId
  useEffect(() => {
    if (!entryId || !videoTempo || !autoResult) return
    const { start, top, impact } = marks as Events
    const ev = autoResult.events
    if (Math.abs(start - ev.start) < 1e-6 && Math.abs(top - ev.top) < 1e-6 && Math.abs(impact - ev.impact) < 1e-6) return
    updateSwing(entryId, { back: videoTempo.back, down: videoTempo.down, events: { start, top, impact }, impactFrom: 'manual', unsure: [] })
  }, [entryId, marks]) // eslint-disable-line react-hooks/exhaustive-deps
  const unsure: SwingMark[] = autoResult && video?.fixed === undefined ? autoResult.unsure.filter((m) => autoResult.events[m] === marks[m]) : []

  // Baseline: count measured swings with the metronome off, then recommend a preset.
  const swingKey = tempo ? `${tempo.back.toFixed(4)}/${tempo.down.toFixed(4)}` : null
  const isKept = !!swingKey && kept === swingKey
  const summary = baseline.swings.length >= BASELINE_SWINGS ? summarize(baseline.swings.slice(0, BASELINE_SWINGS)) : null
  const keepSwing = () => {
    if (!tempo || isKept || summary) return
    setBaseline((b) => ({ ...b, swings: [...b.swings, { back: tempo.back, down: tempo.down }] }))
    setKept(swingKey)
  }
  const discardSwing = () => {
    if (isKept) setBaseline((b) => ({ ...b, swings: b.swings.slice(0, -1) }))
    setKept(null)
    const fromCamera = video?.source === 'camera'
    setResult(null)
    if (video) closeVideo()
    if (fromCamera) void openCamera()
  }
  const exitBaseline = () => {
    setBaseline({ active: false, swings: [] })
    setKept(null)
  }
  const priority = checks && CHECK_ORDER.find((id) => !checks[id].ok)
  const camOn = !!cam && !video
  const unsureText = unsure.length ? ` · check ${unsure.map((m) => MARKERS.find((k) => k.id === m)!.tag.toLowerCase()).join(' & ')}?` : ''
  const statusText = playing
    ? 'Recording simulated swing…'
    : session.on
      ? 'Hands-free: just hit balls, each swing is saved automatically'
      : cam?.rec
      ? 'Recording… stops by itself after impact'
      : camOn
        ? 'Face the camera, whole body and ball in view, then tap REC'
        : auto?.status === 'running'
          ? `${auto.step}… ${Math.round(auto.progress * 100)}%`
          : auto?.status === 'failed'
            ? FAIL_TEXT[auto.reason]
            : verdict
              ? `${verdict.text}${autoResult && !video?.fixed ? (autoResult.events.impactFrom === 'sound' ? ' · impact by sound' : ' · impact by motion') : ''}${unsureText}`
              : video
                ? 'Mark the Start, Top and Impact frames below'
                : 'No swing recorded yet'

  return (
    <div className="no-scrollbar flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 pt-3 pb-[calc(env(safe-area-inset-bottom)+16px)]">
      {/* Target tempo (shared with TRAIN) + baseline */}
      <div className="flex items-center gap-1.5">
        <button
          onClick={() => changeMode(mode === 'full' ? 'short' : 'full')}
          aria-label={`Swing type: ${mode === 'full' ? 'full swing 3:1' : 'short game and putting 2:1'}. Tap to switch.`}
          className={`shrink-0 rounded-full border px-2 py-1 text-[10px] leading-tight font-bold ${
            mode === 'full' ? 'border-line bg-panel-2 text-slate-200' : 'border-sky-400/60 bg-sky-400/10 text-sky-300'
          }`}
        >
          {mode === 'full' ? 'FULL 3:1' : 'SHORT 2:1'}
        </button>
        <div className="no-scrollbar flex min-w-0 flex-1 gap-1 overflow-x-auto">
          {[...PRESETS[mode].map((p) => ({ id: p.id, label: p.id })), { id: 'custom', label: targetId === 'custom' ? `${custom.back}/${custom.down}` : 'CUSTOM' }].map((o) => (
            <button
              key={o.id}
              onClick={() => onTarget(o.id)}
              aria-pressed={targetId === o.id}
              className={`shrink-0 rounded-full border px-2 py-1 text-[11px] font-bold tabular-nums ${
                targetId === o.id ? 'border-neon bg-neon text-slate-950' : 'border-line bg-panel-2 text-slate-300'
              }`}
            >
              {o.label}
            </button>
          ))}
        </div>
        <button
          onClick={() => {
            if (baseline.active) return exitBaseline()
            changeMode('full')
            setBaseline({ active: true, swings: [] })
            setKept(null)
          }}
          aria-pressed={baseline.active}
          className={`shrink-0 rounded-full border px-2.5 py-1.5 text-[10px] font-bold tracking-wide ${
            baseline.active ? 'border-sky-400 bg-sky-400/15 text-sky-300' : 'border-line bg-panel-2 text-slate-300'
          }`}
        >
          BASELINE
        </button>
      </div>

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
              const dims = { w: v.videoWidth, h: v.videoHeight }
              setHead({ x: dims.w / 2, y: dims.h * 0.25, r: dims.h * 0.05 })
              setHipX(dims.w * 0.55)
              setVideo((s) => s && { ...s, ...dims, frames: 1, frame: 0 })
              ensureDuration(v).then((d) => {
                setVideo((s) => s && { ...s, frames: Math.max(1, Math.floor(d * s.fps)), frame: 0 })
                runAuto(v, video.blob, leftHanded, video.fixed)
              })
            }}
            onTimeUpdate={(e) => {
              const t = e.currentTarget.currentTime
              setVideo((s) => {
                const fr = s ? Math.min(s.frames - 1, Math.floor(t * s.fps)) : 0
                return s && s.frame !== fr ? { ...s, frame: fr } : s
              })
            }}
            onClick={(e) => !analyzing && (e.currentTarget.paused ? e.currentTarget.play() : e.currentTarget.pause())}
          />
        )}
        {video && video.w > 0 && (
          <VideoOverlay
            w={video.w}
            h={video.h}
            time={(video.frame + 0.5) / video.fps}
            guides={guides && !analyzing}
            head={head}
            hipX={hipX}
            result={autoResult}
            samples={auto && auto.status !== 'running' ? auto.samples : null}
            onHead={setHead}
            onHip={setHipX}
            onTap={(id) => checks && setCard(id)}
          />
        )}
        {camOn && (
          <>
            <video
              ref={(el) => {
                if (el && el.srcObject !== cam.stream) el.srcObject = cam.stream
              }}
              autoPlay
              playsInline
              muted
              className="absolute inset-0 h-full w-full object-cover"
            />
            <div className="pointer-events-none absolute inset-x-[22%] top-[8%] bottom-[8%] rounded-[40%_40%_12px_12px] border-2 border-dashed border-white/35" />
            <div className="pointer-events-none absolute bottom-[8%] left-1/2 h-3 w-3 -translate-x-1/2 translate-y-1/2 rounded-full border-2 border-neon" />
            {level && <LevelBadge roll={level.roll} pitch={level.pitch} />}
          </>
        )}
        <video ref={sessionVideoRef} muted playsInline preload="auto" aria-hidden className="pointer-events-none absolute bottom-0 left-0 h-2 w-2 opacity-[0.01]" />
        {!video && !camOn && (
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
        )}
        {(['top-3 left-3 border-t-2 border-l-2', 'top-3 right-3 border-t-2 border-r-2', 'bottom-3 left-3 border-b-2 border-l-2', 'bottom-3 right-3 border-b-2 border-r-2'] as const).map((c) => (
          <span key={c} className={`pointer-events-none absolute h-5 w-5 rounded-[3px] border-slate-400/50 ${c}`} />
        ))}
        <span className="pointer-events-none absolute top-5 left-6 flex items-center gap-1.5 rounded-full bg-black/40 px-2 py-0.5 text-[9px] font-bold tracking-wider text-slate-300">
          <span className={`h-1.5 w-1.5 rounded-full ${video ? 'bg-sky-400' : 'bg-red-500'} ${playing || cam?.rec || session.on ? 'animate-pulse' : ''}`} />
          {isRef ? 'REFERENCE · 21/7' : video ? 'VIDEO' : camOn ? (session.on ? 'HANDS-FREE' : cam.rec ? 'REC' : 'CAMERA') : 'SIMULATED FEED'}
        </span>
        <span className="pointer-events-none absolute top-5 right-6 rounded bg-black/40 px-1.5 py-0.5 font-mono text-[10px] text-slate-300 tabular-nums">
          {(video ? video.frame / video.fps : camOn ? cam.elapsed : clock).toFixed(camOn ? 1 : 3)}s
        </span>
        <span className="pointer-events-none absolute bottom-5 left-6 rounded bg-black/40 px-1.5 py-0.5 text-[10px] font-semibold text-slate-300">
          {camOn ? `LIVE · ${Math.round(cam.stream.getVideoTracks()[0]?.getSettings().frameRate ?? 30)} FPS` : `${Math.round(vfps)} FPS · Frame ${index + 1}/${count}`}
        </span>
        {markerAt(index) && (
          <span className={`pointer-events-none absolute right-6 bottom-5 rounded-full border border-current px-2 py-0.5 text-[10px] font-bold tracking-wider ${markerAt(index)!.text}`}>
            {markerAt(index)!.tag}
          </span>
        )}
        {!video && !camOn && !playing && !result && (
          <span className="pointer-events-none absolute inset-x-0 bottom-12 text-center text-xs text-slate-500">Tap a test swing below</span>
        )}
        {video && !analyzing && auto?.status !== 'done' && (
          <span className="pointer-events-none absolute inset-x-0 top-12 text-center text-[10px] text-slate-400">
            Drag the circle onto the head and the line to the lead hip at address
          </span>
        )}
        {analyzing && (
          <div className="pointer-events-none absolute inset-x-10 bottom-12 rounded-full bg-black/50 p-1">
            <div className="h-1.5 rounded-full bg-neon transition-[width]" style={{ width: `${Math.round(auto.progress * 100)}%` }} />
          </div>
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
        <button
          onClick={() => (camOn ? closeCamera() : openCamera())}
          disabled={!!cam?.rec}
          className={`rounded-full border px-3 py-1.5 text-[11px] font-semibold tracking-wide ${
            camOn ? 'border-red-400/60 bg-red-500/10 text-red-300' : 'border-line bg-panel-2 text-slate-200'
          }`}
        >
          ● CAMERA
        </button>
        <label className="cursor-pointer rounded-full border border-line bg-panel-2 px-3 py-1.5 text-[11px] font-semibold tracking-wide text-slate-200">
          ⬆ UPLOAD
          <input
            type="file"
            accept="video/*"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0]
              if (file) closeCamera()
              openVideo(file, file?.name)
              e.target.value = ''
            }}
          />
        </label>
        <button
          onClick={async () => {
            const res = await fetch(`${import.meta.env.BASE_URL}test-swing.mp4`).catch(() => null)
            if (!res?.ok) return alert('Test video unavailable offline in the web version.')
            closeCamera()
            openVideo(await res.blob(), REF_NAME, 'ref', { fixed: REF_EVENTS })
          }}
          className="rounded-full border border-line bg-panel-2 px-3 py-1.5 text-[11px] font-semibold tracking-wide text-slate-200"
        >
          ▶ TEST
        </button>
        {video && videoTempo && (
          <button
            onClick={() => setCompare(true)}
            className="rounded-full border border-line bg-panel-2 px-3 py-1.5 text-[11px] font-semibold tracking-wide text-slate-200"
          >
            ⇆ COMPARE
          </button>
        )}
        {(video || camOn) && (
          <button
            onClick={() => (video ? closeVideo() : closeCamera())}
            aria-label="Close video"
            className="ml-auto rounded-full px-2 py-1.5 text-[13px] font-semibold text-slate-400"
            title={video?.name}
          >
            ✕
          </button>
        )}
      </div>

      {baseline.active && (
        <div className="space-y-2 rounded-2xl border border-sky-400/40 bg-sky-400/[0.06] px-3 py-2.5">
          <div className="flex items-center justify-between">
            <div className="text-[10px] font-bold tracking-widest text-sky-300">FIND MY BASELINE · METRONOME MUTED</div>
            <button onClick={exitBaseline} className="rounded-full px-2 text-[11px] font-semibold text-slate-400">
              Exit
            </button>
          </div>
          {summary ? (
            <div className="space-y-2">
              <div className="grid grid-cols-3 text-center">
                <Metric label="AVG BACKSWING" value={`${summary.back.toFixed(1)}f`} sub={`${((summary.back / FPS) * 1000).toFixed(0)} ms`} />
                <Metric label="AVG DOWNSWING" value={`${summary.down.toFixed(1)}f`} sub={`${((summary.down / FPS) * 1000).toFixed(0)} ms`} />
                <Metric label="AVG RATIO" value={`${summary.ratio.toFixed(2)}:1`} sub="5 swings" tone={summary.ratio >= 2.7 && summary.ratio <= 3.3 ? 'text-neon' : 'text-amber'} />
              </div>
              <div className="text-sm font-bold text-slate-100">
                {summary.title} → <span className="text-neon">{summary.rec.id}</span>
              </div>
              <p className="text-xs leading-relaxed text-slate-300">{summary.why}</p>
              {summary.ladder.length > 0 && (
                <p className="text-xs leading-relaxed text-slate-400">
                  <span className="font-semibold text-sky-300">Step-down plan: {summary.ladder.join(' → ')}.</span> Move to the next tempo
                  once most swings at the current one grade On 3:1 and it feels easy, usually after a few sessions.
                </p>
              )}
              <div className="flex gap-2">
                <button
                  onClick={() => onTarget(summary.rec.id)}
                  disabled={targetId === summary.rec.id}
                  className="flex-[2] rounded-full bg-gradient-to-b from-[#34d399] to-neon py-2.5 text-sm font-extrabold text-slate-950 disabled:from-transparent disabled:to-transparent disabled:text-neon disabled:ring-1 disabled:ring-neon/60"
                >
                  {targetId === summary.rec.id ? `✓ ${summary.rec.id} is your target` : `Set ${summary.rec.id} as My Target`}
                </button>
                <button
                  onClick={() => {
                    setBaseline({ active: true, swings: [] })
                    setKept(null)
                  }}
                  className="flex-1 rounded-full border border-line bg-panel-2 py-2.5 text-sm font-semibold text-slate-200"
                >
                  Redo
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="flex items-center gap-2">
                <div className="text-sm font-bold whitespace-nowrap text-slate-100 tabular-nums">
                  Swing {Math.min(BASELINE_SWINGS, baseline.swings.length + (isKept ? 0 : 1))} of {BASELINE_SWINGS}
                </div>
                <div className="flex flex-1 justify-end gap-1">
                  {Array.from({ length: BASELINE_SWINGS }, (_, i) => {
                    const s = baseline.swings[i]
                    return (
                      <span
                        key={i}
                        className={`rounded-full px-1.5 py-0.5 text-[9px] font-semibold tabular-nums ${s ? 'bg-sky-400/20 text-sky-200' : 'border border-dashed border-slate-600 text-slate-600'}`}
                      >
                        {s ? `${(s.back / s.down).toFixed(1)}:1` : i + 1}
                      </span>
                    )
                  })}
                </div>
              </div>
              <div className="text-[11px] text-slate-400">
                {analyzing
                  ? 'Measuring…'
                  : tempo
                    ? isKept
                      ? 'Kept. Record or upload the next swing.'
                      : 'Keep this swing, or discard a mis-hit and redo it.'
                    : 'Hit a normal swing, no beeps: record or upload it.'}
              </div>
              <div className="flex gap-2">
                <button
                  onClick={keepSwing}
                  disabled={!tempo || isKept || analyzing}
                  className="flex-1 rounded-full border border-neon/60 bg-emerald/10 py-2 text-xs font-bold text-neon disabled:opacity-40"
                >
                  ✓ Keep swing
                </button>
                <button
                  onClick={discardSwing}
                  disabled={!tempo && !video && !isKept}
                  className="flex-1 rounded-full border border-line bg-panel-2 py-2 text-xs font-bold text-slate-200 disabled:opacity-40"
                >
                  ↺ Discard / Redo
                </button>
                <button
                  onClick={() => {
                    setBaseline({ active: true, swings: simulateSwings() })
                    setKept(null)
                  }}
                  className="flex-1 rounded-full border border-sky-400/50 bg-panel-2 py-2 text-xs font-bold text-sky-300"
                >
                  Simulate 5 Swings
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {/* Record controls / simulated swing presets */}
      {camOn ? (
        <div className="space-y-2">
          <div className="flex gap-2">
            {!session.on && (
              <button
                onClick={() => (cam.rec ? stopRecording() : startRecording())}
                className={`flex h-[52px] flex-1 items-center justify-center gap-2 rounded-xl border text-sm font-bold tracking-wider ${
                  cam.rec ? 'border-red-400/70 bg-red-500/15 text-red-200' : 'border-red-400/50 bg-panel-2 text-slate-100'
                }`}
              >
                <span className={`h-3.5 w-3.5 bg-red-500 ${cam.rec ? 'animate-pulse rounded-[3px]' : 'rounded-full'}`} />
                {cam.rec ? (cam.stopping ? 'SAVING…' : `STOP · ${cam.elapsed.toFixed(1)}s`) : 'REC'}
              </button>
            )}
            {!cam.rec && (
              <button
                onClick={() => (session.on ? stopSession() : startSession())}
                disabled={!session.on && !cam.stream.getAudioTracks().length}
                className={`flex h-[52px] flex-1 flex-col items-center justify-center rounded-xl border text-sm leading-tight font-bold tracking-wider disabled:opacity-40 ${
                  session.on ? 'border-sky-400/70 bg-sky-400/15 text-sky-200' : 'border-sky-400/50 bg-panel-2 text-slate-100'
                }`}
              >
                {session.on ? `■ STOP HANDS-FREE · ${session.clips.length}` : '∞ HANDS-FREE'}
                <span className="text-[9px] font-semibold tracking-wide text-slate-400">
                  {session.on ? 'listening for strikes' : cam.stream.getAudioTracks().length ? 'saves every swing' : 'needs the microphone'}
                </span>
              </button>
            )}
          </div>
          {session.clips.length > 0 && (
            <div className="no-scrollbar flex gap-1.5 overflow-x-auto">
              {session.clips.map((c) => (
                <button
                  key={c.n}
                  onClick={() => openSessionClip(c)}
                  disabled={c.status === 'analyzing'}
                  className={`shrink-0 rounded-full border px-2.5 py-1 text-[11px] font-bold tabular-nums ${
                    c.status === 'analyzing'
                      ? 'border-line text-slate-400'
                      : c.status === 'failed'
                        ? 'border-line text-slate-500'
                        : c.ok
                          ? 'border-neon/50 bg-emerald/10 text-neon'
                          : 'border-amber/60 bg-amber/10 text-amber'
                  }`}
                >
                  #{c.n} {c.status === 'analyzing' ? '…' : c.status === 'failed' ? 'no swing' : `${c.ratio!.toFixed(1)}:1`}
                </button>
              ))}
            </div>
          )}
        </div>
      ) : (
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
      )}

      {/* Measured tempo */}
      <div className="rounded-2xl border border-line bg-panel-2 px-3 py-2.5" aria-live="polite">
        <div className="grid grid-cols-3 text-center">
          <Metric label="TEMPO RATIO" value={tempo ? `${(tempo.back / tempo.down).toFixed(2)}:1` : '-'} sub={`target ${isRef ? 3 : want}:1`} tone={verdict ? (verdict.ok ? 'text-neon' : 'text-amber') : undefined} />
          <Metric label="BACKSWING" value={tempo ? `${tempo.back.toFixed(3)}s` : '-'} sub={tempo ? `${Math.round(tempo.back * FPS)}f · ${isRef ? 'ref' : 'target'} ${grading.back}f` : `target ${grading.back}f`} tone={verdict && !verdict.paceOk ? 'text-slate-300' : undefined} />
          <Metric label="DOWNSWING" value={tempo ? `${tempo.down.toFixed(3)}s` : '-'} sub={tempo ? `${Math.round(tempo.down * FPS)}f · ${isRef ? 'ref' : 'target'} ${grading.down}f` : `target ${grading.down}f`} tone={verdict && !verdict.paceOk ? 'text-slate-300' : undefined} />
        </div>
        <div className={`mt-1.5 truncate text-center text-[11px] font-semibold ${verdict && !analyzing ? (verdict.ok ? 'text-neon' : 'text-amber') : 'text-slate-500'}`}>
          {statusText}
        </div>
      </div>

      {/* Frame-by-frame scrubber */}
      <div className={`space-y-2 ${scrubEnabled && !analyzing && !camOn ? '' : 'pointer-events-none opacity-40'}`}>
        <div className="flex items-center gap-2">
          <button onClick={() => setIndex(index - 1)} className="rounded-full border border-line bg-panel-2 px-3 py-2 text-xs font-semibold whitespace-nowrap text-slate-200">
            ‹ Prev Frame
          </button>
          <div className="min-w-0 flex-1 text-center leading-tight">
            <div className="text-sm font-bold whitespace-nowrap text-slate-100 tabular-nums">
              {camOn ? 'Frame – / –' : `Frame ${index + 1} / ${count}`}
            </div>
            <div className="truncate text-[10px] text-slate-400 tabular-nums">
              {camOn
                ? 'Record a swing to review it'
                : video
                ? `${(index / video.fps).toFixed(2)}s · ${ms(index / video.fps)}`
                : `${FRAME_NAMES[sel]} · ${result ? `${result.times[sel].toFixed(3)}s (${ms(result.times[sel])})` : '-'}`}
            </div>
          </div>
          <button onClick={() => setIndex(index + 1)} className="rounded-full border border-line bg-panel-2 px-3 py-2 text-xs font-semibold whitespace-nowrap text-slate-200">
            Next Frame ›
          </button>
        </div>
        <div className="relative">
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
          {video &&
            MARKERS.map(
              (m) =>
                marks[m.id] !== null && (
                  <span
                    key={m.id}
                    aria-hidden
                    className={`pointer-events-none absolute top-1/2 h-4 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full ring-1 ring-panel ${m.bg}`}
                    style={{ left: `calc(12px + (100% - 24px) * ${Math.min(1, frameOf(marks[m.id]!) / Math.max(1, count - 1))})` }}
                  />
                ),
            )}
        </div>
        {(video || camOn) ? (
          <>
          <div className="flex items-center gap-1.5">
            <span className="text-[9px] font-bold tracking-widest text-slate-500">JUMP</span>
            {MARKERS.map((m) => (
              <button
                key={m.id}
                onClick={() => marks[m.id] !== null && seekVideo(frameOf(marks[m.id]!))}
                disabled={marks[m.id] === null}
                className={`flex flex-1 items-center justify-center gap-1.5 rounded-full border border-line bg-panel-2 py-1 text-[10px] font-bold disabled:opacity-40 ${m.text}`}
              >
                <span className={`h-1.5 w-1.5 rounded-full ${m.bg}`} />
                {m.tag[0] + m.tag.slice(1).toLowerCase()}
                {unsure.includes(m.id) && <span className="text-amber" title="Unsure: check this frame">?</span>}
              </button>
            ))}
          </div>
          <div className="grid grid-cols-3 gap-2">
            {MARKERS.map((m) => (
              <button
                key={m.id}
                onClick={() => setMarks((s) => ({ ...s, [m.id]: (index + 0.5) / vfps }))}
                className={`rounded-xl border border-line bg-panel-2 py-1.5 text-center leading-tight ${m.text}`}
              >
                <div className="text-[10px] font-bold tracking-wider">
                  SET {m.tag}
                  {unsure.includes(m.id) && <span className="text-amber"> ?</span>}
                </div>
                <div className="text-[10px] text-slate-400 tabular-nums">
                  {marks[m.id] === null ? 'not set' : `f${frameOf(marks[m.id]!) + 1} · ${ms(marks[m.id]!)}`}
                </div>
              </button>
            ))}
          </div>
          </>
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
      {!camOn && (
        <>
          <div className="grid grid-cols-3 gap-2">
            {CHECK_ORDER.map((id) => {
              const c = checks?.[id]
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
            onClick={() => checks && setCard(priority ?? 'head')}
            disabled={!checks}
            className={`min-h-[92px] w-full rounded-2xl border px-4 py-3 text-left ${
              !checks ? 'border-line border-dashed' : priority ? 'border-amber/50 bg-amber/[0.07]' : 'border-neon/40 bg-emerald/[0.07]'
            }`}
          >
            <div className={`text-[10px] font-bold tracking-widest ${!checks ? 'text-slate-500' : priority ? 'text-amber' : 'text-neon'}`}>
              COACH TIP{checks && priority ? ` · #1 FOCUS: ${CHECK_NAMES[priority].toUpperCase()}` : ''}
            </div>
            <div className={`mt-1 text-sm font-semibold ${checks ? 'text-slate-100' : 'text-slate-500'}`}>
              {!checks
                ? playing || analyzing
                  ? 'Analyzing swing…'
                  : autoResult
                    ? 'Tempo measured. Film face-on (golfer facing the camera) to also check head, hips and hands.'
                    : video
                      ? 'Head, hips and hands are checked automatically when a swing is found'
                      : 'Run a test swing or record your own to get your #1 focus'
                : priority
                  ? coaching(priority, checks[priority]).what
                  : 'Head, hips and hands all on point. Keep this feel.'}
            </div>
            {checks && priority && <div className="mt-0.5 text-xs text-slate-400">{coaching(priority, checks[priority]).fix}</div>}
          </button>
        </>
      )}

      {compare && video && videoTempo && (
        <CompareView
          a={{ label: isRef ? 'Reference 21/7' : video.name, blob: video.blob, events: marks as Events, entryId: video.entryId }}
          want={want}
          mode={mode}
          onClose={() => setCompare(false)}
        />
      )}

      <Sheet open={!!card && !!checks} onClose={() => setCard(null)} title={card ? CHECK_NAMES[card] : ''}>
        {card && checks && <CoachCard id={card} check={checks[card]} label={sourceLabel} />}
      </Sheet>
    </div>
  )
}

function CoachCard({ id, check, label }: { id: CheckId; check: Check; label: string }) {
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
        {check.ok ? '✓ Looks good' : '⚠ Needs work'} · {label}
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

function LevelBadge({ roll, pitch }: { roll: number; pitch: number }) {
  const ok = Math.abs(roll) <= 2 && Math.abs(pitch) <= 8
  const hint = Math.abs(roll) > 2 ? `tilted ${Math.abs(roll).toFixed(0)}°` : Math.abs(pitch) > 8 ? `lean ${pitch > 0 ? 'back' : 'forward'} ${Math.abs(pitch).toFixed(0)}°` : 'level'
  return (
    <div className={`pointer-events-none absolute top-12 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-full bg-black/50 px-2.5 py-1 text-[10px] font-bold ${ok ? 'text-neon' : 'text-amber'}`}>
      <span className="relative h-3 w-14 rounded-full border border-current/60">
        <span
          className="absolute top-1/2 h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-current"
          style={{ left: `${50 + Math.max(-45, Math.min(45, roll * 4.5))}%` }}
        />
      </span>
      {ok ? 'PHONE LEVEL' : hint}
    </div>
  )
}
