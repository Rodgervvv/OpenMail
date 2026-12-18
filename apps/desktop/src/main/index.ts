import { join } from 'node:path'
import { electronApp, is, optimizer } from '@electron-toolkit/utils'
import { app, BrowserWindow, shell } from 'electron'
import { list as listAccounts } from './accounts-store'
import { appIconImage, applyAppIcon } from './app-icon'
import { startAutoUpdater } from './auto-updater'
import { backfillFromMessages, isEmpty as contactsEmpty } from './contacts-store'
import { initDb } from './db'
import { registerIpcHandlers } from './ipc'
import { initLogger } from './logger'
import { initPendingArchive } from './pending-archive'
import { getUiSettings, initSettings } from './settings-store'
import { startScheduler, stopScheduler } from './sync-scheduler'
import { applyThemeSource, applyWindowStyle } from './window-style'

const windows = new Set<BrowserWindow>()

/** Re-apply the persisted theme + window chrome to every open window. */
async function applyNativeChrome(): Promise<void> {
  const settings = await getUiSettings()
  applyThemeSource(settings.theme)
  applyAppIcon(settings.iconStyle)
  for (const win of windows) applyWindowStyle(win, settings.windowStyle)
}

async function createWindow(): Promise<void> {
  const settings = await getUiSettings()
  const mainWindow = new BrowserWindow({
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
  windows.add(mainWindow)
  mainWindow.on('closed', () => windows.delete(mainWindow))
  applyWindowStyle(mainWindow, settings.windowStyle)

  mainWindow.on('ready-to-show', () => mainWindow.show())

  mainWindow.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url)
    return { action: 'deny' }
  })

  if (is.dev && process.env.ELECTRON_RENDERER_URL) {
    mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

initLogger()

app.whenReady().then(async () => {
  electronApp.setAppUserModelId('com.rodgervvv.openmail')

  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  initDb()
  await initSettings()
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
  // Re-schedule any archive/unarchive batches that survived a restart.
  // Must run after the DB is open but before the first window loads so the
  // renderer's initial `listPendingBatches` call sees a warm state.
  initPendingArchive()
  startScheduler()
  startAutoUpdater()
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => {
  stopScheduler()
})
