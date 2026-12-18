import { app, BrowserWindow, type NativeImage, nativeImage } from 'electron'
import monogramIcon from '../../resources/icons/monogram.png?asset'
import monogramLightIcon from '../../resources/icons/monogram-light.png?asset'
import portalIcon from '../../resources/icons/portal.png?asset'
import portalDarkIcon from '../../resources/icons/portal-dark.png?asset'
import { APP_ICON_STYLE_DEFAULT, type AppIconStyle } from '../shared/settings'

const ICON_PATHS: Record<AppIconStyle, string> = {
  monogram: monogramIcon,
  'monogram-light': monogramLightIcon,
  portal: portalIcon,
  'portal-dark': portalDarkIcon
}

const iconCache = new Map<AppIconStyle, NativeImage>()

export function appIconImage(style: AppIconStyle): NativeImage {
  const cached = iconCache.get(style)
  if (cached) return cached
  const defaultPath = ICON_PATHS[APP_ICON_STYLE_DEFAULT]
  const image = nativeImage.createFromPath(ICON_PATHS[style] ?? defaultPath)
  const resolved = image.isEmpty() ? nativeImage.createFromPath(defaultPath) : image
  iconCache.set(style, resolved)
  return resolved
}

export function applyAppIcon(style: AppIconStyle): void {
  const image = appIconImage(style)
  if (process.platform === 'darwin') {
    app.dock?.setIcon(image)
    return
  }
  for (const win of BrowserWindow.getAllWindows()) win.setIcon(image)
}
