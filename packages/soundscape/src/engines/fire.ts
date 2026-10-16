import { poisson, rnd, type EngineBuilder, type Runtime } from '../runtime'
import { rainEvents, ticking, windVoice, windowRain } from './shared'

function crackle(rt: Runtime, t: number): void {
  const big = Math.random() < 0.12
  const f = big ? rnd(700, 1800) : rnd(1800, 6000)
  const q = big ? 1.5 : rnd(2, 5)
  const dur = big ? rnd(0.02, 0.05) : rnd(0.004, 0.014)
  const amp = big ? rnd(0.25, 0.5) : rnd(0.05, 0.3)
  const g = rt.gn(0)
  const p = rt.pan(rnd(-0.7, 0.7))
  g.gain.setValueAtTime(0, t)
  g.gain.linearRampToValueAtTime(amp, t + 0.001)
  g.gain.exponentialRampToValueAtTime(0.001, t + dur)
  rt.chain(rt.shot(rt.noise.white, t, dur + 0.02), rt.bq('bandpass', f, q), g, p, rt.out('fire'))
  // A log settling: a low thump under a big pop.
  if (big && Math.random() < 0.6) {
    const o = rt.ctx.createOscillator()
    const og = rt.gn(0)
    o.frequency.setValueAtTime(rnd(90, 160), t)
    o.frequency.exponentialRampToValueAtTime(50, t + 0.06)
    og.gain.setValueAtTime(0, t)
    og.gain.linearRampToValueAtTime(0.18, t + 0.003)
    og.gain.exponentialRampToValueAtTime(0.001, t + 0.08)
    rt.chain(o, og, p)
    o.start(t)
    o.stop(t + 0.1)
  }
}

export const fire: EngineBuilder = (rt) => {
  const N = rt.noise
  const o = rt.layer('fire', 0.1)
  const rg = rt.gn(0.7)
  rt.chain(rt.loopSrc(N.brown), rt.bq('lowpass', 420, 0.6), rg, o)
  rt.lfo(rg.gain, 0.7, 0.15)
  rt.lfo(rg.gain, 1.3, 0.1)
  rt.lfo(rg.gain, 2.1, 0.06)
  const hg = rt.gn(0.08)
  rt.chain(rt.loopSrc(N.pink), rt.bq('bandpass', 1800, 0.8), hg, o)
  rt.lfo(hg.gain, 1.1, 0.05)

  windowRain(rt, 0.08)
  // The wind outside, through the walls.
  const wl = rt.reg(rt.bq('lowpass', 700, 0.5))
  wl.connect(rt.bus)
  windVoice(rt, rt.layer('wind', 0.12, wl))
  rt.layer('clock', 0.25)

  const rain = rainEvents(rt)
  const clock = ticking(rt, 'clock')
  let nextCrack = 0
  return {
    sched(now, until) {
      const ef = rt.eff('fire')
      if (ef > 0.02) {
        const rate = 3 + ef * 16
        if (nextCrack < now) nextCrack = now
        while (nextCrack < until) {
          crackle(rt, nextCrack)
          nextCrack += poisson(rate)
        }
      } else nextCrack = 0
      rain(now, until)
      clock(now, until)
    }
  }
}
