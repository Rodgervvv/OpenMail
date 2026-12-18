import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { is } from '@electron-toolkit/utils'
import {
  app,
  BrowserWindow,
  Menu,
  type MenuItemConstructorOptions,
  type NativeImage,
  nativeImage,
  screen,
  shell,
  Tray
} from 'electron'
import menuBarIcon2x from '../../resources/icons/menu-bar@2x.png?asset'
import menuBarIcon from '../../resources/icons/menu-bar.png?asset'
import {
  type ConcreteLanguage,
  effectiveLanguage,
  type MessageKey,
  type MessageParams,
  translate
} from '../shared/i18n'
import { type AppNavigation, MENU_BAR_DEFAULT, type MenuBarSettings } from '../shared/settings'
import { appIconImage } from './app-icon'
import { countUnreadInbox } from './messages-store'
import * as store from './settings-store'

const POPOVER_WIDTH = 376
const POPOVER_HEIGHT = 500
const POPOVER_GAP = 6
const BLUR_HIDE_DELAY_MS = 90
const SHOW_BLUR_GUARD_MS = 180

type MenuBarDependencies = {
  openApp: (target?: AppNavigation) => Promise<void>
  sync: () => Promise<void>
}

let dependencies: MenuBarDependencies | null = null
let tray: Tray | null = null
let popover: BrowserWindow | null = null
let popoverReady: Promise<BrowserWindow | null> | null = null
let settings: MenuBarSettings = { ...MENU_BAR_DEFAULT }
let language: ConcreteLanguage = 'en'
let blurTimer: NodeJS.Timeout | null = null
let showBlurGuardUntil = 0
let quitting = false

function copy(key: MessageKey, params?: MessageParams): string {
  return translate(language, key, params)
}

function formatUnreadBadge(count: number): string {
  return count > 99 ? '99+' : String(count)
}

function unreadCount(): number {
  try {
    return countUnreadInbox()
  } catch {
    return 0
  }
}

export function updateMenuBarUnreadBadge(): void {
  if (!tray || tray.isDestroyed()) return
  const count = unreadCount()
  if (process.platform === 'darwin') {
    const title = settings.showUnreadCount && count > 0 ? ` ${formatUnreadBadge(count)}` : ''
    if (title) tray.setTitle(title, { fontType: 'monospacedDigit' })
    else tray.setTitle('')
  }
  tray.setToolTip(count > 0 ? copy('menuBar.tooltipUnread', { count }) : 'OpenMail')
}

function createTrayImage(): NativeImage {
  if (process.platform !== 'darwin') {
    return appIconImage('monogram').resize({ width: 18, height: 18, quality: 'best' })
  }
  const image = nativeImage.createFromPath(menuBarIcon)
  if (image.isEmpty()) {
    return appIconImage('monogram').resize({ width: 18, height: 18, quality: 'best' })
  }
  try {
    const retina = readFileSync(menuBarIcon2x).toString('base64')
    image.addRepresentation({
      scaleFactor: 2,
      width: 18,
      height: 18,
      dataURL: `data:image/png;base64,${retina}`
    })
  } catch {
    // The 1x representation still works if the retina asset is unavailable.
  }
  image.setTemplateImage(true)
  return image
}

function buildTrayMenu(): Menu {
  const template: MenuItemConstructorOptions[] = [
    {
      label: copy('menuBar.openApp'),
      click: () => void openMenuBarTarget()
    },
    {
      label: copy('nav.newMessage'),
      click: () => void openMenuBarTarget({ path: '/mail/inbox', command: 'compose' })
    },
    {
      label: copy('nav.fetchAll'),
      click: () => {
        void dependencies?.sync().catch((error) => {
          console.error('[menu-bar] manual fetch failed:', error)
        })
      }
    },
    { type: 'separator' },
    {
      label: copy('nav.settings'),
      click: () => void openMenuBarTarget({ path: '/settings/menu-bar' })
    },
    { type: 'separator' },
    {
      label: copy('menuBar.quit'),
      click: () => app.quit()
    }
  ]
  return Menu.buildFromTemplate(template)
}

