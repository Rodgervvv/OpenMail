import {
  APP_ICON_STYLE_DEFAULT,
  APP_ICON_STYLES,
  type AppIconStyle,
  THEME_DEFAULT,
  type ThemePreference,
  USE_SYSTEM_ACCENT_DEFAULT,
  WINDOW_STYLE_DEFAULT,
  type WindowStyle
} from '@shared/settings'
import { createContext, useCallback, useContext, useEffect, useState } from 'react'

const THEME_STORAGE_KEY = 'openmail:theme'
const WINDOW_STYLE_STORAGE_KEY = 'openmail:window-style'
const APP_ICON_STORAGE_KEY = 'openmail:app-icon'
const ACCENT_STORAGE_KEY = 'openmail:system-accent'

type Resolved = 'light' | 'dark'

type ThemeContextValue = {
  preference: ThemePreference
  resolved: Resolved
  setPreference: (next: ThemePreference) => Promise<void>
  windowStyle: WindowStyle
  setWindowStyle: (next: WindowStyle) => Promise<void>
  iconStyle: AppIconStyle
  setIconStyle: (next: AppIconStyle) => Promise<void>
  useSystemAccent: boolean
  setUseSystemAccent: (next: boolean) => Promise<void>
}

const ThemeContext = createContext<ThemeContextValue | null>(null)

function resolve(pref: ThemePreference, system: Resolved = 'light'): Resolved {
  return pref === 'system' ? system : pref
}

function applyClass(resolved: Resolved): void {
  const root = document.documentElement
  root.classList.toggle('dark', resolved === 'dark')
  root.style.colorScheme = resolved
}

/**
 * The window material as a root class. Each material carries its own opacity,
 * so there is no separate density setting: `vibrant` is the lighter glass,
 * `translucent` the deeper one, and `default` stays fully opaque.
 */
function applyChromeClass(style: WindowStyle): void {
  const root = document.documentElement
  root.classList.toggle('window-vibrant', style === 'vibrant')
  root.classList.toggle('window-translucent', style === 'translucent')
}

/** Toggle the accent override and paint the system accent into a CSS variable. */
function applyAccent(enabled: boolean, color: string | null): void {
  const root = document.documentElement
  root.classList.toggle('use-system-accent', enabled)
  if (color) root.style.setProperty('--sys-accent', color)
}

/**
 * Reads the cached preference synchronously so the very first paint matches
 * the user's setting — the authoritative value from the main process arrives
 * a tick later and we update if it differs.
 */
function initialPreference(): ThemePreference {
  try {
    const stored = localStorage.getItem(THEME_STORAGE_KEY)
    if (stored === 'light' || stored === 'dark' || stored === 'system') return stored
  } catch {
    /* ignore — storage blocked */
  }
  return THEME_DEFAULT
}

function initialWindowStyle(): WindowStyle {
  try {
    const stored = localStorage.getItem(WINDOW_STYLE_STORAGE_KEY)
    if (stored === 'default' || stored === 'vibrant' || stored === 'translucent') return stored
  } catch {
    /* ignore */
  }
  return WINDOW_STYLE_DEFAULT
}

function initialIconStyle(): AppIconStyle {
  try {
    const stored = localStorage.getItem(APP_ICON_STORAGE_KEY)
    if (APP_ICON_STYLES.some((style) => style.value === stored)) return stored as AppIconStyle
  } catch {
    /* ignore */
  }
  return APP_ICON_STYLE_DEFAULT
}

function initialAccent(): boolean {
  try {
    const stored = localStorage.getItem(ACCENT_STORAGE_KEY)
    if (stored === 'true') return true
    if (stored === 'false') return false
  } catch {
    /* ignore — storage blocked */
  }
  return USE_SYSTEM_ACCENT_DEFAULT
}

// Apply the last-known chrome before React paints so the first frame isn't a
// flash of the wrong colors / materials. The authoritative OS scheme arrives
// via IPC a moment later and is re-applied.
applyClass(resolve(initialPreference()))
applyChromeClass(initialWindowStyle())
applyAccent(initialAccent(), null)

