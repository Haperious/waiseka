import crypto from 'crypto'

/*
 * Encrypts authenticator (TOTP) secrets before they're stored, so a copy of the database alone
 * can't be used to generate anyone's codes.
 *
 * Stored as `v1.<iv>.<auth tag>.<ciphertext>` (AES-256-GCM, base64url). The user's id is bound in
 * as extra authenticated data, so a secret copied onto another account doesn't decrypt. Secrets
 * saved before this existed are plain base32 text; they still work and are encrypted the next
 * time the user enters a code (lib/totp.ts).
 *
 * MFA_ENCRYPTION_KEY is separate from NEXTAUTH_SECRET so that one can be changed without
 * breaking everyone's authenticator app. Losing it does break them.
 */

const VERSION = 'v1'
const KEY_BYTES = 32
const IV_BYTES = 12
const TAG_BYTES = 16

/** The configured key, or null when it's missing or isn't 32 bytes of base64. */
function encryptionKey(): Buffer | null {
  const value = process.env.MFA_ENCRYPTION_KEY?.trim()
  if (!value) return null
  const key = Buffer.from(value, 'base64')
  return key.length === KEY_BYTES ? key : null
}

export function canEncryptMfaSecrets(): boolean {
  return encryptionKey() !== null
}

/** Base32 has no dots, so a plain secret can never look like an encrypted one. */
export function isEncryptedMfaSecret(stored: string): boolean {
  return stored.startsWith(`${VERSION}.`)
}

export function encryptMfaSecret(secret: string, userId: string): string {
  const key = encryptionKey()
  if (!key) throw new Error('MFA_ENCRYPTION_KEY is missing or is not 32 bytes of base64')
  const iv = crypto.randomBytes(IV_BYTES)
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES })
  cipher.setAAD(Buffer.from(userId))
  const encrypted = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()])
  return [VERSION, ...[iv, cipher.getAuthTag(), encrypted].map((part) => part.toString('base64url'))].join('.')
}

/** The base32 secret. Throws when it can't be decrypted: a setup problem, not a wrong code. */
export function decryptMfaSecret(stored: string, userId: string): string {
  if (!isEncryptedMfaSecret(stored)) return stored
  const key = encryptionKey()
  if (!key) throw new Error('MFA_ENCRYPTION_KEY is missing or is not 32 bytes of base64')
  const [, iv, tag, encrypted] = stored.split('.').map((part) => Buffer.from(part, 'base64url'))
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES })
  decipher.setAAD(Buffer.from(userId))
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8')
}
