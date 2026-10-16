/**
 * Synthesized soundscapes (#274): what each engine is made of, and its presets as they come out of the
 * box. An admin tunes a preset's mix and publishes it as a catalog item of type `soundscape` (the mix
 * is its recipe); the apps synthesize it live (@ekagram/soundscape). This is the one list the API
 * validates recipes against, the dashboard resets a mix to, and the engine builds from. No zod.
 */

export const SOUNDSCAPE_ENGINES = [
  'nature',
  'ocean',
  'fire',
  'cafe',
  'noise',
  'binaural',
  'meditation',
  'clocks'
] as const
export type SoundscapeEngine = (typeof SOUNDSCAPE_ENGINES)[number]

/** How a parameter layer's value reads (a level layer reads as a percentage). */
export type LayerFormat = 'percent' | 'beat' | 'carrier' | 'tempo'

export interface SoundscapeLayer {
  id: string
  name: string
  hint: string
  /** A level layer's gain is `level ** curve * base`. */
  curve: number
  base: number
  /** A parameter (warmth, beat frequency, tempo…) and not a level: it doesn't drift. */
  param?: boolean
  format?: LayerFormat
}

export interface SoundscapePreset {
  key: string
  label: string
  /** The admin's animated scene for it. */
  scene: string
  /** Every layer's level, 0..1. */
  mix: Record<string, number>
}

export interface SoundscapeEngineDef {
  label: string
  blurb: string
  /** The preset first shown. */
  def: string
  layers: SoundscapeLayer[]
  presets: SoundscapePreset[]
}

const L = (id: string, name: string, hint: string, curve: number, base: number): SoundscapeLayer => ({
  id,
  name,
  hint,
  curve,
  base
})
const P = (id: string, name: string, hint: string, format: LayerFormat): SoundscapeLayer => ({
  id,
  name,
  hint,
  curve: 1,
  base: 1,
  param: true,
  format
})

