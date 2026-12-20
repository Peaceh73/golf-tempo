import { useEffect, useMemo, useState } from 'react'
import { SwingVisual, type Phase } from './components/SwingVisual'
import { Chip, PlayIcon, Segmented, Sheet, Slider, SpeakerIcon, StopIcon } from './components/ui'
import { SOUND_OPTIONS, TempoEngine, type SoundId } from './lib/audio'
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
}

const DEFAULTS: Settings = {
  mode: 'full',
  preset: { ...DEFAULT_PRESET },
  custom: { full: { back: 24, down: 8, lock: true }, short: { back: 16, down: 8, lock: true } },
  handed: 'right',
  loop: '5',
  sound: 'beep',
  volume: 0.9,
  muted: false,
}

export default function App() {
  const [settings, setSettings] = usePersistentState<Settings>('golf-tempo:v1', DEFAULTS)
  const update = (patch: Partial<Settings>) => setSettings((s) => ({ ...s, ...patch }))
  const [engine] = useState(() => new TempoEngine())
  const [running, setRunning] = useState(false)
  const [phase, setPhase] = useState<Phase>('idle')
  const [sheet, setSheet] = useState<null | 'custom' | 'sound'>(null)
  const [loopOpen, setLoopOpen] = useState(false)
  const awake = useWakeLock(running)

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
  useEffect(() => void engine.setSound(settings.sound), [engine, settings.sound])
  useEffect(() => engine.setVolume(settings.volume, settings.muted), [engine, settings.volume, settings.muted])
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
          <div className="mt-1.5 inline-flex items-center gap-2 rounded-full border border-line bg-panel-2 px-3 py-0.5 text-[10px] font-medium tracking-wider text-slate-400">
            <span>{MODE_RATIO[mode]}:1 RATIO</span>
            <span className="text-slate-600">•</span>
            <span>DOWN-THE-LINE VIEW</span>
          </div>
          {awake && (
            <div className="absolute top-[calc(env(safe-area-inset-top)+18px)] right-4 flex items-center gap-1 text-[9px] font-semibold tracking-wider text-emerald" title="Screen wake lock active">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald" />
              AWAKE
            </div>
          )}
        </header>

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
          <div className="no-scrollbar overflow-x-auto px-3">
            <div className="mx-auto flex w-max items-center gap-1.5">
            {PRESETS[mode].map((p, i) => (
              <div key={p.id} className="flex items-center gap-1.5">
                {i > 0 && <span className="h-1 w-1 shrink-0 rounded-full bg-slate-600" />}
                <Chip active={presetId === p.id} onClick={() => selectPreset(p.id)} label={`${p.back} over ${p.down} frames`}>
                  {p.id}
                </Chip>
              </div>
            ))}
            <span className="h-1 w-1 shrink-0 rounded-full bg-slate-600" />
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

            <div className="flex w-[84px] shrink-0 justify-end">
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
        </footer>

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

        <Sheet open={sheet === 'sound'} onClose={() => setSheet(null)} title="Sound">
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
        </Sheet>
      </main>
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
