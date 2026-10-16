/** The app's one AudioContext, shared by the ambient loop, soundscapes (#274) and synthesized end sounds. */
let sharedCtx: AudioContext | null = null
export function getAudioContext(): AudioContext {
  if (!sharedCtx) {
    const ctx = new AudioContext()
    sharedCtx = ctx
    // Browsers start a context suspended until the page has had a click, tap or key press. A timer
    // restored running after a reload asks to play before any: the next such interaction lets it start.
    // Taps unlock on release (pointerup/touchend), not on pointerdown; listening stops once it worked.
    if (ctx.state === 'suspended' && typeof document !== 'undefined') {
      const events = ['pointerup', 'touchend', 'keydown', 'click'] as const
      const unlock = () => {
        void ctx.resume().then(
          () => {
            if (ctx.state === 'running') for (const e of events) document.removeEventListener(e, unlock, true)
          },
          () => {}
        )
      }
      for (const e of events) document.addEventListener(e, unlock, true)
    }
  }
  return sharedCtx
}
