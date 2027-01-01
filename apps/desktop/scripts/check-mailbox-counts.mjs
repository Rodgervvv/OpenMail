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
 * Regression check for per-account mailbox badges: native IMAP folder STATUS
 * counts survive discovery, canonical inbox/sent/drafts counts drive their
 * native rows, and an unrelated folder keeps its server-reported unseen badge.
 * Runs against a temporary database and the in-process fake IMAP server only.
 */
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

if (process.env.OPENMAIL_MAILBOX_COUNTS_CHILD !== '1') {
  const executable =
    process.platform === 'darwin'
      ? join(ROOT, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')
      : process.platform === 'win32'
        ? join(ROOT, 'node_modules/electron/dist/electron.exe')
        : join(ROOT, 'node_modules/electron/dist/electron')
  const result = spawnSync(executable, [fileURLToPath(import.meta.url)], {
    cwd: ROOT,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', OPENMAIL_MAILBOX_COUNTS_CHILD: '1' },
    stdio: 'inherit'
  })
  if (result.error) throw result.error
  process.exit(result.status ?? 1)
}

const require = createRequire(import.meta.url)
const { startFakeMailServer } = await import('./mcp-fake-mail-servers.mjs')
const dir = mkdtempSync(join(tmpdir(), 'openmail-mailbox-counts-'))
const databasePath = join(dir, 'cache.sqlite')

try {
  const fake = await startFakeMailServer()
  try {
    const result = await build({
      stdin: {
        contents: `
          export { syncAccount } from './src/main/imap-sync.ts'
          export { setPermissionRuntimeForTests } from './src/main/permission-gate.ts'
          export { closeDb, initDb } from './src/main/db.ts'
          export {
            listMailboxes,
            mailboxStatusCounts,
            setMailboxCounts
          } from './src/main/native-mailbox-store.ts'
          export { getCounts } from './src/main/messages-store.ts'
          export { mailViewCount, nativeMailboxCount } from './src/renderer/src/lib/mail-counts.ts'
        `,
        resolveDir: ROOT
      },
      bundle: true,
      format: 'cjs',
      platform: 'node',
      write: false,
      logLevel: 'silent',
      external: ['better-sqlite3', 'imapflow', 'mailparser'],
      plugins: [
        assetStubPlugin(),
        {
          name: 'mailbox-counts-stubs',
          setup(builder) {
            builder.onResolve({ filter: /^electron$/ }, () => ({
              path: 'electron',
              namespace: 'mailbox-counts-electron'
            }))
            builder.onLoad({ filter: /.*/, namespace: 'mailbox-counts-electron' }, () => ({
              loader: 'js',
              contents: `exports.app = { getPath: () => ${JSON.stringify(dir)}, isPackaged: false }
exports.BrowserWindow = { getAllWindows: () => [] }
exports.shell = { openExternal() {}, showItemInFolder() {} }
exports.safeStorage = {
  isEncryptionAvailable: () => false,
  encryptString: () => { throw new Error('unexpected safeStorage use') },
  decryptString: () => { throw new Error('unexpected safeStorage use') }
}`
            }))
            builder.onResolve({ filter: /accounts-store$/ }, () => ({
              path: 'accounts',
              namespace: 'mailbox-counts-accounts'
            }))
            builder.onLoad({ filter: /.*/, namespace: 'mailbox-counts-accounts' }, () => ({
              loader: 'js',
              contents: `exports.getPassword = async () => 'fixture-pass'`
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
    )(production, production.exports, require, join(ROOT, 'scripts/check-mailbox-counts.cjs'), ROOT)
    const {
      closeDb,
      getCounts,
      initDb,
      listMailboxes,
      mailViewCount,
      mailboxStatusCounts,
      nativeMailboxCount,
      setPermissionRuntimeForTests,
      setMailboxCounts,
      syncAccount
    } = production.exports

    setPermissionRuntimeForTests({ platform: 'linux' })
    initDb(databasePath)

    const account = {
      id: 'mailbox-counts-account',
      provider: 'custom',
      email: 'counts@example.test',
      username: 'counts@example.test',
      imap: { host: '127.0.0.1', port: fake.imapPort, encryption: 'none' },
      smtp: { host: '127.0.0.1', port: fake.smtpPort, encryption: 'none' },
      fetchWindow: '7d',
      analyzeOnAdd: false
    }
    fake.registerAccount({
      user: account.username,
      accountId: account.id,
      email: account.email,
      password: 'fixture-pass'
    })
    fake.addMessage(account.email, 'INBOX', {
      subject: 'Unread one',
      from: 'sender@example.test',
      to: [account.email],
      body: 'one',
      flags: []
    })
    fake.addMessage(account.email, 'INBOX', {
      subject: 'Unread two',
      from: 'sender@example.test',
      to: [account.email],
      body: 'two',
      flags: []
    })
    fake.addMessage(account.email, 'INBOX', {
      subject: 'Already read',
      from: 'sender@example.test',
      to: [account.email],
      body: 'three',
      flags: ['\\Seen']
    })
    fake.addMessage(account.email, 'Sent', {
      subject: 'Sent copy',
      from: account.email,
      to: ['sender@example.test'],
      body: 'sent',
      flags: ['\\Seen']
    })
    fake.addMessage(account.email, 'Drafts', {
      subject: 'Draft one',
      from: account.email,
      to: ['sender@example.test'],
      body: 'draft one',
      flags: ['\\Draft']
    })
    fake.addMessage(account.email, 'Drafts', {
      subject: 'Draft two',
      from: account.email,
      to: ['sender@example.test'],
      body: 'draft two',
      flags: ['\\Draft']
    })
    for (const flags of [['\\Seen'], ['\\Seen'], []]) {
      fake.addMessage(account.email, 'Archive', {
        subject: 'Archived',
        from: 'sender@example.test',
        to: [account.email],
        body: 'archive',
        flags
      })
    }
    fake.addMessage(account.email, 'Projects', {
      subject: 'Project update',
      from: 'sender@example.test',
      to: [account.email],
      body: 'project',
      flags: []
    })

    await syncAccount(account, 0, () => {})

    const mailboxes = listMailboxes(account.id)
    const byPath = new Map(mailboxes.map((mailbox) => [mailbox.path, mailbox]))
    const archive = byPath.get('Archive')
    const projects = byPath.get('Projects')
    const inbox = byPath.get('INBOX')
    const sent = byPath.get('Sent')
    const drafts = byPath.get('Drafts')
    assert(
      archive && projects && inbox && sent && drafts,
      'syncAccount must discover the fake account mailboxes'
    )
    assert(
      fake.stats.imapCommands.some((command) =>
        /\sSTATUS (?:Archive|Projects) \(MESSAGES UNSEEN\)$/.test(command)
      ),
      'mailbox discovery must request per-mailbox MESSAGES and UNSEEN status'
    )

    assert.deepEqual(
      mailboxStatusCounts([
        { path: 'Archive', status: { messages: 3, unseen: 1 } },
        { path: 'Broken', status: { error: new Error('STATUS failed') } }
      ]),
      [
        { path: 'Archive', unseenCount: 1, messageCount: 3 },
        { path: 'Broken', unseenCount: null, messageCount: null }
      ],
      'mailbox status parsing must preserve numeric counts and ignore failed STATUS replies'
    )
    assert.equal(
      setMailboxCounts(account.id, [
        { path: 'Archive', unseenCount: 1, messageCount: 3 },
        { path: 'Projects', unseenCount: 1, messageCount: 1 }
      ]),
      true,
      'persisting native folder counts must report a change'
    )
    const withCounts = new Map(listMailboxes(account.id).map((mailbox) => [mailbox.path, mailbox]))
    assert.equal(
      withCounts.get('Archive')?.unseenCount,
      1,
      'Archive unseen count must persist for the sidebar'
    )
    assert.equal(
      withCounts.get('Archive')?.messageCount,
      3,
      'Archive total count must persist for the sidebar'
    )
    assert.equal(
      withCounts.get('Projects')?.unseenCount,
      1,
      'custom folder unseen count must persist for the sidebar'
    )
    assert.equal(
      withCounts.get('Projects')?.messageCount,
      1,
      'custom folder total count must persist for the sidebar'
    )
    const refreshedProjects = withCounts.get('Projects')

    const counts = getCounts()
    assert.equal(counts.inboxUnread[account.id], 2, 'inbox unread count mismatch')
    assert.equal(counts.sent[account.id], 1, 'sent count mismatch')
    assert.equal(counts.drafts[account.id], 2, 'drafts count mismatch')

    assert.equal(mailViewCount('sent', account.id, counts), 1, 'per-account Sent badge missing')
    assert.equal(mailViewCount('sent', null, counts), 1, 'global Sent badge missing')
    assert.equal(nativeMailboxCount(inbox, account.id, counts), 2, 'Inbox folder badge missing')
    assert.equal(nativeMailboxCount(sent, account.id, counts), 1, 'Sent folder badge missing')
    assert.equal(nativeMailboxCount(drafts, account.id, counts), 2, 'Drafts folder badge missing')
    assert.equal(
      nativeMailboxCount(
        { ...sent, path: '已发送', name: '已发送', specialUse: null, unseenCount: 0 },
        account.id,
        counts
      ),
      1,
      'name-only Sent folder must use the canonical Sent count'
    )
    assert.equal(
      nativeMailboxCount(refreshedProjects, account.id, counts),
      1,
      'custom folder badge must use its unseen count'
    )

    closeDb()
    console.log(
      'mailbox counts: native folder STATUS, canonical Inbox/Sent/Drafts and sidebar badges passed'
    )
  } finally {
    await fake.close()
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}
