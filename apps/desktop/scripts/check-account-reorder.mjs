#!/usr/bin/env node
import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from '@playwright/test'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const ACCOUNT_COUNT = 14
const dir = mkdtempSync(join(tmpdir(), 'openmail-account-reorder-'))
const userData = join(dir, 'user-data')
const accountsPath = join(userData, 'accounts.json')
const entry = join(dir, 'start.cjs')
const shots = process.env.OPENMAIL_REORDER_SHOTS
let restricted = false
let app = null

function accountFixture(index) {
  const id = `acct-${String(index + 1).padStart(2, '0')}`
  const fetchWindow = index === 0 ? 'all' : '7d'
  return {
    id,
    provider: 'custom',
    email: `${id}@example.test`,
    label: `邮箱 ${String(index + 1).padStart(2, '0')}`,
    username: `${id}@example.test`,
    imap: { host: '127.0.0.1', port: 1, encryption: 'none' },
    smtp: { host: '127.0.0.1', port: 1, encryption: 'none' },
    fetchWindow,
    fetchHistoryFromMs: fetchWindow === 'all' ? null : Date.now() - 7 * 86400000,
    encryptedPassword: 'eA==',
    createdAt: new Date().toISOString()
  }
}

function writeFixture() {
  mkdirSync(userData, { recursive: true })
  writeFileSync(
    join(userData, 'permission-consent.json'),
    JSON.stringify({ keychain: 'denied', localNetwork: 'denied' })
  )
  writeFileSync(
    accountsPath,
    JSON.stringify({
      accounts: Array.from({ length: ACCOUNT_COUNT }, (_, index) => accountFixture(index))
    })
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
}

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

async function openAccountsPage(instance) {
  const page = await instance.firstWindow({ timeout: 15000 })
  page.setDefaultTimeout(8000)
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await page.waitForFunction(() => Boolean(window.api?.accounts))
  await page.evaluate(async () => {
    await window.api.settings.setUiLanguage('zh-CN')
    location.hash = '#/settings/accounts'
  })
  const theme = process.env.OPENMAIL_REORDER_THEME
  if (theme === 'light' || theme === 'dark') {
    await page.evaluate((next) => window.api.settings.setTheme(next), theme)
    await page.waitForFunction(
      (next) => document.documentElement.classList.contains('dark') === (next === 'dark'),
      theme
    )
  }
  await page.waitForSelector('h2:has-text("电子邮件账户")')
  await page.waitForFunction(() => document.querySelectorAll('[data-account-id]').length > 0)
  return page
}

const pageErrors = []

async function domOrder(page) {
  return page
    .locator('[data-account-id]')
    .evaluateAll((rows) => rows.map((row) => row.dataset.accountId))
}

async function storedOrder() {
  return JSON.parse(readFileSync(accountsPath, 'utf8')).accounts.map((account) => account.id)
}

async function waitForOrder(page, expected) {
  await page.waitForFunction(
    (ids) =>
      JSON.stringify(
        Array.from(document.querySelectorAll('[data-account-id]')).map(
          (row) => row.dataset.accountId
        )
      ) === JSON.stringify(ids),
    expected
  )
  assert.deepEqual(await domOrder(page), expected)
}

async function waitForStored(expected, timeout = 5000) {
  const deadline = Date.now() + timeout
  let actual = []
  while (Date.now() < deadline) {
    try {
      actual = await storedOrder()
      if (JSON.stringify(actual) === JSON.stringify(expected)) return
    } catch {
      // The store writes via an atomic rename, so retry any transient read.
    }
    await new Promise((resolve) => setTimeout(resolve, 40))
  }
  assert.deepEqual(actual, expected, 'persisted account order')
}

async function waitForReorderIdle(page) {
  await page.waitForFunction(
    () => document.querySelector('ul[aria-label]')?.getAttribute('aria-busy') === 'false'
  )
}

function movedOrder(order, sourceId, targetIndex) {
  const next = order.slice()
  const [moved] = next.splice(next.indexOf(sourceId), 1)
  next.splice(targetIndex, 0, moved)
  return next
}

async function handleFor(page, accountId) {
  return page.locator(`[data-account-id="${accountId}"] button[aria-label^="拖动调整"]`)
}

async function pointerYForBoundary(page, boundary) {
  return page.locator('[data-account-id]').evaluateAll((rows, target) => {
    const rects = rows.map((row) => row.getBoundingClientRect())
    if (target === 0) return rects[0].top + 6
    if (target === rects.length) return rects[rects.length - 1].bottom - 6
    return rects[target].top + rects[target].height * 0.2
  }, boundary)
}

async function beginPointerDrag(page, accountId) {
  const handle = await handleFor(page, accountId)
  const box = await handle.boundingBox()
  assert.ok(box, `${accountId} handle should be visible`)
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x, y + 8, { steps: 3 })
  await page.waitForSelector('[data-drag-preview="true"]')
  return { x, y }
}

