import { access, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app, safeStorage } from 'electron'
import { i18nError, isUiLanguage, UI_LANGUAGE_DEFAULT, type UiLanguage } from '../shared/i18n'
import {
  AI_API_CONFIG_DEFAULT,
  AI_API_PROTOCOLS,
  AI_AUTH_MODE_DEFAULT,
  AI_AUTH_MODES,
  AI_FEATURES_DEFAULT,
  AI_REPLY_PREFERENCES_DEFAULT,
  type AiApiConfig,
  type AiApiCredentials,
  type AiApiProtocol,
  type AiAuthMode,
  type AiFeatureToggles,
  type AiReplyPreferences,
  type AiUsageBucket,
  type AiUsageKind,
  type AiUsageSummary,
  CATEGORY_COUNT_MODE_DEFAULT,
  CATEGORY_COUNT_MODES,
  CATEGORY_ICON_DEFAULT,
  type Category,
  type CategoryAction,
  type CategoryCountMode,
  type CategoryIcon,
  type CloudConfig,
  LOAD_REMOTE_IMAGES_DEFAULT,
  POLL_DEFAULT_MINUTES,
  POLL_MAX_MINUTES,
  POLL_MIN_MINUTES,
  SUMMARY_LANGUAGE_DEFAULT,
  SUMMARY_LANGUAGES,
  type SummaryLanguage,
  THEME_DEFAULT,
  type ThemePreference,
  type UiSettings,
  WINDOW_STYLE_DEFAULT,
  WINDOW_STYLES,
  type WindowStyle
} from '../shared/settings'

const AI_REPLY_INSTRUCTIONS_MAX = 4000

type PersistedCloud = {
  enabled: boolean
  /** Turso / libSQL HTTP URL, e.g. `https://my-db-user.turso.io`. */
  databaseUrl: string
  /** Encrypted auth token, base64-encoded. */
  encryptedToken: string | null
  lastSyncedAt: number | null
  lastEventId: number
  listenOnly: boolean
}

/**
 * Legacy per-vendor fields from ≤1.2.x. Only read during migration; nothing
 * writes them anymore.
 */
type LegacyAiFields = {
  aiProvider?: 'openai' | 'google'
  aiModel?: string | null
  encryptedKeys?: Partial<Record<'openai' | 'google', string>>
}

type PersistedSettings = {
  /** Null until the user saves an endpoint through Settings. */
  aiApi: AiApiConfig | null
  /** Encrypted API key, base64-encoded. Null for keyless local endpoints. */
  encryptedApiKey: string | null
  syncFromMs: number
  pollIntervalMinutes: number
  loadRemoteImages: boolean
  categories: Category[]
  allowUncategorized: boolean
  uncategorizedAction: CategoryAction
  uncategorizedCountMode: CategoryCountMode
  theme: ThemePreference
  windowStyle: WindowStyle
  useSystemAccent: boolean
  summaryLanguage: SummaryLanguage
  uiLanguage: UiLanguage
  cloud: PersistedCloud
  aiReplyPreferences: AiReplyPreferences
  aiFeatures: AiFeatureToggles
}

/** Lifetime AI usage counters, persisted under `aiUsage`. */
type PersistedAiUsage = {
  sinceMs: number | null
  total: AiUsageBucket
  byKind: Record<AiUsageKind, AiUsageBucket>
}

function emptyUsageBucket(): AiUsageBucket {
  return { calls: 0, inputTokens: 0, outputTokens: 0 }
}

/** Fresh, fully-zeroed counters for every usage kind. */
function emptyUsageKinds(): Record<AiUsageKind, AiUsageBucket> {
  return {
    categorize: emptyUsageBucket(),
    draft: emptyUsageBucket(),
    test: emptyUsageBucket(),
    digest: emptyUsageBucket(),
    thread: emptyUsageBucket(),
    rewrite: emptyUsageBucket()
  }
}

