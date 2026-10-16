/** A scene's palette: sky, three ridges, trees, water, mist, leaves, and its sun or moon (alpha 0: none). */
interface SceneDef {
  sky0: string
  sky1: string
  r: [string, string, string]
  tree: string
  water: string
  mist: string
  leaf: string
  orb: string
  glow: string
  orbA: number
  orbX: number
  orbY: number
  orbR: number
}

const S = (
  sky0: string,
  sky1: string,
  r0: string,
  r1: string,
  r2: string,
  tree: string,
  water: string,
  mist: string,
  leaf: string,
  orb: string,
  glow: string,
  orbA: number,
  orbX: number,
  orbY: number,
  orbR: number
): SceneDef => ({ sky0, sky1, r: [r0, r1, r2], tree, water, mist, leaf, orb, glow, orbA, orbX, orbY, orbR })

/** Every preset's scene (`SoundscapePreset.scene`). */
// prettier-ignore
export const SCENES: Record<string, SceneDef> = {
  dawn: S('#cfe0d8', '#f6dfb8', '#a9c2b0', '#86a994', '#5d8473', '#26453c', '#c9d8cf', '#fff4dc', '#c98a3a', '#fff1c6', '#ffe2a8', 0.9, 0.72, 0.42, 0.07),
  day: S('#b9d8e6', '#eaf2e4', '#a8c6b4', '#84aa94', '#568670', '#1f4a3b', '#a9cfd4', '#ffffff', '#8fa94a', '#fffbe8', '#fff7d0', 0.85, 0.78, 0.2, 0.06),
  rain: S('#7f9298', '#b9c5c3', '#93a6a4', '#738b89', '#546d6c', '#26403f', '#8fa6a8', '#dfe8e6', '#7f9a5a', '#ffffff', '#ffffff', 0, 0.5, 0.2, 0.05),
  night: S('#0d1a2b', '#274055', '#1f3646', '#182c38', '#112229', '#050e11', '#1b3342', '#6f8ea6', '#4d6a58', '#eef3ff', '#9db8d8', 0.95, 0.2, 0.22, 0.045),
  mist: S('#d6e1dd', '#eef1ea', '#bccdc4', '#a1b9ad', '#7e9a8c', '#3d5b4e', '#c3d4d0', '#ffffff', '#a3a96a', '#ffffff', '#ffffff', 0.5, 0.5, 0.3, 0.08),
  'sea-day': S('#a9d3e8', '#e8f3f1', '#a8c6b4', '#84aa94', '#568670', '#e2d3b0', '#3f8fa0', '#ffffff', '#8fa94a', '#fffbe8', '#fff7d0', 0.85, 0.74, 0.2, 0.06),
  'sea-dusk': S('#3b3f6b', '#f0a77a', '#a9c2b0', '#86a994', '#5d8473', '#5b4a44', '#2b4a6a', '#ffd9bf', '#c98a3a', '#ffd9a0', '#ffb080', 0.95, 0.3, 0.42, 0.07),
  'sea-storm': S('#59666e', '#9aa8ab', '#93a6a4', '#738b89', '#546d6c', '#8d8575', '#4b6670', '#e0e8e8', '#7f9a5a', '#ffffff', '#ffffff', 0, 0.5, 0.2, 0.05),
  'sea-night': S('#0a1424', '#1f3a52', '#1f3646', '#182c38', '#112229', '#2a2d33', '#10263a', '#8fb0cc', '#4d6a58', '#eef3ff', '#9db8d8', 0.95, 0.25, 0.2, 0.045),
  hearth: S('#150b07', '#2e170c', '#2a3a4f', '#7d4624', '#4d2a16', '#1d120b', '#3a2518', '#ffd9a0', '#c98a3a', '#ffb25a', '#ff9a3c', 0, 0.5, 0.5, 0.05),
  'hearth-night': S('#0c0b10', '#1c1410', '#111a26', '#7d4624', '#4d2a16', '#140d09', '#3a2518', '#ffd9a0', '#c98a3a', '#ffb25a', '#ff8a3a', 0, 0.5, 0.5, 0.05),
  'cafe-warm': S('#2a1a12', '#4a2e1c', '#e8a54f', '#ffcb85', '#c9733a', '#1a100b', '#3a2518', '#f3e6d3', '#c98a3a', '#ffb25a', '#ffd89a', 0, 0.5, 0.5, 0.05),
  'cafe-rain': S('#161e2a', '#2f3b4b', '#ffc477', '#8fb0d0', '#ffdcaa', '#0e131b', '#222c3a', '#e6eef6', '#c98a3a', '#ffb25a', '#ffd9a0', 0, 0.5, 0.5, 0.05),
  'noise-brown': S('#1d1410', '#3b2a1f', '#8a5f42', '#6b4a34', '#4a3224', '#000000', '#000000', '#ffffff', '#000000', '#ffffff', '#c99a70', 0, 0.5, 0.5, 0.05),
  'noise-pink': S('#2a1822', '#4a2a3c', '#8f4d6b', '#c77a9a', '#e0a0b8', '#000000', '#000000', '#ffffff', '#000000', '#ffffff', '#e0a0b8', 0, 0.5, 0.5, 0.05),
  'noise-white': S('#e9edf2', '#ffffff', '#a9b8c8', '#c5d0dc', '#dfe6ee', '#000000', '#000000', '#ffffff', '#000000', '#ffffff', '#ffffff', 0, 0.5, 0.5, 0.05),
  'noise-blend': S('#1b2330', '#2f3e52', '#6f8aa6', '#8fa6bd', '#b8c9d9', '#000000', '#000000', '#ffffff', '#000000', '#ffffff', '#b8c9d9', 0, 0.5, 0.5, 0.05),
  'bin-delta': S('#0a0e1f', '#1a1f45', '#3b3f8f', '#5a5fc0', '#8a90e0', '#000000', '#000000', '#ffffff', '#000000', '#c9ceff', '#8a90e0', 0.9, 0.5, 0.5, 0.05),
  'bin-theta': S('#0f1030', '#2a1b4d', '#5a3fa0', '#8a6ad8', '#c4a8ff', '#000000', '#000000', '#ffffff', '#000000', '#e6d9ff', '#b99aff', 0.9, 0.5, 0.5, 0.05),
  'bin-alpha': S('#071a1f', '#0f3a40', '#217a78', '#3fb0a8', '#8fe3d6', '#000000', '#000000', '#ffffff', '#000000', '#d9fff7', '#7fe0d0', 0.9, 0.5, 0.5, 0.05),
  'bin-beta': S('#1c1208', '#3d2a12', '#9a6a22', '#d99a3a', '#ffd27a', '#000000', '#000000', '#ffffff', '#000000', '#fff0c4', '#ffc866', 0.9, 0.5, 0.5, 0.05),
  'med-indigo': S('#120f2a', '#2b2150', '#5a3fa0', '#8a6ad8', '#c4a8ff', '#000000', '#000000', '#ffffff', '#000000', '#f1e6ff', '#c9a8ff', 0.9, 0.5, 0.5, 0.05),
  'med-gold': S('#1d1408', '#46301a', '#9a6a22', '#d99a3a', '#ffd27a', '#000000', '#000000', '#ffffff', '#000000', '#fff0c4', '#ffd27a', 0.9, 0.5, 0.5, 0.05),
  'med-teal': S('#07161a', '#123238', '#217a78', '#3fb0a8', '#8fe3d6', '#000000', '#000000', '#ffffff', '#000000', '#e0fff9', '#8fe3d6', 0.9, 0.5, 0.5, 0.05),
  'clock-warm': S('#1c1410', '#33241a', '#eadfca', '#c9a063', '#2b1e16', '#140d09', '#000000', '#ffffff', '#000000', '#ffd89a', '#ffd89a', 0, 0.5, 0.5, 0.05),
  'clock-cool': S('#0f161d', '#1d2a38', '#dfe8ef', '#8fb0cc', '#233344', '#0a0f14', '#000000', '#ffffff', '#000000', '#9fc4e8', '#9fc4e8', 0, 0.5, 0.5, 0.05),
  'clock-sand': S('#241a10', '#3f2c18', '#efe2c4', '#d9a35a', '#3a2a1a', '#140d09', '#000000', '#ffffff', '#000000', '#ffcf8a', '#ffcf8a', 0, 0.5, 0.5, 0.05)
}

