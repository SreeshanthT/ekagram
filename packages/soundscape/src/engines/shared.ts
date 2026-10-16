import { poisson, rnd, type Runtime } from '../runtime'

/** Air moving: low filtered brown noise, slowly swelling, with a thinner high whistle. */
export function windVoice(rt: Runtime, o: AudioNode): void {
  const wb = rt.bq('bandpass', 380, 0.7)
  const wg = rt.gn(0.55)
  rt.chain(rt.loopSrc(rt.noise.brown), wb, wg, o)
  rt.lfo(wg.gain, 0.07, 0.28)
  rt.lfo(wg.gain, 0.031, 0.12)
  rt.lfo(wb.frequency, 0.045, 150)
  rt.lfo(wb.frequency, 0.113, 70)
  const wb2 = rt.bq('bandpass', 1500, 1.1)
  const wg2 = rt.gn(0.1)
  rt.chain(rt.loopSrc(rt.noise.pink), wb2, wg2, o)
  rt.lfo(wg2.gain, 0.083, 0.07)
  rt.lfo(wb2.frequency, 0.057, 450)
  rt.reg(wb)
  rt.reg(wg)
  rt.reg(wb2)
  rt.reg(wg2)
}

/** Rain heard from inside, through glass: the `rain` layer, muffled. */
export function windowRain(rt: Runtime, wet: number): void {
  const lp = rt.reg(rt.bq('lowpass', 2600, 0.6))
  lp.connect(rt.bus)
  const o = rt.layer('rain', wet, lp)
  const rg = rt.reg(rt.gn(0.45))
  rt.chain(rt.loopSrc(rt.noise.white), rt.reg(rt.bq('highpass', 900, 0.5)), rt.reg(rt.bq('lowpass', 6000, 0.5)), rg, o)
  rt.lfo(rg.gain, 0.08, 0.06)
  const rg2 = rt.reg(rt.gn(0.5))
  rt.chain(rt.loopSrc(rt.noise.pink), rt.reg(rt.bq('bandpass', 380, 0.6)), rg2, o)
}

function drop(rt: Runtime, t: number): void {
  const g = rt.gn(0)
  g.gain.setValueAtTime(0, t)
  g.gain.linearRampToValueAtTime(rnd(0.08, 0.3), t + 0.002)
  g.gain.exponentialRampToValueAtTime(0.001, t + 0.02)
  rt.chain(
    rt.shot(rt.noise.white, t, 0.03),
    rt.bq('bandpass', rnd(2200, 7000), rnd(1.5, 4)),
    g,
    rt.pan(rnd(-0.9, 0.9)),
    rt.out('rain')
  )
}

function drip(rt: Runtime, t: number): void {
  const o = rt.ctx.createOscillator()
  const g = rt.gn(0)
  const f = rnd(1100, 2600)
  o.frequency.setValueAtTime(f, t)
  o.frequency.exponentialRampToValueAtTime(f * 1.5, t + 0.03)
  g.gain.setValueAtTime(0, t)
  g.gain.linearRampToValueAtTime(rnd(0.04, 0.1), t + 0.004)
  g.gain.exponentialRampToValueAtTime(0.0005, t + 0.16)
  rt.chain(o, g, rt.pan(rnd(-0.8, 0.8)), rt.out('rain'))
  o.start(t)
  o.stop(t + 0.2)
}

/** Drops and drips on the `rain` layer, thicker as it's turned up. */
export function rainEvents(rt: Runtime): (now: number, until: number) => void {
  let nextDrop = 0
  let nextDrip = 0
  return (now, until) => {
    const er = rt.eff('rain')
    if (er <= 0.02) {
      nextDrop = 0
      nextDrip = 0
      return
    }
    const dr = er * 38
    if (nextDrop < now) nextDrop = now
    while (nextDrop < until) {
      drop(rt, nextDrop)
      nextDrop += poisson(dr)
    }
    const dp = 0.4 + er * 1.6
    if (nextDrip < now) nextDrip = now
    while (nextDrip < until) {
      drip(rt, nextDrip)
      nextDrip += poisson(dp)
    }
  }
}

/** A wall clock's tick (or, `hi`, its tock). */
export function tickClock(rt: Runtime, t: number, hi: boolean, out: AudioNode): void {
  const g = rt.gn(0)
  g.gain.setValueAtTime(0, t)
  g.gain.linearRampToValueAtTime(0.35, t + 0.001)
  g.gain.exponentialRampToValueAtTime(0.001, t + 0.018)
  rt.chain(rt.shot(rt.noise.white, t, 0.03), rt.bq('bandpass', hi ? 2600 : 1900, 2.2), g, out)
  const o = rt.osc(hi ? 1250 : 950)
  const og = rt.gn(0)
  og.gain.setValueAtTime(0, t)
  og.gain.linearRampToValueAtTime(0.08, t + 0.002)
  og.gain.exponentialRampToValueAtTime(0.001, t + 0.07)
  rt.chain(o, og, out)
  o.start(t)
  o.stop(t + 0.09)
}

/** A clock ticking once a second on `layer` while it's up. */
export function ticking(rt: Runtime, layer: string): (now: number, until: number) => void {
  let next = 0
  let hi = false
  return (now, until) => {
    if (rt.eff(layer) <= 0.02) {
      next = 0
      return
    }
    if (next < now) next = now + 0.1
    while (next < until) {
      hi = !hi
      tickClock(rt, next, hi, rt.out(layer))
      next += 1
    }
  }
}
