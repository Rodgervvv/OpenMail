import {
  type ConcreteLanguage,
  effectiveLanguage,
  localizeErrorMessage,
  type MessageKey,
  type MessageParams,
  resolveLanguage,
  translate,
  UI_LANGUAGE_DEFAULT,
  type UiLanguage
} from '@shared/i18n'
import { createContext, useCallback, useContext, useEffect, useState } from 'react'

const LANGUAGE_STORAGE_KEY = 'openmail:language'

export type TFunction = (key: MessageKey, params?: MessageParams) => string

type LanguageContextValue = {
  /** The user's preference, including `system`. */
  preference: UiLanguage
  /** The concrete pack in use (`en` or `zh-CN`). */
  language: ConcreteLanguage
  setPreference: (next: UiLanguage) => Promise<void>
  /** Translate a key, with optional `{param}` values (or `count` for plurals). */
  t: TFunction
  /** Turn a caught IPC error into a localized message when it's user-facing. */
  errorMessage: (err: unknown) => string
}

const LanguageContext = createContext<LanguageContextValue | null>(null)

/** Strip Electron's IPC wrapper prefix from an error thrown by `ipcRenderer.invoke`. */
function ipcErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err)
  return raw.replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, '')
}

/**
 * macOS reports the UI language as tags like `zh-Hans-CN`; Electron's
 * `getLocale()` is the authoritative source but is async. The renderer's
 * `navigator.language` is close enough for the pre-paint guess — the main
 * process value arrives a tick later and corrects it if needed.
 */
function systemLocaleHint(): string {
  try {
    return navigator.language
  } catch {
    return 'en'
  }
}

function initialPreference(): UiLanguage {
  try {
    const stored = localStorage.getItem(LANGUAGE_STORAGE_KEY)
    if (stored === 'system' || stored === 'en' || stored === 'zh-CN') return stored
  } catch {
    /* ignore — storage blocked */
  }
  return UI_LANGUAGE_DEFAULT
}

function initialLanguage(): ConcreteLanguage {
  return effectiveLanguage(initialPreference(), systemLocaleHint())
}

// Apply the last-known language before React paints so the first frame isn't
// stuck with the wrong document language (matters for font/casing/CJK).
document.documentElement.lang = initialLanguage()

export function LanguageProvider({ children }: { children: React.ReactNode }): React.JSX.Element {
  const [preference, setPreferenceState] = useState<UiLanguage>(initialPreference)
  const [language, setLanguage] = useState<ConcreteLanguage>(initialLanguage)

  useEffect(() => {
    document.documentElement.lang = language
  }, [language])

  useEffect(() => {
    try {
      localStorage.setItem(LANGUAGE_STORAGE_KEY, preference)
    } catch {
      /* ignore */
    }
    // `system` resolves through the OS locale; ask the main process (it has
    // the real `app.getLocale()`), falling back to navigator if it fails.
    let cancelled = false
    const apply = (systemLocale: string): void => {
      if (!cancelled) setLanguage(effectiveLanguage(preference, systemLocale))
    }
    window.api.app
      .locale()
      .then(apply)
      .catch(() => apply(systemLocaleHint()))
    return () => {
      cancelled = true
    }
  }, [preference])

  // Authoritative value from settings.json arrives a tick later.
  useEffect(() => {
    let cancelled = false
    window.api.settings.get().then((current) => {
      if (cancelled) return
      setPreferenceState((prev) => (prev === current.uiLanguage ? prev : current.uiLanguage))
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
          setPreferenceState((prev) => (prev === current.uiLanguage ? prev : current.uiLanguage))
        })
        .catch(() => {})
    })
    return () => {
      active = false
      off()
    }
  }, [])

  const setPreference = useCallback(async (next: UiLanguage): Promise<void> => {
    setPreferenceState(next)
    await window.api.settings.setUiLanguage(next)
  }, [])

  const t = useCallback(
    (key: MessageKey, params?: MessageParams): string => translate(language, key, params),
    [language]
  )

  const errorMessage = useCallback(
    (err: unknown): string => localizeErrorMessage(language, ipcErrorMessage(err)),
    [language]
  )

  return (
    <LanguageContext.Provider value={{ preference, language, setPreference, t, errorMessage }}>
      {children}
    </LanguageContext.Provider>
  )
}

/** Access the language state and translator. Throws outside the provider. */
export function useI18n(): LanguageContextValue {
  const ctx = useContext(LanguageContext)
  if (!ctx) throw new Error('useI18n must be used inside <LanguageProvider>')
  return ctx
}

/** Common case: just the translator. */
export function useT(): LanguageContextValue['t'] {
  return useI18n().t
}

export { resolveLanguage }
