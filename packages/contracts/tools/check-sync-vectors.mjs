#!/usr/bin/env node
/**
 * Validates packages/contracts/sync/vectors.json against the OMSYNC1 spec.
 *
 * This is the reference decoder used by CI; language ports must decrypt the
 * same vectors. It only uses Node built-ins on purpose, so the contracts job
 * needs no npm install.
 */
import { createDecipheriv, scryptSync } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'

const ROOT = fileURLToPath(new URL('../../..', import.meta.url))
const MAGIC = Buffer.from('OMSYNC1', 'utf8')
const FLAG_ENCRYPTED = 1
const FLAG_GZIP = 2
const SALT_BYTES = 16
const IV_BYTES = 12
const TAG_BYTES = 16
const KDF = { N: 16384, r: 8, p: 1, keyLength: 32 }

class FormatError extends Error {}
class AuthError extends Error {}

function decryptSnapshot(data, passphrase) {
  if (data.length < MAGIC.length + 1 || !data.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new FormatError('bad magic')
  }
  const flags = data[MAGIC.length]
  let offset = MAGIC.length + 1
  let payload
  if (flags & FLAG_ENCRYPTED) {
    if (!passphrase) throw new FormatError('missing passphrase')
    if (data.length < offset + SALT_BYTES + IV_BYTES + TAG_BYTES + 1) {
      throw new FormatError('truncated envelope')
    }
    const salt = data.subarray(offset, offset + SALT_BYTES)
    offset += SALT_BYTES
    const iv = data.subarray(offset, offset + IV_BYTES)
    offset += IV_BYTES
    const tag = data.subarray(offset, offset + TAG_BYTES)
    offset += TAG_BYTES
    const key = scryptSync(passphrase, salt, KDF.keyLength, {
      N: KDF.N,
      r: KDF.r,
      p: KDF.p
    })
    try {
      const decipher = createDecipheriv('aes-256-gcm', key, iv)
      decipher.setAuthTag(tag)
      payload = Buffer.concat([decipher.update(data.subarray(offset)), decipher.final()])
    } catch {
      throw new AuthError('GCM authentication failed')
    }
  } else {
    payload = data.subarray(offset)
  }
  const json = flags & FLAG_GZIP ? gunzipSync(payload) : payload
  return json.toString('utf8')
}

const vectors = JSON.parse(
  readFileSync(join(ROOT, 'packages/contracts/sync/vectors.json'), 'utf8')
)

if (vectors.version !== 1) throw new Error('vectors.json: unsupported version')
if (
  vectors.kdf?.algorithm !== 'scrypt' ||
  vectors.kdf.n !== KDF.N ||
  vectors.kdf.r !== KDF.r ||
  vectors.kdf.p !== KDF.p ||
  vectors.kdf.keyLength !== KDF.keyLength
) {
  throw new Error('vectors.json: KDF parameters do not match the spec')
}
if (vectors.cipher !== 'aes-256-gcm') throw new Error('vectors.json: cipher must be aes-256-gcm')
if (!Array.isArray(vectors.vectors) || vectors.vectors.length === 0) {
  throw new Error('vectors.json: no vectors')
}

const names = new Set()
for (const vector of vectors.vectors) {
  if (!vector.name || names.has(vector.name)) {
    throw new Error(`vectors.json: duplicate or missing vector name "${vector.name}"`)
  }
  names.add(vector.name)
  const envelope = Buffer.from(vector.envelope, 'base64')
  if (vector.expect === 'auth-failure') {
    try {
      decryptSnapshot(envelope, vector.passphrase)
    } catch (error) {
      if (error instanceof AuthError) continue
      throw new Error(`${vector.name}: expected auth failure, got ${error.message}`)
    }
    throw new Error(`${vector.name}: expected auth failure, decryption succeeded`)
  }
  if (vector.expect === 'format-error') {
    try {
      decryptSnapshot(envelope, vector.passphrase)
    } catch (error) {
      if (error instanceof FormatError) continue
      throw new Error(`${vector.name}: expected format error, got ${error.message}`)
    }
    throw new Error(`${vector.name}: expected format error, decryption succeeded`)
  }
  const plaintext = decryptSnapshot(envelope, vector.passphrase)
  if (plaintext !== vector.plaintext) {
    throw new Error(`${vector.name}: decrypted plaintext does not match`)
  }
}

console.log(`contracts: ${vectors.vectors.length} OMSYNC1 vectors verified`)
