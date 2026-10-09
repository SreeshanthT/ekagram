import { useCallback, useEffect, useRef, useState } from 'react'
import type { AiRunResult } from '@ekagram/contract/ai-stream'
import { platform } from '../platform'
import { useAiStore } from '../state/aiStore'

export interface AiRunCallbacks {
  /** Consent is settled and the request is going out: show that it's running. */
  onStart?: () => void
  onDelta?: (text: string) => void
}

/**
 * Runs AI features from one place in the UI (#148, #149): asks for consent first, one request at a time,
 * stoppable, and stopped when the component goes away. From the first click: leaving while consent is
 * still being checked means nothing is sent.
 *
 * `run` resolves with null when nothing was sent (declined, stopped first, or one already running) -
 * `onStart` wasn't called, so nothing needs undoing - otherwise with the result (`cancelled`, with what
 * had streamed, when stopped).
 */
export function useAiRun() {
  const ensureConsent = useAiStore((s) => s.ensureConsent)
  const load = useAiStore((s) => s.load)
  const running = useRef<AbortController | null>(null)

  useEffect(() => () => running.current?.abort(), [])

  const run = useCallback(
    async (feature: string, input: unknown, callbacks: AiRunCallbacks = {}): Promise<AiRunResult | null> => {
      if (running.current) return null
      const abort = new AbortController()
      running.current = abort
      try {
        const agreed = await ensureConsent()
        if (!agreed || abort.signal.aborted) return null
        callbacks.onStart?.()
        const result = await platform.ai.run(feature, input, { signal: abort.signal, onDelta: callbacks.onDelta })
        // What's left of the month's requests changed (or was found used up).
        void load()
        return result
      } finally {
        if (running.current === abort) running.current = null
      }
    },
    [ensureConsent, load]
  )

  const stop = useCallback(() => running.current?.abort(), [])

  return { run, stop }
}

/**
 * Whether AI can be offered here (signed in, and on for this server), read once if not known yet; and
 * whether it's out of reach for now (offline), so its controls show but are disabled. Coming back
 * online reads it again.
 */
export function useAiAccess(): { available: boolean; offline: boolean } {
  const available = useAiStore((s) => s.status?.available ?? false)
  const known = useAiStore((s) => s.status !== null || s.failure !== null)
  const unreachable = useAiStore((s) => s.failure === 'offline')
  const load = useAiStore((s) => s.load)
  const [online, setOnline] = useState(() => typeof navigator === 'undefined' || navigator.onLine)
  useEffect(() => {
    if (!known) void load()
  }, [known, load])
  useEffect(() => {
    const on = () => {
      setOnline(true)
      void load()
    }
    const off = () => setOnline(false)
    window.addEventListener('online', on)
    window.addEventListener('offline', off)
    return () => {
      window.removeEventListener('online', on)
      window.removeEventListener('offline', off)
    }
  }, [load])
  return { available, offline: !online || unreachable }
}
