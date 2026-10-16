/** A stand-in AudioContext for tests: nodes that remember what they're connected to, and params that
 *  remember what's scheduled. Just enough of Web Audio for the engines. */

export class FakeParam {
  value: number
  readonly calls: [string, ...number[]][] = []
  constructor(v = 0) {
    this.value = v
  }
  setValueAtTime(v: number, t: number) {
    this.calls.push(['set', v, t])
    return this
  }
  linearRampToValueAtTime(v: number, t: number) {
    this.calls.push(['linear', v, t])
    return this
  }
  exponentialRampToValueAtTime(v: number, t: number) {
    if (v <= 0) throw new RangeError('exponential ramp to 0')
    this.calls.push(['exp', v, t])
    return this
  }
  setTargetAtTime(v: number, t: number, tc: number) {
    this.calls.push(['target', v, t, tc])
    return this
  }
  cancelScheduledValues(t: number) {
    this.calls.push(['cancel', t])
    return this
  }
  /** The last value aimed at. */
  get target(): number | undefined {
    const last = [...this.calls].reverse().find((c) => c[0] !== 'cancel')
    return last?.[1]
  }
}

export class FakeNode {
  readonly outs = new Set<unknown>()
  connected = false
  constructor(readonly ctx: FakeContext) {
    ctx.nodes.push(this)
  }
  connect(dest: unknown) {
    this.connected = true
    this.outs.add(dest)
    return dest
  }
  disconnect() {
    this.connected = false
    this.outs.clear()
  }
}

class FakeSource extends FakeNode {
  started = false
  stopped = false
  buffer: unknown = null
  loop = false
  readonly frequency = new FakeParam(440)
  readonly detune = new FakeParam(0)
  type = 'sine'
  start() {
    if (this.started) throw new Error('started twice')
    this.started = true
  }
  stop() {
    if (!this.started) throw new Error('stopped before starting')
    this.stopped = true
  }
}

class FakeBuffer {
  readonly duration: number
  private readonly data: Float32Array[]
  constructor(
    readonly numberOfChannels: number,
    readonly length: number,
    readonly sampleRate: number
  ) {
    this.duration = length / sampleRate
    this.data = Array.from({ length: numberOfChannels }, () => new Float32Array(length))
  }
  getChannelData(c: number) {
    return this.data[c]!
  }
}

export class FakeContext {
  readonly nodes: FakeNode[] = []
  readonly sampleRate = 400
  currentTime = 0
  state = 'running'
  readonly destination = new FakeNode(this)

  createGain() {
    return Object.assign(new FakeNode(this), { gain: new FakeParam(1) })
  }
  createBiquadFilter() {
    return Object.assign(new FakeNode(this), { type: 'lowpass', frequency: new FakeParam(350), Q: new FakeParam(1) })
  }
  createStereoPanner() {
    return Object.assign(new FakeNode(this), { pan: new FakeParam(0) })
  }
  createOscillator() {
    return new FakeSource(this)
  }
  createBufferSource() {
    return new FakeSource(this)
  }
  createConvolver() {
    return Object.assign(new FakeNode(this), { buffer: null as unknown })
  }
  createDynamicsCompressor() {
    return Object.assign(new FakeNode(this), {
      threshold: new FakeParam(),
      knee: new FakeParam(),
      ratio: new FakeParam(),
      attack: new FakeParam(),
      release: new FakeParam()
    })
  }
  createBuffer(channels: number, length: number, sampleRate: number) {
    return new FakeBuffer(channels, length, sampleRate)
  }
  /** Sources that were started and never stopped. */
  running() {
    return this.nodes.filter((n) => n instanceof FakeSource && n.started && !n.stopped)
  }
}

export const asContext = (c: FakeContext) => c as unknown as AudioContext
