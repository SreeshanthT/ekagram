import { lerp, rnd, type EngineBuilder, type Runtime } from '../runtime'
import { windVoice } from './shared'

function gull(rt: Runtime, t: number): void {
  const n = 2 + Math.floor(Math.random() * 3)
  const f0 = rnd(1250, 1650)
  const pan = rnd(-0.8, 0.8)
  const dist = rnd(0.1, 0.7)
  const bp = rt.bq('bandpass', 1900, 1.2)
  const lp = rt.bq('lowpass', lerp(9000, 3000, dist), 0.5)
  const p = rt.pan(pan)
  const w = rt.gn(0.2 + dist * 0.5)
  rt.chain(bp, lp, p, rt.out('gulls'))
  p.connect(w)
  w.connect(rt.wetIn)
  let x = t
  for (let i = 0; i < n; i++) {
    const d = rnd(0.28, 0.4)
    const amp = 0.16 * (1 - dist * 0.6) * (1 - i * 0.12)
    const o = rt.osc(f0, 'sawtooth')
    const g = rt.gn(0)
    o.frequency.setValueAtTime(f0 * 1.35, x)
    o.frequency.exponentialRampToValueAtTime(f0, x + 0.07)
    o.frequency.exponentialRampToValueAtTime(f0 * 0.72, x + d)
    g.gain.setValueAtTime(0, x)
    g.gain.linearRampToValueAtTime(amp, x + 0.03)
    g.gain.setValueAtTime(amp, x + d * 0.5)
    g.gain.linearRampToValueAtTime(0, x + d)
    const v = rt.osc(rnd(35, 50))
    const vg = rt.gn(f0 * 0.03)
    v.connect(vg)
    vg.connect(o.frequency)
    v.start(x)
    v.stop(x + d + 0.05)
    rt.chain(o, g, bp)
    o.start(x)
    o.stop(x + d + 0.05)
    x += d + rnd(0.1, 0.2)
  }
  rt.visual({ t, kind: 'fly', pan })
  rt.later(x - t, bp, lp, p, w)
}

export const ocean: EngineBuilder = (rt) => {
  const N = rt.noise
  let o = rt.layer('waves', 0.25)
  const wlp = rt.bq('lowpass', 260, 0.6)
  const wg = rt.gn(0.1)
  rt.chain(rt.loopSrc(N.brown), wlp, wg, o)
  const wlp2 = rt.bq('lowpass', 500, 0.5)
  const wg2 = rt.gn(0.05)
  rt.chain(rt.loopSrc(N.pink), wlp2, wg2, o)

  o = rt.layer('surf', 0.15)
  const sg = rt.gn(0.01)
  rt.chain(rt.loopSrc(N.white), rt.bq('highpass', 2600, 0.6), rt.bq('lowpass', 9000, 0.5), sg, o)

  windVoice(rt, rt.layer('breeze', 0.1))
  rt.layer('gulls', 0)

  o = rt.layer('deep', 0.1)
  const dg = rt.gn(0.6)
  rt.chain(rt.loopSrc(N.brown), rt.bq('lowpass', 110, 0.7), dg, o)
  rt.lfo(dg.gain, 0.05, 0.3)

  let nextWave = 0
  let nextGull = 0
  return {
    sched(now, until) {
      if (rt.eff('waves') > 0.02 || rt.eff('surf') > 0.02) {
        if (nextWave < now) nextWave = now + rnd(0.2, 2)
        if (nextWave < until) {
          // One wave: it swells and brightens, breaks into foam, and draws back.
          const t = nextWave
          const a = rnd(2.2, 4)
          const d = rnd(3, 5.5)
          const pk = rnd(0.55, 0.85)
          wg.gain.setValueAtTime(0.1, t)
          wg.gain.linearRampToValueAtTime(pk, t + a)
          wg.gain.linearRampToValueAtTime(0.1, t + a + d)
          wg2.gain.setValueAtTime(0.05, t)
          wg2.gain.linearRampToValueAtTime(pk * 0.55, t + a)
          wg2.gain.linearRampToValueAtTime(0.05, t + a + d)
          wlp.frequency.setValueAtTime(260, t)
          wlp.frequency.linearRampToValueAtTime(900, t + a)
          wlp.frequency.linearRampToValueAtTime(260, t + a + d)
          wlp2.frequency.setValueAtTime(500, t)
          wlp2.frequency.linearRampToValueAtTime(2200, t + a)
          wlp2.frequency.linearRampToValueAtTime(500, t + a + d)
          sg.gain.setValueAtTime(0.01, t + a * 0.6)
          sg.gain.linearRampToValueAtTime(0.14, t + a + 0.6)
          sg.gain.linearRampToValueAtTime(0.01, t + a + d + 1.6)
          nextWave = t + a + d + 1.6 + rnd(0.2, 2.2)
        }
      } else nextWave = 0
      const eg = rt.eff('gulls')
      if (eg > 0.02) {
        if (nextGull < now) nextGull = now + rnd(2, 8)
        if (nextGull < until) {
          gull(rt, nextGull)
          nextGull += lerp(28, 7, eg) * rnd(0.6, 1.5)
        }
      } else nextGull = 0
    }
  }
}
