import { isRecipeType } from '@ekagram/contract/constants'
import {
  SOUNDSCAPES,
  SOUNDSCAPE_ENGINES,
  SOUNDSCAPE_GROUPS,
  SYNTH_CHIMES,
  defaultAmbientRecipe,
  defaultChimeRecipe,
  formatLayerValue,
  presetOf,
  type AmbientRecipe,
  type ChimeRecipe,
  type SoundscapeEngine,
  type SynthChimeSound
} from '@ekagram/contract/soundscapes'
import { SoundscapePlayer, playSynthChime } from '@ekagram/soundscape'
import { SceneRenderer, quietSource } from '@ekagram/soundscape/scene'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router'
import { ApiError, api } from '../api'
import type { Answer } from '../apiTypes'

type AnyItem = Answer<'/admin/catalog'>['items'][number]
type Tier = 'free' | 'pro'

/** A preset's draft: its recipe as tuned here, and its tier, until saved. */
interface Draft {
  recipe: AmbientRecipe
  tier: Tier
}
interface ChimeDraft {
  recipe: ChimeRecipe
  tier: Tier
}

const presetKey = (engine: string, preset: string) => `${engine}/${preset}`

/** Where each preset and end sound sits in the apps' lists: by engine, then as the engine lists them. */
const ambientOrder = (engine: SoundscapeEngine, preset: string) =>
  SOUNDSCAPE_ENGINES.indexOf(engine) * 100 + SOUNDSCAPES[engine].presets.findIndex((p) => p.key === preset)
const chimeOrder = (sound: SynthChimeSound) => SYNTH_CHIMES.findIndex((c) => c.id === sound)

/** Recipes compared by what they hold. */
const same = (a: unknown, b: unknown): boolean => canonical(a) === canonical(b)
const canonical = (v: unknown): string =>
  v && typeof v === 'object'
    ? `{${Object.keys(v)
        .sort()
        .map((k) => `${k}:${canonical((v as Record<string, unknown>)[k])}`)
        .join(',')}}`
    : JSON.stringify(v)

const ambientOf = (item: AnyItem): AmbientRecipe | null => (item.recipe?.kind === 'ambient' ? item.recipe : null)
const chimeOf = (item: AnyItem): ChimeRecipe | null => (item.recipe?.kind === 'chime' ? item.recipe : null)

/** The audio for listening here: made on the first play (a browser starts audio only after a click). */
function useListening() {
  const ref = useRef<{ ctx: AudioContext; player: SoundscapePlayer } | null>(null)
  useEffect(
    () => () => {
      ref.current?.player.dispose()
      void ref.current?.ctx.close()
      ref.current = null
    },
    []
  )
  const ensure = useCallback(() => {
    if (!ref.current) {
      const ctx = new AudioContext({ latencyHint: 'playback' })
      ref.current = { ctx, player: new SoundscapePlayer(ctx) }
    }
    void ref.current.ctx.resume()
    return ref.current
  }, [])
  return { ref, ensure }
}

/**
 * Synthesized soundscapes (#274): each engine's presets, tuned here once for every app. A preset is
 * listened to with its scene while its mix is tuned; Save makes the tuning the one apps play (after a
 * recent password, audited), Free or Pro decides who may choose it, and Publish puts it in the apps.
 */
