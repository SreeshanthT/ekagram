import { app, safeStorage } from 'electron'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { log } from '../logger'
import type { SignedInUser } from './authApi'

// The signed-in session (bearer token and who it belongs to), encrypted with the OS keychain
// through Electron's safeStorage (DPAPI on Windows, Keychain on macOS, libsecret/KWallet on Linux).
// Where no keychain is available, the session is kept in memory only: the user signs in again next
// launch rather than having a token written to disk in the clear. On Linux that includes Electron's
// "basic_text" fallback, which "encrypts" with a fixed, public key.

export interface StoredSession {
  token: string
  user: SignedInUser
}

const sessionPath = () => join(app.getPath('userData'), 'account.bin')

let memoryOnly: StoredSession | null = null

function keychainAvailable(): boolean {
  if (!safeStorage.isEncryptionAvailable()) return false
  if (process.platform !== 'linux') return true
  const backend = safeStorage.getSelectedStorageBackend()
  return backend !== 'basic_text' && backend !== 'unknown'
}

export function loadSession(): StoredSession | null {
  if (memoryOnly) return memoryOnly
  const path = sessionPath()
  if (!existsSync(path) || !keychainAvailable()) return null
  try {
    return JSON.parse(safeStorage.decryptString(readFileSync(path))) as StoredSession
  } catch (err) {
    log.warn('Discarding an unreadable stored session', err)
    clearSession()
    return null
  }
}

export function saveSession(session: StoredSession): void {
  if (!keychainAvailable()) {
    log.warn('No OS keychain available: keeping the session for this run only')
    memoryOnly = session
    return
  }
  writeFileSync(sessionPath(), safeStorage.encryptString(JSON.stringify(session)))
}

export function clearSession(): void {
  memoryOnly = null
  rmSync(sessionPath(), { force: true })
}
