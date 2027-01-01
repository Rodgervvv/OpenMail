#!/usr/bin/env node
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { assetStubPlugin } from './esbuild-asset-stub.mjs'

/**
 * Regression checks for cached-message attachment cleanup used by sync,
 * reconciliation, permanent pruning, and message deletion. Runs with the
 * Electron-matched better-sqlite3 binary against a temporary database only.
 */
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

if (process.env.OPENMAIL_MAIL_CACHE_CHILD !== '1') {
  const executable =
    process.platform === 'darwin'
      ? join(ROOT, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')
      : process.platform === 'win32'
        ? join(ROOT, 'node_modules/electron/dist/electron.exe')
        : join(ROOT, 'node_modules/electron/dist/electron')
  const result = spawnSync(executable, [fileURLToPath(import.meta.url)], {
    cwd: ROOT,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', OPENMAIL_MAIL_CACHE_CHILD: '1' },
    stdio: 'inherit'
  })
  if (result.error) throw result.error
  process.exit(result.status ?? 1)
}

const require = createRequire(import.meta.url)
const dir = mkdtempSync(join(tmpdir(), 'openmail-mail-cache-'))
const databasePath = join(dir, 'cache.sqlite')

try {
  const result = await build({
    stdin: {
      contents: `
        export { normalizeAttachments, replaceMessageAttachments, deleteOrphanedAttachments } from './src/main/attachment-store.ts'
        export { deleteMessage, prunePermanent, reconcileInbox } from './src/main/messages-store.ts'
        export { closeDb, initDb } from './src/main/db.ts'
      `,
      resolveDir: ROOT
    },
    bundle: true,
    format: 'cjs',
    platform: 'node',
    write: false,
    logLevel: 'silent',
    plugins: [
      assetStubPlugin(),
      {
        name: 'mail-cache-electron-stub',
        setup(builder) {
          builder.onResolve({ filter: /^electron$/ }, () => ({
            path: 'electron',
            namespace: 'mail-cache-electron'
          }))
          builder.onLoad({ filter: /.*/, namespace: 'mail-cache-electron' }, () => ({
            loader: 'js',
            contents: `exports.app = { getPath: () => ${JSON.stringify(dir)} }`
          }))
          builder.onResolve({ filter: /^better-sqlite3$/ }, () => ({
            path: 'better-sqlite3',
            external: true
          }))
        }
      }
    ]
  })
  if (result.errors.length > 0) {
    throw new Error(result.errors.map((error) => error.text).join('\n'))
  }

  const production = { exports: {} }
  new Function(
    'module',
    'exports',
    'require',
    '__filename',
    '__dirname',
    result.outputFiles[0].text
  )(production, production.exports, require, join(ROOT, 'scripts/check-mail-cache.cjs'), ROOT)
  const {
    closeDb,
    deleteMessage,
    deleteOrphanedAttachments,
    initDb,
    normalizeAttachments,
    prunePermanent,
    reconcileInbox,
    replaceMessageAttachments
  } = production.exports

  const db = initDb(databasePath)
  const accountId = 'cache-check@example.test'
  const attachments = normalizeAttachments([
    { filename: 'fixture.txt', mime: 'text/plain', bytes: Buffer.from('fixture') }
  ])
  const now = Date.now()
  const insertInbox = db.prepare(
    `INSERT INTO messages(account_id, uid_validity, uid, date_ms, fetched_at_ms)
     VALUES (?, ?, ?, ?, ?)`
  )
  const insertFolder = db.prepare(
    `INSERT INTO folder_messages(account_id, folder, uid_validity, uid, date_ms, fetched_at_ms)
     VALUES (?, ?, ?, ?, ?, ?)`
  )
  const insertNative = db.prepare(
    `INSERT INTO native_mailbox_messages(account_id, mailbox_path, uid_validity, uid, date_ms, fetched_at_ms)
     VALUES (?, ?, ?, ?, ?, ?)`
  )
  const uidsIn = (folder) =>
    db
      .prepare(
        'SELECT uid FROM message_attachments WHERE account_id = ? AND folder = ? ORDER BY uid'
      )
      .all(accountId, folder)
      .map((row) => row.uid)

  insertInbox.run(accountId, 1, 10, now, now)
  replaceMessageAttachments(accountId, 'inbox', 1, 10, attachments)
  replaceMessageAttachments(accountId, 'inbox', 1, 999, attachments)
  deleteOrphanedAttachments(accountId, 'inbox')
  assert.deepEqual(uidsIn('inbox'), [10], 'inbox cleanup must retain a live attachment')

  replaceMessageAttachments(accountId, 'inbox', 2, 998, attachments)
  deleteOrphanedAttachments(accountId, 'inbox', 2)
  assert.deepEqual(uidsIn('inbox'), [10], 'uid-scoped inbox cleanup must remove only its orphan')

  insertFolder.run(accountId, 'sent', 1, 20, now, now)
  replaceMessageAttachments(accountId, 'sent', 1, 20, attachments)
  replaceMessageAttachments(accountId, 'sent', 1, 997, attachments)
  deleteOrphanedAttachments(accountId, 'sent', 1)
  assert.deepEqual(uidsIn('sent'), [20], 'sent cleanup must retain live attachments')

  insertFolder.run(accountId, 'drafts', 1, 30, now, now)
  replaceMessageAttachments(accountId, 'drafts', 1, 30, attachments)
  replaceMessageAttachments(accountId, 'drafts', 1, 996, attachments)
  deleteOrphanedAttachments(accountId, 'drafts')
  assert.deepEqual(uidsIn('drafts'), [30], 'drafts cleanup must retain live attachments')

  const mailboxPath = 'Archive/Fixture'
  const nativeFolder = `mailbox:${mailboxPath}`
  insertNative.run(accountId, mailboxPath, 1, 40, now, now)
  replaceMessageAttachments(accountId, nativeFolder, 1, 40, attachments)
  replaceMessageAttachments(accountId, nativeFolder, 1, 995, attachments)
  deleteOrphanedAttachments(accountId, nativeFolder, 1)
  assert.deepEqual(uidsIn(nativeFolder), [40], 'native-folder cleanup must retain live attachments')

  assert.doesNotThrow(
    () => prunePermanent(new Map([[accountId, null]]), 30 * 86_400_000, 7 * 86_400_000),
    'pre-sync permanent pruning must not fail on inbox attachment cleanup'
  )
  assert.doesNotThrow(
    () =>
      reconcileInbox({
        accountId,
        uidValidity: 1,
        serverUids: [10],
        syncFromMs: 0,
        archiveRetentionMs: 30 * 86_400_000,
        now
      }),
    'inbox reconciliation must not fail on uid-scoped attachment cleanup'
  )
  assert.doesNotThrow(
    () => deleteMessage(accountId, 10),
    'single-message deletion must not fail on inbox attachment cleanup'
  )
  assert.deepEqual(uidsIn('inbox'), [], 'deleting the message must remove its attachments')

  closeDb()
  console.log('mail cache: inbox, uid-scoped, sent, drafts and native attachment cleanup passed')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