function emptyAiUsage(): PersistedAiUsage {
  return {
    sinceMs: null,
    total: emptyUsageBucket(),
    byKind: emptyUsageKinds()
  }
}

function emptyCloud(): PersistedCloud {
  return {
    enabled: false,
    databaseUrl: '',
    encryptedToken: null,
    lastSyncedAt: null,
    lastEventId: 0,
    listenOnly: false
  }
}

function sanitizeCloud(value: unknown): PersistedCloud {
  if (!value || typeof value !== 'object') return emptyCloud()
  const raw = value as Partial<PersistedCloud>
  return {
    enabled: Boolean(raw.enabled),
    databaseUrl: typeof raw.databaseUrl === 'string' ? raw.databaseUrl.trim() : '',
    encryptedToken:
      typeof raw.encryptedToken === 'string' && raw.encryptedToken.length > 0
        ? raw.encryptedToken
        : null,
    lastSyncedAt: typeof raw.lastSyncedAt === 'number' ? raw.lastSyncedAt : null,
    lastEventId: typeof raw.lastEventId === 'number' ? raw.lastEventId : 0,
    listenOnly: Boolean(raw.listenOnly)
  }
}

/**
 * Build the settings that get persisted the very first time the app runs.
 * `syncFromMs` is pinned to the install moment so categorization starts from
 * here; later reads see the stored value, not a moving default.
 */
function makeInitialSettings(): PersistedSettings {
  return {
    aiApi: null,
    encryptedApiKey: null,
    syncFromMs: Date.now(),
    pollIntervalMinutes: POLL_DEFAULT_MINUTES,
    loadRemoteImages: LOAD_REMOTE_IMAGES_DEFAULT,
    categories: [],
    allowUncategorized: true,
    uncategorizedAction: { kind: 'none' },
    uncategorizedCountMode: CATEGORY_COUNT_MODE_DEFAULT,
    theme: THEME_DEFAULT,
    windowStyle: WINDOW_STYLE_DEFAULT,
    useSystemAccent: true,
    summaryLanguage: SUMMARY_LANGUAGE_DEFAULT,
    uiLanguage: UI_LANGUAGE_DEFAULT,
    cloud: emptyCloud(),
    aiReplyPreferences: { ...AI_REPLY_PREFERENCES_DEFAULT },
    aiFeatures: { ...AI_FEATURES_DEFAULT }
  }
}

function sanitizeAiFeatures(value: unknown): AiFeatureToggles {
  if (!value || typeof value !== 'object') return { ...AI_FEATURES_DEFAULT }
  const raw = value as Partial<AiFeatureToggles>
  const pick = (v: unknown, fallback: boolean): boolean => (typeof v === 'boolean' ? v : fallback)
  return {
    categorize: pick(raw.categorize, AI_FEATURES_DEFAULT.categorize),
    summarize: pick(raw.summarize, AI_FEATURES_DEFAULT.summarize),
    draftReplies: pick(raw.draftReplies, AI_FEATURES_DEFAULT.draftReplies),
    digest: pick(raw.digest, AI_FEATURES_DEFAULT.digest),
    threadSummary: pick(raw.threadSummary, AI_FEATURES_DEFAULT.threadSummary),
    rewrite: pick(raw.rewrite, AI_FEATURES_DEFAULT.rewrite)
  }
}

function sanitizeUsageBucket(value: unknown): AiUsageBucket {
  const raw = (value ?? {}) as Partial<AiUsageBucket>
  const num = (n: unknown): number =>
    typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Math.round(n) : 0
  return {
    calls: num(raw.calls),
    inputTokens: num(raw.inputTokens),
    outputTokens: num(raw.outputTokens)
  }
}