export const SOUNDSCAPES: Record<SoundscapeEngine, SoundscapeEngineDef> = {
  nature: {
    label: 'Nature',
    def: 'morning',
    blurb: 'Birds, water, wind and leaves, mixed the way you like.',
    layers: [
      L('wind', 'Wind', 'Air moving through the canopy', 1.2, 1.4),
      L('leaves', 'Leaves', 'Soft rustle and gusts', 1.2, 1.8),
      L('stream', 'Stream', 'Water over stones', 1.2, 1.5),
      L('rain', 'Rain', 'Steady rain and drips', 1.2, 1.2),
      L('birds', 'Birds', 'Songbirds, whistles, a koel', 0.7, 1.4),
      L('crickets', 'Crickets', 'Evening chorus', 0.8, 1.2),
      L('thunder', 'Thunder', 'Far off, slow rolls', 0.8, 1.2)
    ],
    presets: [
      {
        key: 'morning',
        label: 'Forest morning',
        scene: 'dawn',
        mix: { wind: 0.3, leaves: 0.35, stream: 0.35, rain: 0, birds: 0.7, crickets: 0, thunder: 0 }
      },
      {
        key: 'river',
        label: 'Riverside',
        scene: 'day',
        mix: { wind: 0.22, leaves: 0.2, stream: 0.8, rain: 0, birds: 0.35, crickets: 0.08, thunder: 0 }
      },
      {
        key: 'rain',
        label: 'Rainy canopy',
        scene: 'rain',
        mix: { wind: 0.35, leaves: 0.3, stream: 0.1, rain: 0.7, birds: 0.1, crickets: 0, thunder: 0.25 }
      },
      {
        key: 'night',
        label: 'Night meadow',
        scene: 'night',
        mix: { wind: 0.2, leaves: 0.15, stream: 0.2, rain: 0, birds: 0, crickets: 0.75, thunder: 0 }
      },
      {
        key: 'focus',
        label: 'Deep focus',
        scene: 'mist',
        mix: { wind: 0.35, leaves: 0.15, stream: 0.5, rain: 0.25, birds: 0.1, crickets: 0, thunder: 0 }
      }
    ]
  },
  ocean: {
    label: 'Ocean',
    def: 'calm',
    blurb: 'Waves that arrive and withdraw, with surf, a sea breeze and the odd gull.',
    layers: [
      L('waves', 'Waves', 'Swells rolling in', 1.1, 1.3),
      L('surf', 'Surf', 'Foam hiss after each wave', 1.1, 2),
      L('breeze', 'Sea breeze', 'Open air over water', 1.2, 1.2),
      L('gulls', 'Gulls', 'Distant cries', 0.7, 1.4),
      L('deep', 'Deep swell', 'Low rumble below', 1.2, 1.2)
    ],
    presets: [
      {
        key: 'calm',
        label: 'Calm shore',
        scene: 'sea-day',
        mix: { waves: 0.55, surf: 0.4, breeze: 0.25, gulls: 0.2, deep: 0.2 }
      },
      {
        key: 'sunset',
        label: 'Sunset surf',
        scene: 'sea-dusk',
        mix: { waves: 0.6, surf: 0.5, breeze: 0.3, gulls: 0.15, deep: 0.3 }
      },
      {
        key: 'storm',
        label: 'Stormy sea',
        scene: 'sea-storm',
        mix: { waves: 0.85, surf: 0.7, breeze: 0.7, gulls: 0, deep: 0.5 }
      },
      {
        key: 'night',
        label: 'Night tide',
        scene: 'sea-night',
        mix: { waves: 0.4, surf: 0.3, breeze: 0.2, gulls: 0, deep: 0.4 }
      }
    ]
  },
  fire: {
    label: 'Fireplace and cabin',
    def: 'cozy',
    blurb: 'A crackling fire, rain on the window and a slow clock somewhere in the room.',
    layers: [
      L('fire', 'Fire', 'Roar and crackle', 1, 1.3),
      L('rain', 'Rain on glass', 'Muffled, from inside', 1.2, 1.3),
      L('wind', 'Wind outside', 'A low howl past the eaves', 1.2, 1.4),
      L('clock', 'Wall clock', 'A soft tick and tock', 1, 1.2)
    ],
    presets: [
      { key: 'cozy', label: 'Cozy hearth', scene: 'hearth', mix: { fire: 0.7, rain: 0, wind: 0.2, clock: 0.3 } },
      {
        key: 'cabin',
        label: 'Cabin in the rain',
        scene: 'hearth-night',
        mix: { fire: 0.5, rain: 0.6, wind: 0.35, clock: 0.2 }
      },
      { key: 'embers', label: 'Quiet embers', scene: 'hearth', mix: { fire: 0.3, rain: 0, wind: 0.1, clock: 0 } }
    ]
  },
  cafe: {
    label: 'Café',
    def: 'corner',
    blurb:
      'The murmur of a room, cups on saucers, a steam wand and rain on the glass. A synthesized room, so the voices are an impression and never words.',
    layers: [
      L('murmur', 'Murmur', 'Distant conversation', 1.2, 2.2),
      L('clinks', 'Cups and spoons', 'Ceramic clinks', 0.8, 1.4),
      L('espresso', 'Steam wand', 'Now and then', 0.8, 1.3),
      L('rain', 'Rain on glass', 'Muffled, from inside', 1.2, 1.3)
    ],
    presets: [
      {
        key: 'corner',
        label: 'Corner table',
        scene: 'cafe-warm',
        mix: { murmur: 0.5, clinks: 0.3, espresso: 0.15, rain: 0 }
      },
      {
        key: 'busy',
        label: 'Busy morning',
        scene: 'cafe-warm',
        mix: { murmur: 0.8, clinks: 0.5, espresso: 0.4, rain: 0 }
      },
      {
        key: 'rainy',
        label: 'Rainy window',
        scene: 'cafe-rain',
        mix: { murmur: 0.35, clinks: 0.2, espresso: 0.1, rain: 0.6 }
      }
    ]
  },
  noise: {
    label: 'Noise',
    def: 'blend',
    blurb: 'Steady sound that covers distractions. Blend brown, pink and white, then soften it or let it breathe.',
    layers: [
      L('brown', 'Brown', 'Deep and warm', 1.2, 0.6),
      L('pink', 'Pink', 'Balanced, like steady rain', 1.2, 1),
      L('white', 'White', 'Bright and even', 1.2, 0.7),
      P('warmth', 'Warmth', 'Rolls off the highs', 'percent'),
      P('breath', 'Breathing', 'A slow swell in volume', 'percent')
    ],
    presets: [
      {
        key: 'blend',
        label: 'Soft blend',
        scene: 'noise-blend',
        mix: { brown: 0.5, pink: 0.45, white: 0.1, warmth: 0.35, breath: 0.3 }
      },
      {
        key: 'brown',
        label: 'Brown',
        scene: 'noise-brown',
        mix: { brown: 0.8, pink: 0, white: 0, warmth: 0.25, breath: 0 }
      },
      {
        key: 'pink',
        label: 'Pink',
        scene: 'noise-pink',
        mix: { brown: 0, pink: 0.7, white: 0, warmth: 0.15, breath: 0 }
      },
      {
        key: 'white',
        label: 'White',
        scene: 'noise-white',
        mix: { brown: 0, pink: 0, white: 0.55, warmth: 0.2, breath: 0 }
      }
    ]
  },
  binaural: {
    label: 'Binaural beats',
    def: 'alpha',
    blurb:
      'Two slightly different tones, one in each ear. Needs stereo headphones. Research on its effects is mixed, so treat it as a pleasant tone and not a treatment.',
    layers: [
      L('tone', 'Beat tone', 'The two-ear tone pair', 1, 1.5),
      L('pad', 'Pad', 'A soft harmonic bed', 1.1, 1.5),
      L('bed', 'Pink bed', 'A cushion of gentle noise', 1.2, 1.2),
      P('beat', 'Beat', 'Brainwave band', 'beat'),
      P('carrier', 'Pitch', 'Carrier tone', 'carrier')
    ],
    presets: [
      {
        key: 'delta',
        label: 'Delta 2 Hz · deep rest',
        scene: 'bin-delta',
        mix: { tone: 0.6, pad: 0.4, bed: 0.3, beat: 0.034, carrier: 0.25 }
      },
      {
        key: 'theta',
        label: 'Theta 6 Hz · meditation',
        scene: 'bin-theta',
        mix: { tone: 0.6, pad: 0.4, bed: 0.3, beat: 0.172, carrier: 0.3 }
      },
      {
        key: 'alpha',
        label: 'Alpha 10 Hz · calm focus',
        scene: 'bin-alpha',
        mix: { tone: 0.6, pad: 0.4, bed: 0.3, beat: 0.31, carrier: 0.33 }
      },
      {
        key: 'beta',
        label: 'Beta 18 Hz · alert work',
        scene: 'bin-beta',
        mix: { tone: 0.55, pad: 0.35, bed: 0.3, beat: 0.586, carrier: 0.38 }
      }
    ]
  },
  meditation: {
    label: 'Meditation',
    def: 'still',
    blurb: 'A slowly shifting drone, singing bowls, chimes and breath. Nothing hurried.',
    layers: [
      L('drone', 'Drone', 'A slowly shifting chord', 1.1, 1.2),
      L('bowls', 'Singing bowls', 'Struck now and then', 0.7, 1.5),
      L('chimes', 'Chimes', 'Light, high sparkle', 0.7, 1.5),
      L('air', 'Breath of air', 'Soft noise that swells', 1.2, 1.3)
    ],
    presets: [
      {
        key: 'still',
        label: 'Still water',
        scene: 'med-indigo',
        mix: { drone: 0.5, bowls: 0.25, chimes: 0.15, air: 0.3 }
      },
      {
        key: 'temple',
        label: 'Temple bowls',
        scene: 'med-gold',
        mix: { drone: 0.3, bowls: 0.75, chimes: 0.2, air: 0.1 }
      },
      { key: 'deep', label: 'Deep drone', scene: 'med-teal', mix: { drone: 0.8, bowls: 0.1, chimes: 0, air: 0.35 } },
      { key: 'chimes', label: 'Wind chimes', scene: 'med-teal', mix: { drone: 0.2, bowls: 0, chimes: 0.7, air: 0.4 } }
    ]
  },
  clocks: {
    label: 'Clocks and timers',
    def: 'wall',
    blurb:
      'Ticking clocks, flip cards, a pocket watch, a metronome and an hourglass. Steady rhythm that keeps you company without a melody.',
    layers: [
      L('wall', 'Wall clock', 'A soft tick and tock', 1, 1.2),
      L('flip', 'Flip clock', 'Cards flapping over', 1, 1.3),
      L('watch', 'Pocket watch', 'Fine, quick ticks', 1, 1.2),
      L('grand', 'Grandfather clock', 'A deep wooden tock', 1, 1.3),
      L('sand', 'Hourglass', 'Falling sand', 1.2, 1.3),
      L('metro', 'Metronome', 'A steady wood-block beat', 1, 1.2),
      P('tempo', 'Tempo', 'Metronome speed', 'tempo')
    ],
    presets: [
      {
        key: 'wall',
        label: 'Wall clock',
        scene: 'clock-warm',
        mix: { wall: 0.6, flip: 0, watch: 0, grand: 0, sand: 0, metro: 0, tempo: 0.143 }
      },
      {
        key: 'flip',
        label: 'Flip clock',
        scene: 'clock-cool',
        mix: { wall: 0, flip: 0.6, watch: 0, grand: 0, sand: 0, metro: 0, tempo: 0.143 }
      },
      {
        key: 'watch',
        label: 'Pocket watch',
        scene: 'clock-warm',
        mix: { wall: 0, flip: 0, watch: 0.55, grand: 0, sand: 0, metro: 0, tempo: 0.143 }
      },
      {
        key: 'grand',
        label: 'Grandfather clock',
        scene: 'clock-warm',
        mix: { wall: 0, flip: 0, watch: 0, grand: 0.6, sand: 0, metro: 0, tempo: 0.143 }
      },
      {
        key: 'sand',
        label: 'Hourglass',
        scene: 'clock-sand',
        mix: { wall: 0, flip: 0, watch: 0, grand: 0, sand: 0.6, metro: 0, tempo: 0.143 }
      },
      {
        key: 'metro60',
        label: 'Metronome 60',
        scene: 'clock-cool',
        mix: { wall: 0, flip: 0, watch: 0, grand: 0, sand: 0, metro: 0.6, tempo: 0.143 }
      },
      {
        key: 'metro90',
        label: 'Metronome 90',
        scene: 'clock-cool',
        mix: { wall: 0, flip: 0, watch: 0, grand: 0, sand: 0, metro: 0.6, tempo: 0.357 }
      }
    ]
  }
}

