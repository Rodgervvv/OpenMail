import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { app, BrowserWindow, shell } from 'electron'
import log from 'electron-log/main'
import { autoUpdater } from 'electron-updater'
import { i18nError } from '../shared/i18n'
import type { UpdateState } from '../shared/settings'

const CHECK_INTERVAL_MS = 30 * 60 * 1000

let started = false
let state: UpdateState = { status: 'idle' }

/**
 * True when the running .app carries an ad-hoc signature (`-`). electron-updater
 * hands the zip to Squirrel.Mac, which refuses to install ad-hoc signed code,
 * so in-app install is unavailable — the downloaded zip must be installed by
 * hand. Only meaningful on macOS; Windows installers are unsigned but fine.
 */
function isAdHocSigned(): boolean {
  if (process.platform !== 'darwin' || !app.isPackaged) return false
  try {
    const output = execFileSync('codesign', ['--display', '--verbose=2', app.getPath('exe')], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    })
    // Ad-hoc signatures print `Signature=adhoc` / `flags=…(adhoc,runtime)`;
    // Developer ID builds print an `Authority=Developer ID Application: …` line.
    return output.includes('adhoc')
  } catch {
    // codesign missing or the display failed; assume the worst for updates.
    return true
  }
}

function setState(next: UpdateState): void {
  state = next
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send('app:updateState', state)
  }
}

export function getUpdateState(): UpdateState {
  return state
}

export function quitAndInstallUpdate(): void {
  if (!app.isPackaged) return
  if (state.status !== 'downloaded') return
  // An ad-hoc signed build cannot install the update in-app; reveal the
  // downloaded file so the user can replace the app manually. electron-updater
  // keeps it in `<cache>/openmail-updater/pending/` — `update.zip` on macOS,
  // the installer's own name on Windows.
  if (state.manualInstall) {
    const pending = join(homedir(), 'Library', 'Caches', 'openmail-updater', 'pending')
    if (existsSync(pending)) {
      const downloaded = existsSync(join(pending, 'update.zip'))
        ? join(pending, 'update.zip')
        : join(pending, readdirSync(pending).find((name) => name.endsWith('.exe')) ?? '')
      if (existsSync(downloaded)) shell.showItemInFolder(downloaded)
      else shell.showItemInFolder(pending)
    }
    return
  }
  // `isSilent = true` skips the installer UI; `isForceRunAfter = true` relaunches
  // the app immediately after install so the user doesn't have to reopen it.
  autoUpdater.quitAndInstall(true, true)
}

export async function checkForUpdatesManually(): Promise<UpdateState> {
  if (!app.isPackaged) {
    setState({ status: 'dev', message: i18nError('about.updateDev').message })
    return state
  }
  try {
    setState({ status: 'checking' })
    await autoUpdater.checkForUpdates()
  } catch (err) {
    log.error('[auto-updater] manual check failed', err)
    setState({ status: 'error', message: err instanceof Error ? err.message : String(err) })
  }
  return state
}

export function startAutoUpdater(): void {
  if (started) return
  started = true

  log.transports.file.level = 'info'
  autoUpdater.logger = log
  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true

  if (!app.isPackaged) {
    log.info('[auto-updater] dev mode — skipping')
    setState({ status: 'dev', message: i18nError('about.updateDev').message })
    return
  }

  autoUpdater.on('checking-for-update', () => setState({ status: 'checking' }))
  autoUpdater.on('error', (err) => {
    log.error('[auto-updater]', err)
    setState({ status: 'error', message: err instanceof Error ? err.message : String(err) })
  })
  autoUpdater.on('update-available', (info) => {
    log.info('[auto-updater] update available', info.version)
    setState({ status: 'available', version: info.version })
  })
  autoUpdater.on('update-not-available', (info) => {
    log.info('[auto-updater] up to date')
    setState({ status: 'not-available', version: info?.version })
  })
  autoUpdater.on('download-progress', (progress) => {
    setState({
      status: 'downloading',
      progress: typeof progress?.percent === 'number' ? progress.percent / 100 : undefined
    })
  })
  autoUpdater.on('update-downloaded', (info) => {
    const adHoc = isAdHocSigned()
    log.info(
      '[auto-updater] downloaded',
      info.version,
      adHoc ? '— ad-hoc signed build, manual install required' : '— will install on quit'
    )
    setState({ status: 'downloaded', version: info.version, manualInstall: adHoc || undefined })
  })

  autoUpdater.checkForUpdatesAndNotify().catch((err) => log.error('[auto-updater] check', err))

  setInterval(() => {
    autoUpdater.checkForUpdatesAndNotify().catch((err) => log.error('[auto-updater] poll', err))
  }, CHECK_INTERVAL_MS)
}
