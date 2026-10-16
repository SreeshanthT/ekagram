import { SYNTH_CHIMES, type SynthChimeSound } from '@ekagram/contract/soundscapes'
import { makeIR, pick, rnd, ring } from './runtime'
import { BOWL_PARTIALS, CHIME_NOTES } from './engines/tones'

const CHIME_PARTS = [
  [1, 1, 3],
  [2.01, 0.3, 1.5],
  [3.2, 0.12, 0.8]
] as const

const irOf = new WeakMap<BaseAudioContext, AudioBuffer>()

function chirp(ctx: BaseAudioContext, o: AudioNode, t: number, f0: number, f1: number, dur: number, amp: number) {
  const os = ctx.createOscillator()
  const g = ctx.createGain()
  g.gain.value = 0
  os.frequency.setValueAtTime(f0, t)
  os.frequency.exponentialRampToValueAtTime(f1, t + dur)
  g.gain.setValueAtTime(0, t)
  g.gain.linearRampToValueAtTime(amp, t + 0.01)
  g.gain.linearRampToValueAtTime(0, t + dur)
  os.connect(g)
  g.connect(o)
  os.start(t)
  os.stop(t + dur + 0.02)
}

/** How long a synthesized end sound rings, in seconds. */
export const synthChimeSeconds = (sound: SynthChimeSound) => SYNTH_CHIMES.find((c) => c.id === sound)?.seconds ?? 0

/**
 * Plays a synthesized end sound (#274) into `out` at `gain`, after `delay` seconds; it has its own
 * reverb, so it rings the same whatever else is playing. Returns how long it rings.
 */
export function playSynthChime(
  ctx: BaseAudioContext,
  out: AudioNode,
  sound: SynthChimeSound,
  gain: number,
  delay = 0.05
): number {
  let ir = irOf.get(ctx)
  if (!ir) {
    ir = makeIR(ctx, 3.4, 2.2)
    irOf.set(ctx, ir)
  }
  const o = ctx.createGain()
  o.gain.value = gain
  o.connect(out)
  const conv = ctx.createConvolver()
  conv.buffer = ir
  const ew = ctx.createGain()
  ew.gain.value = 0.5
  const w = ctx.createGain()
  w.connect(conv)
  conv.connect(ew)
  ew.connect(o)

  const t = ctx.currentTime + delay
  const R = (
    at: number,
    f: number,
    parts: readonly (readonly [number, number, number])[],
    amp: number,
    dets: number[],
    wet: number
  ) => ring(ctx, o, at, f, parts, amp, dets, wet, w)
  switch (sound) {
    case 'chime':
      ;[1046.5, 1318.5, 1568].forEach((f, n) => R(t + n * 0.38, f, CHIME_PARTS, 0.14, [1], 0.5))
      break
    case 'bowl':
      R(t, 261.63, BOWL_PARTIALS, 0.14, [1, 1.004], 0.6)
      break
    case 'gong':
      R(
        t,
        110,
        [
          [1, 1, 10],
          [1.5, 0.6, 8],
          [2.3, 0.5, 6],
          [3.1, 0.35, 4],
          [4.2, 0.25, 3]
        ],
        0.12,
        [1, 1.006],
        0.5
      )
      break
    case 'bell':
      for (const d of [0, 1.6]) {
        R(
          t + d,
          523.25,
          [
            [1, 1, 5],
            [2, 0.5, 3.5],
            [2.76, 0.4, 2.8],
            [5.4, 0.25, 1.5],
            [8.9, 0.1, 0.8]
          ],
          0.12,
          [1],
          0.5
        )
      }
      break
    case 'windchimes': {
      let x = 0
      for (let i = 0; i < 9; i++) {
        x += rnd(0.2, 0.45)
        R(t + x, pick(CHIME_NOTES), CHIME_PARTS, 0.1, [1], 0.6)
      }
      break
    }
    case 'marimba':
      ;[523.25, 659.25, 783.99, 1046.5].forEach((f, n) =>
        R(
          t + n * 0.18,
          f,
          [
            [1, 1, 0.6],
            [4, 0.3, 0.15],
            [10, 0.1, 0.05]
          ],
          0.22,
          [1],
          0.3
        )
      )
      break
    case 'birds':
      ;[3200, 3700, 3400].forEach((f, g) => {
        for (let n = 0; n < 6; n++) {
          chirp(ctx, o, t + g * 0.7 + n * 0.08, f * (n % 2 ? 1.14 : 1), f * (n % 2 ? 1.02 : 1.22), 0.05, 0.08)
        }
      })
      break
  }
  const seconds = synthChimeSeconds(sound) + delay
  setTimeout(
    () => {
      for (const n of [o, conv, ew, w]) n.disconnect()
    },
    (seconds + 4) * 1000
  )
  return seconds
}
