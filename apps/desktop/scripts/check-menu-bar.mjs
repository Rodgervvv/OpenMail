#!/usr/bin/env node
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from '@playwright/test'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
if (process.env.OPENMAIL_MENU_BAR_ELECTRON_CHILD !== '1') {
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
      OPENMAIL_MENU_BAR_ELECTRON_CHILD: '1'
    },
    stdio: 'inherit'
  })
  if (result.error) throw result.error
  process.exit(result.status ?? 1)
}

const require = createRequire(import.meta.url)
const Database = require('better-sqlite3')
const dir = mkdtempSync(join(tmpdir(), 'openmail-menu-bar-'))
const userData = join(dir, 'user-data')
const entry = join(dir, 'start.cjs')
const shots = process.env.OPENMAIL_MENU_BAR_SHOTS
mkdirSync(userData)

writeFileSync(
  join(userData, 'accounts.json'),
  JSON.stringify({
    accounts: [
      ['work', 'Work'],
      ['personal', 'Personal']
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
  entry,
  [
    "const { app } = require('electron')",
    `app.setPath('userData', ${JSON.stringify(userData)})`,
    `require(${JSON.stringify(join(ROOT, 'out/main/index.js'))})`
  ].join('\n')
)

function launchDesktop() {
  const environment = { ...process.env, NODE_ENV: 'development' }
  delete environment.ELECTRON_RUN_AS_NODE
  return electron.launch({
    args: [`--user-data-dir=${userData}`, entry],
    cwd: ROOT,
    env: environment,
    timeout: 15000
  })
}

let app

async function showPopoverWindow() {
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find((item) =>
      item.webContents.getURL().includes('#/menu-bar')
    )
    window?.show()
    window?.focus()
  })
}

try {
  app = await launchDesktop()
  const page = await app.firstWindow({ timeout: 15000 })
  page.setDefaultTimeout(8000)
  const pageErrors = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await page.waitForFunction(() => Boolean(window.api?.settings))
  await page.evaluate(() => window.api.settings.setUiLanguage('en'))
  await page.reload()
  await page.waitForFunction(() => Boolean(window.api?.settings))
  await page.evaluate(() => {
    window.location.hash = '#/settings/menu-bar'
  })
  await page.getByRole('heading', { name: 'Menu bar' }).waitFor()
  await page.getByText('Menu bar icon is hidden').waitFor()

  const masterSwitch = page.getByRole('switch', { name: 'Enable menu bar icon' })
  const unreadSwitch = page.getByRole('switch', { name: 'Show unread count in menu bar' })
  assert.equal(await masterSwitch.getAttribute('aria-checked'), 'false')
  assert.equal(await unreadSwitch.isDisabled(), true)

  await masterSwitch.click()
  await page.getByText('Menu bar icon is visible').waitFor()
  assert.equal(await masterSwitch.getAttribute('aria-checked'), 'true')
  assert.equal(await unreadSwitch.isDisabled(), false)
  assert.equal(
    await page.evaluate(async () => (await window.api.settings.get()).menuBar.enabled),
    true
  )

  await showPopoverWindow()
  await new Promise((resolveDelay) => setTimeout(resolveDelay, 300))
  const popover = app.windows().find((window) => window.url().includes('#/menu-bar'))
  assert.ok(
    popover,
    `menu-bar popover window not found: ${app
      .windows()
      .map((window) => window.url())
      .join(', ')}`
  )
  popover.setDefaultTimeout(8000)
  popover.on('pageerror', (error) => pageErrors.push(error.message))
  await popover.waitForFunction(() => Boolean(window.api?.menuBar))

  await page.evaluate(() => window.api.settings.setTheme('dark'))
  await popover.waitForFunction(() => document.documentElement.classList.contains('dark'))
  await page.evaluate(() => window.api.settings.setTheme('light'))
  await popover.waitForFunction(() => !document.documentElement.classList.contains('dark'))
  await page.evaluate(() => window.api.settings.setUiLanguage('zh-CN'))
  await popover.waitForFunction(
    () => document.documentElement.lang === 'zh-CN' && document.body.innerText.includes('最近未读')
  )
  await page.evaluate(() => window.api.settings.setUiLanguage('en'))
  await popover.waitForFunction(
    () =>
      document.documentElement.lang === 'en' &&
      document.body.innerText.toUpperCase().includes('RECENT UNREAD')
  )

  const db = new Database(join(userData, 'cache.sqlite'))
  const now = Date.now()
  try {
    db.exec('PRAGMA busy_timeout = 2000')
    const add = db.prepare(
      `INSERT INTO messages(account_id, uid_validity, uid, message_id, subject, from_name, from_address, date_ms, seen, body_text, fetched_at_ms, snippet, thread_key)
       VALUES (?, 1, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`
    )
    add.run(
      'work',
      1,
      'plan@example.test',
      'Quarterly plan ready',
      'Maya Chen',
      'maya@example.test',
      now - 60000,
      'Fixture body for deep link verification.',
      now,
      'Review the updated plan before Friday.',
      'plan@example.test'
    )
    add.run(
      'personal',
      2,
      'photos@example.test',
      'Weekend photo album',
      'Alex Rivera',
      'alex@example.test',
      now - 120000,
      'Photos from the weekend trip.',
      now,
      'The photos are ready to view.',
      'photos@example.test'
    )
    add.run(
      'work',
      3,
      'invoice@example.test',
      'Invoice needs approval',
      'Billing',
      'billing@example.test',
      now - 180000,
      'Please approve the invoice.',
      now,
      'Invoice INV-2048 is waiting for approval.',
      'invoice@example.test'
    )
  } finally {
    db.close()
  }

  await showPopoverWindow()
  await popover.reload()
  await popover.waitForFunction(() => Boolean(window.api?.menuBar))
  await popover.getByText('Quarterly plan ready').waitFor()
  await popover.getByText('3 unread').first().waitFor()
  if (shots) {
    mkdirSync(shots, { recursive: true })
    await popover.screenshot({ path: join(shots, 'menu-bar-popover.png') })
    await page.screenshot({ path: join(shots, 'settings-menu-bar.png') })
    await page
      .getByText(/Closing the main window leaves OpenMail in the menu bar/)
      .scrollIntoViewIfNeeded()
    await page.screenshot({ path: join(shots, 'settings-menu-bar-preview.png') })
  }

  await popover.getByRole('button', { name: /Quarterly plan ready/ }).click()
  await page.getByText('Fixture body for deep link verification.').waitFor()
  await page.waitForFunction(() => window.location.hash === '#/mail/inbox')

  await showPopoverWindow()
  await popover.getByRole('button', { name: 'New message' }).click()
  await page.getByRole('dialog').waitFor()
  assert.match(await page.getByRole('dialog').innerText(), /New Message/)
  await page.keyboard.press('Escape')
  await page.getByRole('dialog').waitFor({ state: 'hidden' })

  await app.evaluate(({ BrowserWindow }) => {
    const main = BrowserWindow.getAllWindows().find(
      (window) => !window.webContents.getURL().includes('#/menu-bar')
    )
    main?.close()
  })
  await new Promise((resolveDelay) => setTimeout(resolveDelay, 350))
  const resident = await app.evaluate(({ app, BrowserWindow }) => ({
    ready: app.isReady(),
    urls: BrowserWindow.getAllWindows().map((window) => window.webContents.getURL())
  }))
  assert.equal(resident.ready, true)
  assert.equal(resident.urls.length, 1)
  assert.match(resident.urls[0], /#\/menu-bar$/)

  const reopenedPromise = app.waitForEvent('window', { timeout: 8000 })
  await popover.evaluate(() => window.api.menuBar.open({ path: '/settings/menu-bar' }))
  const reopened = await reopenedPromise
  reopened.setDefaultTimeout(8000)
  await reopened.waitForFunction(() => Boolean(window.api?.settings))
  await reopened.getByRole('heading', { name: 'Menu bar' }).waitFor()

  await reopened.getByRole('switch', { name: 'Enable menu bar icon' }).click()
  await reopened.getByText('Menu bar icon is hidden').waitFor()
  assert.equal(
    await reopened.evaluate(async () => (await window.api.settings.get()).menuBar.enabled),
    false
  )
  const remaining = await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().map((window) => window.webContents.getURL())
  )
  assert.equal(
    remaining.some((url) => url.includes('#/menu-bar')),
    false
  )
  assert.deepEqual(pageErrors, [])
  console.log(
    'Menu bar toggle, live theme/language sync, popover unread state, message deep link, compose action, and resident reopen passed.'
  )
} finally {
  await app?.close().catch(() => {})
  rmSync(dir, { recursive: true, force: true })
}