/** How the dashboard's sound type picker groups the engines. */
export const SOUNDSCAPE_GROUPS: readonly [string, readonly SoundscapeEngine[]][] = [
  ['Places', ['nature', 'ocean', 'fire', 'cafe']],
  ['Tones and textures', ['noise', 'binaural', 'meditation']],
  ['Rhythm', ['clocks']]
]

/** The synthesized sounds for a phase's end (catalog type `synth-chime`): id, name, and how long it
 *  rings, in seconds. */
export const SYNTH_CHIMES = [
  { id: 'chime', label: 'Soft chime', seconds: 4 },
  { id: 'bowl', label: 'Singing bowl', seconds: 10 },
  { id: 'gong', label: 'Temple gong', seconds: 11 },
  { id: 'bell', label: 'Gentle bell', seconds: 7 },
  { id: 'windchimes', label: 'Wind chimes', seconds: 6 },
  { id: 'marimba', label: 'Marimba', seconds: 3 },
  { id: 'birds', label: 'Morning birds', seconds: 3 }
] as const
export type SynthChimeSound = (typeof SYNTH_CHIMES)[number]['id']
export const SYNTH_CHIME_SOUNDS = SYNTH_CHIMES.map((c) => c.id) as unknown as readonly [
  SynthChimeSound,
  ...SynthChimeSound[]
]

