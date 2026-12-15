#!/usr/bin/env node
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { category, createProfile, PASS, STORE_STUB } from './check-device-sync-fixtures.mjs'
import { runExtendedDeviceSyncChecks } from './check-device-sync-transports.mjs'

/**
 * Bundles the production sync engine with in-memory stand-ins for the
 * Electron and SQLite-backed stores, then runs the production engine, Folder
 * transport, merge logic, and OMSYNC1 codec. The extended checks spawn clean
 * profile workers and exercise WebDAV and libSQL through local protocol
 * fixtures. Stand-ins are limited to the Electron and SQLite store boundaries.
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const REPO_ROOT = resolve(ROOT, '..', '..')
const require = createRequire(import.meta.url)

await runCoreDeviceSyncChecks()
await runExtendedDeviceSyncChecks({ root: ROOT })

async function runCoreDeviceSyncChecks() {
  const production = await buildProductionModules()
  const {
    decryptSnapshot,
    encryptSnapshot,
    isEncryptedSnapshot,
    runSyncRound: runProductionSyncRound
  } = production
  const { createFolderTransport, mergeSnapshots } = production
  const vectors = JSON.parse(
    readFileSync(join(REPO_ROOT, 'packages/contracts/sync/vectors.json'), 'utf8')
  )
  if (vectors.version !== 1) throw new Error('unsupported vector version')
  for (const vector of vectors.vectors) {
    const envelope = Buffer.from(vector.envelope, 'base64')
    if (vector.expect === 'auth-failure') {
      assertErrorContains(
        vector.name,
        () => decryptSnapshot(envelope, vector.passphrase),
        '%i18n:errors.deviceSync.wrongPassphrase'
      )
      continue
    }
    if (vector.expect === 'format-error') {
      assertErrorContains(
        vector.name,
        () => decryptSnapshot(envelope, vector.passphrase),
        'sync snapshot'
      )
      continue
    }
    if (decryptSnapshot(envelope, vector.passphrase) !== vector.plaintext) {
      throw new Error(`${vector.name}: production decryptor returned different plaintext`)
    }
  }

  const sample = '{"schema":"openmail.sync","version":1,"roundTrip":true}'
  const encrypted = encryptSnapshot(sample, 'production-round-trip')
  if (!encrypted.subarray(0, 7).equals(Buffer.from('OMSYNC1'))) {
    throw new Error('production encryptor omitted the OMSYNC1 magic')
  }
  if (decryptSnapshot(encrypted, 'production-round-trip') !== sample) {
    throw new Error('production encryptor did not round-trip')
  }

  const equalA = localSnapshot('a', {
    'cat:shared': {
      updatedAt: 100,
      deletedAt: null,
      value: category('shared', 'Shared category A', 0)
    }
  })
  const equalB = localSnapshot('b', {
    'cat:shared': {
      updatedAt: 100,
      deletedAt: null,
      value: category('shared', 'Shared category B', 0)
    }
  })
  const tie = mergeSnapshots([
    { origin: 'a', snapshot: equalA },
    { origin: 'b', snapshot: equalB }
  ])
  if (tie['cat:shared']?.value?.name !== 'Shared category B') {
    throw new Error('equal timestamps did not converge on the deterministic origin winner')
  }

  const tempRoot = mkdtempSync(join(tmpdir(), 'openmail-device-sync-'))
  try {
    const transport = createFolderTransport(tempRoot)
    await transport.test()
    const profileA = createProfile('a', 'Profile A', 'Shared category A', 100)
    const profileB = createProfile('b', 'Profile B', 'Shared category B', 200)

    setProfile(profileA)
    const aFirst = await runSyncRound(profileA.device, transport, null, {})
    assertRound('A initial push', aFirst, 1, 0, 5)
    assertSnapshotFile(tempRoot, 'a')

    setProfile(profileB)
    const bMerge = await runSyncRound(profileB.device, transport, null, {})
    assertRound('B pull and merge', bMerge, 2, 0, 5)
    if (profileB.settings.categories[0]?.name !== 'Shared category B') {
      throw new Error('profile B lost its newer local category')
    }

    setProfile(profileA)
    const aMerge = await runSyncRound(
      profileA.device,
      transport,
      aFirst.pushedHash,
      aFirst.remoteEtags
    )
    assertRound('A pull and converge', aMerge, 2, 1, 5)
    if (profileA.settings.categories[0]?.name !== 'Shared category B') {
      throw new Error('profile A did not converge to profile B category')
    }

    const beforeNoop = readFileSync(snapshotPath(tempRoot, 'a'))
    setProfile(profileA)
    const aNoop = await runSyncRound(
      profileA.device,
      transport,
      aMerge.pushedHash,
      aMerge.remoteEtags
    )
    assertRound('A no-op round', aNoop, 2, 0, 0)
    if (aNoop.pushedHash !== null) throw new Error('no-op round unexpectedly uploaded a snapshot')
    if (!beforeNoop.equals(readFileSync(snapshotPath(tempRoot, 'a')))) {
      throw new Error('no-op round rewrote profile A snapshot')
    }

    profileB.settings.categories = []
    profileB.meta.categoryDeletedAt.shared = 300
    setProfile(profileB)
    const bDelete = await runSyncRound(
      profileB.device,
      transport,
      bMerge.pushedHash,
      bMerge.remoteEtags
    )
    assertRound('B deletion push', bDelete, 2, 0, 5)

    setProfile(profileA)
    const aDelete = await runSyncRound(
      profileA.device,
      transport,
      aMerge.pushedHash,
      aMerge.remoteEtags
    )
    assertRound('A deletion propagation', aDelete, 2, 1, 5)
    if (profileA.settings.categories.length !== 0) {
      throw new Error('deletion did not remove the category on profile A')
    }
    if (profileA.meta.categoryDeletedAt.shared !== 300) {
      throw new Error('deletion did not preserve the winning timestamp')
    }

    const profileC = createProfile('c', 'Wrong-key profile', 'Profile C category', 400)
    setProfile(profileC)
    await assertRejects(
      'wrong passphrase',
      () => runSyncRound(profileC.device, transport, null, {}, 'wrong-passphrase'),
      '%i18n:errors.deviceSync.passphraseMismatch'
    )
    if (existsSync(snapshotPath(tempRoot, 'c'))) {
      throw new Error('wrong-passphrase round uploaded its local snapshot')
    }

    const validRemote = readFileSync(snapshotPath(tempRoot, 'b'))
    if (!isEncryptedSnapshot(validRemote)) throw new Error('expected an encrypted remote snapshot')
    const corruptAuth = Buffer.from(validRemote)
    corruptAuth[corruptAuth.length - 1] ^= 0xff
    writeFileSync(snapshotPath(tempRoot, 'corrupt-auth'), corruptAuth)
    await assertRejects(
      'corrupt encrypted snapshot authentication',
      () => runSyncRound(profileC.device, transport, null, {}, PASS),
      '%i18n:errors.deviceSync.passphraseMismatch'
    )

    const corruptFormat = Buffer.from(validRemote)
    corruptFormat[7] = 1
    writeFileSync(snapshotPath(tempRoot, 'corrupt-format'), corruptFormat)
    await assertRejects(
      'corrupt encrypted snapshot format',
      () => runSyncRound(profileC.device, transport, null, {}, PASS),
      '%i18n:errors.deviceSync.passphraseMismatch'
    )
    console.log(
      `device sync: ${vectors.vectors.length} v1 vectors, encryption, deterministic conflict, Folder transfer, deletion, wrong-passphrase, corrupt snapshot and no-op checks passed`
    )
  } finally {
    rmSync(tempRoot, { recursive: true, force: true })
  }

  function localSnapshot(origin, records) {
    return {
      formatVersion: 1,
      device: { id: origin, name: origin, appVersion: 'test' },
      records
    }
  }

  function setProfile(profile) {
    globalThis.__openmailSyncTestState = profile
  }

  function assertRound(name, result, deviceCount, pulledRecords, pushedRecords) {
    if (
      result.deviceCount !== deviceCount ||
      result.pulledRecords !== pulledRecords ||
      result.pushedRecords !== pushedRecords
    ) {
      throw new Error(`${name}: unexpected result ${JSON.stringify(result)}`)
    }
  }

  async function runSyncRound(device, transport, lastPushedHash, remoteEtags, passphrase = PASS) {
    return runProductionSyncRound({
      transport,
      device,
      passphrase,
      lastPushedHash,
      remoteEtags,
      decrypt: decryptSnapshot,
      encrypt: encryptSnapshot
    })
  }
}

async function buildProductionModules() {
  const result = await build({
    entryPoints: [join(ROOT, 'scripts/check-device-sync-entry.ts')],
    bundle: true,
    format: 'cjs',
    platform: 'node',
    write: false,
    logLevel: 'silent',
    plugins: [
      {
        name: 'openmail-device-sync-test-stubs',
        setup(builder) {
          builder.onResolve({ filter: /^\.\.\/(messages-store|settings-store)$/ }, () => ({
            path: 'store',
            namespace: 'openmail-test-store'
          }))
          builder.onLoad({ filter: /.*/, namespace: 'openmail-test-store' }, () => ({
            contents: STORE_STUB,
            loader: 'js'
          }))
        }
      }
    ]
  })
  const module = { exports: {} }
  new Function('module', 'exports', 'require', result.outputFiles[0].text)(
    module,
    module.exports,
    require
  )
  return module.exports
}

function snapshotPath(root, deviceId) {
  return join(root, 'OpenMail', 'devices', `${deviceId}.omsync`)
}

function assertSnapshotFile(root, deviceId) {
  const path = snapshotPath(root, deviceId)
  if (!existsSync(path)) throw new Error(`folder transport did not create ${path}`)
}

async function assertRejects(name, operation, expected) {
  try {
    await operation()
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (message.includes(expected)) return
    throw new Error(`${name}: unexpected error "${message}"`)
  }
  throw new Error(`${name}: expected an error`)
}

function assertErrorContains(name, operation, expected) {
  try {
    operation()
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (message.includes(expected)) return
    throw new Error(`${name}: unexpected error "${message}"`)
  }
  throw new Error(`${name}: expected an error`)
}