async function captureScreenshot(page, filename) {
  if (!shots) return
  mkdirSync(shots, { recursive: true })
  await page.evaluate(() => {
    const style = document.createElement('style')
    style.dataset.checkScreenshot = 'true'
    style.textContent = `
      html.window-vibrant body,
      html.window-translucent body { background-color: var(--background) !important; }
      html.window-vibrant .bg-surface,
      html.window-translucent .bg-surface { background-color: var(--surface) !important; }
      html.window-vibrant .bg-sidebar,
      html.window-translucent .bg-sidebar { background-color: var(--sidebar) !important; }
    `
    document.head.appendChild(style)
  })
  try {
    await page.screenshot({ path: join(shots, filename) })
  } finally {
    await page.evaluate(() => {
      document.querySelector('style[data-check-screenshot="true"]')?.remove()
    })
  }
}

async function dragAccountByPointer(page, accountId, targetIndex) {
  const before = await domOrder(page)
  const originalIndex = before.indexOf(accountId)
  assert.ok(originalIndex >= 0)
  const boundary = targetIndex > originalIndex ? targetIndex + 1 : targetIndex
  const { x } = await beginPointerDrag(page, accountId)
  const targetY = await pointerYForBoundary(page, boundary)
  await page.mouse.move(x, targetY, { steps: 12 })
  await page.waitForFunction((boundaryIndex) => {
    const rows = Array.from(document.querySelectorAll('[data-account-id]'))
    if (boundaryIndex === rows.length) {
      return rows.at(-1)?.querySelector('[data-drop-indicator="after"]') !== null
    }
    return rows[boundaryIndex]?.querySelector('[data-drop-indicator="before"]') !== null
  }, boundary)
  assert.equal(await page.locator('[data-drop-indicator]').count(), 1)
  assert.equal(await page.locator('[data-drag-preview="true"]').count(), 1)
  const dragging = page.locator(`[data-account-id="${accountId}"]`)
  assert.equal(await dragging.getAttribute('data-dragging'), 'pointer')
  assert.equal(
    await page
      .locator('[data-account-id] input')
      .evaluateAll((inputs) => inputs.every((input) => input.disabled)),
    true
  )
  assert.equal(
    await page
      .locator('[data-account-id] button[aria-label^="移除"]')
      .evaluateAll((buttons) => buttons.every((button) => button.disabled)),
    true
  )
  assert.equal(
    await page.getByRole('button', { name: '添加账户', exact: true }).first().isDisabled(),
    true
  )
  await captureScreenshot(page, 'account-reorder-dragging.png')
  await page.mouse.up()
  const expected = movedOrder(before, accountId, targetIndex)
  await waitForOrder(page, expected)
  await waitForReorderIdle(page)
  await waitForStored(expected)
}

