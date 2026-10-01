import { ipcMain } from 'electron'
import { firstSyncChoiceSchema, signInInputSchema, signUpInputSchema } from '@ekagram/contract'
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
}