function sanitizeAiUsage(value: unknown): PersistedAiUsage {
  if (!value || typeof value !== 'object') return emptyAiUsage()
  const raw = value as Partial<PersistedAiUsage>
  const kinds = raw.byKind ?? ({} as Partial<PersistedAiUsage['byKind']>)
  return {
    sinceMs: typeof raw.sinceMs === 'number' && raw.sinceMs > 0 ? raw.sinceMs : null,
    total: sanitizeUsageBucket(raw.total),
    byKind: {
      categorize: sanitizeUsageBucket(kinds.categorize),
      draft: sanitizeUsageBucket(kinds.draft),
      test: sanitizeUsageBucket(kinds.test),
      digest: sanitizeUsageBucket(kinds.digest),
      thread: sanitizeUsageBucket(kinds.thread),
      rewrite: sanitizeUsageBucket(kinds.rewrite)
    }
  }
}

function sanitizeProtocol(value: unknown): AiApiProtocol {
  return AI_API_PROTOCOLS.some((p) => p.value === value)
    ? (value as AiApiProtocol)
    : 'openai-compatible'
}

function sanitizeAuthMode(value: unknown): AiAuthMode {
  return AI_AUTH_MODES.some((m) => m.value === value) ? (value as AiAuthMode) : AI_AUTH_MODE_DEFAULT
}

/** Extra headers: at most 30 `Name: Value` lines, 200 chars each. */
function sanitizeExtraHeaders(value: unknown): string {
  if (typeof value !== 'string') return ''
  return value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .slice(0, 30)
    .map((line) => line.slice(0, 200))
    .join('\n')
}

function sanitizeAiApi(value: unknown): AiApiConfig | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Partial<AiApiConfig>
  const protocol = sanitizeProtocol(raw.protocol)
  const fallback = AI_API_PROTOCOLS.find((p) => p.value === protocol)
  const baseUrl =
    typeof raw.baseUrl === 'string' && raw.baseUrl.trim()
      ? raw.baseUrl.trim().slice(0, 500)
      : (fallback?.defaultBaseUrl ?? AI_API_CONFIG_DEFAULT.baseUrl)
  const model = typeof raw.model === 'string' ? raw.model.trim().slice(0, 200) : ''
  // A config without a model can't do anything — treat it as unset so the
  // background pass and the UI agree that setup is incomplete.
  if (!model) return null
  return {
    protocol,
    baseUrl,
    model,
    authMode: sanitizeAuthMode(raw.authMode),
    extraHeaders: sanitizeExtraHeaders(raw.extraHeaders)
  }
}

/** Legacy migration: old per-vendor keys → one endpoint config. */
function migrateLegacy(parsed: Partial<PersistedSettings> & LegacyAiFields): {
  aiApi: AiApiConfig | null
  encryptedApiKey: string | null
} {
  const provider = parsed.aiProvider
  if (provider !== 'openai' && provider !== 'google') {
    return { aiApi: null, encryptedApiKey: null }
  }
  const legacyKey = parsed.encryptedKeys?.[provider] ?? null
  const model = typeof parsed.aiModel === 'string' ? parsed.aiModel.trim() : ''
  if (!model) return { aiApi: null, encryptedApiKey: legacyKey }
  const protocol: AiApiProtocol = provider === 'openai' ? 'openai-compatible' : 'google'
  return {
    aiApi: {
      protocol,
      baseUrl: AI_API_PROTOCOLS.find((p) => p.value === protocol)?.defaultBaseUrl ?? '',
      model,
      authMode: AI_AUTH_MODE_DEFAULT,
      extraHeaders: ''
    },
    encryptedApiKey: legacyKey
  }
}

function sanitizeTheme(value: unknown): ThemePreference {
  return value === 'light' || value === 'dark' || value === 'system' ? value : THEME_DEFAULT
}

function sanitizeWindowStyle(value: unknown): WindowStyle {
  return WINDOW_STYLES.some((s) => s.value === value)
    ? (value as WindowStyle)
    : WINDOW_STYLE_DEFAULT
}

function sanitizeAiReplyPreferences(value: unknown): AiReplyPreferences {
  if (!value || typeof value !== 'object') return { ...AI_REPLY_PREFERENCES_DEFAULT }
  const raw = value as Partial<AiReplyPreferences>
  const instructions =
    typeof raw.instructions === 'string'
      ? raw.instructions.trim().slice(0, AI_REPLY_INSTRUCTIONS_MAX)
      : ''
  return { instructions }
}

