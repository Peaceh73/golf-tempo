import { useEffect, useMemo, useRef, useState } from 'react'
import { AnalyzeView } from './components/AnalyzeView'
import { HistoryView } from './components/HistoryView'
import { loadVideo, type SwingEntry } from './lib/history'
import { SimMicPanel } from './components/SimMic'
import { SwingVisual, type Phase } from './components/SwingVisual'
import { FINISH_SEC, framesAt } from './lib/sprite'
import { Chip, PlayIcon, Segmented, Sheet, Slider, SpeakerIcon, StopIcon } from './components/ui'
import { SOUND_OPTIONS, TempoEngine, type Cue as CueId, type SoundId } from './lib/audio'
import { usePersistentState, useWakeLock } from './lib/hooks'
import {
  CUSTOM_LIMITS,
  DEFAULT_PRESET,
  LOOP_OPTIONS,
  MODE_RATIO,
  PRESETS,
  clamp,
  fmtSec,
  framesToSec,
  ratioLabel,
  type LoopId,
  type Mode,
  type Tempo,
} from './lib/tempo'

interface CustomTempo extends Tempo {
  lock: boolean
}

interface Settings {
  mode: Mode
  preset: Record<Mode, string>
  custom: Record<Mode, CustomTempo>
  handed: 'right' | 'left'
  loop: LoopId
  sound: SoundId
  volume: number
  muted: boolean
  output: 'speaker' | 'bluetooth'
  outputManual: boolean
  btOffsetMs: number
  btProfile: BtProfile
  btCustomMs: number
  countIn: 0 | 2 | 4
  toneEvery: 1 | 2 | 3
}

const BT_OFFSET_LIMITS = [-50, 400] as const
type BtProfile = 'bose' | 'jaybird' | 'custom'
const BT_PROFILES: { id: BtProfile; label: string; ms?: number }[] = [
  { id: 'bose', label: 'Bose', ms: 220 },
  { id: 'jaybird', label: 'Jaybird Vista 2', ms: 175 },
  { id: 'custom', label: 'Custom' },
]
const BT_DEVICE = /bluetooth|airpods|buds|headset|hands-free|\bbt\b/i

interface StepDef {
  name: string
  at: (back: number, down: number) => number
  cue?: CueId
}

const STEPS: StepDef[] = [
  { name: 'Start', at: () => 0, cue: 'start' },
  { name: 'Halfway back', at: (b) => b / 2 },
  { name: 'Top of backswing', at: (b) => b, cue: 'top' },
  { name: 'Impact', at: (b, d) => b + d, cue: 'impact' },
  { name: 'Follow-through', at: (b, d) => b + d + FINISH_SEC },
]

const DEFAULTS: Settings = {
  mode: 'full',
  preset: { ...DEFAULT_PRESET },
  custom: { full: { back: 24, down: 8, lock: true }, short: { back: 16, down: 8, lock: true } },
  handed: 'right',
  loop: '5',
  sound: 'beep',
  volume: 0.9,
  muted: false,
  output: 'speaker',
  outputManual: false,
  btOffsetMs: 130,
  btProfile: 'custom',
  btCustomMs: 130,
  countIn: 0,
  toneEvery: 1,
}

