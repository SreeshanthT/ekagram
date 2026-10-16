import type { SoundscapeLayer } from '@ekagram/contract/soundscapes'

export const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x))
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t
export const rnd = (a: number, b: number) => a + Math.random() * (b - a)
/** The wait until the next of a Poisson stream of events at `rate` a second. */
export const poisson = (rate: number) => -Math.log(1 - Math.random()) / rate
export const pick = <T>(list: readonly T[]): T => list[Math.floor(Math.random() * list.length)]!

/** Something to draw: a bird or gull flying over, a bowl's ring, a flip clock's card. */
export interface VisualEvent {
  t: number
  kind: 'fly' | 'ring' | 'flip'
  pan?: number
}

export interface Noise {
  white: AudioBuffer
  pink: AudioBuffer
  brown: AudioBuffer
}

/** Eight seconds of stereo noise of one colour, its end crossfaded into its start so it loops seamlessly. */
function makeNoise(ctx: BaseAudioContext, kind: keyof Noise): AudioBuffer {
  const sr = ctx.sampleRate
  const n = Math.floor(sr * 8)
  const x = Math.floor(sr * 0.3)
  const tot = n + x
  const b = ctx.createBuffer(2, n, sr)
  for (let c = 0; c < 2; c++) {
    const raw = new Float32Array(tot)
    let b0 = 0,
      b1 = 0,
      b2 = 0,
      b3 = 0,
      b4 = 0,
      b5 = 0,
      b6 = 0,
      last = 0
    for (let i = 0; i < tot; i++) {
      const w = Math.random() * 2 - 1
      let v: number
      if (kind === 'white') v = w * 0.6
      else if (kind === 'pink') {
        b0 = 0.99886 * b0 + w * 0.0555179
        b1 = 0.99332 * b1 + w * 0.0750759
        b2 = 0.969 * b2 + w * 0.153852
        b3 = 0.8665 * b3 + w * 0.3104856
        b4 = 0.55 * b4 + w * 0.5329522
        b5 = -0.7616 * b5 - w * 0.016898
        v = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11
        b6 = w * 0.115926
      } else {
        last = (last + 0.02 * w) / 1.02
        v = last * 3.2
      }
      raw[i] = v
    }
    const d = b.getChannelData(c)
    for (let j = 0; j < n; j++) d[j] = raw[j]!
    for (let k = 0; k < x; k++) {
      const t = k / x
      d[k] = raw[k]! * Math.sin((t * Math.PI) / 2) + raw[n + k]! * Math.cos((t * Math.PI) / 2)
    }
  }
  return b
}

/** A reverb's impulse: decaying, softened noise. */
export function makeIR(ctx: BaseAudioContext, sec: number, decay: number): AudioBuffer {
  const n = Math.floor(ctx.sampleRate * sec)
  const b = ctx.createBuffer(2, n, ctx.sampleRate)
  for (let c = 0; c < 2; c++) {
    const d = b.getChannelData(c)
    let y = 0
    for (let i = 0; i < n; i++) {
      const w = (Math.random() * 2 - 1) * Math.pow(1 - i / n, decay)
      y += (w - y) * 0.35
      d[i] = y
    }
  }
  return b
}

const noiseOf = new WeakMap<BaseAudioContext, Noise>()
/** The noise buffers, made once per context (they take a moment). */
export function noiseFor(ctx: BaseAudioContext): Noise {
  let n = noiseOf.get(ctx)
  if (!n) {
    n = { white: makeNoise(ctx, 'white'), pink: makeNoise(ctx, 'pink'), brown: makeNoise(ctx, 'brown') }
    noiseOf.set(ctx, n)
  }
  return n
}

/** A layer's nodes: its output gain (a level layer), or what sets it (a parameter). */
export interface LayerNodes {
  out?: GainNode
  set?: (v: number, tc: number) => void
}

/**
 * One engine's audio while it plays: its nodes (all stopped and disconnected by `dispose`), its layers,
 * and the helpers the engines build with. `bus` is its output, faded when the engine changes.
 */
export class Runtime {
  readonly regs: AudioNode[] = []
  readonly layers: Record<string, LayerNodes> = {}
  readonly bus: GainNode
  readonly noise: Noise

  constructor(
    readonly ctx: AudioContext,
    dest: AudioNode,
    /** The reverb's input. */
    readonly wetIn: AudioNode,
    /** A layer's effective level now (its mix level, with drift). */
    readonly eff: (id: string) => number,
    /** Something happened worth drawing. */
    readonly visual: (e: VisualEvent) => void
  ) {
    this.noise = noiseFor(ctx)
    this.bus = this.gn(0)
    this.bus.connect(dest)
    this.reg(this.bus)
  }

