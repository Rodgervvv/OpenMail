import { app, type BrowserWindow, nativeTheme, systemPreferences } from 'electron'
import type { ThemePreference, WindowStyle } from '../shared/settings'
import { updateMenuBarUnreadBadge } from './menu-bar'
import { countUnreadInbox } from './messages-store'

/**
 * Apply the user's window-chrome preference to a window.
 *
 * Per the HIG, the *material* expresses where the translucency lives (`sidebar`
 * is the vibrant source-list material that lets the desktop show through;
 * `under-window` is the blurred-but-calmer window background), while the
 * density only decides how much of the renderer's own tint sits on top of it.
 * Keeping the two concerns separate is what makes each preset read differently:
 *
 * - default: no material — a solid, neutral-gray window.
 * - vibrant / low: `sidebar` material, strong tint on top (text-forward).
 * - vibrant / high: `sidebar` material, thin tint on top (desktop shows well).
 * - translucent / low: `under-window` material, thin tint.
 * - translucent / high: `under-window` material, bare tint — the glassiest
 *   preset the platform allows without losing legibility.
 */
export function applyWindowStyle(win: BrowserWindow, style: WindowStyle): void {
  if (process.platform !== 'darwin' || style === 'default') {
    win.setVibrancy(null)
    win.setBackgroundColor('#00000000')
    return
  }
  const material = style === 'translucent' ? 'under-window' : 'sidebar'
  win.setVibrancy(material)
  win.setBackgroundColor('#00000000')
}

/**
 * Map the UI's theme preference onto `nativeTheme.themeSource` so menus,
 * dialogs, scrollbars and sheets rendered by AppKit follow the same scheme as
 * the React UI.
 */
export function applyThemeSource(theme: ThemePreference): void {
  nativeTheme.themeSource = theme
}

/**
 * The macOS system accent color as `#rrggbb`, or null off macOS. Electron
 * returns the color as RGBA hex, so the alpha byte is dropped.
 */
export function systemAccentColor(): string | null {
  if (process.platform !== 'darwin') return null
  try {
    const raw = systemPreferences.getAccentColor()
    if (typeof raw !== 'string') return null
    const hex = raw.replace(/^#/, '')
    if (hex.length === 8) return `#${hex.slice(0, 6)}`
    if (hex.length === 6) return `#${hex}`
    return null
  } catch {
    return null
  }
}

/**
 * Mirror the unread inbox total on the Dock icon. AppKit only draws the
 * numeric badge; clearing it at zero follows the platform convention.
 */
export function updateDockBadge(): void {
  if (process.platform === 'darwin' || process.platform === 'win32') {
    try {
      const total = countUnreadInbox()
      app.setBadgeCount(total > 0 ? total : 0)
    } catch {
      // The scheduler can fire before the DB is ready on a very early tick.
    }
  }
  updateMenuBarUnreadBadge()
}
