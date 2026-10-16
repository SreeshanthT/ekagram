import { lerp, rnd, type EngineBuilder, type Runtime } from '../runtime'
import { rainEvents, windowRain } from './shared'

function clink(rt: Runtime, t: number): void {
  const f = rnd(2600, 4800)
  const n = Math.random() < 0.35 ? 2 : 1
  let x = t
  for (let k = 0; k < n; k++) {
    rt.ring(
      rt.out('clinks'),
      x,
      f * (k ? rnd(0.9, 1.1) : 1),
      [
        [1, 1, 0.22],
        [2.76, 0.4, 0.09]
      ],
      0.06,
      [1],
      0.3
    )
    x += rnd(0.08, 0.18)
  }
}

function steam(rt: Runtime, t: number): void {
  const dur = rnd(3.5, 6)
  const g = rt.gn(0)
  g.gain.setValueAtTime(0, t)
  g.gain.linearRampToValueAtTime(0.18, t + 0.6)
  g.gain.setValueAtTime(0.18, t + dur)
  g.gain.linearRampToValueAtTime(0, t + dur + 0.8)
  const lo = rt.osc(9)
  const lg = rt.gn(0.05)
  lo.connect(lg)
  lg.connect(g.gain)
  lo.start(t)
  lo.stop(t + dur + 1)
  rt.chain(
    rt.shot(rt.noise.white, t, dur + 1),
    rt.bq('highpass', 3000, 0.5),
    rt.bq('bandpass', 6000, 0.7),
    g,
    rt.out('espresso')
  )
  const bg = rt.gn(0)
  bg.gain.setValueAtTime(0, t)
  bg.gain.linearRampToValueAtTime(0.15, t + 1)
  bg.gain.setValueAtTime(0.15, t + dur)
  bg.gain.linearRampToValueAtTime(0, t + dur + 0.8)
  rt.chain(rt.shot(rt.noise.brown, t, dur + 1), rt.bq('lowpass', 200, 0.6), bg, rt.out('espresso'))
}

export const cafe: EngineBuilder = (rt) => {
  const o = rt.layer('murmur', 0.3)
  // Three tables of voices: speech-band noise, each band fluttering at a syllable rate.
  for (const pn of [-0.6, 0.1, 0.7]) {
    const grp = rt.gn(0.9)
    rt.chain(grp, rt.pan(pn), o)
    for (const [f, q] of [
      [420, 5],
      [1250, 4],
      [2400, 3.5]
    ] as const) {
      const bp = rt.bq('bandpass', f * rnd(0.85, 1.2), q)
      const g = rt.gn(0.7)
      rt.chain(rt.loopSrc(rt.noise.pink), bp, g, grp)
      rt.lfo(g.gain, rnd(2.5, 6), 0.45)
      rt.lfo(g.gain, rnd(0.2, 0.6), 0.1)
      rt.lfo(bp.frequency, rnd(0.5, 2), f * 0.15)
    }
  }
  rt.layer('clinks', 0.35)
  rt.layer('espresso', 0.2)
  windowRain(rt, 0.08)

  const rain = rainEvents(rt)
  let nextClink = 0
  let nextSteam = 0
  return {
    sched(now, until) {
      const ec = rt.eff('clinks')
      if (ec > 0.02) {
        if (nextClink < now) nextClink = now + rnd(0.5, 3)
        while (nextClink < until) {
          clink(rt, nextClink)
          nextClink += lerp(14, 3, ec) * rnd(0.5, 1.5)
        }
      } else nextClink = 0
      const ee = rt.eff('espresso')
      if (ee > 0.02) {
        if (nextSteam < now) nextSteam = now + rnd(6, 20)
        if (nextSteam < until) {
          steam(rt, nextSteam)
          nextSteam += lerp(90, 30, ee) * rnd(0.7, 1.4)
        }
      } else nextSteam = 0
      rain(now, until)
    }
  }
}
