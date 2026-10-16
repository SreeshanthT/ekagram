// The scheduler's beat, from a worker: a hidden page's own timers are slowed to once a second (or
// less), a worker's aren't, so the sounds keep their timing in the background.
const scope = self as unknown as { postMessage(message: unknown): void }
setInterval(() => scope.postMessage(1), 200)
