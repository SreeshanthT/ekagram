import { create } from 'zustand'
import {
  REMOTE_CONFIG_DEFAULTS,
  compareVersions,
  type RemoteConfig,
  type RemoteConfigKey
} from '@ekagram/contract/constants'
import { platform, type AppInfo } from '../platform'
import { useAiStore } from './aiStore'

/** How often the config is asked for again (#159: a change reaches every app within 5 minutes, with the
 *  server's and any proxy's caches; GET /config says max-age 45 s, the server keeps 15 s). */
export const REMOTE_CONFIG_POLL_MS = 4 * 60_000
/** A build with no version (local development): never told it's out of date. */
const UNVERSIONED = '0.0.0'

interface RemoteConfigState {
  config: RemoteConfig
  app: AppInfo | null
  /** This app is older than the oldest the team still supports: it asks to be updated. */
  updateRequired: boolean
  /** Reads the app's version, then the config now and every REMOTE_CONFIG_POLL_MS; returns the stop. */
  start(): () => void
  refresh(): Promise<void>
}

const minimumFor = (info: AppInfo): RemoteConfigKey => `client.minVersion.${info.platform}`

/**
 * What the team set remotely (#159), for every screen. Until the server answers it's the defaults; when
 * it can't be reached, it keeps what it last had (a flaky connection mustn't flip features off and on).
 */
export const useRemoteConfig = create<RemoteConfigState>((set, get) => ({
  config: REMOTE_CONFIG_DEFAULTS,
  app: null,
  updateRequired: false,

  async refresh() {
    const config = await platform.app.remoteConfig().catch(() => null)
    if (!config) return
    const { app, config: before } = get()
    set({
      config,
      updateRequired:
        !!app && app.version !== UNVERSIONED && compareVersions(app.version, String(config[minimumFor(app)])) < 0
    })
    // The AI kill switch changed: the AI status says what's possible now, so the apps show or hide AI.
    if (before['ai.enabled'] !== config['ai.enabled']) void useAiStore.getState().load()
  },

  start() {
    let stopped = false
    void platform.app
      .info()
      .then((app) => {
        if (stopped) return
        set({ app })
        return get().refresh()
      })
      .catch(() => {})
    const timer = setInterval(() => void get().refresh(), REMOTE_CONFIG_POLL_MS)
    return () => {
      stopped = true
      clearInterval(timer)
    }
  }
}))
