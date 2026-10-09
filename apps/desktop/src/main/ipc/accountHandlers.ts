import { dialog, ipcMain } from 'electron'
import { writeFile } from 'fs/promises'
import {
  aiChatSubjectSchema,
  aiConsentProvidersSchema,
  firstSyncChoiceSchema,
  idSchema,
  signInInputSchema,
  signUpInputSchema,
  type ExportResult
} from '@ekagram/contract'
import { z } from 'zod'
import { accountService } from '../account'

// Account and sync controls for Settings → Account. Credentials are validated here like any other
// IPC payload and go straight to the API from the main process; the renderer never sees the token.

/** An AI request from a window: the input is checked by the API, for the feature it names. */
const aiRunRequestSchema = z.object({
  id: z.string().min(1).max(100),
  feature: z.string().min(1).max(60),
  input: z.unknown()
})

export function registerAccountHandlers(): void {
  ipcMain.handle('account:getStatus', () => accountService().getStatus())
  ipcMain.handle('account:signIn', (_event, input: unknown) => {
    const parsed = signInInputSchema.safeParse(input)
    if (!parsed.success) return { ok: false, reason: 'invalid_input' }
    return accountService().signIn(parsed.data)
  })
  ipcMain.handle('account:providers', () => accountService().providers())
  ipcMain.handle('account:signInWithGoogle', () => accountService().signInWithGoogle())
  ipcMain.handle('account:cancelGoogleSignIn', () => accountService().cancelGoogleSignIn())
  ipcMain.handle('account:signUp', (_event, input: unknown) => {
    const parsed = signUpInputSchema.safeParse(input)
    if (!parsed.success) return { ok: false, reason: 'invalid_input' }
    return accountService().signUp(parsed.data)
  })
  ipcMain.handle('account:completeSignIn', (_event, choice: unknown) => {
    const parsed = firstSyncChoiceSchema.safeParse(choice)
    if (!parsed.success) return { ok: false, reason: 'invalid_input' }
    return accountService().completeSignIn(parsed.data)
  })
  ipcMain.handle('account:cancelSignIn', () => accountService().cancelSignIn())
  ipcMain.handle('account:signOut', () => accountService().signOut())
  ipcMain.handle('account:syncNow', () => accountService().syncNow())
  // GDPR export: where to save first (cancelling costs nothing), then fetched from the API.
  ipcMain.handle('account:exportData', async (): Promise<ExportResult> => {
    const { canceled, filePath } = await dialog.showSaveDialog({
      title: 'Export your Ekagram account data',
      defaultPath: `ekagram-account-${new Date().toISOString().slice(0, 10)}.json`,
      filters: [{ name: 'JSON', extensions: ['json'] }]
    })
    if (canceled || !filePath) return { success: false }
    const data = await accountService().exportData()
    if (!data.ok) return { success: false, error: data.reason }
    try {
      await writeFile(filePath, JSON.stringify(data.value, null, 2))
    } catch {
      return { success: false, error: 'save_failed' }
    }
    return { success: true, paths: [filePath] }
  })
  ipcMain.handle('account:refresh', () => accountService().refresh())
  ipcMain.handle('account:listDevices', () => accountService().listDevices())
  ipcMain.handle('account:revokeDevice', (_event, id: unknown) => {
    const parsed = idSchema.safeParse(id)
    if (!parsed.success) return { ok: false, reason: 'invalid_input' }
    return accountService().revokeDevice(parsed.data)
  })
  ipcMain.handle('account:calendar', () => accountService().calendar())
  ipcMain.handle('ai:status', () => accountService().aiStatus())
  ipcMain.handle('ai:giveConsent', (_event, providers: unknown) => {
    const parsed = aiConsentProvidersSchema.safeParse(providers)
    if (!parsed.success) return { ok: false, reason: 'invalid_input' }
    return accountService().giveAiConsent(parsed.data)
  })
  ipcMain.handle('ai:withdrawConsent', () => accountService().withdrawAiConsent())
  ipcMain.handle('ai:chat', (_event, subject: unknown) => {
    const parsed = aiChatSubjectSchema.safeParse(subject)
    if (!parsed.success) return { ok: false, reason: 'invalid_input' }
    return accountService().aiChat(parsed.data)
  })
  ipcMain.handle('ai:clearAllChats', () => accountService().clearAllAiChats())
  ipcMain.handle('ai:clearChat', (_event, subject: unknown) => {
    const parsed = aiChatSubjectSchema.safeParse(subject)
    if (!parsed.success) return { ok: false, reason: 'invalid_input' }
    return accountService().clearAiChat(parsed.data)
  })
  // An AI request from a window: its text goes back to that window as it arrives; the window
  // stopping it (or closing) stops the request.
  const aiRuns = new Map<string, AbortController>()
  ipcMain.handle('ai:run', async (event, request: unknown) => {
    const parsed = aiRunRequestSchema.safeParse(request)
    if (!parsed.success) return { ok: false, reason: 'invalid_input', partial: '' }
    const { id, feature, input } = parsed.data
    const key = `${event.sender.id}:${id}`
    const abort = new AbortController()
    aiRuns.set(key, abort)
    const closed = (): void => abort.abort()
    event.sender.once('destroyed', closed)
    try {
      return await accountService().runAi(
        feature,
        input,
        (text) => {
          if (!event.sender.isDestroyed()) event.sender.send('ai:delta', id, text)
        },
        abort.signal
      )
    } finally {
      aiRuns.delete(key)
      if (!event.sender.isDestroyed()) event.sender.off('destroyed', closed)
    }
  })
  ipcMain.on('ai:cancel', (event, id: unknown) => {
    if (typeof id === 'string') aiRuns.get(`${event.sender.id}:${id}`)?.abort()
  })
  ipcMain.handle('account:connectCalendar', () => accountService().connectCalendar())
  ipcMain.handle('account:cancelConnectCalendar', () => accountService().cancelConnectCalendar())
  ipcMain.handle('account:disconnectCalendar', () => accountService().disconnectCalendar())
  ipcMain.handle('account:syncCalendar', () => accountService().syncCalendar())
  ipcMain.handle('account:requestDeletion', () => accountService().requestDeletion())
  ipcMain.handle('account:cancelDeletion', () => accountService().cancelDeletion())
}