/** A recipe's format: bumped if its shape ever changes, so an older app can tell it can't play one. */
export const RECIPE_VERSION = 1

/** An ambient soundscape's recipe: a preset of an engine, as tuned. */
export interface AmbientRecipe {
  kind: 'ambient'
  v: typeof RECIPE_VERSION
  engine: SoundscapeEngine
  preset: string
  mix: Record<string, number>
  /** Whether levels wander a little over time. */
  drift: boolean
}
/** A synthesized end sound's recipe. */
export interface ChimeRecipe {
  kind: 'chime'
  v: typeof RECIPE_VERSION
  sound: SynthChimeSound
  /** 0..1, its loudness relative to the chime volume. */
  gain: number
}
export type SoundscapeRecipe = AmbientRecipe | ChimeRecipe

/** The default gain of a synthesized end sound. */
export const SYNTH_CHIME_GAIN = 0.8

export const presetOf = (engine: SoundscapeEngine, key: string): SoundscapePreset | undefined =>
  SOUNDSCAPES[engine].presets.find((p) => p.key === key)

/** A preset's recipe as it comes out of the box (what Reset goes back to). */
export function defaultAmbientRecipe(engine: SoundscapeEngine, key: string): AmbientRecipe {
  const preset = presetOf(engine, key)
  if (!preset) throw new Error(`No preset ${engine}/${key}`)
  return { kind: 'ambient', v: RECIPE_VERSION, engine, preset: key, mix: { ...preset.mix }, drift: true }
}
export function defaultChimeRecipe(sound: SynthChimeSound): ChimeRecipe {
  return { kind: 'chime', v: RECIPE_VERSION, sound, gain: SYNTH_CHIME_GAIN }
}