  reg<T extends AudioNode>(n: T): T {
    this.regs.push(n)
    return n
  }
  gn(v: number): GainNode {
    const g = this.ctx.createGain()
    g.gain.value = v
    return g
  }
  bq(type: BiquadFilterType, f: number, q?: number): BiquadFilterNode {
    const b = this.ctx.createBiquadFilter()
    b.type = type
    b.frequency.value = f
    if (q != null) b.Q.value = q
    return b
  }
  pan(v: number): StereoPannerNode {
    const p = this.ctx.createStereoPanner()
    p.pan.value = v
    return p
  }
  chain(...nodes: AudioNode[]): AudioNode {
    for (let i = 0; i < nodes.length - 1; i++) nodes[i]!.connect(nodes[i + 1]!)
    return nodes[nodes.length - 1]!
  }
  /** A noise buffer, looping from a random point, for as long as the engine plays. */
  loopSrc(buf: AudioBuffer): AudioBufferSourceNode {
    const s = this.ctx.createBufferSource()
    s.buffer = buf
    s.loop = true
    s.start(0, Math.random() * buf.duration)
    return this.reg(s)
  }
  /** A one-shot from a noise buffer, started at `t` from a random point. */
  shot(buf: AudioBuffer, t: number, dur: number): AudioBufferSourceNode {
    const s = this.ctx.createBufferSource()
    s.buffer = buf
    s.start(t, rnd(0, 6))
    s.stop(t + dur)
    return s
  }
  lfo(param: AudioParam, rate: number, depth: number, type: OscillatorType = 'sine'): OscillatorNode {
    const o = this.ctx.createOscillator()
    o.type = type
    o.frequency.value = rate
    const g = this.gn(depth)
    o.connect(g)
    g.connect(param)
    o.start()
    this.reg(g)
    return this.reg(o)
  }
  osc(f: number, type: OscillatorType = 'sine'): OscillatorNode {
    const o = this.ctx.createOscillator()
    o.type = type
    o.frequency.value = f
    return o
  }
  /** A level layer's output, with a send to the reverb. */
  layer(id: string, wet: number, dest?: AudioNode): GainNode {
    const out = this.gn(0)
    out.connect(dest ?? this.bus)
    const s = this.gn(wet)
    out.connect(s)
    s.connect(this.wetIn)
    this.reg(out)
    this.reg(s)
    this.layers[id] = { out }
    return out
  }
  /** A parameter layer: what sets it. */
  param(id: string, set: (v: number, tc: number) => void): void {
    this.layers[id] = { set }
  }
  out(id: string): GainNode {
    const o = this.layers[id]?.out
    if (!o) throw new Error(`No layer ${id}`)
    return o
  }

  /** Disconnects nodes made for one event once it has rung out. */
  later(seconds: number, ...nodes: AudioNode[]): void {
    setTimeout(
      () => {
        for (const n of nodes) {
          try {
            n.disconnect()
          } catch {
            /* already */
          }
        }
      },
      (seconds + 4) * 1000
    )
  }

  /** A struck, ringing thing (bowl, chime, bell, cup, wood block): partials [ratio, amplitude, decay]
   *  of `f`, each detuned by `dets`, panned at random, with some sent to a reverb. */
  ring(
    out: AudioNode,
    t: number,
    f: number,
    parts: readonly (readonly [number, number, number])[],
    amp: number,
    dets: readonly number[],
    wetAmt = 0,
    wetDest: AudioNode = this.wetIn
  ): void {
    ring(this.ctx, out, t, f, parts, amp, dets, wetAmt, wetDest)
  }

  /** A short filtered noise click. */
  noiseClick(out: AudioNode, t: number, f: number, q: number, dur: number, amp: number, panV = 0): void {
    const g = this.gn(0)
    g.gain.setValueAtTime(0, t)
    g.gain.linearRampToValueAtTime(amp, t + 0.0008)
    g.gain.exponentialRampToValueAtTime(0.001, t + dur)
    this.chain(this.shot(this.noise.white, t, dur + 0.02), this.bq('bandpass', f, q), g, this.pan(panV), out)
  }

  dispose(): void {
    for (const n of this.regs) {
      try {
        if ('stop' in n && typeof n.stop === 'function') (n as AudioScheduledSourceNode).stop()
      } catch {
        /* never started, or already stopped */
      }
      try {
        n.disconnect()
      } catch {
        /* already */
      }
    }
    this.regs.length = 0
  }
}

/** See `Runtime.ring`: also used by the end sounds, outside any engine. */
export function ring(
  ctx: BaseAudioContext,
  out: AudioNode,
  t: number,
  f: number,
  parts: readonly (readonly [number, number, number])[],
  amp: number,
  dets: readonly number[],
  wetAmt: number,
  wetDest: AudioNode
): void {
  const p = ctx.createStereoPanner()
  p.pan.value = rnd(-0.6, 0.6)
  p.connect(out)
  const w = ctx.createGain()
  w.gain.value = wetAmt
  p.connect(w)
  w.connect(wetDest)
  let maxd = 0
  for (const q of parts) {
    maxd = Math.max(maxd, q[2])
    dets.forEach((det, k) => {
      const o = ctx.createOscillator()
      const g = ctx.createGain()
      g.gain.value = 0
      o.frequency.value = f * q[0] * det
      g.gain.setValueAtTime(0, t)
      g.gain.linearRampToValueAtTime(amp * q[1] * (k ? 0.7 : 1), t + 0.006)
      g.gain.exponentialRampToValueAtTime(0.0003, t + q[2])
      o.connect(g)
      g.connect(p)
      o.start(t)
      o.stop(t + q[2] + 0.1)
    })
  }
  setTimeout(
    () => {
      try {
        p.disconnect()
        w.disconnect()
      } catch {
        /* already */
      }
    },
    (maxd + 4) * 1000
  )
}

/** A level layer's gain for its effective level. */
export const layerGain = (layer: SoundscapeLayer, level: number) => Math.pow(level, layer.curve) * layer.base

/** One engine as it plays: what it schedules ahead, called every ~200 ms for `[now, until)`. */
export interface EngineVoice {
  sched(now: number, until: number): void
  /** Extra state a scene reads (the metronome's last beat). */
  beat?: () => { t: number; p: number; n: number } | null
}
export type EngineBuilder = (rt: Runtime) => EngineVoice
