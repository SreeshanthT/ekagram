import { useCallback, useEffect, useRef, useState } from 'react'
import type { AiRunResult } from '@ekagram/contract/ai-stream'
import { platform } from '../platform'
import { useAiStore } from '../state/aiStore'

/**
 * Runs AI features from one place in the UI (#148, #149): asks for consent first, one request at a time,
 * stoppable, and stopped when the component goes away. From the first click: leaving while consent is
 * still being checked means nothing is sent.
 *
 * `run` resolves with null when nothing was sent (declined, or already running), otherwise with the
 * result (`cancelled`, with what had streamed, when stopped).
 */
export function useAiRun() {
  const ensureConsent = useAiStore((s) => s.ensureConsent)
  const running = useRef<AbortController | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => () => running.current?.abort(), [])

  const run = useCallback(
    async (feature: string, input: unknown, onDelta?: (text: string) => void): Promise<AiRunResult | null> => {
      if (running.current) return null
      const abort = new AbortController()
      running.current = abort
      setBusy(true)
      try {
        const agreed = await ensureConsent()
        if (!agreed || abort.signal.aborted) return null
        return await platform.ai.run(feature, input, { signal: abort.signal, onDelta })
      } finally {
        if (running.current === abort) {
          running.current = null
          setBusy(false)
        }
      }
    },
    [ensureConsent]
  )

  const stop = useCallback(() => running.current?.abort(), [])

  return { run, stop, busy }
}

/** Whether AI can be offered here (signed in, and on for this server): read once if not known yet. */
export function useAiAvailable(): boolean {
  const available = useAiStore((s) => s.status?.available ?? false)
  const known = useAiStore((s) => s.status !== null || s.failure !== null)
  const load = useAiStore((s) => s.load)
  useEffect(() => {
    if (!known) void load()
  }, [known, load])
  return available
}