export type RGB = [number, number, number]

/** A palette as numbers, so one can ease into another. */
export interface Colors {
  sky0: RGB
  sky1: RGB
  r0: RGB
  r1: RGB
  r2: RGB
  tree: RGB
  water: RGB
  mist: RGB
  leaf: RGB
  orb: RGB
  glow: RGB
  orbA: number
  orbX: number
  orbY: number
  orbR: number
}

const hex = (h: string): RGB => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)]

export function sceneColors(key: string): Colors {
  const d = SCENES[key] ?? SCENES.dawn!
  return {
    sky0: hex(d.sky0),
    sky1: hex(d.sky1),
    r0: hex(d.r[0]),
    r1: hex(d.r[1]),
    r2: hex(d.r[2]),
    tree: hex(d.tree),
    water: hex(d.water),
    mist: hex(d.mist),
    leaf: hex(d.leaf),
    orb: hex(d.orb),
    glow: hex(d.glow),
    orbA: d.orbA,
    orbX: d.orbX,
    orbY: d.orbY,
    orbR: d.orbR
  }
}

export function copyColors(c: Colors): Colors {
  const out = { ...c }
  for (const k of Object.keys(out) as (keyof Colors)[]) {
    const v = out[k]
    if (Array.isArray(v)) (out as Record<string, unknown>)[k] = [...v]
  }
  return out
}

/** Eases `cur` a step `k` (0..1) towards `tgt`. */
export function mixColors(cur: Colors, tgt: Colors, k: number): void {
  for (const key of Object.keys(tgt) as (keyof Colors)[]) {
    const b = tgt[key]
    const a = cur[key]
    if (Array.isArray(b) && Array.isArray(a)) {
      for (let i = 0; i < 3; i++) a[i] = a[i]! + (b[i]! - a[i]!) * k
    } else if (typeof b === 'number' && typeof a === 'number') {
      ;(cur as unknown as Record<string, number>)[key] = a + (b - a) * k
    }
  }
}

export const rgb = (c: RGB, a = 1) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`