function sanitizeUiLanguage(value: unknown): UiLanguage {
  return isUiLanguage(value) ? value : UI_LANGUAGE_DEFAULT
}

function sanitizeSummaryLanguage(value: unknown): SummaryLanguage {
  return SUMMARY_LANGUAGES.some((l) => l.value === value)
    ? (value as SummaryLanguage)
    : SUMMARY_LANGUAGE_DEFAULT
}

function settingsPath(): string {
  return join(app.getPath('userData'), 'settings.json')
}

function sanitizeSyncFromMs(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return Date.now()
  const rounded = Math.round(n)
  // Clamp to a sane window: no earlier than 1970, no later than now.
  if (rounded < 0) return 0
  const now = Date.now()
  if (rounded > now) return now
  return rounded
}

function clampPollInterval(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return POLL_DEFAULT_MINUTES
  const rounded = Math.round(n)
  if (rounded < POLL_MIN_MINUTES) return POLL_MIN_MINUTES
  if (rounded > POLL_MAX_MINUTES) return POLL_MAX_MINUTES
  return rounded
}

function sanitizeAction(value: unknown): CategoryAction {
  if (!value || typeof value !== 'object') return { kind: 'none' }
  const raw = value as { kind?: unknown; folder?: unknown; command?: unknown }
  switch (raw.kind) {
    case 'markRead':
    case 'complete':
    case 'archive':
    case 'delete':
    case 'none':
      return { kind: raw.kind }
    case 'moveToFolder': {
      const folder = typeof raw.folder === 'string' ? raw.folder.trim() : ''
      if (!folder) return { kind: 'none' }
      return { kind: 'moveToFolder', folder }
    }
    case 'runCommand': {
      const command = typeof raw.command === 'string' ? raw.command.trim() : ''
      if (!command) return { kind: 'none' }
      return { kind: 'runCommand', command }
    }
    default:
      return { kind: 'none' }
  }
}

function sanitizeIcon(value: unknown): CategoryIcon {
  if (typeof value !== 'string') return CATEGORY_ICON_DEFAULT
  const trimmed = value.trim()
  return /^[A-Z][A-Za-z0-9]{0,63}$/.test(trimmed) ? trimmed : CATEGORY_ICON_DEFAULT
}

function sanitizeCountMode(value: unknown): CategoryCountMode {
  return CATEGORY_COUNT_MODES.some((m) => m.value === value)
    ? (value as CategoryCountMode)
    : CATEGORY_COUNT_MODE_DEFAULT
}

function sanitizeCategories(value: unknown): Category[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const result: Category[] = []
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') continue
    const raw = entry as Partial<Category>
    const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : null
    const name = typeof raw.name === 'string' ? raw.name.trim() : ''
    const instructions = typeof raw.instructions === 'string' ? raw.instructions.trim() : ''
    if (!id || !name || seen.has(id)) continue
    seen.add(id)
    result.push({
      id,
      name,
      instructions,
      action: sanitizeAction(raw.action),
      icon: sanitizeIcon(raw.icon),
      countMode: sanitizeCountMode(raw.countMode)
    })
  }
  return result
}