async function checkInitialMarkup(page) {
  const rows = page.locator('[data-account-id]')
  assert.equal(await rows.count(), ACCOUNT_COUNT)
  const buttonSummary = await rows.evaluateAll((items) =>
    items.map((row) =>
      Array.from(row.querySelectorAll('button')).map((button) => button.getAttribute('aria-label'))
    )
  )
  for (const labels of buttonSummary) {
    assert.equal(labels.length, 3, 'each row exposes drag, edit and remove controls')
    assert.match(labels[0], /^拖动调整 .+ 的顺序$/)
    assert.match(labels[1], /^编辑 /)
    assert.match(labels[2], /^移除 /)
    assert.ok(!labels.some((label) => /上移|下移/.test(label)))
  }
  const firstRow = rows.first()
  const firstName = firstRow.locator('p').first()
  assert.equal(await firstName.textContent(), '邮箱 01')
  assert.ok(await firstName.evaluate((element) => element.classList.contains('font-semibold')))
  assert.equal(
    await firstRow.locator('input').count(),
    0,
    'account name is no longer an inline editor'
  )
  const firstRowText = await firstRow.locator('p').nth(1).textContent()
  assert.ok(!firstRowText?.includes('127.0.0.1'), 'account details hide IMAP host and port')
  assert.ok(firstRowText?.includes('所有邮件'))
  assert.ok(!firstRowText?.includes('所有邮件起'), 'all-mail label has no trailing 起')
  assert.equal(await page.getByText('拖动左侧手柄调整账户顺序。', { exact: true }).count(), 1)
  const instructions = page.locator('#account-reorder-instructions')
  assert.equal(
    await instructions.textContent(),
    '按空格或回车拿起账户，使用上下方向键移动，再按空格或回车放下；按 Esc 取消。'
  )
  const firstHandle = page.locator('[data-account-id] button[aria-label^="拖动调整"]').first()
  assert.equal(await firstHandle.getAttribute('aria-describedby'), 'account-reorder-instructions')
  assert.equal(await firstHandle.getAttribute('aria-disabled'), 'false')
  assert.equal(await firstHandle.getAttribute('tabindex'), '0')
  assert.equal(
    await page.getByRole('button', { name: '添加账户', exact: true }).first().isDisabled(),
    false
  )
  await captureScreenshot(page, 'account-reorder-initial.png')
}

async function checkAccountEditor(page) {
  const accountId = (await domOrder(page))[0]
  const row = page.locator(`[data-account-id="${accountId}"]`)
  await row.getByRole('button', { name: `编辑 ${accountId}@example.test` }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('heading', { name: '编辑电子邮件账户' }).waitFor()
  assert.equal(await dialog.getByLabel('电子邮件地址').inputValue(), `${accountId}@example.test`)
  assert.equal(await dialog.getByLabel('账户名称').inputValue(), '邮箱 01')
  assert.equal(await dialog.getByLabel('专用密码 / 授权码').inputValue(), '')
  assert.equal(
    await dialog
      .getByRole('button', { name: '所有邮件', exact: true })
      .getAttribute('aria-pressed'),
    'true'
  )
  assert.equal(
    await dialog.getByRole('button', { name: '所有邮件', exact: true }).locator('svg').count(),
    1
  )
  assert.equal(
    await dialog.getByRole('button', { name: '最近 30 天', exact: true }).locator('svg').count(),
    0
  )
  assert.equal(
    await dialog
      .getByRole('button', { name: '跟随全局', exact: true })
      .getAttribute('aria-pressed'),
    'false'
  )
  assert.equal(
    await dialog.getByRole('button', { name: '跟随全局', exact: true }).locator('svg').count(),
    0
  )
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  await dialog.waitFor({ state: 'detached' })
}

async function checkClickBelowThreshold(page) {
  const before = await domOrder(page)
  const handle = await handleFor(page, before[0])
  const box = await handle.boundingBox()
  assert.ok(box)
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 2, y + 2)
  assert.equal(await page.locator('[data-drag-preview="true"]').count(), 0)
  await page.mouse.up()
  assert.deepEqual(await domOrder(page), before)
  assert.deepEqual(await storedOrder(), before)
}

