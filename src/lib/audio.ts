import { framesToSec, type Tempo } from './tempo'

export type SoundId = 'beep' | 'wood' | 'voice'
export const SOUND_OPTIONS: { id: SoundId; label: string; hint: string }[] = [
  { id: 'beep', label: 'Classic Beeps', hint: '440 · 587 · 880 Hz' },
  { id: 'wood', label: 'Woodblock Clicks', hint: 'Short percussive clicks' },
  { id: 'voice', label: 'Voice Cues', hint: '“Swing – Set – Hit”' },
]

export type Cue = 'start' | 'top' | 'impact'

/** Visual phase lengths after impact (seconds). */
export const FOLLOW_SEC = 0.45
export const HOLD_SEC = 0.35
export const RESET_SEC = 0.55
const MIN_REST_SEC = 0.3
const LOOKAHEAD_SEC = 0.75
const FIRST_START_DELAY = 0.35

export const swingSeconds = (t: Tempo) => {
  const back = framesToSec(t.back)
  const down = framesToSec(t.down)
  return { back, down, total: back + down + FOLLOW_SEC + HOLD_SEC + RESET_SEC }
}

interface Cycle {
  start: number
  back: number
  down: number
  total: number
  /** Count-in beats before `start`, one backswing-length apart. */
  count: number
  nodes: AudioScheduledSourceNode[]
}

export interface CountFrame {
  /** 1-based count number now showing. */
  n: number
  /** Seconds since that count sounded. */
  t: number
}

export interface CycleFrame {
  /** seconds since the cycle's start tone */
  t: number
  back: number
  down: number
}

interface VoiceClip {
  buffer: AudioBuffer
  /** seconds from clip start to the perceptual onset that should land on the beat */
  anchor: number
}

const VOICE_FILES: Record<Cue, { url: string; anchor: number }> = {
  start: { url: 'voice/swing.wav', anchor: 0.135 },
  top: { url: 'voice/set.wav', anchor: 0.08 },
  impact: { url: 'voice/hit.wav', anchor: 0.03 },
}
const COUNT_FILES = ['one', 'two', 'three', 'four'].map((w) => ({ url: `voice/${w}.wav`, anchor: 0.01 }))

export class TempoEngine {
  private ctx: AudioContext | null = null
  private master: GainNode | null = null
  private cycles: Cycle[] = []
  private nextStart = 0
  private clock: ConstantSourceNode | null = null
  private voice: Partial<Record<Cue, VoiceClip>> = {}
  private counts: VoiceClip[] = []
  private cycleNo = 0
  private voiceLoading: Promise<void> | null = null

  running = false
  tempo: Tempo = { back: 24, down: 8 }
  loopSec: number | null = 5
  sound: SoundId = 'beep'
  volume = 0.9
  muted = false
  /** Count-in beats before each swing (0 = off). */
  countIn = 0
  /** Play the swing tones on every Nth swing only (count-in and visuals still run). */
  toneEvery = 1
  onFinished: (() => void) | null = null
  /** Seconds the visuals lag the audio clock (Bluetooth output compensation). */
  visualDelay = 0
  /** Frozen cycle position shown instead of live playback (step/verify mode). */
  step: CycleFrame | null = null

  private ensureContext() {
    if (!this.ctx) {
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
      this.ctx = new AC({ latencyHint: 'interactive' })
      this.master = this.ctx.createGain()
      this.master.connect(this.ctx.destination)
      this.applyVolume()
    }
    const nav = navigator as Navigator & { audioSession?: { type: string } }
    if (nav.audioSession) nav.audioSession.type = 'playback'
    return this.ctx
  }

  /** Audible time on the audio clock, smoothed between render quanta and latency-compensated. */
  now() {
    const ctx = this.ctx
    if (!ctx) return 0
    const ts = ctx.getOutputTimestamp?.()
    if (ts && ts.contextTime && ts.performanceTime) {
      const t = ts.contextTime + (performance.now() - ts.performanceTime) / 1000
      if (Math.abs(t - ctx.currentTime) < 0.5) return t
    }
    return ctx.currentTime - (ctx.outputLatency || ctx.baseLatency || 0)
  }

  async start() {
    const ctx = this.ensureContext()
    if (ctx.state !== 'running') await ctx.resume()
    if (this.sound === 'voice') await this.loadVoice()
    this.cancelAll()
    this.running = true
    this.cycleNo = 0
    this.nextStart = ctx.currentTime + FIRST_START_DELAY + this.lead()
    this.pump()
  }

  stop() {
    this.running = false
    this.cancelAll()
  }

  setTempo(t: Tempo) {
    this.tempo = t
    this.reschedule(false)
  }

  setLoop(sec: number | null) {
    this.loopSec = sec
    this.reschedule(true)
  }

