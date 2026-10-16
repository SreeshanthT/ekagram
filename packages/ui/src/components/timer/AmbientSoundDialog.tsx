import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { Settings, SoundChoice } from '@ekagram/contract'
import { SETTINGS_LIMITS, type CatalogEntry } from '@ekagram/contract/constants'
import { useModalDialog } from '../../hooks/useModalDialog'
import { useAmbientLoop } from '../../hooks/useAmbientLoop'
import { useSoundscape } from '../../hooks/useSoundscape'
import type { AmbientRecipe } from '@ekagram/contract/soundscapes'
import { PRO_PREVIEW_MS, ambientRecipeOf } from '../../state/soundscapes'
import { AMBIENT_SOUND_URLS } from '../../assets/sounds'
import { useCatalogImage, useCatalogStore, useProCatalog, usable } from '../../state/catalogStore'
import {
  BUNDLED_AMBIENT,
  CATALOG_PREFIX,
  ambientPatch,
  ambientValue,
  isAmbientItem,
  useAmbientPreview
} from '../../state/ambientChoice'
import { CheckIcon, CrownIcon, MusicNoteIcon, MusicNoteOffIcon, SoundWaveIcon } from '../shared/icons'
import './ambientSoundDialog.css'

const BUNDLED_LABEL_KEYS: Record<SoundChoice, string> = {
  none: 'settings.ambientOptions.none',
  tick: 'settings.ambientOptions.tick',
  rain: 'settings.ambientOptions.rain',
  'white-noise': 'settings.ambientOptions.whiteNoise'
}

