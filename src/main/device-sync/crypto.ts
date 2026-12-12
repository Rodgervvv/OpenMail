import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto'
import { gunzipSync, gzipSync } from 'node:zlib'
import { i18nError } from '../../shared/i18n'

/**
 * Snapshot envelope:
 *   magic "OMSYNC1" | flags(1) | [salt(16) iv(12) tag(16)] | payload
 *
 * flags bit 0 = AES-256-GCM encrypted with a scrypt-derived key, bit 1 =
 * gzip-compressed JSON. Unencrypted snapshots exist only for legacy Turso
 * setups that haven't set a passphrase yet.
 */
const MAGIC = Buffer.from('OMSYNC1', 'utf8')
const FLAG_ENCRYPTED = 1
const FLAG_GZIP = 2
const SALT_BYTES = 16
const IV_BYTES = 12
const TAG_BYTES = 16

export function encryptSnapshot(json: string, passphrase: string | null): Buffer {
  const compressed = gzipSync(Buffer.from(json, 'utf8'))
  let flags = FLAG_GZIP
  if (!passphrase) {
    return Buffer.concat([MAGIC, Buffer.from([flags]), compressed])
  }
  flags |= FLAG_ENCRYPTED
  const salt = randomBytes(SALT_BYTES)
  const iv = randomBytes(IV_BYTES)
  const key = scryptSync(passphrase, salt, 32)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const encrypted = Buffer.concat([cipher.update(compressed), cipher.final()])
  const tag = cipher.getAuthTag()
  return Buffer.concat([MAGIC, Buffer.from([flags]), salt, iv, tag, encrypted])
}

export function decryptSnapshot(data: Buffer, passphrase: string | null): string {
  if (data.length < MAGIC.length + 1 || !data.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error('Unrecognized sync snapshot format.')
  }
  const flags = data[MAGIC.length]
  let offset = MAGIC.length + 1

  let payload: Buffer
  if (flags & FLAG_ENCRYPTED) {
    if (!passphrase) throw i18nError('errors.deviceSync.missingPassphrase')
    if (data.length < offset + SALT_BYTES + IV_BYTES + TAG_BYTES + 1) {
      throw new Error('Corrupt sync snapshot.')
    }
    const salt = data.subarray(offset, offset + SALT_BYTES)
    offset += SALT_BYTES
    const iv = data.subarray(offset, offset + IV_BYTES)
    offset += IV_BYTES
    const tag = data.subarray(offset, offset + TAG_BYTES)
    offset += TAG_BYTES
    const key = scryptSync(passphrase, salt, 32)
    try {
      const decipher = createDecipheriv('aes-256-gcm', key, iv)
      decipher.setAuthTag(tag)
      payload = Buffer.concat([decipher.update(data.subarray(offset)), decipher.final()])
    } catch {
      // GCM authentication failed — almost always a different passphrase.
      throw i18nError('errors.deviceSync.wrongPassphrase')
    }
  } else {
    payload = data.subarray(offset)
  }

  const json = flags & FLAG_GZIP ? gunzipSync(payload) : payload
  return json.toString('utf8')
}
