import {
  SOUNDSCAPES,
  type AmbientRecipe,
  type SoundscapeEngine,
  type SoundscapeLayer
} from '@ekagram/contract/soundscapes'
import { cafe } from './engines/cafe'
import { clocks } from './engines/clocks'
import { fire } from './engines/fire'
import { nature } from './engines/nature'
import { ocean } from './engines/ocean'
import { binaural, meditation, noise } from './engines/tones'
import {
  clamp,
  layerGain,
  makeIR,
  rnd,
  Runtime,
  type EngineBuilder,
  type EngineVoice,
  type VisualEvent
} from './runtime'

export const ENGINES: Record<SoundscapeEngine, EngineBuilder> = {
  nature,
  ocean,
  fire,
  cafe,
  noise,
  binaural,
  meditation,
  clocks
}

/** How far ahead events are scheduled, in seconds: more than a beat of the ticker, with room to spare. */
const LOOKAHEAD = 1.2
const TICK_MS = 200
/** An old engine fades out over this long once another takes over, then is let go. */
const HANDOVER_MS = 2600

interface Ticker {
  stop(): void
}

/** Calls `fn` every 200 ms: from a worker when there's one (not slowed in a hidden page), else a timer. */
function startTicker(fn: () => void): Ticker {
  let interval: ReturnType<typeof setInterval> | null = null
  const fallback = () => {
    if (!interval) interval = setInterval(fn, TICK_MS)
  }
  let worker: Worker | null = null
  if (typeof Worker !== 'undefined') {
    try {
      worker = new Worker(new URL('./ticker.worker.ts', import.meta.url), { type: 'module' })
      worker.onmessage = fn
      worker.onerror = () => {
        worker?.terminate()
        worker = null
        fallback()
      }
    } catch {
      worker = null
    }
  }
  if (!worker) fallback()
  return {
    stop() {
      worker?.terminate()
      worker = null
      if (interval) clearInterval(interval)
      interval = null
    }
  }
}

const irOf = new WeakMap<BaseAudioContext, AudioBuffer>()

interface Live {
  engine: SoundscapeEngine
  rt: Runtime
  voice: EngineVoice
}

/**
 * Plays an ambient recipe (#274): builds its engine when it starts, schedules its events while it
 * plays, and lets it all go after it stops. The AudioContext is the caller's, shared with its other
 * sounds, so the player never suspends it.
 */
export class SoundscapePlayer {
  private readonly mix: GainNode
  private readonly master: GainNode
  private readonly wetIn: GainNode
  private readonly chainNodes: AudioNode[]
  private live: Live | null = null
  private recipe: AmbientRecipe | null = null
  private levels: Record<string, number> = {}
  private drift: Record<string, number> = {}
  private volume = 1
  private isPlaying = false
  private ticker: Ticker | null = null
  private nextDrift = 0
  private disposeTimer: ReturnType<typeof setTimeout> | null = null
  private visuals: VisualEvent[] = []

  constructor(
    readonly ctx: AudioContext,
    out: AudioNode = ctx.destination
  ) {
    const comp = ctx.createDynamicsCompressor()
    comp.threshold.value = -20
    comp.knee.value = 26
    comp.ratio.value = 3
    comp.attack.value = 0.03
    comp.release.value = 0.4
    this.master = ctx.createGain()
    this.master.gain.value = 0
    this.mix = ctx.createGain()
    this.mix.connect(comp)
    comp.connect(this.master)
    this.master.connect(out)
    let ir = irOf.get(ctx)
    if (!ir) {
      ir = makeIR(ctx, 3.2, 2.6)
      irOf.set(ctx, ir)
    }
    const conv = ctx.createConvolver()
    conv.buffer = ir
    this.wetIn = ctx.createGain()
    const wetOut = ctx.createGain()
    wetOut.gain.value = 0.5
    this.wetIn.connect(conv)
    conv.connect(wetOut)
    wetOut.connect(comp)
    this.chainNodes = [comp, this.master, this.mix, conv, this.wetIn, wetOut]
  }

  get playing(): boolean {
    return this.isPlaying
  }
  /** The audio clock, in seconds. */
  get now(): number {
    return this.ctx.currentTime
  }
  get engine(): SoundscapeEngine | null {
    return this.recipe?.engine ?? null
  }

  /** A layer's level now, with its drift: what plays, and what a scene shows. */
  level(id: string): number {
    return clamp((this.levels[id] ?? 0) * (this.drift[id] ?? 1), 0, 1)
  }

  /** The metronome's last beat, if it's ticking (a scene swings its arm by it). */
  beat(): { t: number; p: number; n: number } | null {
    return this.live?.voice.beat?.() ?? null
  }

  /** The events due to be seen now (each once), as the audio clock reaches them. */
  takeVisuals(): VisualEvent[] {
    if (!this.isPlaying) {
      this.visuals.length = 0
      return []
    }
    const now = this.ctx.currentTime
    const due: VisualEvent[] = []
    this.visuals = this.visuals.filter((e) => {
      if (now < e.t) return true
      if (now - e.t < 3) due.push(e)
      return false
    })
    if (this.visuals.length > 40) this.visuals.length = 0
    return due
  }

