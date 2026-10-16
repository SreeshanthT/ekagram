import { lerp, poisson, rnd, type EngineBuilder, type Runtime } from '../runtime'
import { rainEvents, windVoice } from './shared'

interface Phrase {
  dest: AudioNode
  amp: number
  done: (d: number) => void
}

/** Where one bird sings from: panned, further off is duller and wetter. */
function phrase(rt: Runtime, pan: number, dist: number): Phrase {
  const lp = rt.bq('lowpass', lerp(11000, 3200, dist), 0.5)
  const p = rt.pan(pan)
  const w = rt.gn(0.18 + dist * 0.6)
  lp.connect(p)
  p.connect(rt.out('birds'))
  p.connect(w)
  w.connect(rt.wetIn)
  return { dest: lp, amp: 0.09 * (1 - dist * 0.6), done: (d) => rt.later(d, lp, p, w) }
}

/** One note: a swept sine with its octave, maybe a trill. */
function tone(rt: Runtime, P: Phrase, t: number, f0: number, f1: number, dur: number, rel: number, vib: number) {
  const amp = P.amp * rel
  const o = rt.osc(f0)
  const o2 = rt.osc(f0 * 2)
  const g = rt.gn(0)
  const g2 = rt.gn(0.18)
  o.frequency.setValueAtTime(f0, t)
  o.frequency.exponentialRampToValueAtTime(Math.max(60, f1), t + dur)
  o2.frequency.setValueAtTime(f0 * 2, t)
  o2.frequency.exponentialRampToValueAtTime(Math.max(120, f1 * 2), t + dur)
  const a = Math.min(0.015, dur * 0.3)
  g.gain.setValueAtTime(0, t)
  g.gain.linearRampToValueAtTime(amp, t + a)
  g.gain.setValueAtTime(amp, t + dur * 0.55)
  g.gain.linearRampToValueAtTime(0, t + dur)
  if (vib) {
    const v = rt.osc(rnd(20, 30))
    const vg = rt.gn(f0 * vib)
    v.connect(vg)
    vg.connect(o.frequency)
    v.start(t)
    v.stop(t + dur + 0.05)
  }
  o.connect(g)
  o2.connect(g2)
  g2.connect(g)
  g.connect(P.dest)
  o.start(t)
  o2.start(t)
  o.stop(t + dur + 0.05)
  o2.stop(t + dur + 0.05)
}

interface Species {
  w: number
  /** Only once birds are at least this loud. */
  min?: number
  /** Seen flying over when close. */
  fly: boolean
  /** Sings from `t`; how long it sang. */
  fn: (rt: Runtime, P: Phrase, t: number) => number
}

const SPECIES: Species[] = [
  {
    w: 0.2,
    fly: true,
    fn: (rt, P, t) => {
      const n = 5 + Math.floor(Math.random() * 6)
      const f = rnd(3000, 4600)
      const gap = rnd(0.065, 0.095)
      for (let i = 0; i < n; i++)
        tone(rt, P, t + i * gap, f * (i % 2 ? 1.14 : 1), f * (i % 2 ? 1.02 : 1.22), 0.05, 0.7, 0)
      return n * gap + 0.1
    }
  },
  {
    w: 0.22,
    fly: true,
    fn: (rt, P, t) => {
      const n = 2 + Math.floor(Math.random() * 2)
      const f = rnd(1700, 2500)
      let x = t
      for (let i = 0; i < n; i++) {
        const d = rnd(0.2, 0.34)
        tone(rt, P, x, f * (i % 2 ? 0.9 : 1), f * (i % 2 ? 1.12 : 1.3), d, 1, 0.012)
        x += d + rnd(0.1, 0.18)
      }
      return x - t
    }
  },
  {
    w: 0.2,
    fly: true,
    fn: (rt, P, t) => {
      const n = 8 + Math.floor(Math.random() * 7)
      let x = t
      for (let i = 0; i < n; i++) {
        const f = rnd(3500, 5200)
        tone(rt, P, x, f, f * rnd(0.9, 1.15), 0.035, 0.55, 0)
        x += rnd(0.05, 0.09)
      }
      return x - t + 0.1
    }
  },
  {
    w: 0.14,
    fly: false,
    fn: (rt, P, t) => {
      const n = 2 + Math.floor(Math.random() * 2)
      const f = rnd(3600, 4400)
      for (let i = 0; i < n; i++) tone(rt, P, t + i * 0.55, f, f * 0.75, 0.13, 0.8, 0)
      return n * 0.55
    }
  },
  {
    w: 0.09,
    min: 0.2,
    fly: false,
    fn: (rt, P, t) => {
      const f = rnd(480, 560)
      tone(rt, P, t, f, f * 0.9, 0.28, 0.9, 0.01)
      tone(rt, P, t + 0.42, f, f * 0.9, 0.28, 0.9, 0.01)
      tone(rt, P, t + 0.86, f, f * 0.85, 0.55, 0.9, 0.01)
      return 1.5
    }
  },
  {
    // The koel: rising, insistent.
    w: 0.12,
    min: 0.3,
    fly: false,
    fn: (rt, P, t) => {
      const n = 5 + Math.floor(Math.random() * 5)
      let x = t
      let f = rnd(780, 900)
      let gap = 0.36
      for (let i = 0; i < n; i++) {
        tone(rt, P, x, f, f * 1.05, 0.12, 0.6, 0)
        tone(rt, P, x + 0.16, f * 1.4, f * 1.75, 0.26, 0.85 + i * 0.02, 0.006)
        f *= 1.06
        gap = Math.max(0.2, gap - 0.03)
        x += gap + 0.2
      }
      return x - t + 0.3
    }
  }
]

