#!/usr/bin/env node
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from '@playwright/test'

/**
 * Regression check for the All Unread view: opening a message marks it read
 * server-side, but the row must stay pinned in place until the reader leaves
 * that message or exits the reading state.
 */
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
if (process.env.OPENMAIL_UNREAD_LIST_ELECTRON_CHILD !== '1') {
  const executable =
    process.platform === 'darwin'
      ? join(ROOT, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')
      : process.platform === 'win32'
        ? join(ROOT, 'node_modules/electron/dist/electron.exe')
        : join(ROOT, 'node_modules/electron/dist/electron')
  const result = spawnSync(executable, [fileURLToPath(import.meta.url)], {
    cwd: ROOT,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      OPENMAIL_UNREAD_LIST_ELECTRON_CHILD: '1'
    },
    stdio: 'inherit'
  })
  if (result.error) throw result.error
  process.exit(result.status ?? 1)
}

const require = createRequire(import.meta.url)
const Database = require('better-sqlite3')
const dir = mkdtempSync(join(tmpdir(), 'openmail-unread-list-'))
const userData = join(dir, 'user-data')
const entry = join(dir, 'start.cjs')
mkdirSync(userData)

writeFileSync(
  join(userData, 'accounts.json'),
  JSON.stringify({
    accounts: [
      ['work', '工作邮箱'],
      ['personal', '个人邮箱']
    ].map(([id, label]) => ({
      id,
      provider: 'custom',
      email: `${id}@example.test`,
      label,
      username: `${id}@example.test`,
      imap: { host: '127.0.0.1', port: 1, encryption: 'none' },
      smtp: { host: '127.0.0.1', port: 1, encryption: 'none' },
      fetchWindow: '7d',
      fetchHistoryFromMs: Date.now() - 7 * 86400000,
      encryptedPassword: 'eA==',
      createdAt: new Date().toISOString()
    }))
  })
)
writeFileSync(
  join(userData, 'permission-consent.json'),
  JSON.stringify({ keychain: 'denied', localNetwork: 'denied' })
)
writeFileSync(
  entry,
  [
    "const { app } = require('electron')",
    `app.setPath('userData', ${JSON.stringify(userData)})`,
    "app.commandLine.appendSwitch('disable-renderer-backgrounding')",
    "app.on('browser-window-created', (_event, window) => {",
    '  window.show = () => {}',
    '  window.webContents.setBackgroundThrottling(false)',
    '})',
    `require(${JSON.stringify(join(ROOT, 'out/main/index.js'))})`
  ].join('\n')
)

function launchDesktop() {
  const environment = { ...process.env, NODE_ENV: 'development', OPENMAIL_AGENT: '1' }
  delete environment.ELECTRON_RUN_AS_NODE
  return electron.launch({
    args: [`--user-data-dir=${userData}`, entry],
    cwd: ROOT,
    env: environment,
    timeout: 15000
  })
}

function insertMessage(db, { accountId, uid, name, address, subject, body, date }) {
  db.prepare(
    `INSERT INTO messages(
      account_id, uid_validity, uid, message_id, subject, from_name, from_address,
      date_ms, seen, body_text, fetched_at_ms, snippet, thread_key
    ) VALUES (?, 1, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`
  ).run(
    accountId,
    uid,
    `${uid}@fixture.test`,
    subject,
    name,
    address,
    date,
    body,
    Date.now(),
    body,
    `${uid}@fixture.test`
  )
}

async function waitForSeen(page, accountId, uid) {
  await page.waitForFunction(
    async ([nextAccountId, nextUid]) => {
      const message = await window.api.messages.get(nextAccountId, nextUid, 'inbox')
      return message?.seen === true
    },
    [accountId, uid],
    { timeout: 6000 }
  )
}

async function rootAnchors(page) {
  return page
    .locator('.mail-list-root [data-mail-anchor]')
    .evaluateAll((rows) => rows.map((row) => row.dataset.mailAnchor))
}

async function rowSelected(page, scope, messageKey) {
  return page
    .locator(`${scope} [data-mail-anchor="${messageKey}"] .mail-single-message`)
    .getAttribute('data-selected')
}

let app = null
let db = null