  /** What to play: an engine's preset as tuned. Another engine takes over smoothly while playing. */
  load(recipe: AmbientRecipe, tc = 1.2): void {
    const engineChanged = recipe.engine !== this.recipe?.engine
    this.recipe = recipe
    this.levels = { ...recipe.mix }
    this.drift = {}
    if (engineChanged) {
      this.letGo(this.isPlaying)
      if (this.isPlaying) this.build()
    } else this.apply(tc)
  }

  /** One layer's level, as a mixer moves it. */
  setLevel(id: string, v: number, tc = 0.25): void {
    this.levels[id] = clamp(v, 0, 1)
    this.drift[id] = 1
    this.apply(tc)
  }

  /** Whether levels wander; off, they go back to the mix. */
  setDrift(on: boolean): void {
    if (this.recipe) this.recipe = { ...this.recipe, drift: on }
    if (!on) {
      this.drift = {}
      this.apply(2)
    }
  }

  setVolume(v: number, tc = 0.15): void {
    this.volume = clamp(v, 0, 1)
    if (this.isPlaying) this.master.gain.setTargetAtTime(this.volume, this.ctx.currentTime, tc)
  }

  play(fadeIn = 2.5): void {
    if (!this.recipe || this.isPlaying) return
    this.isPlaying = true
    if (this.disposeTimer) {
      clearTimeout(this.disposeTimer)
      this.disposeTimer = null
    }
    if (!this.live) this.build()
    const t = this.ctx.currentTime
    this.nextDrift = t + 15
    const g = this.master.gain
    g.cancelScheduledValues(t)
    g.setValueAtTime(g.value, t)
    g.linearRampToValueAtTime(this.volume, t + fadeIn)
    this.ticker = startTicker(() => this.tick())
    this.tick()
  }

  stop(fadeOut = 0.8): void {
    if (!this.isPlaying) return
    this.isPlaying = false
    this.ticker?.stop()
    this.ticker = null
    this.visuals.length = 0
    const t = this.ctx.currentTime
    const g = this.master.gain
    g.cancelScheduledValues(t)
    g.setValueAtTime(g.value, t)
    g.linearRampToValueAtTime(0, t + fadeOut)
    // Once it's faded, nothing is left running.
    this.disposeTimer = setTimeout(
      () => {
        this.disposeTimer = null
        if (!this.isPlaying) this.letGo(false)
      },
      fadeOut * 1000 + 200
    )
  }

  dispose(): void {
    this.isPlaying = false
    this.ticker?.stop()
    this.ticker = null
    if (this.disposeTimer) clearTimeout(this.disposeTimer)
    this.letGo(false)
    for (const n of this.chainNodes) n.disconnect()
  }

  private build(): void {
    const recipe = this.recipe!
    const rt = new Runtime(
      this.ctx,
      this.mix,
      this.wetIn,
      (id) => this.level(id),
      (e) => {
        if (rt === this.live?.rt) this.visuals.push(e)
      }
    )
    const voice = ENGINES[recipe.engine](rt)
    this.live = { engine: recipe.engine, rt, voice }
    rt.bus.gain.setTargetAtTime(1, this.ctx.currentTime, 0.5)
    this.apply(0.02)
  }

  /** Lets the engine go: at once, or (`fade`) faded out over a moment, while another takes over. */
  private letGo(fade: boolean): void {
    const live = this.live
    if (!live) return
    this.live = null
    this.visuals.length = 0
    if (fade) {
      live.rt.bus.gain.setTargetAtTime(0, this.ctx.currentTime, 0.5)
      setTimeout(() => live.rt.dispose(), HANDOVER_MS)
    } else live.rt.dispose()
  }

  private layersOf(): SoundscapeLayer[] {
    return this.live ? SOUNDSCAPES[this.live.engine].layers : []
  }

  private apply(tc: number): void {
    const live = this.live
    if (!live) return
    const t = this.ctx.currentTime
    for (const l of this.layersOf()) {
      const nodes = live.rt.layers[l.id]
      if (!nodes) continue
      if (l.param) nodes.set?.(this.levels[l.id] ?? 0, tc)
      else nodes.out?.gain.setTargetAtTime(layerGain(l, this.level(l.id)), t, tc)
    }
  }

  private tick(): void {
    const live = this.live
    if (!this.isPlaying || !live || this.ctx.state !== 'running') return
    const now = this.ctx.currentTime
    live.voice.sched(now, now + LOOKAHEAD)
    if (now > this.nextDrift) {
      this.nextDrift = now + rnd(22, 40)
      if (this.recipe?.drift) {
        for (const l of this.layersOf()) if (!l.param) this.drift[l.id] = rnd(0.75, 1.12)
        this.apply(6)
      }
    }
  }
}
