import { type EnDictionary, en } from './en'
import { zhCN } from './zh-CN'

// ---------------------------------------------------------------------------
// Languages
// ---------------------------------------------------------------------------

/**
 * UI language preference. `system` follows the OS language; the concrete
 * languages we ship packs for are listed in `UI_LANGUAGES`.
 */
export type UiLanguage = 'system' | 'en' | 'zh-CN'

export const UI_LANGUAGES: { value: UiLanguage; label: string }[] = [
  { value: 'system', label: 'System default' },
  { value: 'en', label: 'English' },
  { value: 'zh-CN', label: '简体中文' }
]

export const UI_LANGUAGE_DEFAULT: UiLanguage = 'system'

/** Languages that have a pack. `resolveLanguage` always returns one of these. */
export type ConcreteLanguage = 'en' | 'zh-CN'

export function isUiLanguage(value: unknown): value is UiLanguage {
  return UI_LANGUAGES.some((l) => l.value === value)
}

/**
 * Map a raw OS locale (e.g. `zh-Hans-CN`, `de-DE`, `zh_CN`) onto one of the
 * provided packs. Any Chinese locale resolves to Simplified Chinese; every
 * other language falls back to English until it has a pack.
 */
export function resolveLanguage(locale: string | null | undefined): ConcreteLanguage {
  const tag = (locale ?? '').toLowerCase().replace(/_/g, '-')
  if (tag.startsWith('zh')) return 'zh-CN'
  return 'en'
}

/** Combine the user's stored preference with the OS locale into a pack. */
export function effectiveLanguage(
  preference: UiLanguage,
  systemLocale: string | null | undefined
): ConcreteLanguage {
  return preference === 'system' ? resolveLanguage(systemLocale) : preference
}

// ---------------------------------------------------------------------------
// Dictionaries
// ---------------------------------------------------------------------------

export type MessageValue = string | { one: string; other: string }
export type Dictionary = Record<string, MessageValue>

/** Translation key — a union of every key in the English source dictionary. */
export type MessageKey = keyof EnDictionary

const DICTIONARIES: Record<ConcreteLanguage, Dictionary> = {
  en,
  'zh-CN': zhCN
}

export function getDictionary(language: ConcreteLanguage): Dictionary {
  return DICTIONARIES[language]
}

export type MessageParams = Record<string, string | number>

function interpolate(template: string, params: MessageParams): string {
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    Object.hasOwn(params, name) ? String(params[name]) : match
  )
}

/**
 * Look a key up in `language`, falling back to English when the pack is
 * missing it. Values shaped `{ one, other }` pick the branch by `params.count`
 * (1 → `one`, everything else → `other`) and still interpolate `{count}`.
 */
export function translate(language: ConcreteLanguage, key: string, params?: MessageParams): string {
  const value = DICTIONARIES[language][key] ?? en[key as MessageKey]
  if (typeof value === 'string') return params ? interpolate(value, params) : value
  if (!value) return key
  const branch = params?.count === 1 ? value.one : value.other
  return params ? interpolate(branch, params) : branch
}

// ---------------------------------------------------------------------------
// Main → renderer errors
// ---------------------------------------------------------------------------

/**
 * Errors raised in the main process cross IPC as plain prose. To keep them
 * localizable, the main process throws messages shaped like
 * `%i18n:<key>%<JSON params>`; the renderer turns them into user-facing text
 * via `translate`. This helper builds those tagged messages.
 */
const I18N_ERROR_PREFIX = '%i18n:'

export function i18nError(key: MessageKey, params?: MessageParams): Error {
  const paramText = params && Object.keys(params).length > 0 ? JSON.stringify(params) : ''
  return new Error(`${I18N_ERROR_PREFIX}${key}%${paramText}`)
}

/**
 * If `message` is an i18n-tagged error, return the key and params. `null`
 * otherwise, so callers keep showing raw technical errors untouched.
 */
export function parseI18nError(message: string): { key: MessageKey; params: MessageParams } | null {
  if (!message.startsWith(I18N_ERROR_PREFIX)) return null
  const rest = message.slice(I18N_ERROR_PREFIX.length)
  const sep = rest.lastIndexOf('%')
  if (sep < 0) return null
  const key = rest.slice(0, sep) as MessageKey
  let params: MessageParams = {}
  const rawParams = rest.slice(sep + 1)
  if (rawParams) {
    try {
      const parsed = JSON.parse(rawParams) as MessageParams
      if (parsed && typeof parsed === 'object') params = parsed
    } catch {
      return null
    }
  }
  return { key, params }
}

/**
 * Localize a main-process error string for display: translates tagged errors,
 * leaves everything else (network errors, API vendor messages) as-is.
 */
export function localizeErrorMessage(language: ConcreteLanguage, message: string): string {
  const parsed = parseI18nError(message)
  if (!parsed) return message
  return translate(language, parsed.key, parsed.params)
}
