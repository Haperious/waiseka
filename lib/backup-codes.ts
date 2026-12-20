import crypto from 'crypto'

const CODE_COUNT = 8
const CODE_LENGTH = 16
// Crockford base32: no I, L, O or U, so a code copied by hand is hard to misread
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

const CURRENT_FORMAT = /^[0-9A-HJKMNP-TV-Z]{16}$/
/** Codes handed out before they were lengthened. They keep working until used or replaced. */
const LEGACY_FORMAT = /^[0-9A-F]{8}$/

/** Codes are 80 random bits, too many to guess from a stolen hash, so a fast hash is enough. */
const hash = (code: string) => crypto.createHash('sha256').update(code).digest('hex')

/** New codes: `codes` to show the user once (XXXX-XXXX-XXXX-XXXX), `hashes` to store. */
export function createBackupCodes(): { codes: string[]; hashes: string[] } {
  const raw = Array.from({ length: CODE_COUNT }, () =>
    // 256 is a multiple of 32, so every character is equally likely
    Array.from(crypto.randomBytes(CODE_LENGTH), (byte) => ALPHABET[byte % ALPHABET.length]).join(''))
  return { codes: raw.map((code) => code.match(/.{4}/g)!.join('-')), hashes: raw.map(hash) }
}

/** The stored hash for a code as the user typed it, or null when it isn't shaped like one. */
export function hashTypedBackupCode(typed: string): string | null {
  const code = typed.replace(/[\s-]/g, '').toUpperCase()
  if (LEGACY_FORMAT.test(code)) return hash(code)
  const corrected = code.replace(/O/g, '0').replace(/[IL]/g, '1')
  return CURRENT_FORMAT.test(corrected) ? hash(corrected) : null
}