async function read(): Promise<PersistedSettings> {
  try {
    const raw = await readFile(settingsPath(), 'utf8')
    const parsed = JSON.parse(raw) as Partial<PersistedSettings> & LegacyAiFields
    // Files written by ≤1.2.x carry `aiProvider` + per-vendor `encryptedKeys`.
    // Map the saved variant onto the endpoint model; the key blob carries over
    // untouched (safeStorage format is identical). The migration is
    // non-destructive — old fields are simply ignored and dropped on the next
    // write.
    const legacy = migrateLegacy(parsed)
    const storedKey =
      typeof parsed.encryptedApiKey === 'string' && parsed.encryptedApiKey.length > 0
        ? parsed.encryptedApiKey
        : null
    return {
      aiApi: sanitizeAiApi(parsed.aiApi) ?? legacy.aiApi,
      encryptedApiKey: storedKey ?? legacy.encryptedApiKey,
      syncFromMs: sanitizeSyncFromMs(parsed.syncFromMs),
      pollIntervalMinutes: clampPollInterval(parsed.pollIntervalMinutes ?? POLL_DEFAULT_MINUTES),
      loadRemoteImages:
        typeof parsed.loadRemoteImages === 'boolean'
          ? parsed.loadRemoteImages
          : LOAD_REMOTE_IMAGES_DEFAULT,
      categories: sanitizeCategories(parsed.categories),
      allowUncategorized:
        typeof parsed.allowUncategorized === 'boolean' ? parsed.allowUncategorized : true,
      uncategorizedAction: sanitizeAction(parsed.uncategorizedAction),
      uncategorizedCountMode: sanitizeCountMode(parsed.uncategorizedCountMode),
      theme: sanitizeTheme(parsed.theme),
      windowStyle: sanitizeWindowStyle(parsed.windowStyle),
      useSystemAccent: typeof parsed.useSystemAccent === 'boolean' ? parsed.useSystemAccent : true,
      summaryLanguage: sanitizeSummaryLanguage(parsed.summaryLanguage),
      uiLanguage: sanitizeUiLanguage(parsed.uiLanguage),
      cloud: sanitizeCloud(parsed.cloud),
      aiReplyPreferences: sanitizeAiReplyPreferences(parsed.aiReplyPreferences),
      aiFeatures: sanitizeAiFeatures(parsed.aiFeatures)
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return makeInitialSettings()
    throw err
  }
}

async function write(settings: PersistedSettings): Promise<void> {
  await writeFile(settingsPath(), JSON.stringify(settings, null, 2), 'utf8')
}

/**
 * Write the initial settings file if it doesn't exist yet. Run once at
 * startup so `syncFromMs` is pinned to the very first launch — later reads
 * return the stored value instead of a moving default.
 */
export async function initSettings(): Promise<void> {
  try {
    await access(settingsPath())
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      await write(makeInitialSettings())
      return
    }
    throw err
  }
}

function toUi(settings: PersistedSettings): UiSettings {
  return {
    aiApi: settings.aiApi,
    hasKey: Boolean(settings.encryptedApiKey),
    syncFromMs: settings.syncFromMs,
    pollIntervalMinutes: settings.pollIntervalMinutes,
    loadRemoteImages: settings.loadRemoteImages,
    categories: settings.categories,
    allowUncategorized: settings.allowUncategorized,
    uncategorizedAction: settings.uncategorizedAction,
    uncategorizedCountMode: settings.uncategorizedCountMode,
    theme: settings.theme,
    windowStyle: settings.windowStyle,
    useSystemAccent: settings.useSystemAccent,
    summaryLanguage: settings.summaryLanguage,
    uiLanguage: settings.uiLanguage,
    cloud: toCloudUi(settings.cloud),
    aiReplyPreferences: settings.aiReplyPreferences,
    aiFeatures: settings.aiFeatures
  }
}

function toCloudUi(cloud: PersistedCloud): CloudConfig {
  return {
    enabled: cloud.enabled,
    databaseUrl: cloud.databaseUrl,
    hasToken: Boolean(cloud.encryptedToken),
    lastSyncedAt: cloud.lastSyncedAt,
    lastEventId: cloud.lastEventId,
    listenOnly: cloud.listenOnly
  }
}

export async function getUiSettings(): Promise<UiSettings> {
  return toUi(await read())
}

/**
 * Persist the AI endpoint. Key handling is tri-state:
 *  - `apiKey` set    → encrypt and replace the stored key
 *  - `clearKey` set  → drop the key (local servers that need no auth)
 *  - neither         → keep whatever is on file (editing URL/model only)
 *
 * A config with no model is stored as "unconfigured" so the background pass
 * and the UI agree that setup is incomplete.
 */