async function checkPointerCancelPaths(page) {
  const before = await domOrder(page)
  const accountId = before[0]
  const { x } = await beginPointerDrag(page, accountId)
  await page.mouse.move(x, await pointerYForBoundary(page, 3), { steps: 8 })
  await page.waitForSelector('[data-drop-indicator]')
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !document.querySelector('[data-drag-preview="true"]'))
  await page.mouse.up()
  assert.deepEqual(await domOrder(page), before)
  assert.deepEqual(await storedOrder(), before)

  const secondDrag = await beginPointerDrag(page, accountId)
  await page.mouse.move(secondDrag.x, await pointerYForBoundary(page, 2), { steps: 8 })
  await page.evaluate(() => window.dispatchEvent(new Event('blur')))
  await page.waitForFunction(() => !document.querySelector('[data-drag-preview="true"]'))
  await page.mouse.up()
  assert.deepEqual(await domOrder(page), before)
  assert.deepEqual(await storedOrder(), before)
}

async function statusText(page) {
  return page.locator('p[role="status"][aria-live="polite"][aria-atomic="true"]').textContent()
}

async function checkKeyboardReorder(page) {
  const before = await domOrder(page)
  const accountId = before[0]
  const email = `${accountId}@example.test`
  const handle = await handleFor(page, accountId)
  await handle.focus()
  await page.keyboard.press('Space')
  await page.waitForFunction(
    (id) => document.querySelector(`[data-account-id="${id}"]`)?.dataset.dragging === 'keyboard',
    accountId
  )
  assert.ok(
    (await statusText(page))?.includes(`已拿起 ${email}，共 14 个账户。使用上下方向键移动。`)
  )
  await page.keyboard.press('ArrowDown')
  assert.match(await statusText(page), /已移动到第 2 位，共 14 位/)
  await page.keyboard.press('ArrowDown')
  assert.match(await statusText(page), /已移动到第 3 位，共 14 位/)
  assert.equal(await page.locator('[data-drop-indicator]').count(), 1)
  await page.keyboard.press('Tab')
  assert.equal(await handle.evaluate((node) => document.activeElement === node), true)
  await page.keyboard.press('Space')
  const expected = movedOrder(before, accountId, 2)
  await waitForOrder(page, expected)
  await waitForReorderIdle(page)
  assert.ok((await statusText(page))?.includes(`已放下 ${email}，当前为第 3 位。`))
  await waitForStored(expected)

  const afterDrop = await domOrder(page)
  const nextId = afterDrop[0]
  const nextHandle = await handleFor(page, nextId)
  await nextHandle.focus()
  await page.keyboard.press('Enter')
  await page.waitForFunction(
    (id) => document.querySelector(`[data-account-id="${id}"]`)?.dataset.dragging === 'keyboard',
    nextId
  )
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !document.querySelector('[data-dragging="keyboard"]'))
  assert.match(await statusText(page), /已取消调整/)
  assert.deepEqual(await domOrder(page), afterDrop)
  assert.deepEqual(await storedOrder(), afterDrop)
}

async function checkFailedReorderRollsBack(page) {
  const before = await domOrder(page)
  await page.evaluate(() => {
    const list = document.querySelector('ul[aria-label]')
    let scroller = list?.parentElement ?? null
    while (scroller) {
      if (scroller.scrollHeight > scroller.clientHeight) {
        scroller.scrollTop = 0
        break
      }
      scroller = scroller.parentElement
    }
  })
  const accountId = before[0]
  const handle = await handleFor(page, accountId)
  await handle.focus()
  await page.keyboard.press('Space')
  await page.keyboard.press('ArrowDown')
  chmodSync(userData, 0o555)
  restricted = true
  try {
    await page.keyboard.press('Space')
    await page.waitForFunction(() =>
      Array.from(document.querySelectorAll('[data-sonner-toast]')).some((toast) =>
        /EACCES|EPERM|permission denied/i.test(toast.textContent ?? '')
      )
    )
    await waitForOrder(page, before)
    await waitForReorderIdle(page)
    assert.equal(
      await page
        .locator('[data-account-id] input')
        .evaluateAll((inputs) => inputs.some((input) => input.disabled)),
      false
    )
  } finally {
    chmodSync(userData, dirMode)
    restricted = false
  }
  assert.deepEqual(await storedOrder(), before)
}