/** A layer's value as the mixer shows it. */
export function formatLayerValue(layer: SoundscapeLayer, v: number): string {
  switch (layer.format) {
    case 'beat':
      return `${(1 + v * 29).toFixed(1)} Hz`
    case 'carrier':
      return `${Math.round(100 + v * 300)} Hz`
    case 'tempo':
      return `${Math.round(40 + v * 140)} BPM`
    default:
      return String(Math.round(v * 100))
  }
}

const isLevel = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1

/** Whether a value is a recipe this version can play: the API checks what an admin saves with it, and
 *  the apps what they read. */
export function isRecipe(value: unknown): value is SoundscapeRecipe {
  if (!value || typeof value !== 'object') return false
  const r = value as Record<string, unknown>
  if (r.v !== RECIPE_VERSION) return false
  if (r.kind === 'chime') {
    return (SYNTH_CHIME_SOUNDS as readonly unknown[]).includes(r.sound) && isLevel(r.gain)
  }
  if (r.kind !== 'ambient') return false
  if (!(SOUNDSCAPE_ENGINES as readonly unknown[]).includes(r.engine) || typeof r.preset !== 'string') return false
  if (typeof r.drift !== 'boolean' || !r.mix || typeof r.mix !== 'object') return false
  const engine = SOUNDSCAPES[r.engine as SoundscapeEngine]
  if (!engine.presets.some((p) => p.key === r.preset)) return false
  const mix = r.mix as Record<string, unknown>
  const keys = Object.keys(mix)
  return keys.length === engine.layers.length && engine.layers.every((l) => isLevel(mix[l.id]))
}