export function Soundscapes() {
  const [items, setItems] = useState<AnyItem[]>([])
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [engine, setEngine] = useState<SoundscapeEngine>('nature')
  const [preset, setPreset] = useState(SOUNDSCAPES.nature.def)
  /** Unsaved changes, by preset. */
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const [chimeDrafts, setChimeDrafts] = useState<Partial<Record<SynthChimeSound, ChimeDraft>>>({})
  const [playing, setPlaying] = useState(false)
  const [volume, setVolume] = useState(0.7)
  const audio = useListening()

  const load = useCallback(async () => {
    try {
      const all = (await api.get<{ items: AnyItem[] }>('/admin/catalog')).items
      setItems(all.filter((i) => isRecipeType(i.type)))
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Couldn’t load the soundscapes.')
    }
  }, [])
  useEffect(() => {
    void load()
  }, [load])

  const run = async (key: string, done: string | null, action: () => Promise<unknown>) => {
    setBusy(key)
    setError(null)
    setNotice(null)
    try {
      await action()
      if (done) setNotice(done)
      await load()
      return true
    } catch (err) {
      if (!(err instanceof ApiError && err.code === 'step_up_required')) {
        setError(err instanceof ApiError || err instanceof Error ? err.message : 'That didn’t work. Try again.')
      }
      return false
    } finally {
      setBusy(null)
    }
  }

  const itemFor = (e: SoundscapeEngine, p: string) =>
    items.find((i) => {
      const r = ambientOf(i)
      return r?.engine === e && r.preset === p
    })
  const chimeItemFor = (sound: SynthChimeSound) => items.find((i) => chimeOf(i)?.sound === sound)

  /** What's saved for a preset: its item's recipe and tier, or the defaults before it has an item. */
  const savedOf = (e: SoundscapeEngine, p: string): Draft => {
    const item = itemFor(e, p)
    const recipe = item && ambientOf(item)
    return recipe ? { recipe, tier: item.tier } : { recipe: defaultAmbientRecipe(e, p), tier: 'free' }
  }
  const draftOf = (e: SoundscapeEngine, p: string) => drafts[presetKey(e, p)] ?? savedOf(e, p)
  const dirty = (e: SoundscapeEngine, p: string) => {
    const d = drafts[presetKey(e, p)]
    return !!d && !same(d, savedOf(e, p))
  }

  const def = SOUNDSCAPES[engine]
  const item = itemFor(engine, preset)
  const draft = draftOf(engine, preset)
  const isDirty = dirty(engine, preset)
  const atDefault = same(draft.recipe, defaultAmbientRecipe(engine, preset))
  const scene = presetOf(engine, preset)?.scene ?? 'dawn'

  // The scene follows the mix being tuned (and the sound, once it plays).
  const draftRef = useRef(draft)
  draftRef.current = draft
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const rendererRef = useRef<SceneRenderer | null>(null)
  useEffect(() => {
    const renderer = new SceneRenderer(canvasRef.current!)
    renderer.attach(quietSource((id) => draftRef.current.recipe.mix[id] ?? 0))
    rendererRef.current = renderer
    return () => renderer.dispose()
  }, [])
  useEffect(() => {
    rendererRef.current?.show(engine, scene)
  }, [engine, scene])
  useEffect(() => {
    rendererRef.current?.still()
  }, [draft])

  // What plays is the draft: another preset loads it, a moved slider changes its layer (below).
  useEffect(() => {
    audio.ref.current?.player.load(draftRef.current.recipe)
  }, [engine, preset, audio.ref])
  useEffect(() => {
    audio.ref.current?.player.setVolume(volume)
  }, [volume, audio.ref])

  const togglePlay = () => {
    const { player } = audio.ensure()
    if (player.playing) {
      player.stop()
      setPlaying(false)
      return
    }
    player.load(draft.recipe)
    player.setVolume(volume)
    player.play()
    rendererRef.current?.attach(player)
    setPlaying(true)
  }

  const change = (next: Partial<Draft>) =>
    setDrafts((all) => ({ ...all, [presetKey(engine, preset)]: { ...draftOf(engine, preset), ...next } }))
  const setLevel = (id: string, v: number) => {
    change({ recipe: { ...draft.recipe, mix: { ...draft.recipe.mix, [id]: v } } })
    audio.ref.current?.player.setLevel(id, v)
  }
  const setDrift = (on: boolean) => {
    change({ recipe: { ...draft.recipe, drift: on } })
    audio.ref.current?.player.setDrift(on)
  }
  const pickEngine = (e: SoundscapeEngine) => {
    setEngine(e)
    setPreset(SOUNDSCAPES[e].def)
  }
  /** A whole new mix (Reset, Revert): heard at once. */
  const replace = (recipe: AmbientRecipe) => audio.ref.current?.player.load(recipe)
  const forget = (key: string) =>
    setDrafts((all) => {
      const next = { ...all }
      delete next[key]
      return next
    })

  const save = () => {
    const key = presetKey(engine, preset)
    const label = presetOf(engine, preset)?.label ?? preset
    const body = (base?: AnyItem) => ({
      type: 'soundscape',
      name: base?.name ?? label,
      category: base?.category ?? def.label,
      tier: draft.tier,
      sortOrder: base?.sortOrder ?? ambientOrder(engine, preset),
      recipe: draft.recipe
    })
    void run(
      key,
      item ? `${item.name} saved. Apps play the new tuning within a few minutes.` : `${label} added, as a draft.`,
      () =>
        item ? api.send('PUT', `/admin/catalog/${item.id}`, body(item)) : api.send('POST', '/admin/catalog', body())
    ).then((ok) => {
      if (ok) forget(key)
    })
  }

  /** Every preset and end sound that has no item yet, added as drafts with their defaults. */
  const missing = [
    ...SOUNDSCAPE_ENGINES.flatMap((e) =>
      SOUNDSCAPES[e].presets.filter((p) => !itemFor(e, p.key)).map((p) => ({ e, p }))
    ),
    ...SYNTH_CHIMES.filter((c) => !chimeItemFor(c.id)).map((c) => ({ c }))
  ]
  const addMissing = () =>
    run('missing', `Added ${missing.length} as drafts. Tune each, then publish it.`, async () => {
      for (const m of missing) {
        if ('c' in m) {
          await api.send('POST', '/admin/catalog', {
            type: 'synth-chime',
            name: m.c.label,
            category: 'End sounds',
            tier: 'free',
            sortOrder: chimeOrder(m.c.id),
            recipe: defaultChimeRecipe(m.c.id)
          })
        } else {
          await api.send('POST', '/admin/catalog', {
            type: 'soundscape',
            name: m.p.label,
            category: SOUNDSCAPES[m.e].label,
            tier: 'free',
            sortOrder: ambientOrder(m.e, m.p.key),
            recipe: defaultAmbientRecipe(m.e, m.p.key)
          })
        }
      }
    })

  const publish = (target: AnyItem) =>
    run(
      target.id,
      target.published ? `${target.name} unpublished.` : `${target.name} published. Apps get it within a few minutes.`,
      () => api.send('PUT', `/admin/catalog/${target.id}/published`, { published: !target.published })
    )

  const publishedCount = useMemo(() => items.filter((i) => i.published).length, [items])

  return (
    <section className="ss">
      <div className="ss-head">
        <div>
          <h1>Soundscapes</h1>
          <p className="admin-muted ss-blurb">{def.blurb}</p>
        </div>
        <label className="admin-field ss-pick">
          Sound type
          <select value={engine} onChange={(e) => pickEngine(e.target.value as SoundscapeEngine)}>
            {SOUNDSCAPE_GROUPS.map(([group, engines]) => (
              <optgroup key={group} label={group}>
                {engines.map((k) => (
                  <option key={k} value={k}>
                    {SOUNDSCAPES[k].label}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
      </div>

      <p className="admin-muted">
        Synthesized in each app as it plays, from the mix saved here. {publishedCount} published. Every change asks for
        a recent password and is in the <Link to="/audit">audit log</Link>.
      </p>
      {missing.length > 0 && (
        <div className="admin-row ss-missing">
          <span>
            {missing.length} {missing.length === 1 ? 'sound isn’t' : 'sounds aren’t'} in the catalog yet.
          </span>
          <button className="admin-btn" disabled={busy !== null} onClick={() => void addMissing()}>
            Add them as drafts
          </button>
        </div>
      )}
      {error && (
        <p className="admin-error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="admin-notice" role="status">
          {notice}
        </p>
      )}

      <div className="ss-scene">
        <canvas ref={canvasRef} role="img" aria-label={`The ${presetOf(engine, preset)?.label ?? ''} scene`} />
        <div className="ss-scene-ui">
          <button className="ss-play" onClick={togglePlay} aria-label={playing ? 'Pause' : 'Listen'}>
            {playing ? (
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <rect x="5.5" y="4" width="4.5" height="16" rx="1.2" />
                <rect x="14" y="4" width="4.5" height="16" rx="1.2" />
              </svg>
            ) : (
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M7 4.5v15a1 1 0 0 0 1.5.86l12-7.5a1 1 0 0 0 0-1.72l-12-7.5A1 1 0 0 0 7 4.5z" />
              </svg>
            )}
          </button>
          <div className="ss-now">
            <b>{item?.name ?? presetOf(engine, preset)?.label}</b>
            <span>{playing ? 'Playing' : 'Paused'}</span>
          </div>
        </div>
      </div>

      <div className="ss-presets" role="group" aria-label="Presets">
        {def.presets.map((p) => {
          const it = itemFor(engine, p.key)
          const t = draftOf(engine, p.key).tier
          return (
            <button
              key={p.key}
              className="ss-chip"
              aria-pressed={p.key === preset}
              onClick={() => setPreset(p.key)}
              title={it ? (it.published ? 'Published' : 'Draft') : 'Not in the catalog yet'}
            >
              <span className={`ss-dot ${it?.published ? 'on' : it ? 'draft' : ''}`} aria-hidden="true" />
              {p.label}
              {t === 'pro' && <span className="ss-pro">Pro</span>}
              {dirty(engine, p.key) && <span aria-label="unsaved">•</span>}
            </button>
          )
        })}
      </div>

      <div className="ss-panels">
        <section className="ss-panel" aria-labelledby="ss-mix">
          <div className="ss-panel-head">
            <h2 id="ss-mix">Mix</h2>
            <button
              className="admin-btn"
              disabled={atDefault}
              onClick={() => {
                const recipe = defaultAmbientRecipe(engine, preset)
                change({ recipe })
                replace(recipe)
              }}
              title="Back to this preset’s levels as it came out of the box (not saved yet)"
            >
              Reset to default
            </button>
          </div>
          {def.layers.map((l) => {
            const v = draft.recipe.mix[l.id] ?? 0
            return (
              <div className="ss-row" key={l.id}>
                <label htmlFor={`lv-${l.id}`}>
                  <span className="ss-nm">{l.name}</span>
                  <span className="ss-hint">{l.hint}</span>
                </label>
                <input
                  id={`lv-${l.id}`}
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  value={Math.round(v * 100)}
                  style={{ ['--range-progress' as string]: `${v * 100}%` }}
                  onChange={(e) => setLevel(l.id, Number(e.target.value) / 100)}
                />
                <output htmlFor={`lv-${l.id}`}>{formatLayerValue(l, v)}</output>
              </div>
            )
          })}
          <div className="ss-row">
            <label htmlFor="ss-volume">
              <span className="ss-nm">Listening volume</span>
              <span className="ss-hint">Here only: apps use each person’s own volume</span>
            </label>
            <input
              id="ss-volume"
              type="range"
              min={0}
              max={100}
              value={Math.round(volume * 100)}
              style={{ ['--range-progress' as string]: `${volume * 100}%` }}
              onChange={(e) => setVolume(Number(e.target.value) / 100)}
            />
            <output htmlFor="ss-volume">{Math.round(volume * 100)}</output>
          </div>
        </section>

        <section className="ss-panel ss-settings" aria-labelledby="ss-preset">
          <h2 id="ss-preset">{presetOf(engine, preset)?.label}</h2>
          <div className="ss-field">
            <span className="ss-nm" id="ss-tier">
              Who can choose it
            </span>
            <div className="admin-segmented" role="group" aria-labelledby="ss-tier">
              {(['free', 'pro'] as const).map((t) => (
                <button key={t} className={draft.tier === t ? 'active' : ''} onClick={() => change({ tier: t })}>
                  {t === 'free' ? 'Free: everyone' : 'Pro: subscription required'}
                </button>
              ))}
            </div>
            <span className="ss-hint">
              Without Pro, a Pro soundscape is listed with a crown and can be heard for 30 seconds, not chosen.
            </span>
          </div>
          <label className="ss-switch">
            <span>
              <span className="ss-nm">Let the mix drift</span>
              <span className="ss-hint">Levels wander a little over time, so the place feels alive.</span>
            </span>
            <input type="checkbox" checked={draft.recipe.drift} onChange={(e) => setDrift(e.target.checked)} />
          </label>
          <div className="ss-status">
            {item ? (
              <span>
                {item.published ? 'Published' : 'Draft'} · version {item.version}
              </span>
            ) : (
              <span className="admin-muted">Not in the catalog yet</span>
            )}
            {isDirty && <span className="admin-badge-warn">Unsaved changes</span>}
          </div>
          <div className="admin-actions ss-actions">
            <button
              className="admin-btn"
              disabled={!isDirty}
              onClick={() => {
                forget(presetKey(engine, preset))
                replace(savedOf(engine, preset).recipe)
              }}
              title="Back to what’s saved"
            >
              Revert
            </button>
            <button
              className="admin-btn admin-btn-primary"
              disabled={busy !== null || (!!item && !isDirty)}
              onClick={save}
            >
              {item ? 'Save' : 'Add as draft'}
            </button>
            {item && (
              <button
                className={`admin-btn${item.published ? '' : ' admin-btn-primary'}`}
                disabled={busy !== null || isDirty}
                title={isDirty ? 'Save or revert first' : undefined}
                onClick={() => void publish(item)}
              >
                {item.published ? 'Unpublish' : 'Publish'}
              </button>
            )}
          </div>
        </section>
      </div>

      <EndSounds
        itemFor={chimeItemFor}
        drafts={chimeDrafts}
        setDrafts={setChimeDrafts}
        busy={busy}
        run={run}
        publish={publish}
        preview={(sound, gain) => {
          const { ctx } = audio.ensure()
          playSynthChime(ctx, ctx.destination, sound, gain * volume)
        }}
      />
    </section>
  )
}

function EndSounds({
  itemFor,
  drafts,
  setDrafts,
  busy,
  run,
  publish,
  preview
}: {
  itemFor: (sound: SynthChimeSound) => AnyItem | undefined
  drafts: Partial<Record<SynthChimeSound, ChimeDraft>>
  setDrafts: (
    f: (all: Partial<Record<SynthChimeSound, ChimeDraft>>) => Partial<Record<SynthChimeSound, ChimeDraft>>
  ) => void
  busy: string | null
  run: (key: string, done: string | null, action: () => Promise<unknown>) => Promise<boolean>
  publish: (item: AnyItem) => Promise<boolean>
  preview: (sound: SynthChimeSound, gain: number) => void
}) {
  const savedOf = (sound: SynthChimeSound): ChimeDraft => {
    const item = itemFor(sound)
    const recipe = item && chimeOf(item)
    return recipe ? { recipe, tier: item.tier } : { recipe: defaultChimeRecipe(sound), tier: 'free' }
  }
  const draftOf = (sound: SynthChimeSound) => drafts[sound] ?? savedOf(sound)
  const change = (sound: SynthChimeSound, next: Partial<ChimeDraft>) =>
    setDrafts((all) => ({ ...all, [sound]: { ...draftOf(sound), ...next } }))
  const forget = (sound: SynthChimeSound) =>
    setDrafts((all) => {
      const next = { ...all }
      delete next[sound]
      return next
    })

  return (
    <section className="ss-panel ss-end" aria-labelledby="ss-end">
      <h2 id="ss-end">End sounds</h2>
      <p className="admin-muted">Synthesized sounds for the end of a focus session or a break, beside the chimes.</p>
      <table className="admin-table">
        <thead>
          <tr>
            <th>Sound</th>
            <th>Loudness</th>
            <th>Who can choose it</th>
            <th>Status</th>
            <th aria-label="Actions" />
          </tr>
        </thead>
        <tbody>
          {SYNTH_CHIMES.map((c) => {
            const item = itemFor(c.id)
            const d = draftOf(c.id)
            const isDirty = !!drafts[c.id] && !same(drafts[c.id], savedOf(c.id))
            const save = () =>
              void run(c.id, item ? `${item.name} saved.` : `${c.label} added, as a draft.`, () => {
                const body = {
                  type: 'synth-chime',
                  name: item?.name ?? c.label,
                  category: item?.category ?? 'End sounds',
                  tier: d.tier,
                  sortOrder: item?.sortOrder ?? chimeOrder(c.id),
                  recipe: d.recipe
                }
                return item
                  ? api.send('PUT', `/admin/catalog/${item.id}`, body)
                  : api.send('POST', '/admin/catalog', body)
              }).then((ok) => {
                if (ok) forget(c.id)
              })
            return (
              <tr key={c.id}>
                <td>
                  <div className="admin-inline">
                    <button
                      className="admin-btn"
                      onClick={() => preview(c.id, d.recipe.gain)}
                      aria-label={`Play ${c.label}`}
                    >
                      ▶
                    </button>
                    {item?.name ?? c.label}
                  </div>
                </td>
                <td>
                  <div className="admin-inline">
                    <input
                      type="range"
                      min={0}
                      max={100}
                      aria-label={`${c.label} loudness`}
                      value={Math.round(d.recipe.gain * 100)}
                      style={{ ['--range-progress' as string]: `${d.recipe.gain * 100}%` }}
                      onChange={(e) => change(c.id, { recipe: { ...d.recipe, gain: Number(e.target.value) / 100 } })}
                    />
                    <button
                      className="admin-btn"
                      disabled={same(d.recipe, defaultChimeRecipe(c.id))}
                      onClick={() => change(c.id, { recipe: defaultChimeRecipe(c.id) })}
                    >
                      Reset
                    </button>
                  </div>
                </td>
                <td>
                  <div className="admin-segmented" role="group" aria-label={`Who can choose ${c.label}`}>
                    {(['free', 'pro'] as const).map((t) => (
                      <button
                        key={t}
                        className={d.tier === t ? 'active' : ''}
                        onClick={() => change(c.id, { tier: t })}
                      >
                        {t === 'free' ? 'Free' : 'Pro'}
                      </button>
                    ))}
                  </div>
                </td>
                <td>
                  {item ? item.published ? 'Published' : 'Draft' : <span className="admin-muted">Not added</span>}
                  {isDirty && <span className="admin-badge-warn"> · unsaved</span>}
                </td>
                <td>
                  <div className="admin-actions">
                    <button
                      className="admin-btn admin-btn-primary"
                      disabled={busy !== null || (!!item && !isDirty)}
                      onClick={save}
                    >
                      {item ? 'Save' : 'Add'}
                    </button>
                    {item && (
                      <button
                        className="admin-btn"
                        disabled={busy !== null || isDirty}
                        onClick={() => void publish(item)}
                      >
                        {item.published ? 'Unpublish' : 'Publish'}
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </section>
  )
}