export async function setAiApi(credentials: AiApiCredentials): Promise<UiSettings> {
  const current = await read()
  let encryptedApiKey = current.encryptedApiKey
  if (credentials.clearKey) {
    encryptedApiKey = null
  } else if (credentials.apiKey !== undefined && credentials.apiKey.length > 0) {
    if (!safeStorage.isEncryptionAvailable()) {
      throw i18nError('errors.secureStorageStoreKey')
    }
    encryptedApiKey = safeStorage.encryptString(credentials.apiKey).toString('base64')
  }
  const next: PersistedSettings = {
    ...current,
    aiApi: sanitizeAiApi({
      protocol: credentials.protocol,
      baseUrl: credentials.baseUrl,
      model: credentials.model,
      authMode: credentials.authMode,
      extraHeaders: credentials.extraHeaders
    }),
    encryptedApiKey
  }
  await write(next)
  return toUi(next)
}

export async function getAiApiConfig(): Promise<AiApiConfig | null> {
  return (await read()).aiApi
}

export async function getApiKey(): Promise<string | null> {
  const settings = await read()
  const blob = settings.encryptedApiKey
  if (!blob) return null
  if (!safeStorage.isEncryptionAvailable()) {
    throw i18nError('errors.secureStorageReadKey')
  }
  return safeStorage.decryptString(Buffer.from(blob, 'base64'))
}

export async function setSyncFromMs(ms: number): Promise<UiSettings> {
  const current = await read()
  const next: PersistedSettings = { ...current, syncFromMs: sanitizeSyncFromMs(ms) }
  await write(next)
  return toUi(next)
}

export async function getSyncFromMs(): Promise<number> {
  return (await read()).syncFromMs
}

export async function setPollIntervalMinutes(minutes: number): Promise<UiSettings> {
  const current = await read()
  const next: PersistedSettings = {
    ...current,
    pollIntervalMinutes: clampPollInterval(minutes)
  }
  await write(next)
  return toUi(next)
}

export async function getPollIntervalMinutes(): Promise<number> {
  return (await read()).pollIntervalMinutes
}

export async function setLoadRemoteImages(enabled: boolean): Promise<UiSettings> {
  const current = await read()
  const next: PersistedSettings = { ...current, loadRemoteImages: Boolean(enabled) }
  await write(next)
  return toUi(next)
}

export async function setCategories(
  categories: Category[],
  uncategorizedAction: CategoryAction,
  allowUncategorized: boolean,
  uncategorizedCountMode: CategoryCountMode
): Promise<UiSettings> {
  const current = await read()
  const next: PersistedSettings = {
    ...current,
    categories: sanitizeCategories(categories),
    allowUncategorized: Boolean(allowUncategorized),
    uncategorizedAction: sanitizeAction(uncategorizedAction),
    uncategorizedCountMode: sanitizeCountMode(uncategorizedCountMode)
  }
  await write(next)
  return toUi(next)
}

export async function reorderCategories(orderedIds: string[]): Promise<UiSettings> {
  const current = await read()
  const byId = new Map(current.categories.map((c) => [c.id, c]))
  const seen = new Set<string>()
  const reordered: Category[] = []
  for (const id of orderedIds) {
    const category = byId.get(id)
    if (!category || seen.has(id)) continue
    seen.add(id)
    reordered.push(category)
  }
  // Keep any ids the renderer didn't include at their original relative position.
  for (const category of current.categories) {
    if (!seen.has(category.id)) reordered.push(category)
  }
  const next: PersistedSettings = { ...current, categories: reordered }
  await write(next)
  return toUi(next)
}

export async function setTheme(theme: ThemePreference): Promise<UiSettings> {
  const current = await read()
  const next: PersistedSettings = { ...current, theme: sanitizeTheme(theme) }
  await write(next)
  return toUi(next)
}