function showContextMenu(): void {
  if (!tray || tray.isDestroyed()) return
  hidePopover()
  tray.popUpContextMenu(buildTrayMenu())
}

function createTray(): void {
  if (tray && !tray.isDestroyed()) return
  tray = new Tray(createTrayImage())
  tray.setToolTip('OpenMail')
  tray.on('click', () => togglePopover())
  if (process.platform === 'linux') {
    tray.setContextMenu(buildTrayMenu())
  } else {
    tray.on('right-click', () => showContextMenu())
  }
  updateMenuBarUnreadBadge()
}

function cancelBlurHide(): void {
  if (blurTimer) {
    clearTimeout(blurTimer)
    blurTimer = null
  }
}

function scheduleBlurHide(): void {
  if (quitting || Date.now() < showBlurGuardUntil) return
  cancelBlurHide()
  blurTimer = setTimeout(() => {
    blurTimer = null
    if (!popover || popover.isDestroyed()) return
    if (popover.webContents.isDevToolsOpened()) return
    if (!popover.isFocused()) hidePopover()
  }, BLUR_HIDE_DELAY_MS)
}

function createPopoverWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: POPOVER_WIDTH,
    height: POPOVER_HEIGHT,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: process.platform === 'darwin',
    roundedCorners: true,
    acceptFirstMouse: true,
    backgroundColor: '#00000000',
    ...(process.platform === 'darwin'
      ? {
          type: 'panel',
          vibrancy: 'popover' as const,
          visualEffectState: 'active' as const
        }
      : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false
    }
  })
  window.setAlwaysOnTop(true, 'pop-up-menu')
  if (process.platform === 'darwin') {
    window.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true
    })
    window.setHiddenInMissionControl(true)
  } else {
    window.setSkipTaskbar(true)
  }
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  window.on('blur', scheduleBlurHide)
  window.on('show', () => {
    showBlurGuardUntil = Date.now() + SHOW_BLUR_GUARD_MS
  })
  window.on('closed', () => {
    cancelBlurHide()
    if (popover === window) {
      popover = null
      popoverReady = null
    }
  })

  const loaded =
    is.dev && process.env.ELECTRON_RENDERER_URL
      ? window.loadURL(`${process.env.ELECTRON_RENDERER_URL}#/menu-bar`)
      : window.loadFile(join(__dirname, '../renderer/index.html'), { hash: '/menu-bar' })
  void loaded.catch((error) => console.error('[menu-bar] popover failed to load:', error))
  return window
}

function ensurePopover(): Promise<BrowserWindow | null> {
  if (popover && !popover.isDestroyed()) return Promise.resolve(popover)
  if (popoverReady) return popoverReady
  const window = createPopoverWindow()
  popover = window
  popoverReady = new Promise<BrowserWindow | null>((resolve) => {
    let settled = false
    const finish = (): void => {
      if (settled) return
      settled = true
      resolve(popover && !popover.isDestroyed() ? popover : null)
    }
    window.once('ready-to-show', finish)
    window.webContents.once('did-fail-load', finish)
  })
  return popoverReady
}

function positionPopover(window: BrowserWindow): void {
  const trayBounds = tray && !tray.isDestroyed() ? tray.getBounds() : null
  const hasTrayBounds = Boolean(trayBounds && trayBounds.width > 0 && trayBounds.height > 0)
  const cursor = hasTrayBounds ? null : screen.getCursorScreenPoint()
  const anchor = hasTrayBounds
    ? (trayBounds as NonNullable<typeof trayBounds>)
    : { x: cursor?.x ?? 0, y: cursor?.y ?? 0, width: 0, height: 0 }
  const display = screen.getDisplayNearestPoint({
    x: Math.round(anchor.x + anchor.width / 2),
    y: Math.round(anchor.y + anchor.height / 2)
  })
  const workArea = display.workArea
  const [width, height] = window.getSize()
  const anchorCenterX = anchor.x + anchor.width / 2
  const anchorCenterY = anchor.y + anchor.height / 2
  const placeBelow = anchorCenterY <= workArea.y + workArea.height / 2
  const rawX = Math.round(anchorCenterX - width / 2)
  const rawY = placeBelow ? anchor.y + anchor.height + POPOVER_GAP : anchor.y - height - POPOVER_GAP
  const x = Math.max(workArea.x + 8, Math.min(rawX, workArea.x + workArea.width - width - 8))
  const y = Math.max(workArea.y + 8, Math.min(rawY, workArea.y + workArea.height - height - 8))
  window.setBounds({ x, y, width, height })
}