function playBird(rt: Runtime, t: number, depth: number): void {
  const eb = rt.eff('birds')
  const avail = SPECIES.filter((s) => !s.min || eb >= s.min)
  const tot = avail.reduce((a, s) => a + s.w, 0)
  let r = Math.random() * tot
  let sp = avail[0]!
  for (const s of avail) {
    r -= s.w
    if (r <= 0) {
      sp = s
      break
    }
  }
  const dist = Math.random() < 0.35 ? rnd(0.5, 0.9) : rnd(0, 0.35)
  const pan = rnd(-0.9, 0.9)
  const P = phrase(rt, pan, dist)
  const d = sp.fn(rt, P, t)
  P.done(d)
  if (sp.fly && dist < 0.5) rt.visual({ t, kind: 'fly', pan })
  // Sometimes another answers.
  if (!depth && Math.random() < 0.35) playBird(rt, t + d + rnd(0.7, 2.2), 1)
}

function bubble(rt: Runtime, t: number): void {
  const o = rt.ctx.createOscillator()
  const g = rt.gn(0)
  const f = rnd(500, 2000)
  o.frequency.setValueAtTime(f, t)
  o.frequency.exponentialRampToValueAtTime(f * rnd(1.6, 2.4), t + 0.05)
  g.gain.setValueAtTime(0, t)
  g.gain.linearRampToValueAtTime(rnd(0.015, 0.06), t + 0.008)
  g.gain.exponentialRampToValueAtTime(0.0005, t + 0.07)
  rt.chain(o, g, rt.pan(rnd(-0.8, 0.8)), rt.out('stream'))
  o.start(t)
  o.stop(t + 0.09)
}

function thunder(rt: Runtime, t: number): void {
  const lp = rt.bq('lowpass', 220, 0.7)
  const g = rt.gn(0)
  const a = rnd(1.2, 2.6)
  const pk = rnd(0.6, 1)
  g.gain.setValueAtTime(0, t)
  g.gain.linearRampToValueAtTime(pk, t + a)
  g.gain.linearRampToValueAtTime(pk * 0.4, t + a + 1.4)
  g.gain.linearRampToValueAtTime(pk * 0.85, t + a + 2.6)
  g.gain.linearRampToValueAtTime(pk * 0.25, t + a + 4.2)
  g.gain.linearRampToValueAtTime(pk * 0.55, t + a + 5.4)
  g.gain.linearRampToValueAtTime(0, t + a + 9)
  lp.frequency.setValueAtTime(220, t)
  lp.frequency.linearRampToValueAtTime(90, t + a + 9)
  const s = rt.ctx.createBufferSource()
  s.buffer = rt.noise.brown
  rt.chain(s, lp, g, rt.out('thunder'))
  s.start(t, rnd(0, 5))
  s.stop(t + a + 9.2)
}