export async function setWindowStyle(style: WindowStyle): Promise<UiSettings> {
  const current = await read()
  const next: PersistedSettings = { ...current, windowStyle: sanitizeWindowStyle(style) }
  await write(next)
  return toUi(next)
}

export async function setUseSystemAccent(enabled: boolean): Promise<UiSettings> {
  const current = await read()
  const next: PersistedSettings = { ...current, useSystemAccent: Boolean(enabled) }
  await write(next)
  return toUi(next)
}

export async function setSummaryLanguage(language: SummaryLanguage): Promise<UiSettings> {
  const current = await read()
  const next: PersistedSettings = {
    ...current,
    summaryLanguage: sanitizeSummaryLanguage(language)
  }
  await write(next)
  return toUi(next)
}

export async function getSummaryLanguage(): Promise<SummaryLanguage> {
  return (await read()).summaryLanguage
}

export async function setUiLanguage(language: UiLanguage): Promise<UiSettings> {
  const current = await read()
  const next: PersistedSettings = { ...current, uiLanguage: sanitizeUiLanguage(language) }
  await write(next)
  return toUi(next)
}

export async function getUiLanguage(): Promise<UiLanguage> {
  return (await read()).uiLanguage
}

export async function setAiReplyPreferences(preferences: AiReplyPreferences): Promise<UiSettings> {
  const current = await read()
  const next: PersistedSettings = {
    ...current,
    aiReplyPreferences: sanitizeAiReplyPreferences(preferences)
  }
  await write(next)
  return toUi(next)
}

export async function getAiReplyPreferences(): Promise<AiReplyPreferences> {
  return (await read()).aiReplyPreferences
}

export async function setAiFeatures(features: AiFeatureToggles): Promise<UiSettings> {
  const current = await read()
  const next: PersistedSettings = {
    ...current,
    aiFeatures: sanitizeAiFeatures(features)
  }
  await write(next)
  return toUi(next)
}

export async function getAiFeatures(): Promise<AiFeatureToggles> {
  return (await read()).aiFeatures
}

// ---------------------------------------------------------------------------
// AI usage counters
// ---------------------------------------------------------------------------

/**
 * Counters live in their own file: every AI call writes here, while user
 * actions write settings.json — sharing one file would let the two
 * interleave read-modify-write cycles and lose increments.
 */
function usagePath(): string {
  return join(app.getPath('userData'), 'ai-usage.json')
}

/** Serialize counter writes so concurrent calls can't overwrite each other. */
let usageQueue: Promise<void> = Promise.resolve()

async function updateUsage(mutate: (usage: PersistedAiUsage) => void): Promise<void> {
  usageQueue = usageQueue
    .catch(() => {})
    .then(async () => {
      let usage: PersistedAiUsage
      try {
        usage = sanitizeAiUsage(JSON.parse(await readFile(usagePath(), 'utf8')))
      } catch {
        usage = emptyAiUsage()
      }
      mutate(usage)
      await writeFile(usagePath(), JSON.stringify(usage, null, 2), 'utf8')
    })
  await usageQueue
}

/**
 * Add one call's tokens to the lifetime counters. Called from every AI call
 * site. Some local servers omit the token counts — the call is still
 * counted so the panel isn't misleadingly empty.
 */
export async function recordAiUsage(
  kind: AiUsageKind,
  usage: { inputTokens?: number; outputTokens?: number } | null | undefined
): Promise<void> {
  const input = Math.max(0, Math.round(usage?.inputTokens ?? 0))
  const output = Math.max(0, Math.round(usage?.outputTokens ?? 0))
  await updateUsage((counter) => {
    for (const bucket of [counter.total, counter.byKind[kind]]) {
      bucket.calls += 1
      bucket.inputTokens += input
      bucket.outputTokens += output
    }
    if (counter.sinceMs === null) counter.sinceMs = Date.now()
  }).catch(() => {
    // Bookkeeping must never fail an AI call path.
  })
}

