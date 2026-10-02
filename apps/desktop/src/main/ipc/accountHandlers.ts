import { dialog, ipcMain } from 'electron'
import { writeFile } from 'fs/promises'
import {
  firstSyncChoiceSchema,
  idSchema,
  signInInputSchema,
  signUpInputSchema,
  type ExportResult
} from '@ekagram/contract'
import { accountService } from '../account'

// Account and sync controls for Settings → Account. Credentials are validated here like any other
// IPC payload and go straight to the API from the main process; the renderer never sees the token.

export function registerAccountHandlers(): void {
  ipcMain.handle('account:getStatus', () => accountService().getStatus())
  ipcMain.handle('account:signIn', (_event, input: unknown) => {
    const parsed = signInInputSchema.safeParse(input)
    if (!parsed.success) return { ok: false, reason: 'invalid_input' }
    return accountService().signIn(parsed.data)
  })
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
  // GDPR export: fetched from the API, then saved where the user picks.
  ipcMain.handle('account:exportData', async (): Promise<ExportResult> => {
    const data = await accountService().exportData()
    if (!data.ok) return { success: false, error: data.reason }
    const { canceled, filePath } = await dialog.showSaveDialog({
      title: 'Export your Ekagram account data',
      defaultPath: `ekagram-account-${new Date().toISOString().slice(0, 10)}.json`,
      filters: [{ name: 'JSON', extensions: ['json'] }]
    })
    if (canceled || !filePath) return { success: false }
    await writeFile(filePath, JSON.stringify(data.value, null, 2))
    return { success: true, paths: [filePath] }
  })
  ipcMain.handle('account:listDevices', () => accountService().listDevices())
  ipcMain.handle('account:revokeDevice', (_event, id: unknown) => {
    const parsed = idSchema.safeParse(id)
    if (!parsed.success) return { ok: false, reason: 'invalid_input' }
    return accountService().revokeDevice(parsed.data)
  })
  ipcMain.handle('account:requestDeletion', () => accountService().requestDeletion())
  ipcMain.handle('account:cancelDeletion', () => accountService().cancelDeletion())
}
