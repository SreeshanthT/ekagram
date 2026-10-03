// Ticks for the timer (#126). Browsers throttle a hidden tab's timers, to once a minute after a while,
// but not a dedicated worker's, so the page's timer still notices a phase ending within a second.

type Command = { type: 'start'; ms: number } | { type: 'stop' }

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<Command>) => void) | null
  postMessage(message: 'tick'): void
}

let interval: ReturnType<typeof setInterval> | null = null

scope.onmessage = (event) => {
  if (interval !== null) clearInterval(interval)
  interval = null
  if (event.data.type === 'start') interval = setInterval(() => scope.postMessage('tick'), event.data.ms)
}