export async function getAiUsage(): Promise<AiUsageSummary> {
  // Wait for queued increments so the panel reflects a just-finished call.
  await usageQueue.catch(() => {})
  try {
    const usage = sanitizeAiUsage(JSON.parse(await readFile(usagePath(), 'utf8')))
    return { sinceMs: usage.sinceMs, total: usage.total, byKind: usage.byKind }
  } catch {
    return emptyAiUsage()
  }
}

export async function resetAiUsage(): Promise<AiUsageSummary> {
  const fresh = emptyAiUsage()
  await updateUsage((usage) => {
    usage.sinceMs = null
    usage.total = { ...fresh.total }
    usage.byKind = emptyUsageKinds()
  }).catch(() => {})
  return { sinceMs: null, total: fresh.total, byKind: fresh.byKind }
}

// ---------------------------------------------------------------------------
// Cloud (Cloudflare D1) credentials
// ---------------------------------------------------------------------------

/**
 * Persist D1 credentials. The API token is encrypted via safeStorage before
 * touching disk — same pattern as IMAP passwords and AI provider keys.
 * Marks the connection as enabled; callers that want "disabled" use
 * `disconnectCloud` instead.
 */
export async function setCloudCredentials(
  databaseUrl: string,
  authToken: string
): Promise<UiSettings> {
  if (!safeStorage.isEncryptionAvailable()) {
    throw i18nError('errors.secureStorageStoreCloud')
  }
  const current = await read()
  const encryptedToken = safeStorage.encryptString(authToken).toString('base64')
  const next: PersistedSettings = {
    ...current,
    cloud: {
      enabled: true,
      databaseUrl: databaseUrl.trim(),
      encryptedToken,
      // Reset both the pull clock and the event cursor so the first
      // syncCloudNow after a (re)connect replays the whole event backlog.
      lastSyncedAt: null,
      lastEventId: 0,
      // Preserve the user's "listen-only" preference across reconnects.
      listenOnly: current.cloud.listenOnly
    }
  }
  await write(next)
  return toUi(next)
}

export async function disconnectCloud(): Promise<UiSettings> {
  const current = await read()
  const next: PersistedSettings = { ...current, cloud: emptyCloud() }
  await write(next)
  return toUi(next)
}

/**
 * Load the plaintext credentials for the main process. Returns null when the
 * user hasn't connected yet or when the token can't be decrypted (e.g. moved
 * the settings file across machines, where safeStorage keys differ).
 */
export async function getCloudCredentials(): Promise<{
  databaseUrl: string
  authToken: string
} | null> {
  const settings = await read()
  const { cloud } = settings
  if (!cloud.enabled || !cloud.encryptedToken || !cloud.databaseUrl) {
    return null
  }
  if (!safeStorage.isEncryptionAvailable()) return null
  try {
    const authToken = safeStorage.decryptString(Buffer.from(cloud.encryptedToken, 'base64'))
    return { databaseUrl: cloud.databaseUrl, authToken }
  } catch (err) {
    console.error('[settings] could not decrypt cloud token:', err)
    return null
  }
}

export async function setCloudLastSyncedAt(ms: number): Promise<void> {
  const current = await read()
  const next: PersistedSettings = {
    ...current,
    cloud: { ...current.cloud, lastSyncedAt: ms }
  }
  await write(next)
}

/** Toggle the per-device "listen-only" flag. Preserved across reconnects. */
export async function setCloudListenOnly(enabled: boolean): Promise<UiSettings> {
  const current = await read()
  const next: PersistedSettings = {
    ...current,
    cloud: { ...current.cloud, listenOnly: Boolean(enabled) }
  }
  await write(next)
  return toUi(next)
}

/** Advance the cloud event cursor. Monotonic — callers should never decrease it. */
export async function setCloudLastEventId(id: number): Promise<void> {
  const current = await read()
  if (id <= current.cloud.lastEventId) return
  const next: PersistedSettings = {
    ...current,
    cloud: { ...current.cloud, lastEventId: id }
  }
  await write(next)
}
