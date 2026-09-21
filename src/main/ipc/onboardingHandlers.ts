import { ipcMain } from 'electron'
import { getOnboardingCompleted, setOnboardingCompleted } from '../db'

export function registerOnboardingHandlers(): void {
  ipcMain.handle('onboarding:getCompleted', () => getOnboardingCompleted())
  ipcMain.handle('onboarding:complete', () => setOnboardingCompleted())
}
