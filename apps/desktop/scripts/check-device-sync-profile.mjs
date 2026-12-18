import { readFileSync, writeFileSync } from 'node:fs'
import { decryptSnapshot, encryptSnapshot } from '../src/main/device-sync/crypto.ts'
import { runSyncRound } from '../src/main/device-sync/engine.ts'
import { createFolderTransport } from '../src/main/device-sync/folder.ts'
import { createGitTransport } from '../src/main/device-sync/git.ts'
import { createLibsqlTransport } from '../src/main/device-sync/libsql.ts'
import { createWebDavTransport } from '../src/main/device-sync/webdav.ts'

// Bundled by check-device-sync-transports.mjs into a fresh Node worker for each
// sync round. No state is shared between the two simulated device profiles.
const requestPath = requireEnv('OPENMAIL_SYNC_REQUEST')
const statePath = requireEnv('OPENMAIL_SYNC_STATE')
const resultPath = requireEnv('OPENMAIL_SYNC_RESULT')
const state = JSON.parse(readFileSync(statePath, 'utf8'))

if (globalThis.__openmailSyncTestState !== undefined) {
  throw new Error('worker inherited another profile')
}
globalThis.__openmailSyncTestState = state

void run().catch((error) => {
  const message = error instanceof Error ? error.message : String(error)
  writeResult({ ok: false, error: message })
  console.error(message)
  process.exitCode = 1
})

async function run() {
  const request = JSON.parse(readFileSync(requestPath, 'utf8'))
  const transport = transportFor(request.transport, request.passphrase)
  if (request.testTransport) await transport.test()
  const result = await runSyncRound({
    transport,
    device: state.device,
    passphrase: request.passphrase,
    lastPushedHash: request.lastPushedHash,
    remoteEtags: request.remoteEtags,
    decrypt: decryptSnapshot,
    encrypt: encryptSnapshot
  })
  writeFileSync(statePath, JSON.stringify(state, null, 2))
  writeResult({ ok: true, result })
}

function transportFor(spec, passphrase) {
  if (spec.kind === 'folder') return createFolderTransport(spec.root)
  if (spec.kind === 'git') return createGitTransport(spec)
  if (spec.kind === 'webdav') {
    return createWebDavTransport({
      url: spec.url,
      username: spec.username,
      password: spec.password,
      directory: spec.directory,
      allowSelfSigned: spec.allowSelfSigned
    })
  }
  return createLibsqlTransport(
    { databaseUrl: spec.databaseUrl, authToken: spec.authToken },
    passphrase
  )
}

function writeResult(result) {
  writeFileSync(resultPath, JSON.stringify(result, null, 2))
}

function requireEnv(name) {
  const value = process.env[name]
  if (!value) throw new Error(`missing ${name}`)
  return value
}