export const nature: EngineBuilder = (rt) => {
  const N = rt.noise
  windVoice(rt, rt.layer('wind', 0.12))

  let o = rt.layer('leaves', 0.2)
  const lg = rt.gn(0.03)
  const cg = rt.gn(0.8)
  rt.chain(rt.loopSrc(N.pink), rt.bq('highpass', 2200, 0.5), rt.bq('bandpass', 4800, 0.5), cg, lg, o)
  rt.lfo(cg.gain, 13, 0.2)
  rt.lfo(cg.gain, 7.3, 0.15)

  o = rt.layer('stream', 0.14)
  const sb1 = rt.bq('bandpass', 720, 0.9)
  const sg1 = rt.gn(2.4)
  rt.chain(rt.loopSrc(N.pink), sb1, sg1, o)
  rt.lfo(sg1.gain, 0.23, 0.5)
  rt.lfo(sb1.frequency, 0.17, 160)
  const sb2 = rt.bq('bandpass', 1900, 1.3)
  const sg2 = rt.gn(2.0)
  rt.chain(rt.loopSrc(N.pink), sb2, sg2, o)
  rt.lfo(sg2.gain, 0.37, 0.55)
  rt.lfo(sb2.frequency, 0.21, 420)
  const sg3 = rt.gn(0.1)
  rt.chain(rt.loopSrc(N.white), rt.bq('highpass', 5200), sg3, o)
  rt.lfo(sg3.gain, 0.29, 0.05)
  rt.chain(rt.loopSrc(N.brown), rt.bq('lowpass', 260), rt.gn(0.5), o)

  o = rt.layer('rain', 0.1)
  const rg = rt.gn(0.5)
  rt.chain(rt.loopSrc(N.white), rt.bq('highpass', 900, 0.5), rt.bq('lowpass', 8500, 0.5), rg, o)
  rt.lfo(rg.gain, 0.09, 0.08)
  const rg2 = rt.gn(0.7)
  rt.chain(rt.loopSrc(N.pink), rt.bq('bandpass', 420, 0.6), rg2, o)
  rt.lfo(rg2.gain, 0.06, 0.15)

  rt.layer('birds', 0)

  o = rt.layer('crickets', 0.18)
  const pans = [-0.8, -0.4, -0.1, 0.2, 0.5, 0.85]
  const crickets = pans.map((pan, i) => {
    const osc = rt.reg(rt.osc(4100 + i * 170 + rnd(-60, 60)))
    const g = rt.gn(0)
    rt.chain(osc, g, rt.pan(pan), o)
    osc.start()
    return { g, period: rnd(0.27, 0.4), next: 0, pulses: 3 + (i % 3) }
  })

  rt.layer('thunder', 0.45)

  const rain = rainEvents(rt)
  let nextBubble = 0
  let nextBird = 0
  let nextLeaf = 0
  let nextThunder = 0

  return {
    sched(now, until) {
      const es = rt.eff('stream')
      if (es > 0.02) {
        const rate = 6 + es * 16
        if (nextBubble < now) nextBubble = now
        while (nextBubble < until) {
          bubble(rt, nextBubble)
          nextBubble += poisson(rate)
        }
      } else nextBubble = 0
      rain(now, until)

      const eb = rt.eff('birds')
      if (eb > 0.02) {
        if (nextBird < now) nextBird = now + rnd(0.2, 1.5)
        while (nextBird < until) {
          playBird(rt, nextBird, 0)
          nextBird += lerp(16, 2.6, eb) * rnd(0.5, 1.5)
        }
      } else nextBird = 0

      const ec = rt.eff('crickets')
      if (ec > 0.02) {
        const active = Math.ceil(ec * 6)
        for (let i = 0; i < active; i++) {
          const v = crickets[i]!
          if (v.next < now) v.next = now + rnd(0, 0.3)
          while (v.next < until) {
            for (let k = 0; k < v.pulses; k++) {
              const x = v.next + k * 0.036
              v.g.gain.setValueAtTime(0, x)
              v.g.gain.linearRampToValueAtTime(0.09, x + 0.005)
              v.g.gain.setValueAtTime(0.09, x + 0.015)
              v.g.gain.linearRampToValueAtTime(0, x + 0.022)
            }
            v.next += v.period * (1 + (Math.random() - 0.5) * 0.06)
            if (Math.random() < 0.02) v.next += rnd(1, 3)
          }
        }
      }

      const el = rt.eff('leaves')
      if (el > 0.02) {
        if (nextLeaf < now) nextLeaf = now
        while (nextLeaf < until) {
          const a = rnd(0.8, 2.4)
          const d = rnd(1.2, 3.2)
          lg.gain.setTargetAtTime(rnd(1.2, 3), nextLeaf, a / 3)
          lg.gain.setTargetAtTime(0.03, nextLeaf + a, d / 3)
          nextLeaf += a + d + rnd(0.4, lerp(6, 1.5, el))
        }
      } else nextLeaf = 0

      const et = rt.eff('thunder')
      if (et > 0.03) {
        if (nextThunder < now) nextThunder = now + rnd(6, 20)
        if (nextThunder < until) {
          thunder(rt, nextThunder)
          nextThunder += lerp(80, 22, et) * rnd(0.7, 1.4)
        }
      } else nextThunder = 0
    }
  }
}
