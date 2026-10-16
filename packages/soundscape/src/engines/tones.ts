import { lerp, pick, rnd, type EngineBuilder } from '../runtime'

export const noise: EngineBuilder = (rt) => {
  const am = rt.reg(rt.gn(1))
  const lp = rt.reg(rt.bq('lowpass', 18000, 0.5))
  am.connect(lp)
  lp.connect(rt.bus)
  for (const k of ['brown', 'pink', 'white'] as const) {
    rt.chain(rt.loopSrc(rt.noise[k]), rt.gn(k === 'white' ? 0.5 : 1), rt.layer(k, 0, am))
  }
  const lo = rt.reg(rt.osc(0.11))
  const lg = rt.reg(rt.gn(0))
  lo.connect(lg)
  lg.connect(am.gain)
  lo.start()
  rt.param('breath', (v, tc) => {
    const t = rt.ctx.currentTime
    am.gain.setTargetAtTime(1 - v * 0.35, t, tc)
    lg.gain.setTargetAtTime(v * 0.35, t, tc)
  })
  rt.param('warmth', (v, tc) => lp.frequency.setTargetAtTime(18000 * Math.pow(0.03, v), rt.ctx.currentTime, tc))
  return { sched() {} }
}

export const binaural: EngineBuilder = (rt) => {
  let car = 200
  let beat = 10
  // One tone in each ear, `beat` Hz apart.
  const oL = rt.reg(rt.osc(car - beat / 2))
  const oR = rt.reg(rt.osc(car + beat / 2))
  const tg = rt.gn(0.12)
  rt.chain(oL, rt.pan(-1), tg)
  rt.chain(oR, rt.pan(1), tg)
  tg.connect(rt.layer('tone', 0))
  oL.start()
  oR.start()

  const po = rt.layer('pad', 0.4)
  const plp = rt.reg(rt.bq('lowpass', 900, 0.5))
  plp.connect(po)
  const pads = [0.5, 1, 1.5, 2].map((r, i) => {
    const o = rt.reg(rt.osc(car * r * (1 + (i - 1.5) * 0.0015)))
    const g = rt.gn(0.05)
    rt.chain(o, g, plp)
    rt.lfo(g.gain, rnd(0.03, 0.09), 0.03)
    o.start()
    return { o, r, i }
  })
  rt.chain(rt.loopSrc(rt.noise.pink), rt.bq('lowpass', 1500, 0.5), rt.gn(0.5), rt.layer('bed', 0.1))

  const upd = (tc: number) => {
    const t = rt.ctx.currentTime
    oL.frequency.setTargetAtTime(car - beat / 2, t, tc)
    oR.frequency.setTargetAtTime(car + beat / 2, t, tc)
    for (const p of pads) p.o.frequency.setTargetAtTime(car * p.r * (1 + (p.i - 1.5) * 0.0015), t, tc)
  }
  rt.param('beat', (v, tc) => {
    beat = 1 + v * 29
    upd(tc)
  })
  rt.param('carrier', (v, tc) => {
    car = 100 + v * 300
    upd(tc)
  })
  return { sched() {} }
}

const CHORDS = [
  [73.42, 110.0, 146.83, 220.0, 329.63],
  [65.41, 98.0, 130.81, 196.0, 293.66],
  [87.31, 130.81, 174.61, 261.63, 392.0],
  [73.42, 110.0, 164.81, 220.0, 293.66]
]
const PENT = [196, 220, 261.63, 293.66, 329.63, 392]
export const CHIME_NOTES = [1046.5, 1174.7, 1318.5, 1568, 1760, 2093]
export const BOWL_PARTIALS = [
  [1, 1, 9],
  [2.71, 0.5, 5],
  [5.15, 0.25, 2.5],
  [8.1, 0.1, 1.2]
] as const

export const meditation: EngineBuilder = (rt) => {
  const o = rt.layer('drone', 0.5)
  const lp = rt.reg(rt.bq('lowpass', 1200, 0.5))
  lp.connect(o)
  const oscs = CHORDS[0]!.map((f, i) => {
    const os = rt.reg(rt.osc(f * (1 + rnd(-0.002, 0.002)), i % 2 ? 'triangle' : 'sine'))
    const g = rt.gn(0.07)
    rt.chain(os, g, lp)
    rt.lfo(g.gain, rnd(0.03, 0.09), 0.04)
    os.start()
    return os
  })
  rt.layer('bowls', 0.7)
  rt.layer('chimes', 0.6)
  const ag = rt.gn(0.35)
  rt.chain(rt.loopSrc(rt.noise.pink), rt.bq('bandpass', 900, 0.4), ag, rt.layer('air', 0.2))
  rt.lfo(ag.gain, 0.08, 0.25)

  let nextChord = 0
  let chord = 0
  let nextStrike = 0
  let nextChime = 0
  return {
    sched(now, until) {
      // The drone glides to the next chord every 35 to 55 seconds.
      if (nextChord < now) nextChord = now + rnd(35, 50)
      if (nextChord < until) {
        chord = (chord + 1) % CHORDS.length
        oscs.forEach((os, i) => os.frequency.setTargetAtTime(CHORDS[chord]![i]!, nextChord, 5))
        nextChord += rnd(35, 55)
      }
      const eb = rt.eff('bowls')
      if (eb > 0.02) {
        if (nextStrike < now) nextStrike = now + rnd(1, 4)
        if (nextStrike < until) {
          rt.ring(rt.out('bowls'), nextStrike, pick(PENT), BOWL_PARTIALS, 0.09, [1, 1.004], 0.6)
          rt.visual({ t: nextStrike, kind: 'ring' })
          nextStrike += lerp(45, 12, eb) * rnd(0.7, 1.3)
        }
      } else nextStrike = 0
      const ec = rt.eff('chimes')
      if (ec > 0.02) {
        if (nextChime < now) nextChime = now + rnd(1, 4)
        while (nextChime < until) {
          rt.ring(
            rt.out('chimes'),
            nextChime,
            pick(CHIME_NOTES),
            [
              [1, 1, 2.8],
              [2.01, 0.3, 1.4],
              [3.2, 0.12, 0.8]
            ],
            0.05,
            [1],
            0.6
          )
          nextChime += lerp(30, 4, ec) * rnd(0.5, 1.6)
        }
      } else nextChime = 0
    }
  }
}
