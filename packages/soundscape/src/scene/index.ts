import type { SoundscapeEngine } from '@ekagram/contract/soundscapes'
import type { VisualEvent } from '../runtime'
import { clamp, rnd } from '../runtime'
import { copyColors, mixColors, rgb, sceneColors, type Colors } from './colors'

export { SCENES } from './colors'

/** What a scene follows: the levels playing, and what happens (birds flying over, bowls struck). */
export interface SceneSource {
  readonly playing: boolean
  level(id: string): number
  takeVisuals(): VisualEvent[]
  beat(): { t: number; p: number; n: number } | null
  /** The audio clock, in seconds (the metronome's arm swings by it). */
  readonly now: number
}

/** A source with nothing playing: the scene still shows the mix it's given. */
export const quietSource = (level: (id: string) => number): SceneSource => ({
  playing: false,
  level,
  takeVisuals: () => [],
  beat: () => null,
  now: 0
})

/** A deterministic random stream, so a scene's layout is the same each time. */
function mulberry(seed: number) {
  let a = seed
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

interface Flier {
  x: number
  y: number
  dir: number
  v: number
  ph: number
}

/**
 * The dashboard's living picture of a soundscape (#274): the place its preset is set in, moving with
 * its levels. It draws into a canvas every animation frame (once, with reduced motion) until disposed.
 */
export class SceneRenderer {
  private readonly c2: CanvasRenderingContext2D
  private W = 0
  private H = 0
  private engine: SoundscapeEngine = 'nature'
  private cur: Colors | null = null
  private tgt: Colors | null = null
  private t = 0
  private last = 0
  private raf = 0
  private source: SceneSource = quietSource(() => 0)
  private readonly observer: ResizeObserver | null = null
  private readonly reduce: boolean

  private ridges: number[][] = []
  private trees: { x: number; h: number; w: number }[] = []
  private shim: { x: number; y: number; w: number; v: number }[] = []
  private rainP: { x: number; y: number; v: number; l: number }[] = []
  private leafP: { x: number; y: number; r: number; v: number; ph: number; sp: number }[] = []
  private ffP: { x: number; y: number; a: number; b: number; s1: number; s2: number; s3: number; ph: number }[] = []
  private bk: { x: number; y: number; r: number; s: number; ph: number }[] = []
  private dust: { x: number; y: number; r: number; ph: number }[] = []
  private flyP: Flier[] = []
  private emb: { x: number; y: number; vy: number; vx: number; life: number; age: number }[] = []
  private rings: { x?: number; r?: number; side?: number; age?: number; r0?: number }[] = []
  private side = 0
  private ringAcc = 2.4
  private emAcc = 0
  private flip = { cur: null as number[] | null, prev: [] as number[], st: [-10, -10, -10, -10, -10, -10] }

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.c2 = canvas.getContext('2d')!
    this.reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
    if (typeof ResizeObserver !== 'undefined') {
      this.observer = new ResizeObserver(() => this.resize())
      this.observer.observe(canvas)
    }
    this.resize()
    if (!this.reduce) this.raf = requestAnimationFrame((ts) => this.frame(ts))
  }

  /** Shows a preset's scene (its colours ease across). */
  show(engine: SoundscapeEngine, sceneKey: string): void {
    if (engine !== this.engine) this.resetMotion()
    this.engine = engine
    this.tgt = sceneColors(sceneKey)
    if (!this.cur) this.cur = copyColors(this.tgt)
    this.still()
  }

  attach(source: SceneSource): void {
    this.source = source
    this.still()
  }

  dispose(): void {
    cancelAnimationFrame(this.raf)
    this.observer?.disconnect()
  }

  /** With reduced motion, a change is drawn at once (there's no animation to show it). */
  still(): void {
    if (this.reduce) this.draw(0)
  }

  private resetMotion() {
    this.flyP.length = 0
    this.emb.length = 0
    this.rings.length = 0
    this.ringAcc = 2.4
    this.emAcc = 0
  }

  private resize() {
    const r = this.canvas.getBoundingClientRect()
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    this.W = Math.max(1, r.width)
    this.H = Math.max(1, r.height)
    this.canvas.width = Math.floor(this.W * dpr)
    this.canvas.height = Math.floor(this.H * dpr)
    this.c2.setTransform(dpr, 0, 0, dpr, 0, 0)
    this.layout()
    this.still()
  }

  private layout() {
    const { W, H } = this
    const R = mulberry(7)
    const bases = [0.5, 0.6, 0.7]
    const amps = [0.07, 0.06, 0.05]
    this.ridges = []
    for (let i = 0; i < 3; i++) {
      const ph1 = R() * 6
      const ph2 = R() * 6
      const ph3 = R() * 6
      const f1 = 1.6 + R()
      const f2 = 4 + R() * 2
      const f3 = 9 + R() * 3
      const arr: number[] = []
      for (let x = 0; x <= W + 8; x += 8) {
        const u = x / W
        arr.push(
          H * bases[i]! +
            H *
              amps[i]! *
              (Math.sin(u * f1 * 3.14 + ph1) +
                0.5 * Math.sin(u * f2 * 3.14 + ph2) +
                0.25 * Math.sin(u * f3 * 3.14 + ph3))
        )
      }
      this.ridges.push(arr)
    }
    this.trees = []
    for (let tx = -10; tx < W + 20; tx += 11 + R() * 9)
      this.trees.push({ x: tx, h: 24 + R() * 38 * (H / 340), w: 9 + R() * 8 })
    const n = <T>(count: number, make: () => T) => Array.from({ length: count }, make)
    this.shim = n(40, () => ({ x: R() * W, y: R(), w: 10 + R() * 40, v: 0.4 + R() }))
    this.rainP = n(180, () => ({ x: R() * W, y: R() * H, v: 480 + R() * 320, l: 9 + R() * 8 }))
    this.leafP = n(16, () => ({
      x: R() * W,
      y: H * (0.15 + R() * 0.6),
      r: R() * 6,
      v: 0.5 + R(),
      ph: R() * 6,
      sp: 0.6 + R()
    }))
    this.ffP = n(16, () => ({
      x: R() * W,
      y: H * (0.4 + R() * 0.45),
      a: 10 + R() * 30,
      b: 6 + R() * 16,
      s1: 0.2 + R() * 0.4,
      s2: 0.3 + R() * 0.5,
      s3: 0.6 + R() * 1.2,
      ph: R() * 6
    }))
    this.bk = n(16, () => ({
      x: R() * W,
      y: H * (0.08 + R() * 0.62),
      r: 18 + R() * 46,
      s: 0.15 + R() * 0.3,
      ph: R() * 6
    }))
    this.dust = n(50, () => ({ x: R() * W, y: R() * H, r: 0.6 + R() * 1.6, ph: R() * 6 }))
  }

  private frame(ts: number) {
    const dt = Math.min(0.05, (ts - this.last) / 1000 || 0)
    this.last = ts
    this.draw(dt)
    this.raf = requestAnimationFrame((next) => this.frame(next))
  }

  private eff(id: string) {
    return this.source.level(id)
  }

  private draw(dt: number) {
    if (!this.cur || !this.tgt) return
    mixColors(this.cur, this.tgt, this.reduce ? 1 : 1 - Math.exp(-dt * 1.4))
    this.t += dt
    const C = this.cur
    const lum = 0.3 * C.sky0[0] + 0.59 * C.sky0[1] + 0.11 * C.sky0[2]
    const dark = clamp(1 - lum / 200, 0, 1)
    const due = this.reduce ? [] : this.source.takeVisuals()
    this.c2.clearRect(0, 0, this.W, this.H)
    switch (this.engine) {
      case 'nature':
        return this.drawLand(C, dt, dark, lum, due)
      case 'ocean':
        return this.drawSea(C, dt, due)
      case 'fire':
        return this.drawFire(C, dt)
      case 'cafe':
        return this.drawCafe(C, dt)
      case 'noise':
        return this.drawNoise(C)
      case 'binaural':
        return this.drawOrbit(C, dt)
      case 'meditation':
        return this.drawBowl(C, dt, due)
      case 'clocks':
        return this.drawClocks(C, due)
    }
  }

  /* ----- Helpers ----- */

  private skyGrad(C: Colors, frac = 1) {
    const g = this.c2.createLinearGradient(0, 0, 0, this.H * frac)
    g.addColorStop(0, rgb(C.sky0))
    g.addColorStop(1, rgb(C.sky1))
    this.c2.fillStyle = g
    this.c2.fillRect(0, 0, this.W, this.H)
  }

  private orb(C: Colors) {
    if (C.orbA <= 0.02) return
    const { c2, W, H } = this
    const ox = W * C.orbX
    const oy = H * C.orbY
    const or = Math.min(W, H) * C.orbR
    const gg = c2.createRadialGradient(ox, oy, or * 0.4, ox, oy, or * 5)
    gg.addColorStop(0, rgb(C.glow, 0.45 * C.orbA))
    gg.addColorStop(1, rgb(C.glow, 0))
    c2.fillStyle = gg
    c2.fillRect(0, 0, W, H)
    c2.fillStyle = rgb(C.orb, C.orbA)
    c2.beginPath()
    c2.arc(ox, oy, or, 0, 7)
    c2.fill()
  }

  private fillRidge(arr: number[], color: string) {
    const { c2, W, H } = this
    c2.fillStyle = color
    c2.beginPath()
    c2.moveTo(0, H)
    for (let i = 0; i < arr.length; i++) c2.lineTo(i * 8, arr[i]!)
    c2.lineTo(W + 8, H)
    c2.closePath()
    c2.fill()
  }

  private mistBand(C: Colors, y: number, speed: number, amp: number, alpha: number) {
    const { c2, W } = this
    const span = W + 500
    for (let j = 0; j < 2; j++) {
      const x = ((this.t * speed + (j * span) / 2) % span) - 250
      const gr = c2.createRadialGradient(x, y, 0, x, y, amp)
      gr.addColorStop(0, rgb(C.mist, alpha))
      gr.addColorStop(1, rgb(C.mist, 0))
      c2.save()
      c2.translate(0, y)
      c2.scale(1, 0.2)
      c2.translate(0, -y)
      c2.fillStyle = gr
      c2.fillRect(x - amp, y - amp, amp * 2, amp * 2)
      c2.restore()
    }
  }

  private drawRain(dt: number, n: number, slant: number, col: string) {
    if (n <= 0) return
    const { c2, W, H } = this
    c2.strokeStyle = col
    c2.lineWidth = 1
    c2.beginPath()
    for (let i = 0; i < n; i++) {
      const p = this.rainP[i]!
      p.y += p.v * dt
      p.x += p.v * slant * dt
      if (p.y > H) {
        p.y = -p.l
        p.x = Math.random() * (W + 80) - 40
      }
      if (p.x > W + 40) p.x -= W + 80
      c2.moveTo(p.x, p.y)
      c2.lineTo(p.x - slant * p.l, p.y - p.l)
    }
    c2.stroke()
  }

  private drawFliers(dt: number, due: VisualEvent[], col: string) {
    const { c2, W, H } = this
    for (const e of due) {
      if (e.kind === 'fly' && !this.reduce) {
        const dir = (e.pan ?? 0) < 0 ? 1 : -1
        this.flyP.push({
          x: dir > 0 ? -20 : W + 20,
          y: H * rnd(0.1, 0.38),
          dir,
          v: rnd(70, 110),
          ph: Math.random() * 6
        })
      }
    }
    c2.strokeStyle = col
    c2.lineWidth = 1.6
    c2.lineCap = 'round'
    for (let i = this.flyP.length - 1; i >= 0; i--) {
      const p = this.flyP[i]!
      p.x += p.dir * p.v * dt
      p.y -= 6 * dt
      const fl = Math.sin(this.t * 11 + p.ph) * 4.5
      c2.beginPath()
      c2.moveTo(p.x - 7, p.y + fl)
      c2.quadraticCurveTo(p.x - 3, p.y - 3, p.x, p.y)
      c2.quadraticCurveTo(p.x + 3, p.y - 3, p.x + 7, p.y + fl)
      c2.stroke()
      if (p.x < -40 || p.x > W + 40) this.flyP.splice(i, 1)
    }
  }

  /* ----- Nature ----- */

  private drawLand(C: Colors, dt: number, dark: number, lum: number, due: VisualEvent[]) {
    const { c2, W, H } = this
    this.skyGrad(C, 0.8)
    this.orb(C)
    const mAmt = 0.22 + this.eff('rain') * 0.12
    this.fillRidge(this.ridges[0]!, rgb(C.r0))
    this.mistBand(C, H * 0.52, 6, W * 0.45, mAmt)
    this.fillRidge(this.ridges[1]!, rgb(C.r1))
    this.mistBand(C, H * 0.62, 10, W * 0.5, mAmt)
    this.fillRidge(this.ridges[2]!, rgb(C.r2))
    this.mistBand(C, H * 0.72, 14, W * 0.55, mAmt * 0.8)

    const base = H * 0.84
    c2.fillStyle = rgb(C.tree)
    this.trees.forEach((tr, i) => {
      const sway = this.reduce ? 0 : Math.sin(this.t * 0.6 + i) * (1 + this.eff('wind') * 2.5)
      for (let tier = 0; tier < 3; tier++) {
        const ty = base - tr.h * (tier * 0.32)
        const tw = tr.w * (1 - tier * 0.22)
        c2.beginPath()
        c2.moveTo(tr.x - tw + sway * (tier * 0.3), ty)
        c2.lineTo(tr.x + sway * (tier * 0.45 + 0.2), ty - tr.h * 0.5)
        c2.lineTo(tr.x + tw + sway * (tier * 0.3), ty)
        c2.closePath()
        c2.fill()
      }
    })
    c2.fillRect(0, base - 2, W, H - base + 2)

    const wy = H * 0.88
    const wg = c2.createLinearGradient(0, wy, 0, H)
    wg.addColorStop(0, rgb(C.water, 0.95))
    wg.addColorStop(1, rgb(C.water, 0.6))
    c2.fillStyle = wg
    c2.fillRect(0, wy, W, H - wy)
    const es = this.eff('stream')
    const er = this.eff('rain')
    const ns = Math.round(6 + Math.min(1, es + er * 0.6) * 34)
    c2.fillStyle = rgb(C.mist, 0.35)
    for (let i = 0; i < ns; i++) {
      const p = this.shim[i]!
      p.x += p.v * dt * (12 + es * 70)
      if (p.x > W + 40) p.x = -p.w
      c2.fillRect(p.x, wy + 3 + p.y * (H - wy - 6), p.w, 1.3)
    }

    this.drawRain(
      dt,
      Math.round(er * 180),
      0.22 + this.eff('wind') * 0.2,
      lum < 120 ? 'rgba(220,235,245,.4)' : rgb(C.tree, 0.28)
    )

    // Fireflies with the crickets, brighter at night.
    const nf = Math.round(this.eff('crickets') * 16)
    for (let i = 0; i < nf; i++) {
      const p = this.ffP[i]!
      const fx = p.x + Math.sin(this.t * p.s1 + p.ph) * p.a
      const fy = p.y + Math.sin(this.t * p.s2 + p.ph * 2) * p.b
      const pulse = this.reduce ? 0.8 : 0.5 + 0.5 * Math.sin(this.t * p.s3 + p.ph)
      const al = (0.2 + 0.8 * dark) * pulse
      const fg = c2.createRadialGradient(fx, fy, 0, fx, fy, 9)
      fg.addColorStop(0, `rgba(244,229,138,${0.9 * al})`)
      fg.addColorStop(1, 'rgba(244,229,138,0)')
      c2.fillStyle = fg
      c2.fillRect(fx - 9, fy - 9, 18, 18)
    }

    const nl = Math.round(clamp(this.eff('wind') * 0.5 + this.eff('leaves') * 0.9, 0, 1) * 16)
    c2.fillStyle = rgb(C.leaf, 0.85)
    for (let i = 0; i < nl; i++) {
      const p = this.leafP[i]!
      p.x += (24 + this.eff('wind') * 90) * p.v * dt
      p.y += (Math.sin(this.t * p.sp + p.ph) * 14 + 8) * dt
      p.r += dt * p.sp
      if (p.x > W + 12) {
        p.x = -12
        p.y = H * (0.15 + Math.random() * 0.6)
      }
      c2.beginPath()
      c2.ellipse(p.x, p.y, 5, 2.2, p.r, 0, 7)
      c2.fill()
    }
    this.drawFliers(dt, due, rgb(C.tree, 0.8))
  }

  /* ----- Ocean ----- */

  private drawSea(C: Colors, dt: number, due: VisualEvent[]) {
    const { c2, W, H } = this
    const hy = H * 0.5
    this.skyGrad(C, 0.5)
    this.orb(C)
    const sg = c2.createLinearGradient(0, hy, 0, H)
    sg.addColorStop(0, rgb(C.water, 0.85))
    sg.addColorStop(1, rgb(C.water, 1))
    c2.fillStyle = sg
    c2.fillRect(0, hy, W, H - hy)
    const wv = this.eff('waves')
    const sf = this.eff('surf')
    const br = this.eff('breeze')
    c2.lineWidth = 1.2
    for (let i = 0; i < 16; i++) {
      const u = i / 15
      const y0 = hy + H * 0.42 * Math.pow(u, 1.5) + 4
      const amp = (1.2 + u * 5) * (0.5 + wv + br * 0.6)
      c2.strokeStyle = rgb(C.mist, 0.08 + 0.22 * u)
      c2.beginPath()
      for (let x = 0; x <= W; x += 10) {
        const y = y0 + Math.sin(x * 0.012 * (1 + u) + this.t * (0.5 + u * 0.4) * (1 + br * 0.5) + i) * amp
        if (x) c2.lineTo(x, y)
        else c2.moveTo(x, y)
      }
      c2.stroke()
    }
    const swell = this.reduce ? 0.5 : Math.sin(this.t * 0.5) * 0.5 + 0.5
    const shoreY = H * 0.93 - swell * H * 0.05 * (0.3 + wv)
    c2.fillStyle = rgb(C.tree)
    c2.beginPath()
    c2.moveTo(0, H)
    for (let x = 0; x <= W; x += 10) c2.lineTo(x, shoreY + Math.sin(x * 0.02 + this.t * 0.8) * 3)
    c2.lineTo(W, H)
    c2.closePath()
    c2.fill()
    c2.strokeStyle = rgb(C.mist, 0.35 + 0.5 * sf)
    c2.lineWidth = 2
    c2.beginPath()
    for (let x = 0; x <= W; x += 10) {
      const yy = shoreY + Math.sin(x * 0.02 + this.t * 0.8) * 3
      if (x) c2.lineTo(x, yy)
      else c2.moveTo(x, yy)
    }
    c2.stroke()
    this.drawFliers(dt, due, rgb(C.mist, 0.9))
  }

  /* ----- Fireplace ----- */

  private drawFire(C: Colors, dt: number) {
    const { c2, W, H } = this
    const f = this.eff('fire')
    const er = this.eff('rain')
    this.skyGrad(C, 1)
    const wx = W * 0.64
    const wy = H * 0.1
    const ww = W * 0.26
    const wh = H * 0.4
    c2.fillStyle = rgb(C.r0)
    c2.fillRect(wx, wy, ww, wh)
    if (er > 0.02) {
      c2.save()
      c2.beginPath()
      c2.rect(wx, wy, ww, wh)
      c2.clip()
      this.drawRain(dt, Math.round(er * 140), 0.2, 'rgba(210,225,240,.5)')
      c2.restore()
    }
    c2.strokeStyle = rgb(C.tree)
    c2.lineWidth = 6
    c2.strokeRect(wx, wy, ww, wh)
    c2.lineWidth = 3
    c2.beginPath()
    c2.moveTo(wx + ww / 2, wy)
    c2.lineTo(wx + ww / 2, wy + wh)
    c2.moveTo(wx, wy + wh / 2)
    c2.lineTo(wx + ww, wy + wh / 2)
    c2.stroke()
    const fy = H * 0.82
    c2.fillStyle = rgb(C.tree)
    c2.fillRect(0, fy, W, H - fy)
    const fx = W * 0.3
    const base = fy + 4
    const fl = 0.82 + 0.1 * Math.sin(this.t * 1.7) + 0.08 * Math.sin(this.t * 2.6 + 1)
    const gl = c2.createRadialGradient(fx, base, 0, fx, base, W * 0.55)
    gl.addColorStop(0, rgb(C.glow, 0.35 * (0.3 + f) * fl))
    gl.addColorStop(1, rgb(C.glow, 0))
    c2.fillStyle = gl
    c2.fillRect(0, 0, W, H)
    c2.fillStyle = '#2b1a10'
    c2.fillRect(fx - W * 0.09, base - 8, W * 0.18, 11)
    c2.fillRect(fx - W * 0.06, base - 18, W * 0.12, 11)
    if (f > 0.02) {
      const nF = 7
      for (let i = 0; i < nF; i++) {
        const mid = (nF - 1) / 2
        const kx = fx + (i - mid) * W * 0.028
        const h =
          H *
          (0.08 + 0.2 * f) *
          (0.55 + 0.45 * Math.abs(Math.sin(this.t * (0.8 + i * 0.23) + i * 1.7))) *
          (1 - (Math.abs(i - mid) / nF) * 0.9)
        const w = W * 0.022
        const sw = Math.sin(this.t * (1.1 + i * 0.3) + i) * w * 0.5
        const by = base - 14
        const g = c2.createLinearGradient(0, by, 0, by - h)
        g.addColorStop(0, 'rgba(255,120,40,.95)')
        g.addColorStop(0.6, 'rgba(255,190,70,.85)')
        g.addColorStop(1, 'rgba(255,230,140,0)')
        c2.fillStyle = g
        c2.beginPath()
        c2.moveTo(kx - w, by)
        c2.quadraticCurveTo(kx - w * 0.4 + sw, by - h * 0.55, kx + sw * 1.6, by - h)
        c2.quadraticCurveTo(kx + w * 0.4 + sw, by - h * 0.55, kx + w, by)
        c2.closePath()
        c2.fill()
      }
      this.emAcc += dt * f * 10
      while (this.emAcc > 1 && this.emb.length < 60) {
        this.emAcc -= 1
        this.emb.push({
          x: fx + rnd(-W * 0.05, W * 0.05),
          y: base - 20,
          vy: -rnd(30, 70),
          vx: rnd(-8, 8),
          life: rnd(1.5, 3.5),
          age: 0
        })
      }
      if (this.emAcc > 1) this.emAcc = 0
    }
    for (let i = this.emb.length - 1; i >= 0; i--) {
      const e = this.emb[i]!
      e.age += dt
      e.x += e.vx * dt
      e.y += e.vy * dt
      if (e.age > e.life) {
        this.emb.splice(i, 1)
        continue
      }
      c2.fillStyle = `rgba(255,178,90,${0.8 * (1 - e.age / e.life)})`
      c2.beginPath()
      c2.arc(e.x, e.y, 1.6, 0, 7)
      c2.fill()
    }
  }

  /* ----- Café ----- */

  private drawCafe(C: Colors, dt: number) {
    const { c2, W, H } = this
    this.skyGrad(C, 1)
    const cols = [C.r0, C.r1, C.r2, C.glow]
    this.bk.forEach((b, i) => {
      const x = b.x + Math.sin(this.t * b.s + b.ph) * 14
      const y = b.y + Math.cos(this.t * b.s * 0.8 + b.ph) * 8
      const a = 0.18 + 0.22 * (0.5 + 0.5 * Math.sin(this.t * b.s * 0.7 + b.ph * 2))
      const col = cols[i % 4]!
      const g = c2.createRadialGradient(x, y, 0, x, y, b.r)
      g.addColorStop(0, rgb(col, a))
      g.addColorStop(0.7, rgb(col, a * 0.6))
      g.addColorStop(1, rgb(col, 0))
      c2.fillStyle = g
      c2.beginPath()
      c2.arc(x, y, b.r, 0, 7)
      c2.fill()
    })
    this.drawRain(dt, Math.round(this.eff('rain') * 160), 0.12, 'rgba(215,228,240,.35)')
    const ty = H * 0.8
    c2.fillStyle = rgb(C.tree)
    c2.fillRect(0, ty, W, H - ty)
    const cx = W * 0.7
    const ch = H * 0.09
    const cw = H * 0.075
    c2.fillStyle = '#e9dccb'
    c2.beginPath()
    c2.ellipse(cx, ty + 2, cw * 1.6, cw * 0.28, 0, 0, 7)
    c2.fill()
    c2.beginPath()
    c2.moveTo(cx - cw, ty - ch)
    c2.lineTo(cx + cw, ty - ch)
    c2.quadraticCurveTo(cx + cw * 0.9, ty, cx, ty)
    c2.quadraticCurveTo(cx - cw * 0.9, ty, cx - cw, ty - ch)
    c2.closePath()
    c2.fill()
    c2.lineWidth = 3
    c2.lineCap = 'round'
    for (let w = 0; w < 3; w++) {
      c2.strokeStyle = rgb(C.mist, 0.3)
      c2.beginPath()
      c2.moveTo(cx + (w - 1) * cw * 0.5, ty - ch - 4)
      for (let s = 1; s <= 14; s++) {
        c2.lineTo(
          cx + (w - 1) * cw * 0.5 + Math.sin(this.t * 1.2 + s * 0.45 + w * 2) * (2 + s * 0.6),
          ty - ch - 4 - s * 5
        )
      }
      c2.stroke()
    }
  }

  /* ----- Noise ----- */

  private drawNoise(C: Colors) {
    const { c2, W, H } = this
    this.skyGrad(C, 1)
    const keys = ['white', 'pink', 'brown']
    const cols = [C.r2, C.r1, C.r0]
    const br = this.eff('breath')
    for (let b = 0; b < 3; b++) {
      const al = 0.18 + 0.7 * this.eff(keys[b]!)
      const yb = H * (0.3 + b * 0.2)
      const amp = H * (0.06 + 0.03 * b) * (1 + br * 0.5 * Math.sin(this.t * 0.7))
      c2.fillStyle = rgb(cols[b]!, al)
      c2.beginPath()
      c2.moveTo(0, H)
      for (let x = 0; x <= W; x += 10) {
        c2.lineTo(
          x,
          yb +
            Math.sin(x * 0.006 * (1 + b * 0.4) + this.t * (0.18 + b * 0.07)) * amp +
            Math.sin(x * 0.015 + this.t * 0.3 + b) * amp * 0.35
        )
      }
      c2.lineTo(W, H)
      c2.closePath()
      c2.fill()
    }
  }

  /* ----- Binaural ----- */

  private drawOrbit(C: Colors, dt: number) {
    const { c2, W, H } = this
    this.skyGrad(C, 1)
    if (this.reduce && !this.rings.length) {
      for (let q = 0; q < 3; q++) {
        this.rings.push({ x: W * 0.14, r: 20 + q * 60, side: 0 })
        this.rings.push({ x: W * 0.86, r: 50 + q * 60, side: 1 })
      }
    }
    this.ringAcc += dt
    if (this.ringAcc > 2.4 && !this.reduce) {
      this.ringAcc = 0
      this.side ^= 1
      this.rings.push({ x: this.side ? W * 0.86 : W * 0.14, r: 8, side: this.side })
    }
    const maxR = W * 0.6
    c2.lineWidth = 2
    for (let i = this.rings.length - 1; i >= 0; i--) {
      const r = this.rings[i]!
      r.r = (r.r ?? 0) + W * 0.07 * dt
      const a = 1 - r.r / maxR
      if (a <= 0) {
        this.rings.splice(i, 1)
        continue
      }
      c2.strokeStyle = rgb(r.side ? C.r2 : C.r1, a * 0.7)
      c2.beginPath()
      c2.arc(r.x ?? 0, H * 0.5, r.r, 0, 7)
      c2.stroke()
    }
    const breath = 0.5 + 0.5 * Math.sin(this.t * 0.6)
    const rr = H * 0.22 * (1 + 0.08 * breath)
    const g = c2.createRadialGradient(W / 2, H * 0.5, 0, W / 2, H * 0.5, rr * 2)
    g.addColorStop(0, rgb(C.glow, 0.35))
    g.addColorStop(1, rgb(C.glow, 0))
    c2.fillStyle = g
    c2.fillRect(0, 0, W, H)
    c2.fillStyle = rgb(C.orb, 0.85)
    c2.beginPath()
    c2.arc(W * 0.14, H * 0.5, 7, 0, 7)
    c2.fill()
    c2.beginPath()
    c2.arc(W * 0.86, H * 0.5, 7, 0, 7)
    c2.fill()
  }

  /* ----- Meditation ----- */

  private drawBowl(C: Colors, dt: number, due: VisualEvent[]) {
    const { c2, W, H } = this
    this.skyGrad(C, 1)
    for (const d of this.dust) {
      d.y -= 2 * dt
      if (d.y < -4) d.y = H + 4
      c2.fillStyle = rgb(C.glow, 0.15 + 0.25 * (0.5 + 0.5 * Math.sin(this.t * 0.4 + d.ph)))
      c2.beginPath()
      c2.arc(d.x, d.y, d.r, 0, 7)
      c2.fill()
    }
    const cx = W / 2
    const cy = H * 0.48
    const breath = 0.5 + 0.5 * Math.sin((this.t * Math.PI * 2) / 10)
    const pad = this.eff('drone')
    const r = H * 0.13 * (1 + 0.07 * breath) * (0.7 + 0.5 * pad)
    const g = c2.createRadialGradient(cx, cy, r * 0.4, cx, cy, r * 5)
    g.addColorStop(0, rgb(C.glow, 0.5))
    g.addColorStop(1, rgb(C.glow, 0))
    c2.fillStyle = g
    c2.fillRect(0, 0, W, H)
    c2.fillStyle = rgb(C.orb, 0.9)
    c2.beginPath()
    c2.arc(cx, cy, r, 0, 7)
    c2.fill()
    for (const e of due) if (e.kind === 'ring' && !this.reduce) this.rings.push({ age: 0, r0: r })
    c2.lineWidth = 2
    for (let i = this.rings.length - 1; i >= 0; i--) {
      const rg = this.rings[i]!
      if (rg.age === undefined) {
        this.rings.splice(i, 1)
        continue
      }
      rg.age += dt
      const a = Math.max(0, 1 - rg.age / 7)
      if (a <= 0) {
        this.rings.splice(i, 1)
        continue
      }
      c2.strokeStyle = rgb(C.glow, a * 0.6)
      c2.beginPath()
      c2.arc(cx, cy, (rg.r0 ?? 0) + rg.age * W * 0.06, 0, 7)
      c2.stroke()
    }
  }

  /* ----- Clocks ----- */

  private drawClocks(C: Colors, due: VisualEvent[]) {
    this.skyGrad(C, 1)
    let best = 'wall'
    let bv = -1
    for (const k of ['wall', 'flip', 'watch', 'grand', 'sand', 'metro']) {
      const v = this.eff(k)
      if (v > bv) {
        bv = v
        best = k
      }
    }
    if (best === 'flip') this.drawFlip(C, due)
    else if (best === 'sand') this.drawGlass(C)
    else if (best === 'metro') this.drawMetro(C)
    else this.drawAnalog(C, best)
  }

  private cardHalf(
    C: Colors,
    x: number,
    y: number,
    w: number,
    hh: number,
    txt: number,
    top: boolean,
    s: number,
    fs: number
  ) {
    const { c2 } = this
    const mid = y + hh
    c2.save()
    c2.translate(0, mid)
    c2.scale(1, Math.max(0.001, s))
    c2.translate(0, -mid)
    c2.beginPath()
    if (top) c2.rect(x, y, w, hh)
    else c2.rect(x, mid, w, hh)
    c2.clip()
    c2.fillStyle = rgb(C.r2)
    c2.fillRect(x, y, w, hh * 2)
    c2.fillStyle = rgb(C.r0)
    c2.font = `600 ${fs}px "Hanken Grotesk", system-ui, sans-serif`
    c2.textAlign = 'center'
    c2.textBaseline = 'middle'
    c2.fillText(String(txt), x + w / 2, mid + fs * 0.04)
    if (!top) {
      c2.fillStyle = 'rgba(0,0,0,.15)'
      c2.fillRect(x, mid, w, hh)
    }
    c2.restore()
  }

  private drawFlip(C: Colors, due: VisualEvent[]) {
    const { c2, W, H } = this
    const digits = () => {
      const d = new Date()
      return [d.getHours(), d.getMinutes(), d.getSeconds()].flatMap((v) => [Math.floor(v / 10), v % 10])
    }
    const w = Math.min(W * 0.115, H * 0.2)
    const h = w * 1.5
    const gap = w * 0.1
    const grp = w * 0.5
    const hh = h / 2
    const fs = h * 0.72
    const total = 6 * w + 3 * gap + 2 * grp
    const x0 = (W - total) / 2
    const y = H * 0.46 - hh
    const xs = [x0]
    for (const step of [gap, grp, gap, grp, gap]) xs.push(xs[xs.length - 1]! + w + step)
    const fd = this.flip
    const live = this.source.playing && this.eff('flip') > 0.02 && !this.reduce
    if (!fd.cur || !live) {
      fd.cur = digits()
      fd.prev = [...fd.cur]
    }
    for (const e of due) {
      if (e.kind !== 'flip') continue
      const n2 = digits()
      for (let k = 0; k < 6; k++) {
        if (n2[k] !== fd.cur[k]) {
          fd.prev[k] = fd.cur[k]!
          fd.cur[k] = n2[k]!
          fd.st[k] = this.t
        }
      }
    }
    for (let i = 0; i < 6; i++) {
      const p = clamp((this.t - fd.st[i]!) / 0.35, 0, 1)
      const cur = fd.cur[i]!
      const prev = fd.prev[i]!
      this.cardHalf(C, xs[i]!, y, w, hh, cur, true, 1, fs)
      this.cardHalf(C, xs[i]!, y, w, hh, p < 1 ? prev : cur, false, 1, fs)
      if (p < 0.5) this.cardHalf(C, xs[i]!, y, w, hh, prev, true, 1 - p * 2, fs)
      else if (p < 1) this.cardHalf(C, xs[i]!, y, w, hh, cur, false, (p - 0.5) * 2, fs)
      c2.fillStyle = 'rgba(0,0,0,.55)'
      c2.fillRect(xs[i]!, y + hh - 1, w, 2)
    }
    c2.fillStyle = rgb(C.r1)
    for (const cx of [xs[1]! + w + grp / 2, xs[3]! + w + grp / 2]) {
      c2.beginPath()
      c2.arc(cx, y + hh * 0.6, w * 0.06, 0, 7)
      c2.fill()
      c2.beginPath()
      c2.arc(cx, y + hh * 1.4, w * 0.06, 0, 7)
      c2.fill()
    }
  }

  private drawAnalog(C: Colors, mode: string) {
    const { c2, W, H } = this
    const playing = this.source.playing
    const cx = W / 2
    const cy = H * 0.47
    const R = Math.min(W * 0.4, H * 0.34)
    const gl = c2.createRadialGradient(cx, cy, R * 0.6, cx, cy, R * 1.8)
    gl.addColorStop(0, rgb(C.glow, 0.22))
    gl.addColorStop(1, rgb(C.glow, 0))
    c2.fillStyle = gl
    c2.fillRect(0, 0, W, H)
    if (mode === 'grand') {
      const pa = playing && !this.reduce ? Math.sin((this.t * Math.PI * 2) / 2.2) * 0.28 : 0
      const len = R + H * 0.1
      const bx = cx + Math.sin(pa) * len
      const by = cy + Math.cos(pa) * len
      c2.strokeStyle = rgb(C.r1)
      c2.lineWidth = 3
      c2.beginPath()
      c2.moveTo(cx, cy)
      c2.lineTo(bx, by)
      c2.stroke()
      c2.fillStyle = rgb(C.r1)
      c2.beginPath()
      c2.arc(bx, by, R * 0.14, 0, 7)
      c2.fill()
    }
    c2.fillStyle = rgb(C.r0, 0.97)
    c2.beginPath()
    c2.arc(cx, cy, R, 0, 7)
    c2.fill()
    c2.strokeStyle = rgb(C.r1)
    c2.lineWidth = R * 0.06
    c2.stroke()
    c2.strokeStyle = rgb(C.r2)
    for (let i = 0; i < 60; i++) {
      const a = (i * Math.PI) / 30
      const big = i % 5 === 0
      const r1 = R * (big ? 0.82 : 0.9)
      const r2 = R * 0.95
      c2.lineWidth = big ? 2.5 : 1
      c2.beginPath()
      c2.moveTo(cx + Math.sin(a) * r1, cy - Math.cos(a) * r1)
      c2.lineTo(cx + Math.sin(a) * r2, cy - Math.cos(a) * r2)
      c2.stroke()
    }
    const d = new Date()
    const s = d.getSeconds() + d.getMilliseconds() / 1000
    const m = d.getMinutes() + s / 60
    const h = (d.getHours() % 12) + m / 60
    const ticking =
      playing && !this.reduce && (this.eff('wall') > 0.02 || this.eff('watch') > 0.02 || this.eff('grand') > 0.02)
    const rate = this.eff('watch') > 0.02 ? 5 : 1
    const fr = (s * rate) % 1
    // A ticking second hand jumps, with a little bounce.
    const sa = ticking ? (Math.floor(s * rate) / rate + Math.exp(-fr * 12) * Math.sin(fr * 40) * 0.08) * 6 : s * 6
    const hand = (deg: number, len: number, wid: number, col: string) => {
      const ra = (deg * Math.PI) / 180
      c2.strokeStyle = col
      c2.lineWidth = wid
      c2.lineCap = 'round'
      c2.beginPath()
      c2.moveTo(cx - Math.sin(ra) * len * 0.12, cy + Math.cos(ra) * len * 0.12)
      c2.lineTo(cx + Math.sin(ra) * len, cy - Math.cos(ra) * len)
      c2.stroke()
    }
    hand(h * 30, R * 0.5, R * 0.07, rgb(C.r2))
    hand(m * 6, R * 0.76, R * 0.045, rgb(C.r2))
    hand(sa, R * 0.86, 2, '#b5483a')
    c2.fillStyle = '#b5483a'
    c2.beginPath()
    c2.arc(cx, cy, R * 0.04, 0, 7)
    c2.fill()
  }

  private glassPath(cx: number, top: number, bot: number, mid: number, hw: number, nk: number) {
    const { c2 } = this
    c2.beginPath()
    c2.moveTo(cx - hw, top)
    c2.lineTo(cx + hw, top)
    c2.lineTo(cx + nk, mid)
    c2.lineTo(cx + hw, bot)
    c2.lineTo(cx - hw, bot)
    c2.lineTo(cx - nk, mid)
    c2.closePath()
  }

  private drawGlass(C: Colors) {
    const { c2, W, H } = this
    const cx = W / 2
    const top = H * 0.14
    const bot = H * 0.82
    const mid = (top + bot) / 2
    const hw = Math.min(W, H) * 0.17
    const nk = hw * 0.1
    const prog = this.source.playing && this.eff('sand') > 0.02 ? (this.t % 60) / 60 : 0.35
    c2.fillStyle = rgb(C.r1)
    c2.fillRect(cx - hw * 1.15, top - 10, hw * 2.3, 10)
    c2.fillRect(cx - hw * 1.15, bot, hw * 2.3, 10)
    this.glassPath(cx, top, bot, mid, hw, nk)
    c2.fillStyle = rgb(C.glow, 0.08)
    c2.fill()
    c2.save()
    c2.clip()
    c2.fillStyle = rgb(C.r1, 0.95)
    const ty = top + (mid - top) * prog
    const by = bot - (bot - mid) * prog * 0.85
    c2.fillRect(cx - hw, ty, hw * 2, mid - ty)
    c2.fillRect(cx - hw, by, hw * 2, bot - by)
    if (prog < 0.98) {
      c2.strokeStyle = rgb(C.r1)
      c2.lineWidth = 1.6
      c2.setLineDash([2, 3])
      c2.lineDashOffset = -this.t * 30
      c2.beginPath()
      c2.moveTo(cx, mid)
      c2.lineTo(cx, by)
      c2.stroke()
      c2.setLineDash([])
    }
    c2.restore()
    this.glassPath(cx, top, bot, mid, hw, nk)
    c2.strokeStyle = rgb(C.r0, 0.55)
    c2.lineWidth = 2
    c2.stroke()
  }

  private drawMetro(C: Colors) {
    const { c2, W, H } = this
    const cx = W / 2
    const by = H * 0.88
    const bh = H * 0.74
    const bw1 = Math.min(W, H) * 0.2
    const bw2 = bw1 * 0.35
    const topY = by - bh
    c2.beginPath()
    c2.moveTo(cx - bw1, by)
    c2.lineTo(cx + bw1, by)
    c2.lineTo(cx + bw2, topY)
    c2.lineTo(cx - bw2, topY)
    c2.closePath()
    c2.fillStyle = rgb(C.r2)
    c2.fill()
    c2.strokeStyle = rgb(C.r1, 0.85)
    c2.lineWidth = 3
    c2.stroke()
    const px = cx
    const py = by - bh * 0.1
    const len = bh * 0.85
    let ang = 0
    const lb = this.source.beat()
    if (this.source.playing && lb && this.eff('metro') > 0.02 && !this.reduce) {
      const ph = (this.source.now - lb.t) / lb.p + lb.n
      ang = Math.cos(Math.PI * ph) * 0.45
    }
    const tx = px + Math.sin(ang) * len
    const ty = py - Math.cos(ang) * len
    c2.strokeStyle = rgb(C.r0, 0.9)
    c2.lineWidth = 3
    c2.lineCap = 'round'
    c2.beginPath()
    c2.moveTo(px, py)
    c2.lineTo(tx, ty)
    c2.stroke()
    const wx = px + Math.sin(ang) * len * 0.6
    const wy = py - Math.cos(ang) * len * 0.6
    c2.fillStyle = rgb(C.r1)
    c2.beginPath()
    c2.arc(wx, wy, bw1 * 0.22, 0, 7)
    c2.fill()
    c2.fillStyle = rgb(C.r0)
    c2.beginPath()
    c2.arc(px, py, 5, 0, 7)
    c2.fill()
  }
}
