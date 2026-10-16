import { SOUNDSCAPES, SOUNDSCAPE_ENGINES, SYNTH_CHIMES, defaultAmbientRecipe } from '@ekagram/contract/soundscapes'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeContext, asContext, type FakeParam } from './fakeAudio.test-util'
import { playSynthChime, synthChimeSeconds } from './endSounds'
import { ENGINES, SoundscapePlayer } from './player'
import { Runtime, layerGain } from './runtime'

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

/** Every layer turned up, so every kind of event gets scheduled. */
const loud = (engine: (typeof SOUNDSCAPE_ENGINES)[number]) =>
  Object.fromEntries(SOUNDSCAPES[engine].layers.map((l) => [l.id, l.param ? 0.5 : 0.9]))

describe('the engines (#274)', () => {
  it.each(SOUNDSCAPE_ENGINES)('%s builds every layer and schedules a minute of events', (engine) => {
    const ctx = new FakeContext()
    const levels = loud(engine)
    const rt = new Runtime(
      asContext(ctx),
      asContext(ctx).destination,
      asContext(ctx).destination,
      (id) => levels[id] ?? 0,
      () => {}
    )
    const voice = ENGINES[engine](rt)
    for (const l of SOUNDSCAPES[engine].layers) {
      const nodes = rt.layers[l.id]
      expect(nodes, l.id).toBeDefined()
      expect(l.param ? nodes!.set : nodes!.out, l.id).toBeDefined()
    }
    // As the player does: every 200 ms, 1.2 s ahead.
    for (let now = 0; now < 60; now += 0.2) {
      ctx.currentTime = now
      voice.sched(now, now + 1.2)
    }
    rt.dispose()
    // Everything the engine keeps running stops with it (one-shots stop on their own).
    expect(ctx.running()).toEqual([])
  })
})

describe('the player', () => {
  it('sets each layer’s gain from the mix, and its parameters', () => {
    const ctx = new FakeContext()
    const player = new SoundscapePlayer(asContext(ctx))
    const recipe = { ...defaultAmbientRecipe('nature', 'morning'), drift: false }
    player.load(recipe)
    player.play()
    const live = (player as unknown as { live: { rt: Runtime } }).live
    for (const l of SOUNDSCAPES.nature.layers) {
      const gain = live.rt.layers[l.id]!.out!.gain as unknown as FakeParam
      expect(gain.target).toBeCloseTo(layerGain(l, recipe.mix[l.id]!))
    }
    player.setLevel('birds', 0.2)
    const birds = live.rt.layers.birds!.out!.gain as unknown as FakeParam
    expect(birds.target).toBeCloseTo(layerGain(SOUNDSCAPES.nature.layers[4]!, 0.2))
    expect(player.level('birds')).toBe(0.2)
    player.dispose()
  })

  it('lets everything go once it has faded out', () => {
    const ctx = new FakeContext()
    const player = new SoundscapePlayer(asContext(ctx))
    player.load(defaultAmbientRecipe('ocean', 'calm'))
    player.play()
    expect(ctx.running().length).toBeGreaterThan(0)
    player.stop()
    expect(player.playing).toBe(false)
    vi.advanceTimersByTime(1500)
    expect(ctx.running()).toEqual([])
    // And plays again from scratch.
    player.play()
    expect(ctx.running().length).toBeGreaterThan(0)
    player.dispose()
    expect(ctx.running()).toEqual([])
  })

  it('hands over to another engine while playing', () => {
    const ctx = new FakeContext()
    const player = new SoundscapePlayer(asContext(ctx))
    player.load(defaultAmbientRecipe('fire', 'cozy'))
    player.play()
    const before = (player as unknown as { live: { rt: Runtime } }).live.rt
    player.load(defaultAmbientRecipe('noise', 'brown'))
    const after = (player as unknown as { live: { rt: Runtime } }).live.rt
    expect(after).not.toBe(before)
    expect(player.engine).toBe('noise')
    vi.advanceTimersByTime(3000)
    expect(before.regs).toEqual([])
    player.dispose()
  })

  it('shows what happens only as the clock reaches it', () => {
    const ctx = new FakeContext()
    const player = new SoundscapePlayer(asContext(ctx))
    player.load({ ...defaultAmbientRecipe('meditation', 'temple'), mix: { drone: 0, bowls: 1, chimes: 0, air: 0 } })
    player.play()
    ctx.currentTime = 1
    vi.advanceTimersByTime(200)
    const seen: string[] = []
    for (let t = 1; t < 120 && !seen.length; t += 0.2) {
      ctx.currentTime = t
      vi.advanceTimersByTime(200)
      seen.push(...player.takeVisuals().map((e) => e.kind))
    }
    expect(seen).toContain('ring')
    player.dispose()
  })
})

describe('the synthesized end sounds', () => {
  it.each(SYNTH_CHIMES.map((c) => c.id))('%s plays, and is let go after it rings', (sound) => {
    const ctx = new FakeContext()
    const seconds = playSynthChime(asContext(ctx), asContext(ctx).destination, sound, 0.8, 0)
    expect(seconds).toBe(synthChimeSeconds(sound))
    // Every voice of it stops by itself.
    expect(ctx.nodes.filter((n) => 'started' in n && !(n as unknown as { stopped: boolean }).stopped)).toEqual([])
    // Nothing stays connected to the output once it has rung out.
    const out = asContext(ctx).destination
    expect(ctx.nodes.some((n) => n.outs.has(out))).toBe(true)
    vi.advanceTimersByTime((seconds + 5) * 1000)
    expect(ctx.nodes.filter((n) => n.outs.has(out))).toEqual([])
  })
})
