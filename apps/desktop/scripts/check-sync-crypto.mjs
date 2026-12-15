#!/usr/bin/env node
import { createDecipheriv, scryptSync } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { build } from 'esbuild'

/**
 * Runs the production OMSYNC1 crypto module against the shared v1 vectors and
 * verifies that new envelopes can be read by an independent decoder.
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const REPO_ROOT = resolve(ROOT, '..', '..')
const require = createRequire(import.meta.url)
const vectors = JSON.parse(
  readFileSync(join(REPO_ROOT, 'packages/contracts/sync/vectors.json'), 'utf8')
)

const result = await build({
  entryPoints: [join(ROOT, 'src/main/device-sync/crypto.ts')],
  bundle: true,
  format: 'cjs',
  platform: 'node',
  write: false,
  logLevel: 'silent'
})

const module = { exports: {} }
new Function('module', 'exports', 'require', result.outputFiles[0].text)(
  module,
  module.exports,
  require
)
const { decryptSnapshot, encryptSnapshot } = module.exports

for (const vector of vectors.vectors) {
  const envelope = Buffer.from(vector.envelope, 'base64')
  if (vector.expect === 'auth-failure') {
    assertErrorKind('auth', () => decryptSnapshot(envelope, vector.passphrase), vector.name)
    continue
  }
  if (vector.expect === 'format-error') {
    assertErrorKind('format', () => decryptSnapshot(envelope, vector.passphrase), vector.name)
    continue
  }
  const plaintext = decryptSnapshot(envelope, vector.passphrase)
  if (plaintext !== vector.plaintext) {
    throw new Error(`${vector.name}: production decryptor returned different plaintext`)
  }
}

const sample = '{"schema":"openmail.sync","version":1,"roundTrip":true}'
const encrypted = encryptSnapshot(sample, 'production-round-trip')
if (
  encrypted.subarray(0, 7).toString('ascii') !== 'OMSYNC1' ||
  decryptSnapshot(encrypted, 'production-round-trip') !== sample
) {
  throw new Error('production encryptor did not round-trip a snapshot')
}
if (independentDecryptor(encrypted, 'production-round-trip') !== sample) {
  throw new Error('production encryptor produced an envelope the independent decoder cannot read')
}

console.log(`device sync: ${vectors.vectors.length} v1 vectors and one encrypted round trip passed`)

function assertErrorKind(kind, decrypt, name) {
  try {
    decrypt()
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const isAuth = message.startsWith('%i18n:errors.deviceSync.wrongPassphrase')
    const isMissingPassphrase = message.startsWith('%i18n:errors.deviceSync.missingPassphrase')
    const isFormat =
      message === 'Unrecognized sync snapshot format.' || message === 'Corrupt sync snapshot.'
    if ((kind === 'auth' && !isAuth) || (kind === 'format' && !isFormat && !isMissingPassphrase)) {
      throw new Error(`${name}: expected ${kind} failure, got "${message}"`)
    }
    return
  }
  throw new Error(`${name}: invalid envelope was accepted`)
}

function independentDecryptor(data, passphrase) {
  if (data.length < 8 || data.subarray(0, 7).toString('ascii') !== 'OMSYNC1') {
    throw new Error('bad format')
  }
  const flags = data[7]
  let offset = 8
  let payload = data.subarray(offset)
  if (flags & 1) {
    const salt = data.subarray(offset, offset + 16)
    const iv = data.subarray(offset + 16, offset + 28)
    const tag = data.subarray(offset + 28, offset + 44)
    offset += 44
    const key = scryptSync(passphrase, salt, 32, { N: 16384, r: 8, p: 1 })
    const decipher = createDecipheriv('aes-256-gcm', key, iv)
    decipher.setAuthTag(tag)
    payload = Buffer.concat([decipher.update(data.subarray(offset)), decipher.final()])
  }
  return (flags & 2 ? gunzipSync(payload) : payload).toString('utf8')
}
