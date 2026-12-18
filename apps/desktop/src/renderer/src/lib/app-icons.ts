import type { AppIconStyle } from '@shared/settings'
import monogram from '@/assets/app-icons/monogram.png'
import monogramLight from '@/assets/app-icons/monogram-light.png'
import portal from '@/assets/app-icons/portal.png'
import portalDark from '@/assets/app-icons/portal-dark.png'

export const APP_ICON_SOURCES: Record<AppIconStyle, string> = {
  monogram,
  'monogram-light': monogramLight,
  portal,
  'portal-dark': portalDark
}
