import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { app, BrowserWindow, shell } from 'electron'
import log from 'electron-log/main'
import { autoUpdater } from 'electron-updater'
import { i18nError } from '../shared/i18n'
import type { UpdateState } from '../shared/settings'

const CHECK_INTERVAL_MS = 30 * 60 * 1000

let started = false
let state: UpdateState = { status: 'idle' }

/**
 * True when the running .app has no Developer ID Application authority.
 * Squirrel.Mac refuses ad-hoc or development-signed code, so in-app install is
 * unavailable and the downloaded zip must be installed by hand. Windows
 * installers do not use this branch.
 */
export function needsManualInstall(
  platform: NodeJS.Platform,
  packaged: boolean,
  codesignOutput: () => string
): boolean {
  if (platform !== 'darwin' || !packaged) return false
  try {
    return !codesignOutput().includes('Authority=Developer ID Application:')
  } catch {
    // codesign or the app display failed; assume the worst for updates.
    return true
  }
}

function readCodesignOutput(): string {
  const result = spawnSync('codesign', ['--display', '--verbose=2', app.getPath('exe')], {
    encoding: 'utf8'
  })
  if (result.error || result.status !== 0) throw result.error ?? new Error('codesign failed')
  return `${result.stdout ?? ''}${result.stderr ?? ''}`
}

export function decideUpdateAction(
  platform: NodeJS.Platform,
  packaged: boolean,
  state: UpdateState
): { kind: 'ignore' } | { kind: 'install' } | { kind: 'manual'; file: string | null } {
  if (!packaged) return { kind: 'ignore' }
  if (state.status !== 'downloaded') {
    // Windows installs as soon as the download completes. A missing UpdateState
    // race must still reach the installer the user just triggered.
    return platform === 'win32' ? { kind: 'install' } : { kind: 'ignore' }
  }
  if (state.manualInstall) {
    return { kind: 'manual', file: state.downloadedFile ?? null }
  }
  return { kind: 'install' }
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
  const action = decideUpdateAction(process.platform, app.isPackaged, state)
  if (action.kind === 'install') {
    autoUpdater.quitAndInstall(true, true)
  } else if (action.kind === 'manual' && action.file && existsSync(action.file)) {
    // A build without a Developer ID Authority cannot install the update in-app;
    // reveal the exact file so the user can install it manually.
    shell.showItemInFolder(action.file)
  }
}

export function classifyUpdateDownload(
  info: { version: string; downloadedFile?: string },
  manualInstall: boolean
): UpdateState {
  return {
    status: 'downloaded',
    version: info.version,
    manualInstall: manualInstall || undefined,
    downloadedFile: manualInstall ? info.downloadedFile : undefined
  }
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
    const manualInstall = needsManualInstall(process.platform, app.isPackaged, readCodesignOutput)
    log.info(
      '[auto-updater] downloaded',
      info.version,
      manualInstall ? '— manual install required' : '— will install on quit'
    )
    setState(classifyUpdateDownload(info, manualInstall))
  })

  autoUpdater.checkForUpdatesAndNotify().catch((err) => log.error('[auto-updater] check', err))

  setInterval(() => {
    autoUpdater.checkForUpdatesAndNotify().catch((err) => log.error('[auto-updater] poll', err))
  }, CHECK_INTERVAL_MS)
}