  setPractice(countIn: number, toneEvery: number) {
    if (countIn === this.countIn && toneEvery === this.toneEvery) return
    this.countIn = countIn
    this.toneEvery = Math.max(1, toneEvery)
    this.reschedule(true)
  }

  /** Count-in lead before a swing's start tone (seconds). */
  private lead() {
    return this.countIn * swingSeconds(this.tempo).back
  }

  async setSound(s: SoundId) {
    this.sound = s
    if (s === 'voice' && this.ctx) await this.loadVoice()
    this.reschedule(false)
  }

  setVolume(volume: number, muted: boolean) {
    this.volume = volume
    this.muted = muted
    this.applyVolume()
  }

  /** Short UI preview of the three cues (no visuals). */
  async preview() {
    const ctx = this.ensureContext()
    if (ctx.state !== 'running') await ctx.resume()
    if (this.sound === 'voice') await this.loadVoice()
    if (this.running) return
    const { back, down } = swingSeconds(this.tempo)
    const s = ctx.currentTime + 0.25
    this.playCue('start', s)
    this.playCue('top', s + back)
    this.playCue('impact', s + back + down)
  }

  /** Plays Tone 3 followed by a synthetic ball strike `offsetMs` later; resolves with seconds until both have sounded. */
  async simHit(offsetMs: number) {
    const ctx = this.ensureContext()
    if (ctx.state !== 'running') await ctx.resume()
    if (this.sound === 'voice') await this.loadVoice()
    const at = ctx.currentTime + 0.25
    this.playCue('impact', at)
    this.strike(at + offsetMs / 1000)
    return at - ctx.currentTime + Math.max(0, offsetMs / 1000)
  }

