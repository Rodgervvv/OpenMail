#!/usr/bin/env node
/**
 * Launch a packaged OpenMail.app through Playwright with a fresh temporary
 * profile and verify the packaged renderer, preload bridge, SQLite schema,
 * and clean process shutdown.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron } from '@playwright/test'

const input = process.argv[2]

if (!input) {
  console.error('usage: node scripts/smoke-packaged.mjs <OpenMail.app|executable>')
  process.exit(1)
}

const appPath = resolve(input)
const binary = appPath.endsWith('.app') ? join(appPath, 'Contents/MacOS/OpenMail') : appPath
if (!existsSync(binary)) {
  console.error(`[packaged smoke] executable not found: ${binary}`)
  process.exit(1)
}

const sessionRoot = mkdtempSync(join(tmpdir(), 'openmail-packaged-smoke-'))
const userData = join(sessionRoot, 'user-data')
let app
let passed = false

try {
  console.log(`[packaged smoke] launching ${binary}`)
  app = await electron.launch({
    executablePath: binary,
    args: [`--user-data-dir=${userData}`],
    env: {
      ...process.env,
      ELECTRON_ENABLE_LOGGING: '1'
    }
  })

  const metadata = await app.evaluate(({ app: electronApp }) => ({
    isPackaged: electronApp.isPackaged,
    userData: electronApp.getPath('userData')
  }))
  if (!metadata.isPackaged) throw new Error('application did not report packaged mode')
  if (canonicalPath(metadata.userData) !== canonicalPath(userData)) {
    throw new Error(`packaged app ignored its isolated profile: ${metadata.userData}`)
  }

  const win = await app.firstWindow()
  await win.waitForLoadState('domcontentloaded')
  const renderer = await waitForRenderer(win)
  if (
    !renderer.title ||
    renderer.bodyTextLength < 50 ||
    !renderer.bridge ||
    renderer.pollIntervalMinutes !== 5
  ) {
    throw new Error(`packaged renderer or preload check failed: ${JSON.stringify(renderer)}`)
  }

  const dbPath = join(userData, 'cache.sqlite')
  if (!existsSync(dbPath)) throw new Error(`packaged app did not create ${dbPath}`)
  const tables = sqliteTables(dbPath)
  if (!tables.includes('messages') || !tables.includes('account_sync_state')) {
    throw new Error(`core SQLite tables missing: ${tables.join(', ')}`)
  }
  if (statSync(dbPath).size === 0) throw new Error('cache.sqlite is empty')

  const child = app.process()
  const exited = new Promise((resolveExit) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolveExit({ code: child.exitCode, signal: child.signalCode })
      return
    }
    child.once('exit', (code, signal) => resolveExit({ code, signal }))
  })
  await app.close()
  const exit = await withTimeout(exited, 10_000, 'packaged app did not exit after close')
  if (exit.code !== 0) {
    throw new Error(`packaged app exited unsuccessfully: ${JSON.stringify(exit)}`)
  }

  passed = true
  console.log(`[packaged smoke] renderer, preload, SQLite, and shutdown passed (${sessionRoot})`)
} catch (error) {
  console.error(`[packaged smoke] failed: ${error?.message ?? error}`)
  console.error(`[packaged smoke] retained profile: ${sessionRoot}`)
  process.exitCode = 1
} finally {
  if (app && !passed) await app.close().catch(() => {})
  if (passed) rmSync(sessionRoot, { recursive: true, force: true })
}

function sqliteTables(path) {
  const result = spawnSync(
    'sqlite3',
    [path, 'select name from sqlite_master where type = "table"'],
    { encoding: 'utf8' }
  )
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(result.stderr || 'SQLite schema check failed')
  return result.stdout.split(/\r?\n/).filter(Boolean)
}

function canonicalPath(path) {
  return realpathSync(resolve(path))
}

async function waitForRenderer(window) {
  let latest
  for (let attempt = 0; attempt < 40; attempt += 1) {
    latest = await window.evaluate(async () => {
      const settings = await window.api.settings.get()
      return {
        title: document.title,
        bodyTextLength: document.body?.innerText.length ?? 0,
        bridge: Boolean(window.api?.settings?.get),
        pollIntervalMinutes: settings.pollIntervalMinutes
      }
    })
    if (latest.title && latest.bodyTextLength >= 50 && latest.bridge) return latest
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  return latest
}

async function withTimeout(promise, milliseconds, message) {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), milliseconds)
  })
  try {
    return await Promise.race([promise, timeout])
  } finally {
    clearTimeout(timer)
  }
}
