const isMac = navigator.userAgent.includes('Mac')

/** Renders a Ctrl-based accelerator string as Cmd on macOS, to match the global shortcuts
 *  registered in src/main/globalShortcuts.ts (CommandOrControl maps to Cmd there too). */
export function formatShortcut(accelerator: string): string {
  return isMac ? accelerator.replace('Ctrl', 'Cmd') : accelerator
}
