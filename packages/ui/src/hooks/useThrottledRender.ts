import { useCallback, useEffect, useRef } from 'react'

/** How often a streaming AI answer is re-rendered (each render parses all of it as Markdown). */
export const STREAM_RENDER_MS = 100

/**
 * Throttles re-rendering a streaming answer (#149, #150): `schedule(render)` runs `render` at most once
 * every `ms`, however finely the answer streams (render reads the latest text when it runs); `cancel`
 * drops one still waiting, as does unmounting.
 */
export function useThrottledRender(ms = STREAM_RENDER_MS) {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const cancel = useCallback(() => {
    clearTimeout(timer.current)
    timer.current = undefined
  }, [])
  useEffect(() => cancel, [cancel])
  const schedule = useCallback(
    (render: () => void) => {
      timer.current ??= setTimeout(() => {
        timer.current = undefined
        render()
      }, ms)
    },
    [ms]
  )
  return { schedule, cancel }
}