export default function App() {
  const [settings, setSettings] = usePersistentState<Settings>('golf-tempo:v1', DEFAULTS)
  const update = (patch: Partial<Settings>) => setSettings((s) => ({ ...s, ...patch }))
  const [engine] = useState(() => new TempoEngine())
  const [running, setRunning] = useState(false)
  const [phase, setPhase] = useState<Phase>('idle')
  const [sheet, setSheet] = useState<null | 'custom' | 'sound' | 'sync'>(null)
  const [stepIdx, setStepIdx] = useState<number | null>(null)
  /** Step whose pose is on screen; trails `stepIdx` by the Bluetooth offset. */
  const [shownStep, setShownStep] = useState<number | null>(null)
  const stepTimer = useRef(0)
  const [micOpen, setMicOpen] = useState(false)
  const [tab, setTab] = useState<'train' | 'analyze' | 'history'>('train')
  const [incoming, setIncoming] = useState<{ blob: Blob; entry: SwingEntry } | null>(null)
  const openSaved = async (entry: SwingEntry) => {
    const blob = await loadVideo(entry.id)
    if (!blob) return alert('This video is no longer stored on the phone.')
    setIncoming({ blob, entry })
    setTab('analyze')
  }
  const [loopOpen, setLoopOpen] = useState(false)
  const awake = useWakeLock(true)

  const { mode } = settings
  const presetId = settings.preset[mode]
  const custom = settings.custom[mode]
  const tempo: Tempo = useMemo(() => {
    if (presetId === 'custom') return { back: custom.back, down: custom.down }
    return PRESETS[mode].find((p) => p.id === presetId) ?? PRESETS[mode].find((p) => p.id === DEFAULT_PRESET[mode])!
  }, [mode, presetId, custom.back, custom.down])
  const loop = LOOP_OPTIONS.find((l) => l.id === settings.loop) ?? LOOP_OPTIONS[2]

  const backSec = framesToSec(tempo.back)
  const downSec = framesToSec(tempo.down)
  const ratio = ratioLabel(tempo)
  const exactRatio = tempo.back === tempo.down * MODE_RATIO[mode]

  useEffect(() => engine.setTempo(tempo), [engine, tempo])
  useEffect(() => engine.setLoop(loop.seconds), [engine, loop.seconds])
  useEffect(() => engine.setPractice(settings.countIn, settings.toneEvery), [engine, settings.countIn, settings.toneEvery])
  useEffect(() => void engine.setSound(settings.sound), [engine, settings.sound])
  useEffect(() => engine.setVolume(settings.volume, settings.muted), [engine, settings.volume, settings.muted])
  useEffect(() => {
    engine.visualDelay = settings.output === 'bluetooth' ? settings.btOffsetMs / 1000 : 0
  }, [engine, settings.output, settings.btOffsetMs])
  useEffect(() => {
    const t = stepIdx !== null ? STEPS[shownStep ?? 0].at(backSec, downSec) : micOpen ? backSec + downSec : null
    engine.step = t === null ? null : { t, back: backSec, down: downSec }
  }, [engine, stepIdx, shownStep, micOpen, backSec, downSec])
  useEffect(() => () => clearTimeout(stepTimer.current), [])

  const outputManual = settings.outputManual
  useEffect(() => {
    const md = navigator.mediaDevices
    if (outputManual || !md?.enumerateDevices) return
    const detect = async () => {
      try {
        const devices = await md.enumerateDevices()
        const bt = devices.some((d) => d.kind === 'audiooutput' && BT_DEVICE.test(d.label))
        setSettings((s) => (s.outputManual ? s : { ...s, output: bt ? 'bluetooth' : 'speaker' }))
      } catch {
        /* device labels unavailable */
      }
    }
    detect()
    md.addEventListener?.('devicechange', detect)
    return () => md.removeEventListener?.('devicechange', detect)
  }, [outputManual, setSettings])

  useEffect(() => {
    engine.onFinished = () => setRunning(false)
    return () => engine.stop()
  }, [engine])

  const toggle = async () => {
    if (running) {
      engine.stop()
      setRunning(false)
    } else {
      setRunning(true)
      await engine.start()
    }
  }

  /**
   * Plays the step's tone at once and shows its pose `btOffsetMs` later (Bluetooth), so the
   * offset can be tuned until flash and tone coincide. A negative offset delays the tone instead.
   */
  const showStep = (i: number, from: number | null) => {
    const offset = settings.output === 'bluetooth' ? settings.btOffsetMs : 0
    clearTimeout(stepTimer.current)
    const cue = STEPS[i].cue
    if (cue) void engine.cueNow(cue, Math.max(0, -offset) / 1000)
    if (offset > 0) {
      setShownStep(from)
      stepTimer.current = window.setTimeout(() => setShownStep(i), offset)
    } else setShownStep(i)
  }
  const goStep = (i: number) => {
    if (running) {
      engine.stop()
      setRunning(false)
    }
    setMicOpen(false)
    setStepIdx(i)
    showStep(i, stepIdx)
  }
  const exitStep = () => {
    clearTimeout(stepTimer.current)
    setStepIdx(null)
    setShownStep(null)
  }
  const openMic = () => {
    if (running) {
      engine.stop()
      setRunning(false)
    }
    exitStep()
    setMicOpen((o) => !o)
  }
  const switchTab = (t: 'train' | 'analyze' | 'history') => {
    if (running) {
      engine.stop()
      setRunning(false)
    }
    exitStep()
    setMicOpen(false)
    setTab(t)
  }
  const stepT = stepIdx === null ? 0 : STEPS[stepIdx].at(backSec, downSec)
  const stepFrame = stepIdx === null ? 1 : framesAt(mode, { t: stepT, back: backSec, down: downSec })[0] + 1

  const selectPreset = (id: string) => update({ preset: { ...settings.preset, [mode]: id } })
  const setCustom = (c: CustomTempo) => update({ custom: { ...settings.custom, [mode]: c }, preset: { ...settings.preset, [mode]: 'custom' } })

  const setCustomBack = (back: number) => {
    const down = custom.lock ? clamp(Math.round(back / MODE_RATIO[mode]), ...CUSTOM_LIMITS.down) : custom.down
    setCustom({ ...custom, back, down })
  }

  return (
    <div className="flex h-[100dvh] justify-center bg-[radial-gradient(ellipse_at_top,#1b2633,#0b1119_70%)]">
      <main className="relative flex h-full w-full max-w-md flex-col overflow-hidden bg-panel/95 sm:my-4 sm:h-[calc(100dvh-2rem)] sm:max-h-[900px] sm:rounded-[2.5rem] sm:border sm:border-line sm:shadow-2xl">
        {/* Header */}
        <header className="relative border-b border-line/80 px-5 pt-[calc(env(safe-area-inset-top)+14px)] pb-3 text-center">
          <h1 className="text-xl font-extrabold tracking-wide text-slate-50">GOLF TEMPO</h1>
          <div className="mt-2 flex justify-center">
            <Segmented
              label="App section"
              value={tab}
              onChange={switchTab}
              options={[
                { id: 'train', label: 'TRAIN' },
                { id: 'analyze', label: 'ANALYZE' },
                { id: 'history', label: 'HISTORY' },
              ]}
            />
          </div>
          {awake && running && (
            <div className="absolute top-[calc(env(safe-area-inset-top)+18px)] right-4 flex items-center gap-1 text-[9px] font-semibold tracking-wider text-emerald" title="Screen wake lock active">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald" />
              AWAKE
            </div>
          )}
        </header>

        {tab === 'history' ? (
          <HistoryView mode={mode} onOpen={openSaved} />
        ) : tab === 'analyze' ? (
          <AnalyzeView
            leftHanded={settings.handed === 'left'}
            mode={mode}
            onMode={(m) => update({ mode: m })}
            targetId={presetId}
            target={tempo}
            custom={custom}
            onTarget={selectPreset}
            incoming={incoming}
            onIncoming={() => setIncoming(null)}
          />
        ) : (
        <>
        <div className="flex justify-center pt-3">
          <Segmented
            label="Tempo mode"
            value={mode}
            onChange={(m) => update({ mode: m })}
            options={[
              { id: 'full', label: 'FULL SWING 3:1' },
              { id: 'short', label: 'SHORT GAME 2:1' },
            ]}
          />
        </div>

        {/* Readout */}
        <section className="px-4 pt-3 text-center" aria-live="polite">
          <div className="flex items-center justify-center gap-3">
            <div className="text-5xl leading-none font-extrabold tracking-tight text-slate-50 tabular-nums">
              {tempo.back}
              <span className="mx-2 font-light text-slate-500">/</span>
              {tempo.down}
            </div>
            <span
              className={`rounded-full border px-2.5 py-1 text-xs font-bold tracking-wide ${
                exactRatio ? 'border-emerald/50 bg-emerald/15 text-neon' : 'border-amber/50 bg-amber/10 text-amber'
              }`}
            >
              {ratio} TEMPO
            </span>
          </div>
          <p className="mt-2 text-[11px] font-medium tracking-wider text-slate-400 tabular-nums">
            BACKSWING: {fmtSec(backSec)} ({tempo.back}f) <span className="mx-1 text-slate-600">•</span> DOWNSWING: {fmtSec(downSec)} ({tempo.down}f)
          </p>
        </section>

        {/* Visual */}
        <section className="relative min-h-0 flex-1 px-2">
          <SwingVisual engine={engine} mode={mode} leftHanded={settings.handed === 'left'} onPhase={setPhase} />
        </section>

        {/* Controls */}
        <section className="space-y-3 pb-3">
          <div className="flex justify-center">
            <Segmented
              label="Handedness"
              value={settings.handed}
              onChange={(h) => update({ handed: h })}
              options={[
                { id: 'right', label: 'RIGHT-HANDED' },
                { id: 'left', label: 'LEFT-HANDED' },
              ]}
            />
          </div>
          <div className="flex items-center justify-center gap-2 px-3">
            <Segmented
              label="Audio output"
              value={settings.output}
              onChange={(o) => update({ output: o, outputManual: true })}
              options={[
                { id: 'speaker', label: 'SPEAKER' },
                { id: 'bluetooth', label: 'BLUETOOTH' },
              ]}
            />
            {settings.output === 'bluetooth' && (
              <button
                onClick={() => setSheet('sync')}
                aria-label="Bluetooth sync offset"
                className="rounded-full border border-sky-400/50 bg-sky-400/10 px-2.5 py-1.5 text-[11px] font-semibold text-sky-300 tabular-nums"
              >
                {settings.btProfile === 'custom' ? '' : `${BT_PROFILES.find((b) => b.id === settings.btProfile)?.label.split(' ')[0]} `}
                {settings.btOffsetMs >= 0 ? '+' : ''}
                {settings.btOffsetMs}ms
              </button>
            )}
            <button
              onClick={() => (stepIdx === null ? goStep(0) : exitStep())}
              aria-pressed={stepIdx !== null}
              className={`rounded-full border px-2.5 py-1.5 text-[11px] font-semibold tracking-wide whitespace-nowrap ${
                stepIdx !== null ? 'border-amber bg-amber/15 text-amber' : 'border-line bg-panel-2 text-slate-300'
              }`}
            >
              STEP TEST
            </button>
            <button
              onClick={openMic}
              aria-pressed={micOpen}
              className={`rounded-full border px-2.5 py-1.5 text-[11px] font-semibold tracking-wide whitespace-nowrap ${
                micOpen ? 'border-neon bg-emerald/15 text-neon' : 'border-line bg-panel-2 text-slate-300'
              }`}
            >
              SIM MIC
            </button>
          </div>
          <div className="no-scrollbar overflow-x-auto px-3">
            <div className="mx-auto flex w-max items-center gap-1.5">
            {PRESETS[mode].map((p) => (
              <Chip key={p.id} active={presetId === p.id} onClick={() => selectPreset(p.id)} label={`${p.back} over ${p.down} frames`}>
                {p.id}
              </Chip>
            ))}
            <Chip
              active={presetId === 'custom'}
              onClick={() => {
                selectPreset('custom')
                setSheet('custom')
              }}
            >
              {presetId === 'custom' ? `${custom.back}/${custom.down} ✎` : 'CUSTOM'}
            </Chip>
            </div>
          </div>
        </section>

        {/* Playback bar */}
        <footer className="border-t border-line/80 bg-panel-2/60 px-4 pt-3 pb-[calc(env(safe-area-inset-bottom)+10px)]">
          {micOpen ? (
            <SimMicPanel engine={engine} onClose={() => setMicOpen(false)} />
          ) : stepIdx !== null ? (
            <StepPanel
              idx={stepIdx}
              t={stepT}
              frame={stepFrame}
              tempo={tempo}
              cue={STEPS[stepIdx].cue}
              onPrev={() => goStep((stepIdx + STEPS.length - 1) % STEPS.length)}
              onNext={() => goStep((stepIdx + 1) % STEPS.length)}
              onReplay={() => showStep(stepIdx, (stepIdx + STEPS.length - 1) % STEPS.length)}
              onClose={exitStep}
            />
          ) : (
          <>
          <div className="flex items-center justify-between gap-3">
            <div className="relative w-[84px] shrink-0">
              <button
                onClick={() => setLoopOpen((o) => !o)}
                aria-haspopup="listbox"
                aria-expanded={loopOpen}
                className="rounded-full border border-line bg-panel px-2.5 py-1.5 text-[11px] font-semibold tracking-wide whitespace-nowrap text-slate-300"
              >
                LOOP: {loop.label}
              </button>
              {loopOpen && (
                <>
                  <button aria-label="Close loop menu" className="fixed inset-0 z-10 cursor-default" onClick={() => setLoopOpen(false)} />
                  <ul role="listbox" className="absolute bottom-full left-0 z-20 mb-2 w-32 overflow-hidden rounded-2xl border border-line bg-panel shadow-2xl">
                    {LOOP_OPTIONS.map((o) => (
                      <li key={o.id}>
                        <button
                          role="option"
                          aria-selected={o.id === loop.id}
                          onClick={() => {
                            update({ loop: o.id })
                            setLoopOpen(false)
                          }}
                          className={`flex w-full items-center justify-between px-4 py-2.5 text-left text-sm ${
                            o.id === loop.id ? 'bg-emerald/15 font-semibold text-neon' : 'text-slate-300 hover:bg-slate-800'
                          }`}
                        >
                          {o.seconds ? `Every ${o.label}` : o.label}
                          {o.id === loop.id && <span>✓</span>}
                        </button>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </div>

            <button
              onClick={toggle}
              className={`flex h-14 flex-1 items-center justify-center gap-2 rounded-full whitespace-nowrap text-base font-extrabold tracking-wide transition-all active:scale-[0.98] ${
                running
                  ? 'border border-slate-500 bg-slate-800 text-slate-100'
                  : 'bg-gradient-to-b from-[#34d399] to-neon text-slate-950 shadow-[0_0_28px_rgba(34,197,94,0.55)]'
              }`}
            >
              {running ? <StopIcon /> : <PlayIcon />}
              {running ? 'STOP' : 'START TEMPO'}
            </button>

            <div className="flex w-[84px] shrink-0 items-center justify-end gap-1">
              <button
                onClick={() => update({ countIn: settings.countIn === 0 ? 4 : settings.countIn === 4 ? 2 : 0 })}
                aria-label="Count-in"
                title="Count-in before each swing"
                className={`rounded-full border px-1.5 py-1 text-[9px] leading-tight font-bold tracking-wide ${
                  settings.countIn ? 'border-sky-400/60 bg-sky-400/10 text-sky-300' : 'border-line text-slate-400'
                }`}
              >
                COUNT
                <br />
                {settings.countIn ? `${5 - settings.countIn}–4` : 'OFF'}
              </button>
              <button
                onClick={() => setSheet('sound')}
                aria-label="Sound settings"
                className={`rounded-full p-2 ${settings.muted ? 'text-slate-500' : 'text-slate-200'} hover:bg-slate-800`}
              >
                <SpeakerIcon muted={settings.muted} />
              </button>
            </div>
          </div>

          <div className="mt-3 flex items-center justify-center gap-2 text-[10px] font-medium tracking-wider text-slate-400 tabular-nums">
            <Cue color="bg-sky-400" active={phase === 'back'} label={`START (0.0s)`} />
            <span className="h-px w-8 border-t border-dashed border-slate-600" />
            <Cue color="bg-amber" active={phase === 'down'} label={`TOP (${fmtSec(backSec)})`} />
            <span className="h-px w-8 border-t border-dashed border-slate-600" />
            <Cue color="bg-neon" active={phase === 'follow'} label={`IMPACT (${fmtSec(backSec + downSec)})`} />
          </div>
          </>
          )}
        </footer>
        </>
        )}

        <Sheet open={sheet === 'sync'} onClose={() => setSheet(null)} title="Bluetooth sync">
          <div className="space-y-4">
            <Slider
              label="Visual delay"
              value={settings.btOffsetMs}
              min={BT_OFFSET_LIMITS[0]}
              max={BT_OFFSET_LIMITS[1]}
              onChange={(v) => update({ btOffsetMs: v, btCustomMs: v, btProfile: 'custom' })}
              right={`${settings.btOffsetMs >= 0 ? '+' : ''}${settings.btOffsetMs} ms`}
            />
            <div className="flex gap-2" role="radiogroup" aria-label="Headphone profile">
              {BT_PROFILES.map((b) => {
                const ms = b.ms ?? settings.btCustomMs
                const on = settings.btProfile === b.id
                return (
                  <button
                    key={b.id}
                    role="radio"
                    aria-checked={on}
                    onClick={() => update({ btProfile: b.id, btOffsetMs: ms })}
                    className={`flex-1 rounded-xl border px-1 py-2 text-center leading-tight ${
                      on ? 'border-sky-400/70 bg-sky-400/10 text-sky-300' : 'border-line bg-panel-2 text-slate-300'
                    }`}
                  >
                    <div className="text-xs font-bold">{b.label}</div>
                    <div className="text-[10px] text-slate-400 tabular-nums">
                      {ms >= 0 ? '+' : ''}
                      {ms} ms
                    </div>
                  </button>
                )
              })}
            </div>
            <div className="flex gap-2">
              <button
                onClick={() => engine.preview()}
                disabled={running}
                className="flex-1 rounded-full border border-neon/60 bg-emerald/10 py-2.5 text-sm font-semibold text-neon disabled:opacity-40"
              >
                Preview cues
              </button>
            </div>
            <p className="text-xs leading-relaxed text-slate-500">
              Wireless earbuds play sound late. This delays the golfer and dots so they line up with what you hear. Use STEP TEST or a loop and adjust until the flash and the tone feel simultaneous. Moving the slider saves it as Custom.
            </p>
          </div>
        </Sheet>

        <Sheet open={sheet === 'custom'} onClose={() => setSheet(null)} title={`Custom ${mode === 'full' ? 'full swing' : 'short game'}`}>
          <div className="space-y-5">
            <Slider
              label="Backswing"
              value={custom.back}
              min={CUSTOM_LIMITS.back[0]}
              max={CUSTOM_LIMITS.back[1]}
              onChange={setCustomBack}
              right={`${custom.back}f · ${fmtSec(framesToSec(custom.back))}`}
            />
            <Slider
              label="Downswing"
              value={custom.down}
              min={CUSTOM_LIMITS.down[0]}
              max={CUSTOM_LIMITS.down[1]}
              disabled={custom.lock}
              onChange={(down) => setCustom({ ...custom, down })}
              right={`${custom.down}f · ${fmtSec(framesToSec(custom.down))}`}
            />
            <div className="flex items-center justify-between rounded-2xl border border-line bg-panel-2 px-4 py-3">
              <div>
                <div className="text-sm font-semibold text-slate-100">Lock {MODE_RATIO[mode]}:1 ratio</div>
                <div className="text-xs text-slate-400">
                  Current: {ratioLabel(custom)} · total {fmtSec(framesToSec(custom.back + custom.down))}
                </div>
              </div>
              <button
                role="switch"
                aria-checked={custom.lock}
                aria-label={`Lock ${MODE_RATIO[mode]}:1 ratio`}
                onClick={() => {
                  const lock = !custom.lock
                  const down = lock ? clamp(Math.round(custom.back / MODE_RATIO[mode]), ...CUSTOM_LIMITS.down) : custom.down
                  setCustom({ ...custom, lock, down })
                }}
                className={`relative h-7 w-12 rounded-full transition-colors ${custom.lock ? 'bg-neon' : 'bg-slate-600'}`}
              >
                <span className={`absolute top-1 h-5 w-5 rounded-full bg-white transition-all ${custom.lock ? 'left-6' : 'left-1'}`} />
              </button>
            </div>
            <p className="text-xs leading-relaxed text-slate-500">Frames are counted at 30 fps (1 frame = 33.3 ms).</p>
          </div>
        </Sheet>

        <Sheet open={sheet === 'sound'} onClose={() => setSheet(null)} title="Sound & practice">
          <div className="space-y-2" role="radiogroup" aria-label="Sound set">
            {SOUND_OPTIONS.map((o) => {
              const on = settings.sound === o.id
              return (
                <button
                  key={o.id}
                  role="radio"
                  aria-checked={on}
                  onClick={() => update({ sound: o.id })}
                  className={`flex w-full items-center justify-between rounded-2xl border px-4 py-3 text-left transition-colors ${
                    on ? 'border-neon/70 bg-emerald/10' : 'border-line bg-panel-2 hover:border-slate-500'
                  }`}
                >
                  <div>
                    <div className={`text-sm font-semibold ${on ? 'text-neon' : 'text-slate-100'}`}>{o.label}</div>
                    <div className="text-xs text-slate-400">{o.hint}</div>
                  </div>
                  <span className={`h-4 w-4 rounded-full border-2 ${on ? 'border-neon bg-neon' : 'border-slate-500'}`} />
                </button>
              )
            })}
          </div>
          <div className="mt-5 space-y-4">
            <Slider
              label="Volume"
              value={Math.round(settings.volume * 100)}
              min={0}
              max={100}
              onChange={(v) => update({ volume: v / 100, muted: false })}
              right={settings.muted ? 'Muted' : `${Math.round(settings.volume * 100)}%`}
            />
            <div className="flex gap-2">
              <button
                onClick={() => update({ muted: !settings.muted })}
                className="flex-1 rounded-full border border-line bg-panel-2 py-2.5 text-sm font-semibold text-slate-200"
              >
                {settings.muted ? 'Unmute' : 'Mute'}
              </button>
              <button
                onClick={() => engine.preview()}
                disabled={running}
                className="flex-1 rounded-full border border-neon/60 bg-emerald/10 py-2.5 text-sm font-semibold text-neon disabled:opacity-40"
              >
                Preview cues
              </button>
            </div>
          </div>
          <div className="mt-5 space-y-3 border-t border-line/70 pt-4">
            <div>
              <div className="mb-1.5 text-xs font-semibold tracking-wider text-slate-400">COUNT-IN BEFORE EACH SWING</div>
              <Segmented
                label="Count-in"
                value={String(settings.countIn) as '0' | '2' | '4'}
                onChange={(v) => update({ countIn: Number(v) as Settings['countIn'] })}
                options={[
                  { id: '0', label: 'OFF' },
                  { id: '2', label: '3 · 4' },
                  { id: '4', label: '1 · 2 · 3 · 4' },
                ]}
              />
              <p className="mt-1.5 text-xs leading-relaxed text-slate-500">
                Counts are one backswing apart ({fmtSec(backSec)} at {tempo.back}/{tempo.down}); start your takeaway on the next beat, with the first tone.
              </p>
            </div>
            <div>
              <div className="mb-1.5 text-xs font-semibold tracking-wider text-slate-400">SWING TONES (FADE-OUT REPS)</div>
              <Segmented
                label="Swing tones"
                value={String(settings.toneEvery) as '1' | '2' | '3'}
                onChange={(v) => update({ toneEvery: Number(v) as Settings['toneEvery'] })}
                options={[
                  { id: '1', label: 'EVERY SWING' },
                  { id: '2', label: 'EVERY 2ND' },
                  { id: '3', label: 'EVERY 3RD' },
                ]}
              />
              <p className="mt-1.5 text-xs leading-relaxed text-slate-500">
                On silent swings only the count-in and the golfer run, so you keep the rhythm yourself.
              </p>
            </div>
          </div>
        </Sheet>
      </main>
    </div>
  )
}

function StepPanel({
  idx,
  t,
  frame,
  tempo,
  cue,
  onPrev,
  onNext,
  onReplay,
  onClose,
}: {
  idx: number
  t: number
  frame: number
  tempo: Tempo
  cue?: CueId
  onPrev: () => void
  onNext: () => void
  onReplay: () => void
  onClose: () => void
}) {
  const cueLabel = { start: 'Tone 1', top: 'Tone 2', impact: 'Tone 3' }
  return (
    <div className="space-y-2.5" aria-live="polite">
      <div className="flex items-center justify-between text-[11px] font-semibold tracking-wider text-slate-400">
        <span>
          VERIFY SYNC · {tempo.back}/{tempo.down} · STEP {idx + 1}/{STEPS.length}
        </span>
        <button onClick={onClose} className="rounded-full px-2 py-0.5 text-neon hover:bg-slate-800">
          EXIT
        </button>
      </div>
      <div className="flex items-baseline justify-between rounded-2xl border border-line bg-panel px-4 py-2.5">
        <div>
          <div className="text-sm font-bold text-slate-100">{STEPS[idx].name}</div>
          <div className="text-[11px] text-slate-400">{cue ? `${cueLabel[cue]} played` : 'No tone'}</div>
        </div>
        <div className="text-right tabular-nums">
          <div className="font-mono text-lg font-bold text-amber">{t.toFixed(3)}s</div>
          <div className="text-[11px] text-slate-400">
            {Math.round(t * 1000)} ms · Frame {frame}/8
          </div>
        </div>
      </div>
      <div className="flex gap-2">
        <button onClick={onPrev} className="flex-1 rounded-full border border-line bg-panel py-2.5 text-sm font-semibold text-slate-200">
          ◀ Prev
        </button>
        <button onClick={onReplay} disabled={!cue} className="flex-1 rounded-full border border-line bg-panel py-2.5 text-sm font-semibold text-slate-200 disabled:opacity-40">
          ♪ Replay
        </button>
        <button onClick={onNext} className="flex-[1.4] rounded-full bg-gradient-to-b from-[#34d399] to-neon py-2.5 text-sm font-extrabold text-slate-950">
          {idx === STEPS.length - 1 ? 'Reset ↺' : 'Next ▶'}
        </button>
      </div>
    </div>
  )
}

function Cue({ color, label, active }: { color: string; label: string; active: boolean }) {
  return (
    <span className={`flex items-center gap-1.5 transition-colors ${active ? 'text-slate-50' : ''}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${color} ${active ? 'scale-150 shadow-[0_0_8px_currentColor]' : ''} transition-transform`} />
      {label}
    </span>
  )
}