/** A bundled sound's picture: drawn here, so it's there offline and on first run. */
function BundledArt({ sound }: { sound: SoundChoice }) {
  if (sound === 'none') {
    return (
      <span className="sound-art sound-art-none">
        <MusicNoteOffIcon />
      </span>
    )
  }
  return (
    <span className={`sound-art sound-art-${sound}`}>
      <svg viewBox="0 0 36 36" aria-hidden="true">
        {sound === 'tick' && (
          <g fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
            <circle cx="18" cy="18" r="10" />
            <path d="M18 11.5V18l4 2.5" />
          </g>
        )}
        {sound === 'rain' && (
          <g fill="currentColor">
            <path d="M12 9c2.4 3.3 3.6 5.6 3.6 7.1a3.6 3.6 0 0 1-7.2 0c0-1.5 1.2-3.8 3.6-7.1z" />
            <path d="M24 13c2.4 3.3 3.6 5.6 3.6 7.1a3.6 3.6 0 0 1-7.2 0c0-1.5 1.2-3.8 3.6-7.1z" />
            <path d="M16 21c1.8 2.5 2.7 4.2 2.7 5.3a2.7 2.7 0 0 1-5.4 0c0-1.1.9-2.8 2.7-5.3z" />
          </g>
        )}
        {sound === 'white-noise' && (
          <path
            d="M7 18h3l2-6 3 12 3-15 3 15 3-9 2 3h3"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}
      </svg>
    </span>
  )
}

/** A catalog sound's picture, once it's had; a note until then (or when it has none). */
function CatalogArt({ item }: { item: CatalogEntry }) {
  const url = useCatalogImage(item)
  return url ? (
    <img className="sound-art" src={url} alt="" />
  ) : (
    <span className="sound-art sound-art-catalog">
      <MusicNoteIcon />
    </span>
  )
}

/** A soundscape's picture (#274): drawn, tinted for its engine. */
function SoundscapeArt({ recipe }: { recipe: AmbientRecipe }) {
  return (
    <span className={`sound-art sound-art-scape sound-art-scape-${recipe.engine}`}>
      <SoundWaveIcon />
    </span>
  )
}

interface Row {
  value: string
  name: string
  item?: CatalogEntry
  /** A soundscape's recipe: synthesized, so it can always be heard (for 30 seconds without Pro). */
  recipe?: AmbientRecipe
  locked: boolean
}

/** Whether a row can be listened to here. */
const audible = (row: Row) => row.value !== 'none' && (!row.locked || !!row.item?.hasPreview || !!row.recipe)

interface AmbientSoundDialogProps {
  settings: Settings
  onCancel: () => void
  onConfirm: (changes: Pick<Settings, 'ambientSound' | 'ambientCatalogItem' | 'ambientVolume'>) => void
}

/**
 * The timer screen's sound picker: the bundled ambient sounds and the catalog's, each with its
 * picture, to listen to before choosing, with the volume. Pro sounds are listed for everyone, with a
 * crown: without Pro, one can be heard (its preview) but not chosen. Nothing changes until OK.
 */
export function AmbientSoundDialog({ settings, onCancel, onConfirm }: AmbientSoundDialogProps) {
  const { t } = useTranslation()
  const panelRef = useModalDialog<HTMLDivElement>(onCancel)
  const catalog = useCatalogStore((s) => s.items)
  const proCatalog = useProCatalog()

  const [draft, setDraft] = useState(() => ambientValue(settings, catalog, proCatalog))
  const [volume, setVolume] = useState(settings.ambientVolume)
  /** The row being listened to, if any. */
  const [listening, setListening] = useState<string | null>(null)
  /** A Pro row tapped without Pro: said why it isn't chosen. */
  const [lockedTapped, setLockedTapped] = useState<Row | null>(null)

  const rows = useMemo<Row[]>(
    () => [
      ...BUNDLED_AMBIENT.map((sound) => ({ value: sound, name: t(BUNDLED_LABEL_KEYS[sound]), locked: false })),
      ...catalog.filter(isAmbientItem).map((item) => ({
        value: `${CATALOG_PREFIX}${item.id}`,
        name: item.name,
        item,
        recipe: ambientRecipeOf(item) ?? undefined,
        locked: !usable(item, proCatalog)
      }))
    ],
    [catalog, proCatalog, t]
  )

  // The timer's own ambient sound waits while this one plays previews.
  const setPreviewOpen = useAmbientPreview((s) => s.setOpen)
  useEffect(() => {
    setPreviewOpen(true)
    return () => setPreviewOpen(false)
  }, [setPreviewOpen])

  // What's listened to: a bundled sound's file, a catalog sound's (its preview, when it's Pro's and
  // this account hasn't Pro).
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const listenedRow = rows.find((r) => r.value === listening)
  useEffect(() => {
    setPreviewUrl(null)
    if (!listenedRow || listenedRow.value === 'none' || listenedRow.recipe) return
    if (!listenedRow.item) {
      setPreviewUrl(AMBIENT_SOUND_URLS[listenedRow.value as Exclude<SoundChoice, 'none'>])
      return
    }
    let live = true
    void useCatalogStore
      .getState()
      .urlFor(listenedRow.item, listenedRow.locked ? 'preview' : 'file')
      .then((url) => {
        if (live) setPreviewUrl(url)
      })
    return () => {
      live = false
    }
    // A row's identity is its value (and whether it's locked).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listening, listenedRow?.locked, listenedRow?.item?.version])
  const preview = useAmbientLoop(previewUrl, { volume, trimEdges: !!listenedRow?.item })
  useEffect(() => {
    if (previewUrl) preview.play()
    else preview.stop()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewUrl])
  // A soundscape is synthesized here: heard at once, and without Pro for 30 seconds of a Pro one.
  const scapeRecipe = listenedRow?.recipe ?? null
  const scapePreview = useSoundscape(scapeRecipe, volume)
  const scapeLocked = !!listenedRow?.recipe && listenedRow.locked
  useEffect(() => {
    if (!scapeRecipe) {
      scapePreview.stop()
      return
    }
    scapePreview.play()
    if (!scapeLocked) return
    const timer = setTimeout(() => setListening(null), PRO_PREVIEW_MS)
    return () => clearTimeout(timer)
    // A row's identity is its value.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listening, scapeLocked])

  const choose = (row: Row) => {
    if (row.locked) {
      setLockedTapped(row)
      setListening(audible(row) ? row.value : null)
      return
    }
    setLockedTapped(null)
    setDraft(row.value)
    setListening(row.value === 'none' ? null : row.value)
  }
  /** The speaker: listens (or stops) without choosing. */
  const toggleListening = (row: Row) => {
    if (listening === row.value) {
      setListening(null)
      return
    }
    setLockedTapped(row.locked ? row : null)
    setListening(row.value)
  }

  const confirm = () => onConfirm({ ...ambientPatch(draft, settings), ambientVolume: volume })

  return (
    <div className="timer-mode-overlay" onClick={onCancel}>
      <div
        ref={panelRef}
        className="timer-mode-dialog sound-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="sound-dialog-title"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="timer-mode-title" id="sound-dialog-title">
          {t('timer.soundDialog.title')}
        </h2>

        <label className="sound-dialog-volume">
          {t('timer.soundDialog.volume')}
          <input
            type="range"
            min={SETTINGS_LIMITS.volume.min}
            max={SETTINGS_LIMITS.volume.max}
            step={0.05}
            value={volume}
            style={{ ['--range-progress' as string]: `${volume * 100}%` }}
            onChange={(e) => setVolume(Number(e.target.value))}
          />
        </label>

        <ul className="sound-dialog-list">
          {rows.map((row) => {
            const chosen = draft === row.value
            const heard = listening === row.value
            return (
              <li
                key={row.value}
                className={`sound-row${chosen ? ' chosen' : ''}${heard ? ' listening' : ''}${row.locked ? ' locked' : ''}`}
              >
                <button className="sound-row-main" aria-pressed={chosen} onClick={() => choose(row)}>
                  {row.recipe ? (
                    <SoundscapeArt recipe={row.recipe} />
                  ) : row.item ? (
                    <CatalogArt item={row.item} />
                  ) : (
                    <BundledArt sound={row.value as SoundChoice} />
                  )}
                  <span className="sound-row-name">{row.name}</span>
                </button>
                {audible(row) && (
                  <button
                    className="sound-row-listen"
                    onClick={() => toggleListening(row)}
                    aria-pressed={heard}
                    aria-label={
                      heard ? t('timer.soundDialog.stopPreview') : t('timer.soundDialog.preview', { name: row.name })
                    }
                    title={
                      heard ? t('timer.soundDialog.stopPreview') : t('timer.soundDialog.preview', { name: row.name })
                    }
                  >
                    <SoundWaveIcon />
                  </button>
                )}
                {row.item?.tier === 'pro' && (
                  <span
                    className="sound-row-pro"
                    title={t('timer.soundDialog.pro')}
                    aria-label={t('timer.soundDialog.pro')}
                  >
                    <CrownIcon />
                  </span>
                )}
                {chosen && <CheckIcon className="sound-row-check" />}
              </li>
            )
          })}
        </ul>

        {lockedTapped && (
          <p className="sound-dialog-note" role="status">
            {lockedTapped.item?.hasPreview || lockedTapped.recipe
              ? t('timer.soundDialog.proPreview', { name: lockedTapped.name })
              : t('timer.soundDialog.proNoPreview', { name: lockedTapped.name })}
          </p>
        )}

        <div className="timer-mode-actions">
          <button className="timer-mode-cancel" onClick={onCancel}>
            {t('common.cancel')}
          </button>
          <button className="timer-mode-ok" onClick={confirm}>
            {t('timer.soundDialog.ok')}
          </button>
        </div>
      </div>
    </div>
  )
}
