import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

// Google Calendar tokens are encrypted at rest (#146): AES-256-GCM with a fresh IV each time, bound to
// the account they belong to (as associated data), so a token copied into another account's row
// doesn't decrypt. Stored as `v1.<iv>.<tag>.<ciphertext>`, base64url.

const VERSION = 'v1'

export function encryptToken(key: Buffer, userId: string, token: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from(userId))
  const ciphertext = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()])
  return [VERSION, iv, cipher.getAuthTag(), ciphertext]
    .map((p) => (typeof p === 'string' ? p : p.toString('base64url')))
    .join('.')
}

/** The token, or null if it can't be read (another key, another account, or tampered with). */
export function decryptToken(key: Buffer, userId: string, stored: string): string | null {
  const [version, iv, tag, ciphertext, ...rest] = stored.split('.')
  if (version !== VERSION || !iv || !tag || ciphertext === undefined || rest.length > 0) return null
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'))
    decipher.setAAD(Buffer.from(userId))
    decipher.setAuthTag(Buffer.from(tag, 'base64url'))
    return Buffer.concat([decipher.update(Buffer.from(ciphertext, 'base64url')), decipher.final()]).toString('utf8')
  } catch {
    return null
  }
}