export function ThemeProvider({ children }: { children: React.ReactNode }): React.JSX.Element {
  const [preference, setPreferenceState] = useState<ThemePreference>(initialPreference)
  const [systemScheme, setSystemSchemeState] = useState<Resolved>('light')
  const [windowStyle, setWindowStyleState] = useState<WindowStyle>(initialWindowStyle)
  const [iconStyle, setIconStyleState] = useState<AppIconStyle>(initialIconStyle)
  const [useSystemAccent, setUseSystemAccentState] = useState<boolean>(initialAccent)

  const resolved: Resolved = preference === 'system' ? systemScheme : preference

  useEffect(() => {
    applyClass(resolved)
  }, [resolved])

  // Ask the main process for the OS scheme and follow every later change.
  // This is the only source for `system`: the renderer's media query cannot
  // be trusted (Electron #40312 / #39942).
  useEffect(() => {
    let cancelled = false
    window.api.app.getSystemColorScheme().then((scheme) => {
      if (cancelled) return
      setSystemSchemeState(scheme)
    })
    const unsubscribe = window.api.app.onSystemColorSchemeChanged(setSystemSchemeState)
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [])

  useEffect(() => {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, preference)
    } catch {
      /* ignore */
    }
  }, [preference])

  // Paint the system accent immediately, then follow later system changes.
  useEffect(() => {
    let cancelled = false
    window.api.app.getAccentColor().then((color) => {
      if (!cancelled) applyAccent(useSystemAccent, color)
    })
    const unsubscribe = window.api.app.onAccentColorChanged((color) => {
      applyAccent(useSystemAccent, color)
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [useSystemAccent])

  useEffect(() => {
    let cancelled = false
    window.api.settings.get().then((current) => {
      if (cancelled) return
      setPreferenceState((prev) => (prev === current.theme ? prev : current.theme))
      setWindowStyleState((prev) => (prev === current.windowStyle ? prev : current.windowStyle))
      setIconStyleState((prev) => (prev === current.iconStyle ? prev : current.iconStyle))
      setUseSystemAccentState((prev) =>
        prev === current.useSystemAccent ? prev : current.useSystemAccent
      )
    })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    let active = true
    const off = window.api.app.onPreferencesChanged(() => {
      window.api.settings
        .get()
        .then((current) => {
          if (!active) return
          setPreferenceState((prev) => (prev === current.theme ? prev : current.theme))
          setWindowStyleState((prev) => (prev === current.windowStyle ? prev : current.windowStyle))
          setIconStyleState((prev) => (prev === current.iconStyle ? prev : current.iconStyle))
          setUseSystemAccentState((prev) =>
            prev === current.useSystemAccent ? prev : current.useSystemAccent
          )
        })
        .catch(() => {})
    })
    return () => {
      active = false
      off()
    }
  }, [])

  // Style and density are applied together, so one effect covering both
  // avoids the two fighting each other when only one changes.
  useEffect(() => {
    applyChromeClass(windowStyle)
  }, [windowStyle])

  useEffect(() => {
    try {
      localStorage.setItem(WINDOW_STYLE_STORAGE_KEY, windowStyle)
    } catch {
      /* ignore */
    }
  }, [windowStyle])

  useEffect(() => {
    try {
      localStorage.setItem(APP_ICON_STORAGE_KEY, iconStyle)
    } catch {
      /* ignore */
    }
  }, [iconStyle])

  useEffect(() => {
    applyAccent(useSystemAccent, null)
    try {
      localStorage.setItem(ACCENT_STORAGE_KEY, String(useSystemAccent))
    } catch {
      /* ignore */
    }
  }, [useSystemAccent])

  const setPreference = useCallback(async (next: ThemePreference): Promise<void> => {
    setPreferenceState(next)
    await window.api.settings.setTheme(next)
  }, [])

  const setWindowStyle = useCallback(async (next: WindowStyle): Promise<void> => {
    setWindowStyleState(next)
    await window.api.settings.setWindowStyle(next)
  }, [])

  const setIconStyle = useCallback(async (next: AppIconStyle): Promise<void> => {
    setIconStyleState(next)
    await window.api.settings.setIconStyle(next)
  }, [])

  const setUseSystemAccent = useCallback(async (next: boolean): Promise<void> => {
    setUseSystemAccentState(next)
    await window.api.settings.setUseSystemAccent(next)
  }, [])

  return (
    <ThemeContext.Provider
      value={{
        preference,
        resolved,
        setPreference,
        windowStyle,
        setWindowStyle,
        iconStyle,
        setIconStyle,
        useSystemAccent,
        setUseSystemAccent
      }}
    >
      {children}
    </ThemeContext.Provider>
  )
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext)
  if (!ctx) throw new Error('useTheme must be used inside <ThemeProvider>')
  return ctx
}
