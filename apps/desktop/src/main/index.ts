import { join } from 'node:path'
import { electronApp, is, optimizer } from '@electron-toolkit/utils'
import { app, BrowserWindow, shell } from 'electron'
import type { AppNavigation } from '../shared/settings'
import { list as listAccounts } from './accounts-store'
import { appIconImage, applyAppIcon } from './app-icon'
import { startAutoUpdater } from './auto-updater'
import { backfillFromMessages, isEmpty as contactsEmpty } from './contacts-store'
import { initDb } from './db'
import { registerIpcHandlers } from './ipc'
import { initLogger } from './logger'
import { initMcpService, stopMcpService } from './mcp-service'
import { initMenuBar, isMenuBarEnabled, stopMenuBar } from './menu-bar'
import { initPendingArchive } from './pending-archive'
import { initPermissionConsent } from './permission-gate'
import { getUiSettings, initSettings } from './settings-store'
import { fetchAllNow, startScheduler, stopScheduler } from './sync-scheduler'
import { applyThemeSource, applyWindowStyle } from './window-style'

const windows = new Set<BrowserWindow>()
let mainWindow: BrowserWindow | null = null

/** Re-apply the persisted theme + window chrome to every open window. */
async function applyNativeChrome(): Promise<void> {
  const settings = await getUiSettings()
  applyThemeSource(settings.theme)
  applyAppIcon(settings.iconStyle)
  for (const win of windows) applyWindowStyle(win, settings.windowStyle)
}

function navigationRoute(target: AppNavigation): string {
  const params = new URLSearchParams()
  if (target.message) {
    params.set('messageAccount', target.message.accountId)
    params.set('messageUid', String(target.message.uid))
    params.set('messageUidValidity', String(target.message.uidValidity))
  }
  if (target.command === 'compose') params.set('compose', '1')
  const query = params.toString()
  return `${target.path}${query ? `?${query}` : ''}`
}

async function createWindow(initialRoute?: string): Promise<BrowserWindow> {
  const settings = await getUiSettings()
  const window = new BrowserWindow({
    width: 1100,
    height: 760,
    show: false,
    autoHideMenuBar: true,
    titleBarStyle: 'hiddenInset',
    backgroundColor: '#00000000',
    ...(process.platform !== 'darwin' ? { icon: appIconImage(settings.iconStyle) } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false
    }
  })
  mainWindow = window
  windows.add(window)
  window.on('closed', () => {
    windows.delete(window)
    if (mainWindow === window) mainWindow = null
  })
  applyWindowStyle(window, settings.windowStyle)

  window.on('ready-to-show', () => window.show())

  window.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url)
    return { action: 'deny' }
  })

  if (is.dev && process.env.ELECTRON_RENDERER_URL) {
    await window.loadURL(`${process.env.ELECTRON_RENDERER_URL}#${initialRoute ?? ''}`)
  } else {
    await window.loadFile(
      join(__dirname, '../renderer/index.html'),
      initialRoute ? { hash: initialRoute } : undefined
    )
  }
  return window
}

async function showMainWindow(target?: AppNavigation): Promise<void> {
  let window = mainWindow
  if (!window || window.isDestroyed()) {
    window = await createWindow(target ? navigationRoute(target) : undefined)
  } else {
    if (window.isMinimized()) window.restore()
    window.show()
    if (target) window.webContents.send('app:navigate', target)
  }
  if (window.isDestroyed()) return
  if (!window.isVisible()) window.show()
  if (process.platform === 'darwin') app.focus({ steal: true })
  window.focus()
}

initLogger()

app.whenReady().then(async () => {
  electronApp.setAppUserModelId('com.rodgervvv.openmail')

  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  initDb()
  await initSettings()
  initPermissionConsent(join(app.getPath('userData'), 'permission-consent.json'))
  // One-shot: populate the derived contacts address book from existing
  // cached messages. Only runs on the first launch after shipping contacts
  // (or after a user wiped the DB). Subsequent writes come from imap-sync
  // and smtp-send hooks.
  if (contactsEmpty()) {
    try {
      const accounts = await listAccounts()
      const byEmail = new Map<string, { id: string; email: string }>()
      for (const a of accounts) byEmail.set(a.email.toLowerCase(), { id: a.id, email: a.email })
      const n = backfillFromMessages(byEmail)
      if (n > 0) console.log(`[contacts] backfilled ${n} sightings from cached messages`)
    } catch (err) {
      console.error('[contacts] backfill failed:', err)
    }
  }
  await applyNativeChrome()
  registerIpcHandlers()
  try {
    await initMcpService({
      openNavigation: (target) => showMainWindow(target)
    })
  } catch (error) {
    console.error('[mcp] initialization failed:', error)
  }
  // Re-schedule any archive/unarchive batches that survived a restart.
  // Must run after the DB is open but before the first window loads so the
  // renderer's initial `listPendingBatches` call sees a warm state.
  initPendingArchive()
  startScheduler()
  startAutoUpdater()
  await initMenuBar({
    openApp: showMainWindow,
    sync: async () => {
      await fetchAllNow()
    }
  })
  await createWindow()

  app.on('activate', () => {
    void showMainWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && !isMenuBarEnabled()) app.quit()
})

app.on('before-quit', () => {
  stopMenuBar()
  stopScheduler()
  void stopMcpService()
})