async function showPopover(): Promise<void> {
  if (quitting) return
  const window = await ensurePopover()
  if (!window || window.isDestroyed() || quitting) return
  positionPopover(window)
  showBlurGuardUntil = Date.now() + SHOW_BLUR_GUARD_MS
  window.show()
  window.focus()
}

export function hidePopover(): void {
  cancelBlurHide()
  if (popover && !popover.isDestroyed() && popover.isVisible()) popover.hide()
}

function togglePopover(): void {
  cancelBlurHide()
  if (popover && !popover.isDestroyed() && popover.isVisible()) {
    hidePopover()
    return
  }
  void showPopover()
}

function destroyPopover(): void {
  cancelBlurHide()
  const window = popover
  popover = null
  popoverReady = null
  if (window && !window.isDestroyed()) window.destroy()
}

function destroyTray(): void {
  if (tray && !tray.isDestroyed()) tray.destroy()
  tray = null
}

function sanitizeNavigation(value: unknown): AppNavigation | undefined {
  if (!value || typeof value !== 'object') return undefined
  const raw = value as Partial<AppNavigation>
  const rawPath =
    typeof raw.path === 'string' && raw.path.startsWith('/') && !raw.path.startsWith('//')
      ? raw.path.slice(0, 400)
      : '/mail/inbox'
  const target: AppNavigation = { path: rawPath }
  if (raw.command === 'compose') target.command = 'compose'
  const message = raw.message
  if (
    message &&
    typeof message.accountId === 'string' &&
    message.accountId.length > 0 &&
    Number.isFinite(message.uid) &&
    Number.isFinite(message.uidValidity)
  ) {
    target.message = {
      accountId: message.accountId.slice(0, 200),
      uid: Math.max(0, Math.trunc(message.uid)),
      uidValidity: Math.max(0, Math.trunc(message.uidValidity))
    }
  }
  return target
}

export async function openMenuBarTarget(target?: unknown): Promise<void> {
  hidePopover()
  if (!dependencies) return
  await dependencies.openApp(sanitizeNavigation(target))
}

export function composeFromMenuBar(): Promise<void> {
  return openMenuBarTarget({ path: '/mail/inbox', command: 'compose' })
}

export function hideMenuBarPopover(): void {
  hidePopover()
}

export function isMenuBarWindow(window: BrowserWindow): boolean {
  return popover === window
}

export function isMenuBarEnabled(): boolean {
  return settings.enabled && Boolean(tray && !tray.isDestroyed())
}

export async function refreshMenuBarLanguage(): Promise<void> {
  const current = await store.getUiSettings()
  language = effectiveLanguage(current.uiLanguage, app.getLocale())
  if (tray && !tray.isDestroyed() && process.platform === 'linux') {
    tray.setContextMenu(buildTrayMenu())
  }
  updateMenuBarUnreadBadge()
}

export async function applyMenuBarSettings(next: MenuBarSettings): Promise<void> {
  settings = { ...MENU_BAR_DEFAULT, ...next }
  await refreshMenuBarLanguage()
  if (settings.enabled) {
    createTray()
    // Warm the hidden renderer so the first click opens immediately.
    void ensurePopover()
  } else {
    destroyPopover()
    destroyTray()
  }
  updateMenuBarUnreadBadge()
}

export async function initMenuBar(nextDependencies: MenuBarDependencies): Promise<void> {
  dependencies = nextDependencies
  quitting = false
  const current = await store.getUiSettings()
  await applyMenuBarSettings(current.menuBar)
}

export function stopMenuBar(): void {
  quitting = true
  destroyPopover()
  destroyTray()
}