async function checkAutoScroll(page) {
  const before = await domOrder(page)
  const accountId = before[0]
  const { x } = await beginPointerDrag(page, accountId)
  const scroller = await page.evaluate(() => {
    const list = document.querySelector('ul[aria-label]')
    let node = list?.parentElement ?? null
    while (node) {
      const style = getComputedStyle(node)
      if (
        (style.overflowY === 'auto' || style.overflowY === 'scroll') &&
        node.scrollHeight > node.clientHeight
      ) {
        const rect = node.getBoundingClientRect()
        return { bottom: rect.bottom, max: node.scrollHeight - node.clientHeight }
      }
      node = node.parentElement
    }
    return null
  })
  assert.ok(scroller, 'settings content should have an active scroll container')
  await page.mouse.move(x, scroller.bottom - 10, { steps: 8 })
  await page.waitForFunction(
    () => {
      const list = document.querySelector('ul[aria-label]')
      let node = list?.parentElement ?? null
      while (node) {
        if (node.scrollHeight > node.clientHeight && node.scrollTop > 0) return true
        node = node.parentElement
      }
      return false
    },
    undefined,
    { timeout: 5000 }
  )
  await page.waitForFunction(
    (max) => {
      const list = document.querySelector('ul[aria-label]')
      let node = list?.parentElement ?? null
      while (node) {
        if (node.scrollHeight > node.clientHeight) return node.scrollTop >= max - 2
        node = node.parentElement
      }
      return false
    },
    scroller.max,
    { timeout: 5000 }
  )
  assert.equal(await page.locator('[data-drag-preview="true"]').count(), 1)
  await page.mouse.up()
  const expected = movedOrder(before, accountId, before.length - 1)
  await waitForOrder(page, expected)
  await waitForReorderIdle(page)
  await waitForStored(expected)
}

async function checkSingleAccountState(page) {
  const order = await domOrder(page)
  await page.evaluate(async (ids) => {
    for (const id of ids) await window.api.accounts.remove(id)
  }, order.slice(1))
  await page.reload()
  await page.waitForSelector('h2:has-text("电子邮件账户")')
  await page.waitForFunction(() => document.querySelectorAll('[data-account-id]').length === 1)
  assert.equal(await page.getByText('拖动左侧手柄调整账户顺序。', { exact: true }).count(), 0)
  assert.equal(await page.locator('#account-reorder-instructions').count(), 0)
  const handle = page.locator('[data-account-id] button[aria-label^="拖动调整"]').first()
  assert.equal(await handle.getAttribute('aria-disabled'), 'true')
  assert.equal(await handle.getAttribute('tabindex'), '-1')
  assert.equal(await handle.getAttribute('aria-describedby'), null)
  assert.equal(await page.locator('[data-account-id] button').count(), 3)
}

writeFixture()
const dirMode = statSync(userData).mode & 0o777

try {
  app = await launchDesktop()
  let page = await openAccountsPage(app)
  await checkInitialMarkup(page)
  await checkAccountEditor(page)
  await checkClickBelowThreshold(page)
  await dragAccountByPointer(page, (await domOrder(page))[0], 2)
  await checkKeyboardReorder(page)
  await checkPointerCancelPaths(page)
  await checkFailedReorderRollsBack(page)
  await checkAutoScroll(page)
  assert.deepEqual(pageErrors, [])

  const persisted = await domOrder(page)
  await app.close()
  app = null
  app = await launchDesktop()
  page = await openAccountsPage(app)
  assert.deepEqual(await domOrder(page), persisted, 'order survives an app restart')
  await checkSingleAccountState(page)
  assert.deepEqual(pageErrors, [])
  console.log(
    'account reorder: pointer drag, keyboard drag, cancel paths, rollback, auto-scroll, restart persistence and single-account state passed'
  )
} finally {
  if (restricted) chmodSync(userData, dirMode)
  if (app) await app.close().catch(() => {})
  rmSync(dir, { recursive: true, force: true })
}