  private strike(when: number) {
    const ctx = this.ctx!
    const len = Math.floor(ctx.sampleRate * 0.06)
    const buf = ctx.createBuffer(1, len, ctx.sampleRate)
    const data = buf.getChannelData(0)
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len) ** 3
    const noise = ctx.createBufferSource()
    noise.buffer = buf
    const lp = ctx.createBiquadFilter()
    lp.type = 'bandpass'
    lp.frequency.value = 2200
    lp.Q.value = 0.8
    const ng = ctx.createGain()
    ng.gain.value = 1.4
    noise.connect(lp).connect(ng).connect(this.master!)
    noise.start(when)
    const thump = ctx.createOscillator()
    const tg = ctx.createGain()
    thump.frequency.setValueAtTime(190, when)
    thump.frequency.exponentialRampToValueAtTime(80, when + 0.08)
    tg.gain.setValueAtTime(0.0001, when)
    tg.gain.exponentialRampToValueAtTime(0.9, when + 0.003)
    tg.gain.exponentialRampToValueAtTime(0.0001, when + 0.09)
    thump.connect(tg).connect(this.master!)
    thump.start(when)
    thump.stop(when + 0.1)
  }

  /** Plays a single cue now, or `delay` seconds from now on the audio clock (step/verify mode). */
  async cueNow(cue: Cue, delay = 0) {
    const ctx = this.ensureContext()
    if (ctx.state !== 'running') await ctx.resume()
    if (this.sound === 'voice') await this.loadVoice()
    const at = ctx.currentTime + 0.02 + delay
    this.playCue(cue, cue === 'start' && this.sound === 'voice' ? at + (this.voice.start?.anchor ?? 0) : at)
  }

  /** Count-in beat on screen, or null outside a count-in. */
  countFrame(): CountFrame | null {
    if (this.step || !this.ctx) return null
    const now = this.now() - this.visualDelay
    for (const c of this.cycles) {
      if (!c.count || now >= c.start) continue
      const k = Math.floor((now - c.start) / c.back) // -count … -1
      if (k < -c.count) continue
      return { n: 5 + k, t: now - (c.start + k * c.back) }
    }
    return null
  }

  /** Current cycle position for the visual loop, or null when at address. */
  frame(): CycleFrame | null {
    if (this.step) return this.step
    if (!this.ctx) return null
    const now = this.now() - this.visualDelay
    for (let i = this.cycles.length - 1; i >= 0; i--) {
      const c = this.cycles[i]
      if (c.start <= now) {
        const t = now - c.start
        return t < c.total ? { t, back: c.back, down: c.down } : null
      }
    }
    return null
  }

  /** Idempotent: schedules every cycle that falls inside the lookahead window. Also driven by rAF. */
  pump = () => {
    const ctx = this.ctx
    if (!ctx || !this.running) return
    const now = ctx.currentTime
    this.cycles = this.cycles.filter((c) => c.start + c.total + 1 > now)

    while (this.running && this.nextStart - this.lead() < now + LOOKAHEAD_SEC) {
      const single = this.loopSec === null
      if (single && this.cycles.length > 0) break
      this.scheduleCycle(this.nextStart)
      this.nextStart += this.period()
    }

    if (this.loopSec === null && this.cycles.length > 0) {
      const last = this.cycles[this.cycles.length - 1]
      const end = last.start + last.total + this.visualDelay
      if (now >= end) {
        this.running = false
        this.cancelAll()
        this.onFinished?.()
        return
      }
      this.armClock(end)
    } else {
      this.armClock(this.nextStart - this.lead() - LOOKAHEAD_SEC + 0.01)
    }
  }

  private period() {
    const { total } = swingSeconds(this.tempo)
    return Math.max(this.loopSec ?? 0, total + MIN_REST_SEC + this.lead())
  }

  /** Audio-clock callback: a silent source whose `ended` event fires at `when`. Keeps looping while the tab is hidden. */
  private armClock(when: number) {
    const ctx = this.ctx!
    if (this.clock) {
      this.clock.onended = null
      try { this.clock.stop() } catch { /* already stopped */ }
      this.clock.disconnect()
    }
    const src = ctx.createConstantSource()
    const g = ctx.createGain()
    g.gain.value = 0
    src.offset.value = 0
    src.connect(g).connect(ctx.destination)
    src.onended = () => {
      if (this.clock === src) {
        this.clock = null
        this.pump()
      }
    }
    src.start()
    src.stop(Math.max(when, ctx.currentTime + 0.01))
    this.clock = src
  }

  private scheduleCycle(start: number) {
    const { back, down, total } = swingSeconds(this.tempo)
    const count = this.countIn
    const nodes: AudioScheduledSourceNode[] = []
    for (let i = 0; i < count; i++) nodes.push(...this.countCue(i + 5 - count, start - (count - i) * back))
    if (this.cycleNo++ % this.toneEvery === 0)
      nodes.push(...this.playCue('start', start), ...this.playCue('top', start + back), ...this.playCue('impact', start + back + down))
    this.cycles.push({ start, back, down, total, count, nodes })
  }

  private reschedule(changedPeriod: boolean) {
    const ctx = this.ctx
    if (!ctx || !this.running) return
    const now = ctx.currentTime
    const cutoff = now + 0.03
    const future = this.cycles.filter((c) => c.start > cutoff)
    future.forEach((c) => this.stopNodes(c.nodes))
    this.cycles = this.cycles.filter((c) => c.start <= cutoff)
    if (future.length) this.nextStart = future[0].start
    if (changedPeriod) {
      const last = this.cycles[this.cycles.length - 1]
      const first = now + FIRST_START_DELAY + this.lead()
      this.nextStart = last ? Math.max(last.start + this.period(), first) : first
    }
    this.pump()
  }

  private cancelAll() {
    this.cycles.forEach((c) => this.stopNodes(c.nodes))
    this.cycles = []
    if (this.clock) {
      this.clock.onended = null
      try { this.clock.stop() } catch { /* noop */ }
      this.clock.disconnect()
      this.clock = null
    }
  }

  private stopNodes(nodes: AudioScheduledSourceNode[]) {
    for (const n of nodes) {
      try { n.stop() } catch { /* noop */ }
      n.disconnect()
    }
  }

  private applyVolume() {
    if (!this.master || !this.ctx) return
    const v = this.muted ? 0 : this.volume
    this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.01)
  }

  private loadVoice() {
    if (!this.voiceLoading) {
      const ctx = this.ctx!
      const base = import.meta.env.BASE_URL
      const load = async ({ url, anchor }: { url: string; anchor: number }) => {
        const res = await fetch(base + url)
        return { buffer: await ctx.decodeAudioData(await res.arrayBuffer()), anchor }
      }
      this.voiceLoading = Promise.all([
        ...(Object.keys(VOICE_FILES) as Cue[]).map(async (cue) => void (this.voice[cue] = await load(VOICE_FILES[cue]))),
        ...COUNT_FILES.map(async (f, i) => void (this.counts[i] = await load(f))),
      ]).then(
        () => undefined,
        (e) => {
          console.warn('Voice cues unavailable, falling back to beeps', e)
          this.voiceLoading = null
        },
      )
    }
    return this.voiceLoading
  }

  private playCue(cue: Cue, when: number): AudioScheduledSourceNode[] {
    if (this.sound === 'voice' && this.voice[cue]) return this.voiceCue(cue, when)
    if (this.sound === 'wood') return this.woodCue(cue, when)
    return this.beepCue(cue, when)
  }

  /** Count-in beat `n` (1–4): spoken number with Voice Cues, otherwise a soft tick (accent on 4). */
  private countCue(n: number, when: number): AudioScheduledSourceNode[] {
    const ctx = this.ctx!
    const clip = this.sound === 'voice' ? this.counts[n - 1] : undefined
    if (clip) {
      const src = ctx.createBufferSource()
      src.buffer = clip.buffer
      const g = ctx.createGain()
      g.gain.value = 0.75
      src.connect(g).connect(this.master!)
      src.start(Math.max(ctx.currentTime, when - clip.anchor))
      return [src]
    }
    const osc = ctx.createOscillator()
    const env = ctx.createGain()
    osc.type = 'sine'
    osc.frequency.setValueAtTime(n === 4 ? 1320 : 1050, when)
    env.gain.setValueAtTime(0, when)
    env.gain.linearRampToValueAtTime(n === 4 ? 0.4 : 0.28, when + 0.002)
    env.gain.exponentialRampToValueAtTime(0.0001, when + 0.05)
    osc.connect(env).connect(this.master!)
    osc.start(when)
    osc.stop(when + 0.07)
    return [osc]
  }

  private beepCue(cue: Cue, when: number) {
    const ctx = this.ctx!
    const freq = { start: 440, top: 587.33, impact: 880 }[cue]
    const dur = cue === 'impact' ? 0.16 : 0.12
    const peak = cue === 'impact' ? 0.75 : 0.55
    const env = ctx.createGain()
    env.gain.setValueAtTime(0, when)
    env.gain.linearRampToValueAtTime(peak, when + 0.002)
    env.gain.exponentialRampToValueAtTime(0.0001, when + dur)
    env.connect(this.master!)

    const osc = ctx.createOscillator()
    osc.type = cue === 'impact' ? 'triangle' : 'sine'
    osc.frequency.setValueAtTime(freq, when)
    osc.connect(env)

    const click = ctx.createOscillator()
    const clickGain = ctx.createGain()
    click.type = 'sine'
    click.frequency.setValueAtTime(freq * 2, when)
    clickGain.gain.setValueAtTime(0, when)
    clickGain.gain.linearRampToValueAtTime(cue === 'impact' ? 0.5 : 0.25, when + 0.001)
    clickGain.gain.exponentialRampToValueAtTime(0.0001, when + 0.04)
    click.connect(clickGain).connect(this.master!)

    for (const o of [osc, click]) {
      o.start(when)
      o.stop(when + dur + 0.02)
    }
    return [osc, click]
  }

  private noise: AudioBuffer | null = null
  private noiseBuffer() {
    if (!this.noise) {
      const ctx = this.ctx!
      const len = Math.floor(ctx.sampleRate * 0.05)
      this.noise = ctx.createBuffer(1, len, ctx.sampleRate)
      const d = this.noise.getChannelData(0)
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1
    }
    return this.noise
  }

  private woodCue(cue: Cue, when: number) {
    const ctx = this.ctx!
    const freq = { start: 620, top: 830, impact: 1240 }[cue]
    const peak = cue === 'impact' ? 0.9 : 0.65

    const body = ctx.createOscillator()
    body.type = 'sine'
    body.frequency.setValueAtTime(freq * 1.25, when)
    body.frequency.exponentialRampToValueAtTime(freq, when + 0.02)
    const env = ctx.createGain()
    env.gain.setValueAtTime(0, when)
    env.gain.linearRampToValueAtTime(peak, when + 0.001)
    env.gain.exponentialRampToValueAtTime(0.0001, when + 0.07)
    body.connect(env).connect(this.master!)

    const nz = ctx.createBufferSource()
    nz.buffer = this.noiseBuffer()
    const bp = ctx.createBiquadFilter()
    bp.type = 'bandpass'
    bp.frequency.value = freq * 2.6
    bp.Q.value = 3
    const nEnv = ctx.createGain()
    nEnv.gain.setValueAtTime(0, when)
    nEnv.gain.linearRampToValueAtTime(peak * 0.9, when + 0.0005)
    nEnv.gain.exponentialRampToValueAtTime(0.0001, when + 0.015)
    nz.connect(bp).connect(nEnv).connect(this.master!)

    body.start(when)
    body.stop(when + 0.09)
    nz.start(when)
    nz.stop(when + 0.03)
    return [body, nz]
  }

  private voiceCue(cue: Cue, when: number) {
    const ctx = this.ctx!
    const clip = this.voice[cue]!
    const src = ctx.createBufferSource()
    src.buffer = clip.buffer
    const g = ctx.createGain()
    g.gain.value = cue === 'impact' ? 1 : 0.9
    src.connect(g).connect(this.master!)
    let at = when - clip.anchor
    let offset = 0
    if (at < ctx.currentTime) {
      offset = ctx.currentTime - at
      at = ctx.currentTime
    }
    src.start(at, offset)
    return [src]
  }
}
