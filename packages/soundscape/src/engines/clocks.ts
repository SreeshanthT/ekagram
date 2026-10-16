import { poisson, rnd, type EngineBuilder, type Runtime } from '../runtime'
import { ticking } from './shared'

function flap(rt: Runtime, t: number): void {
  const o = rt.out('flip')
  rt.noiseClick(o, t, 1800, 1.2, 0.012, 0.4, -0.1)
  rt.noiseClick(o, t + 0.045, 900, 1, 0.02, 0.35, 0.1)
  const os = rt.ctx.createOscillator()
  const g = rt.gn(0)
  os.frequency.setValueAtTime(170, t + 0.045)
  os.frequency.exponentialRampToValueAtTime(70, t + 0.09)
  g.gain.setValueAtTime(0, t + 0.045)
  g.gain.linearRampToValueAtTime(0.12, t + 0.048)
  g.gain.exponentialRampToValueAtTime(0.001, t + 0.11)
  rt.chain(os, g, o)
  os.start(t + 0.045)
  os.stop(t + 0.12)
}

function tock(rt: Runtime, t: number, hi: boolean): void {
  rt.ring(
    rt.out('grand'),
    t,
    hi ? 175 : 140,
    [
      [1, 1, 0.4],
      [2.4, 0.35, 0.2],
      [4.1, 0.15, 0.1]
    ],
    0.3,
    [1],
    0.45
  )
  rt.noiseClick(rt.out('grand'), t, 700, 1.2, 0.01, 0.2, 0)
}

function metroClick(rt: Runtime, t: number, accent: boolean): void {
  rt.ring(
    rt.out('metro'),
    t,
    accent ? 1500 : 1000,
    [
      [1, 1, 0.1],
      [2.4, 0.35, 0.05]
    ],
    0.4,
    [1],
    0.12
  )
  rt.noiseClick(rt.out('metro'), t, 2500, 1, 0.006, 0.25, 0)
}

export const clocks: EngineBuilder = (rt) => {
  rt.layer('wall', 0.25)
  rt.layer('flip', 0.2)
  rt.layer('watch', 0.1)
  rt.layer('grand', 0.5)
  rt.layer('metro', 0.15)
  const sg = rt.gn(0.5)
  rt.chain(
    rt.loopSrc(rt.noise.white),
    rt.bq('highpass', 3500, 0.5),
    rt.bq('lowpass', 9000, 0.5),
    sg,
    rt.layer('sand', 0.1)
  )
  rt.lfo(sg.gain, 0.2, 0.1)
  let tempo = 60
  rt.param('tempo', (v) => {
    tempo = 40 + v * 140
  })

  const wall = ticking(rt, 'wall')
  let nextFlip = 0
  let nextWatch = 0
  let watchHi = false
  let nextGrand = 0
  let grandHi = false
  let nextGrain = 0
  let nextBeat = 0
  let beatN = 0
  let lastBeat: { t: number; p: number; n: number } | null = null

  return {
    beat: () => lastBeat,
    sched(now, until) {
      wall(now, until)
      if (rt.eff('flip') > 0.02) {
        if (nextFlip < now) nextFlip = now + 0.2
        while (nextFlip < until) {
          flap(rt, nextFlip)
          rt.visual({ t: nextFlip, kind: 'flip' })
          nextFlip += 1
        }
      } else nextFlip = 0
      if (rt.eff('watch') > 0.02) {
        if (nextWatch < now) nextWatch = now + 0.1
        while (nextWatch < until) {
          watchHi = !watchHi
          rt.noiseClick(rt.out('watch'), nextWatch, watchHi ? 5600 : 4800, 3, 0.006, rnd(0.12, 0.2), rnd(-0.2, 0.2))
          nextWatch += 0.2
        }
      } else nextWatch = 0
      if (rt.eff('grand') > 0.02) {
        if (nextGrand < now) nextGrand = now + 0.2
        while (nextGrand < until) {
          grandHi = !grandHi
          tock(rt, nextGrand, grandHi)
          nextGrand += 1.1
        }
      } else nextGrand = 0
      const es = rt.eff('sand')
      if (es > 0.02) {
        const rate = 10 + es * 30
        if (nextGrain < now) nextGrain = now
        while (nextGrain < until) {
          rt.noiseClick(
            rt.out('sand'),
            nextGrain,
            rnd(3500, 9000),
            2,
            rnd(0.003, 0.008),
            rnd(0.05, 0.15),
            rnd(-0.8, 0.8)
          )
          nextGrain += poisson(rate)
        }
      } else nextGrain = 0
      if (rt.eff('metro') > 0.02) {
        if (nextBeat < now) {
          nextBeat = now + 0.1
          beatN = 0
        }
        while (nextBeat < until) {
          const per = 60 / tempo
          metroClick(rt, nextBeat, beatN % 4 === 0)
          lastBeat = { t: nextBeat, p: per, n: beatN }
          nextBeat += per
          beatN++
        }
      } else {
        nextBeat = 0
        lastBeat = null
      }
    }
  }
}