try {
  app = await launchDesktop()
  const page = await app.firstWindow({ timeout: 15000 })
  page.setDefaultTimeout(8000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.waitForFunction(() => Boolean(window.api?.settings))
  await page.evaluate(() => window.api.settings.setUiLanguage('zh-CN'))
  await page.waitForFunction(() => document.documentElement.lang === 'zh-CN')

  db = new Database(join(userData, 'cache.sqlite'))
  db.exec('PRAGMA busy_timeout = 2000')
  const now = Date.now()
  insertMessage(db, {
    accountId: 'work',
    uid: 1,
    name: 'Solo Sender',
    address: 'solo@example.test',
    subject: 'Solo unread',
    body: 'Solo body',
    date: now - 1000
  })
  insertMessage(db, {
    accountId: 'personal',
    uid: 2,
    name: 'Second Sender',
    address: 'second@example.test',
    subject: 'Second unread',
    body: 'Second body',
    date: now - 2000
  })
  insertMessage(db, {
    accountId: 'work',
    uid: 3,
    name: 'Pair Sender',
    address: 'pair@example.test',
    subject: 'Pair latest',
    body: 'Pair latest body',
    date: now - 500
  })
  insertMessage(db, {
    accountId: 'work',
    uid: 4,
    name: 'Pair Sender',
    address: 'pair@example.test',
    subject: 'Pair older',
    body: 'Pair older body',
    date: now - 1500
  })

  await page.evaluate(() => {
    location.hash = '#/mail/unread'
  })
  await page.getByRole('heading', { name: '所有未读', exact: true }).waitFor()
  await page.locator('#message-work-inbox-1-1').waitFor()
  await page.locator('#message-work-inbox-1-3').waitFor()

  // A sender with one unread message must stay open after the reader marks it
  // read, instead of auto-returning to the root list.
  await page.evaluate(() => {
    window.__soloViewChanges = []
    const stage = document.querySelector('.mail-list-stage')
    window.__soloViewObserver = new MutationObserver(() => {
      window.__soloViewChanges.push(stage.dataset.view)
    })
    window.__soloViewObserver.observe(stage, {
      attributes: true,
      attributeFilter: ['data-view']
    })
  })
  await page.locator('#message-work-inbox-1-1').click()
  await page.locator('.mail-list-stage[data-view="sender"]').waitFor()
  await page.evaluate(() => {
    window.__soloViewChanges = []
  })
  const reader = page.getByTestId('reader')
  await reader.getByText('Solo body', { exact: true }).waitFor()
  await waitForSeen(page, 'work', 1)
  await page.waitForTimeout(500)

  assert.equal(await page.locator('.mail-list-stage').getAttribute('data-view'), 'sender')
  assert.deepEqual(
    await page.evaluate(() => window.__soloViewChanges),
    [],
    'single-message sender view must not jump back to the root list'
  )
  const soloRow = page.locator('.mail-list-sender [data-mail-anchor="work:inbox:1:1"]')
  assert.equal(await soloRow.count(), 1, 'the open message must remain in the sender list')
  assert.equal(await rowSelected(page, '.mail-list-sender', 'work:inbox:1:1'), 'true')
  assert.equal(
    await soloRow.locator('.mail-unread-dot').count(),
    0,
    'pinned row reflects read state'
  )
  assert.equal(await reader.getByText('Solo body', { exact: true }).count(), 1)

  await page.getByRole('button', { name: '返回收件箱' }).click()
  await page.locator('.mail-list-stage[data-view="root"]').waitFor()
  assert.equal(
    await page.locator('.mail-list-root [data-mail-anchor="work:inbox:1:1"]').count(),
    0,
    'leaving the reading state drops the pinned read message'
  )
  await reader.getByText('选择一封邮件', { exact: true }).waitFor()

  // Switching to another message in the same sender pane drops the previously
  // pinned read message and keeps the newly opened one.
  await page.locator('#message-work-inbox-1-3').click()
  await page.locator('.mail-list-stage[data-view="sender"]').waitFor()
  await reader.getByText('Pair latest body', { exact: true }).waitFor()
  await waitForSeen(page, 'work', 3)
  await page.waitForTimeout(500)
  assert.equal(
    await page.locator('.mail-list-sender [data-mail-anchor="work:inbox:1:3"]').count(),
    1
  )
  assert.equal(
    await page.locator('.mail-list-sender [data-mail-anchor="work:inbox:1:4"]').count(),
    1
  )
  await page.locator('#sender-message-work-inbox-1-4').click()
  await reader.getByText('Pair older body', { exact: true }).waitFor()
  await waitForSeen(page, 'work', 4)
  await page.waitForTimeout(500)
  assert.equal(
    await page.locator('.mail-list-sender [data-mail-anchor="work:inbox:1:3"]').count(),
    0,
    'switching messages removes the previously pinned row'
  )
  assert.equal(await rowSelected(page, '.mail-list-sender', 'work:inbox:1:4'), 'true')

  // Flattened lists must keep the selected row mounted, in place and selected
  // across the server-filtered refetch triggered by mark-as-read.
  await page.evaluate(() =>
    window.api.settings.setSenderGrouping({ enabled: false, disabledSenders: [] })
  )
  insertMessage(db, {
    accountId: 'work',
    uid: 5,
    name: 'Flat One',
    address: 'flat-one@example.test',
    subject: 'Flat one',
    body: 'Flat one body',
    date: now - 300
  })
  insertMessage(db, {
    accountId: 'personal',
    uid: 6,
    name: 'Flat Two',
    address: 'flat-two@example.test',
    subject: 'Flat two',
    body: 'Flat two body',
    date: now - 400
  })
  await page.reload()
  await page.waitForFunction(() => Boolean(window.api?.settings))
  await page.waitForFunction(() => document.documentElement.lang === 'zh-CN')
  await page.getByRole('heading', { name: '所有未读', exact: true }).waitFor()
  await page.locator('#message-work-inbox-1-5').waitFor()

  const anchorsBefore = await rootAnchors(page)
  assert.ok(anchorsBefore.includes('work:inbox:1:5'))
  assert.ok(anchorsBefore.includes('personal:inbox:1:6'))
  await page.evaluate(() => {
    window.__flatRowDisappeared = false
    const targetId = 'message-work-inbox-1-5'
    const root = document.querySelector('.mail-list-root')
    window.__flatObserver = new MutationObserver(() => {
      if (!document.getElementById(targetId)) window.__flatRowDisappeared = true
    })
    window.__flatObserver.observe(root, {
      childList: true,
      subtree: true,
      attributes: true
    })
  })
  await page.locator('#message-work-inbox-1-5').click()
  await reader.getByText('Flat one body', { exact: true }).waitFor()
  await waitForSeen(page, 'work', 5)
  await page.waitForTimeout(500)

  assert.equal(await page.locator('.mail-list-stage').getAttribute('data-view'), 'root')
  assert.equal(
    await page.locator('.mail-list-root [data-mail-anchor="work:inbox:1:5"]').count(),
    1,
    'selected unread row must stay mounted after mark-as-read refetch'
  )
  assert.equal(await rowSelected(page, '.mail-list-root', 'work:inbox:1:5'), 'true')
  assert.equal(
    await page.evaluate(() => window.__flatRowDisappeared),
    false,
    'selected row must not flash out of the list'
  )
  assert.deepEqual(await rootAnchors(page), anchorsBefore, 'pinned row must keep its list position')

  await page.locator('#message-personal-inbox-1-6').click()
  await reader.getByText('Flat two body', { exact: true }).waitFor()
  await waitForSeen(page, 'personal', 6)
  await page.waitForTimeout(500)
  assert.equal(
    await page.locator('.mail-list-root [data-mail-anchor="work:inbox:1:5"]').count(),
    0,
    'previously pinned row drops after switching to another message'
  )
  assert.equal(await rowSelected(page, '.mail-list-root', 'personal:inbox:1:6'), 'true')

  await page.evaluate(() => {
    location.hash = '#/mail/inbox'
  })
  await page.locator('.mail-list-stage').waitFor()
  await page.evaluate(() => {
    location.hash = '#/mail/unread'
  })
  await page.getByRole('heading', { name: '所有未读', exact: true }).waitFor()
  await page.waitForTimeout(300)
  assert.equal(
    await page.locator('.mail-list-root [data-mail-anchor="personal:inbox:1:6"]').count(),
    0,
    're-entering the unread view must not retain a previously read message'
  )
  await reader.getByText('选择一封邮件', { exact: true }).waitFor()

  assert.deepEqual(errors, [])
  console.log(
    'unread list: sender view stability, message switching, flat-list position and exit cleanup passed'
  )
} finally {
  db?.close()
  await app?.close().catch(() => {})
  rmSync(dir, { recursive: true, force: true })
}
