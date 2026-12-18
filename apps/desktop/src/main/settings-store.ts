import { randomUUID } from 'node:crypto'
import { access, readFile, writeFile } from 'node:fs/promises'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { app, safeStorage } from 'electron'
import { i18nError, isUiLanguage, UI_LANGUAGE_DEFAULT, type UiLanguage } from '../shared/i18n'
import type { PermissionCopyKey } from '../shared/permissions'
import {
  AI_API_CONFIG_DEFAULT,
  AI_API_PROTOCOLS,
  AI_AUTH_MODE_DEFAULT,
  AI_AUTH_MODES,
  AI_ENABLED_DEFAULT,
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
  APP_ICON_STYLE_DEFAULT,
  APP_ICON_STYLES,
  type AppIconStyle,
  CATEGORY_COUNT_MODE_DEFAULT,
  CATEGORY_COUNT_MODES,
  CATEGORY_ICON_DEFAULT,
  type Category,
  type CategoryAction,
  type CategoryCountMode,
  type CategoryIcon,
  DEVICE_SYNC_DIRECTORY,
  type DeviceSyncConfig,
  type DeviceSyncSetup,
  type DeviceSyncTransport,
  LOAD_REMOTE_IMAGES_DEFAULT,
  MENU_BAR_DEFAULT,
  type MenuBarSettings,
  POLL_DEFAULT_MINUTES,
  POLL_MAX_MINUTES,
  POLL_MIN_MINUTES,
  resolveAiEnabled,
  SENDER_GROUPING_DEFAULT,
  type SenderGroupingConfig,
  SUMMARY_LANGUAGE_DEFAULT,
  SUMMARY_LANGUAGES,
  type SummaryLanguage,
  THEME_DEFAULT,
  type ThemePreference,
  type UiSettings,
  USE_SYSTEM_ACCENT_DEFAULT,
  WINDOW_STYLE_DEFAULT,
  WINDOW_STYLES,
  type WindowStyle
} from '../shared/settings'
import { isPermissionDeniedError, withKeychainPermission } from './permission-gate'

const AI_REPLY_INSTRUCTIONS_MAX = 4000

/** Record keys for the shareable preferences (the value lives in settings). */
export const SYNC_KV_KEYS = {
  summaryLanguage: 'summaryLanguage',
  uncategorizedAction: 'uncategorizedAction',
  allowUncategorized: 'allowUncategorized',
  uncategorizedCountMode: 'uncategorizedCountMode'
} as const

export type SyncKvKey = (typeof SYNC_KV_KEYS)[keyof typeof SYNC_KV_KEYS]

/**
 * Per-record timestamps that power last-write-wins merging. Category and KV
 * values themselves stay in the normal fields above; this just records when
 * each one last changed and which categories were deleted.
 */
export type SyncMeta = {
  categoryUpdatedAt: Record<string, number>
  categoryDeletedAt: Record<string, number>
  kvUpdatedAt: Record<string, number>
}

type PersistedWebDav = {
  preset: 'custom'
  url: string
  username: string
  /** Encrypted password, base64-encoded. */
  encryptedPassword: string | null
  directory: string
  allowSelfSigned: boolean
}

type PersistedLibsql = {
  databaseUrl: string
  /** Encrypted auth token, base64-encoded. */
  encryptedToken: string | null
}

type PersistedGit = {
  repoPath: string
  remote: string
  branch: string
}

type PersistedDeviceSync = {
  enabled: boolean
  transport: DeviceSyncTransport | null
  webdav: PersistedWebDav | null
  folderPath: string
  libsql: PersistedLibsql | null
  git: PersistedGit | null
  /** Encrypted E2E passphrase, base64-encoded. */
  encryptedPassphrase: string | null
  lastSyncedAt: number | null
  lastError: string | null
  deviceId: string
  deviceName: string
  listenOnly: boolean
  deviceCount: number
  lastPullCount: number
  lastPushCount: number
  /** Hash of the last uploaded snapshot; skips no-op uploads. */
  lastPushedHash: string | null
  /** Last-seen etag per remote device; unchanged files aren't downloaded. */
  remoteEtags: Record<string, string>
}

/** Secrets the sync engine needs, decrypted only inside the main process. */
export type DeviceSyncSecrets = {
  transport: DeviceSyncTransport
  webdav: {
    url: string
    username: string
    password: string
    directory: string
    allowSelfSigned: boolean
  } | null
  folderPath: string | null
  libsql: { databaseUrl: string; authToken: string } | null
  git: { repoPath: string; remote: string; branch: string } | null
  passphrase: string | null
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

/** The pre-2.1 Turso connection, read once and folded into `deviceSync`. */
type LegacyCloudFields = {
  cloud?: {
    enabled?: unknown
    databaseUrl?: unknown
    encryptedToken?: unknown
    lastSyncedAt?: unknown
    listenOnly?: unknown
  }
}

type PersistedSettings = {
  /** Device-local master switch for all AI configuration and model calls. */
  aiEnabled: boolean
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
  iconStyle: AppIconStyle
  menuBar: MenuBarSettings
  useSystemAccent: boolean
  summaryLanguage: SummaryLanguage
  uiLanguage: UiLanguage
  deviceSync: PersistedDeviceSync
  /** Per-record timestamps behind cross-device last-write-wins merging. */
  syncMeta: SyncMeta
  aiReplyPreferences: AiReplyPreferences
  aiFeatures: AiFeatureToggles
  senderGrouping: SenderGroupingConfig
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

function emptySyncMeta(): SyncMeta {
  return { categoryUpdatedAt: {}, categoryDeletedAt: {}, kvUpdatedAt: {} }
}

function sanitizeStampMap(value: unknown): Record<string, number> {
  if (!value || typeof value !== 'object') return {}
  const out: Record<string, number> = {}
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
      out[key] = Math.round(raw)
    }
  }
  return out
}

function sanitizeEtags(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object') return {}
  const out: Record<string, string> = {}
  for (const [deviceId, etag] of Object.entries(value as Record<string, unknown>)) {
    if (typeof etag === 'string' && deviceId.length > 0 && deviceId.length < 200) {
      out[deviceId.slice(0, 200)] = etag.slice(0, 500)
    }
  }
  return out
}

function sanitizeSyncMeta(value: unknown): SyncMeta {
  if (!value || typeof value !== 'object') return emptySyncMeta()
  const raw = value as Partial<SyncMeta>
  return {
    categoryUpdatedAt: sanitizeStampMap(raw.categoryUpdatedAt),
    categoryDeletedAt: sanitizeStampMap(raw.categoryDeletedAt),
    kvUpdatedAt: sanitizeStampMap(raw.kvUpdatedAt)
  }
}

function sanitizeDirectory(value: unknown): string {
  if (typeof value !== 'string') return DEVICE_SYNC_DIRECTORY
  const trimmed = value
    .trim()
    .replace(/^\/+|\/+$/g, '')
    .slice(0, 200)
  return trimmed || DEVICE_SYNC_DIRECTORY
}

function emptyDeviceSync(): PersistedDeviceSync {
  return {
    enabled: false,
    transport: null,
    webdav: null,
    folderPath: '',
    libsql: null,
    git: null,
    encryptedPassphrase: null,
    lastSyncedAt: null,
    lastError: null,
    deviceId: randomUUID(),
    deviceName: hostname() || 'OpenMail device',
    listenOnly: false,
    deviceCount: 0,
    lastPullCount: 0,
    lastPushCount: 0,
    lastPushedHash: null,
    remoteEtags: {}
  }
}

function sanitizeTransport(value: unknown): DeviceSyncTransport | null {
  return value === 'webdav' || value === 'folder' || value === 'libsql' || value === 'git'
    ? value
    : null
}

function sanitizeDeviceSync(value: unknown): PersistedDeviceSync {
  if (!value || typeof value !== 'object') return emptyDeviceSync()
  const raw = value as Partial<PersistedDeviceSync>

  let webdav: PersistedWebDav | null = null
  if (raw.webdav && typeof raw.webdav === 'object') {
    const w = raw.webdav as Partial<PersistedWebDav>
    const url = typeof w.url === 'string' ? w.url.trim() : ''
    if (url) {
      webdav = {
        preset: 'custom',
        url,
        username: typeof w.username === 'string' ? w.username.trim() : '',
        encryptedPassword:
          typeof w.encryptedPassword === 'string' && w.encryptedPassword.length > 0
            ? w.encryptedPassword
            : null,
        directory: sanitizeDirectory(w.directory),
        allowSelfSigned: Boolean(w.allowSelfSigned)
      }
    }
  }

  let libsql: PersistedLibsql | null = null
  if (raw.libsql && typeof raw.libsql === 'object') {
    const l = raw.libsql as Partial<PersistedLibsql>
    const databaseUrl = typeof l.databaseUrl === 'string' ? l.databaseUrl.trim() : ''
    if (databaseUrl) {
      libsql = {
        databaseUrl,
        encryptedToken:
          typeof l.encryptedToken === 'string' && l.encryptedToken.length > 0
            ? l.encryptedToken
            : null
      }
    }
  }

  let git: PersistedGit | null = null
  if (raw.git && typeof raw.git === 'object') {
    const g = raw.git as Partial<PersistedGit>
    const repoPath = typeof g.repoPath === 'string' ? g.repoPath.trim() : ''
    if (repoPath) {
      git = {
        repoPath,
        remote: typeof g.remote === 'string' && g.remote.trim() ? g.remote.trim() : 'origin',
        branch: typeof g.branch === 'string' ? g.branch.trim() : ''
      }
    }
  }

  const transport = sanitizeTransport(raw.transport)
  const deviceName =
    typeof raw.deviceName === 'string' && raw.deviceName.trim()
      ? raw.deviceName.trim().slice(0, 100)
      : hostname() || 'OpenMail device'

  return {
    enabled: Boolean(raw.enabled) && transport !== null,
    transport,
    webdav,
    folderPath: typeof raw.folderPath === 'string' ? raw.folderPath.trim() : '',
    libsql,
    git,
    encryptedPassphrase:
      typeof raw.encryptedPassphrase === 'string' && raw.encryptedPassphrase.length > 0
        ? raw.encryptedPassphrase
        : null,
    lastSyncedAt: typeof raw.lastSyncedAt === 'number' ? raw.lastSyncedAt : null,
    lastError: typeof raw.lastError === 'string' ? raw.lastError.slice(0, 500) : null,
    deviceId:
      typeof raw.deviceId === 'string' && raw.deviceId.length > 0 ? raw.deviceId : randomUUID(),
    deviceName,
    listenOnly: Boolean(raw.listenOnly),
    deviceCount:
      typeof raw.deviceCount === 'number' && raw.deviceCount >= 0 ? Math.round(raw.deviceCount) : 0,
    lastPullCount:
      typeof raw.lastPullCount === 'number' && raw.lastPullCount >= 0
        ? Math.round(raw.lastPullCount)
        : 0,
    lastPushCount:
      typeof raw.lastPushCount === 'number' && raw.lastPushCount >= 0
        ? Math.round(raw.lastPushCount)
        : 0,
    lastPushedHash: typeof raw.lastPushedHash === 'string' ? raw.lastPushedHash : null,
    remoteEtags: sanitizeEtags(raw.remoteEtags)
  }
}

/**
 * Resolve the persisted cross-device config, folding a pre-2.1 Turso
 * connection into the new transport model. Existing users keep syncing
 * without re-entering anything.
 */
function resolveDeviceSync(
  parsed: Partial<PersistedSettings> & LegacyCloudFields
): PersistedDeviceSync {
  const current = sanitizeDeviceSync(parsed.deviceSync)
  if (parsed.deviceSync !== undefined) return current
  const legacy = parsed.cloud
  if (!legacy || typeof legacy !== 'object' || !legacy.enabled) return current
  const databaseUrl = typeof legacy.databaseUrl === 'string' ? legacy.databaseUrl.trim() : ''
  const encryptedToken =
    typeof legacy.encryptedToken === 'string' && legacy.encryptedToken.length > 0
      ? legacy.encryptedToken
      : null
  if (!databaseUrl || !encryptedToken) return current
  return {
    ...current,
    enabled: true,
    transport: 'libsql',
    libsql: { databaseUrl, encryptedToken },
    lastSyncedAt: typeof legacy.lastSyncedAt === 'number' ? legacy.lastSyncedAt : null,
    listenOnly: Boolean(legacy.listenOnly)
  }
}

/**
 * Build the settings that get persisted the very first time the app runs.
 * `syncFromMs` is pinned to the install moment so categorization starts from
 * here; later reads see the stored value, not a moving default.
 */
function makeInitialSettings(): PersistedSettings {
  return {
    aiEnabled: AI_ENABLED_DEFAULT,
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
    iconStyle: APP_ICON_STYLE_DEFAULT,
    menuBar: { ...MENU_BAR_DEFAULT },
    useSystemAccent: USE_SYSTEM_ACCENT_DEFAULT,
    summaryLanguage: SUMMARY_LANGUAGE_DEFAULT,
    uiLanguage: UI_LANGUAGE_DEFAULT,
    deviceSync: emptyDeviceSync(),
    syncMeta: emptySyncMeta(),
    aiReplyPreferences: { ...AI_REPLY_PREFERENCES_DEFAULT },
    aiFeatures: { ...AI_FEATURES_DEFAULT },
    senderGrouping: {
      enabled: SENDER_GROUPING_DEFAULT.enabled,
      disabledSenders: [...SENDER_GROUPING_DEFAULT.disabledSenders]
    }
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

/**
 * Addresses are the grouping key, so normalize them in one place. Keeping
 * malformed/empty values out of the list prevents an accidental "unknown
 * sender" bucket from being disabled as one address.
 */
function normalizeSenderAddress(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const address = value.trim().toLowerCase()
  if (!address || address.length > 320) return null
  if (!address.includes('@')) return null
  return address
}

function sanitizeSenderGrouping(value: unknown): SenderGroupingConfig {
  if (!value || typeof value !== 'object') {
    return {
      enabled: SENDER_GROUPING_DEFAULT.enabled,
      disabledSenders: [...SENDER_GROUPING_DEFAULT.disabledSenders]
    }
  }
  const raw = value as Partial<SenderGroupingConfig>
  const disabledSenders = new Set<string>()
  if (Array.isArray(raw.disabledSenders)) {
    for (const entry of raw.disabledSenders.slice(0, 5000)) {
      const normalized = normalizeSenderAddress(entry)
      if (normalized) disabledSenders.add(normalized)
    }
  }
  return {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : SENDER_GROUPING_DEFAULT.enabled,
    disabledSenders: [...disabledSenders]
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

function sanitizeAppIconStyle(value: unknown): AppIconStyle {
  return APP_ICON_STYLES.some((style) => style.value === value)
    ? (value as AppIconStyle)
    : APP_ICON_STYLE_DEFAULT
}

function sanitizeMenuBar(value: unknown): MenuBarSettings {
  if (!value || typeof value !== 'object') return { ...MENU_BAR_DEFAULT }
  const raw = value as Partial<MenuBarSettings>
  return {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : MENU_BAR_DEFAULT.enabled,
    showUnreadCount:
      typeof raw.showUnreadCount === 'boolean'
        ? raw.showUnreadCount
        : MENU_BAR_DEFAULT.showUnreadCount
  }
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
    const parsed = JSON.parse(raw) as Partial<PersistedSettings> &
      LegacyAiFields &
      LegacyCloudFields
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
    const aiApi = sanitizeAiApi(parsed.aiApi) ?? legacy.aiApi
    return {
      aiEnabled: resolveAiEnabled(parsed.aiEnabled, aiApi),
      aiApi,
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
      iconStyle: sanitizeAppIconStyle(parsed.iconStyle),
      menuBar: sanitizeMenuBar(parsed.menuBar),
      useSystemAccent:
        typeof parsed.useSystemAccent === 'boolean'
          ? parsed.useSystemAccent
          : USE_SYSTEM_ACCENT_DEFAULT,
      summaryLanguage: sanitizeSummaryLanguage(parsed.summaryLanguage),
      uiLanguage: sanitizeUiLanguage(parsed.uiLanguage),
      deviceSync: resolveDeviceSync(parsed),
      syncMeta: sanitizeSyncMeta(parsed.syncMeta),
      aiReplyPreferences: sanitizeAiReplyPreferences(parsed.aiReplyPreferences),
      aiFeatures: sanitizeAiFeatures(parsed.aiFeatures),
      senderGrouping: sanitizeSenderGrouping(parsed.senderGrouping)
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
  // Re-write once so first-launch migrations (legacy Turso config → device
  // sync, a fresh device id) are persisted instead of regenerated on every
  // read.
  const migrated = await read()
  await write(migrated)
}

function toUi(settings: PersistedSettings): UiSettings {
  return {
    aiEnabled: settings.aiEnabled,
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
    iconStyle: settings.iconStyle,
    menuBar: { ...settings.menuBar },
    useSystemAccent: settings.useSystemAccent,
    summaryLanguage: settings.summaryLanguage,
    uiLanguage: settings.uiLanguage,
    deviceSync: toDeviceSyncUi(settings.deviceSync),
    aiReplyPreferences: settings.aiReplyPreferences,
    aiFeatures: settings.aiFeatures,
    senderGrouping: settings.senderGrouping
  }
}

function toDeviceSyncUi(sync: PersistedDeviceSync): DeviceSyncConfig {
  return {
    enabled: sync.enabled,
    transport: sync.transport,
    webdav: sync.webdav
      ? {
          preset: sync.webdav.preset,
          url: sync.webdav.url,
          username: sync.webdav.username,
          hasPassword: Boolean(sync.webdav.encryptedPassword),
          directory: sync.webdav.directory,
          allowSelfSigned: sync.webdav.allowSelfSigned
        }
      : null,
    folder: sync.folderPath ? { path: sync.folderPath } : null,
    libsql: sync.libsql
      ? {
          databaseUrl: sync.libsql.databaseUrl,
          hasToken: Boolean(sync.libsql.encryptedToken)
        }
      : null,
    git: sync.git ? { ...sync.git } : null,
    hasPassphrase: Boolean(sync.encryptedPassphrase),
    lastSyncedAt: sync.lastSyncedAt,
    lastError: sync.lastError,
    deviceId: sync.deviceId,
    deviceName: sync.deviceName,
    listenOnly: sync.listenOnly,
    deviceCount: sync.deviceCount,
    lastPullCount: sync.lastPullCount,
    lastPushCount: sync.lastPushCount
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
    const apiKey = credentials.apiKey
    encryptedApiKey = await withKeychainPermission('aiSave', () => {
      if (!safeStorage.isEncryptionAvailable()) {
        throw i18nError('errors.secureStorageStoreKey')
      }
      return safeStorage.encryptString(apiKey).toString('base64')
    })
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

export async function setAiEnabled(enabled: boolean): Promise<UiSettings> {
  const current = await read()
  const next: PersistedSettings = { ...current, aiEnabled: enabled === true }
  await write(next)
  return toUi(next)
}

export async function isAiEnabled(): Promise<boolean> {
  return (await read()).aiEnabled
}

export async function assertAiEnabled(): Promise<void> {
  if (!(await read()).aiEnabled) throw i18nError('errors.ai.masterDisabled')
}

export async function getAiApiConfig(): Promise<AiApiConfig | null> {
  return (await read()).aiApi
}

export async function getApiKey(copy: PermissionCopyKey = 'aiUse'): Promise<string | null> {
  const settings = await read()
  const blob = settings.encryptedApiKey
  if (!blob) return null
  return withKeychainPermission(copy, () => {
    if (!safeStorage.isEncryptionAvailable()) {
      throw i18nError('errors.secureStorageReadKey')
    }
    return safeStorage.decryptString(Buffer.from(blob, 'base64'))
  })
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

function sameCategory(a: Category, b: Category): boolean {
  return (
    a.id === b.id &&
    a.name === b.name &&
    a.instructions === b.instructions &&
    a.icon === b.icon &&
    a.countMode === b.countMode &&
    JSON.stringify(a.action) === JSON.stringify(b.action)
  )
}

export async function setCategories(
  categories: Category[],
  uncategorizedAction: CategoryAction,
  allowUncategorized: boolean,
  uncategorizedCountMode: CategoryCountMode
): Promise<UiSettings> {
  const current = await read()
  const now = Date.now()
  const nextCategories = sanitizeCategories(categories)
  const nextAction = sanitizeAction(uncategorizedAction)
  const nextAllow = Boolean(allowUncategorized)
  const nextCountMode = sanitizeCountMode(uncategorizedCountMode)

  const meta: SyncMeta = {
    categoryUpdatedAt: { ...current.syncMeta.categoryUpdatedAt },
    categoryDeletedAt: { ...current.syncMeta.categoryDeletedAt },
    kvUpdatedAt: { ...current.syncMeta.kvUpdatedAt }
  }
  const previousById = new Map(current.categories.map((category) => [category.id, category]))
  const nextIds = new Set(nextCategories.map((category) => category.id))
  nextCategories.forEach((category, index) => {
    const previous = previousById.get(category.id)
    const previousIndex = current.categories.findIndex((item) => item.id === category.id)
    if (!previous || previousIndex !== index || !sameCategory(previous, category)) {
      meta.categoryUpdatedAt[category.id] = now
    }
    delete meta.categoryDeletedAt[category.id]
  })
  for (const previous of current.categories) {
    if (!nextIds.has(previous.id)) meta.categoryDeletedAt[previous.id] = now
  }
  if (JSON.stringify(current.uncategorizedAction) !== JSON.stringify(nextAction)) {
    meta.kvUpdatedAt[SYNC_KV_KEYS.uncategorizedAction] = now
  }
  if (current.allowUncategorized !== nextAllow) {
    meta.kvUpdatedAt[SYNC_KV_KEYS.allowUncategorized] = now
  }
  if (current.uncategorizedCountMode !== nextCountMode) {
    meta.kvUpdatedAt[SYNC_KV_KEYS.uncategorizedCountMode] = now
  }

  const next: PersistedSettings = {
    ...current,
    categories: nextCategories,
    allowUncategorized: nextAllow,
    uncategorizedAction: nextAction,
    uncategorizedCountMode: nextCountMode,
    syncMeta: meta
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
  const orderChanged = reordered.some(
    (category, index) => current.categories[index]?.id !== category.id
  )
  const syncMeta: SyncMeta = orderChanged
    ? {
        ...current.syncMeta,
        categoryUpdatedAt: { ...current.syncMeta.categoryUpdatedAt }
      }
    : current.syncMeta
  if (orderChanged) {
    const now = Date.now()
    for (const category of reordered) syncMeta.categoryUpdatedAt[category.id] = now
  }
  const next: PersistedSettings = { ...current, categories: reordered, syncMeta }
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

export async function setIconStyle(style: AppIconStyle): Promise<UiSettings> {
  const current = await read()
  const next: PersistedSettings = { ...current, iconStyle: sanitizeAppIconStyle(style) }
  await write(next)
  return toUi(next)
}

export async function setMenuBar(settings: MenuBarSettings): Promise<UiSettings> {
  const current = await read()
  const next: PersistedSettings = { ...current, menuBar: sanitizeMenuBar(settings) }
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
  const nextLanguage = sanitizeSummaryLanguage(language)
  const next: PersistedSettings = {
    ...current,
    summaryLanguage: nextLanguage,
    syncMeta:
      current.summaryLanguage === nextLanguage
        ? current.syncMeta
        : {
            ...current.syncMeta,
            kvUpdatedAt: {
              ...current.syncMeta.kvUpdatedAt,
              [SYNC_KV_KEYS.summaryLanguage]: Date.now()
            }
          }
  }
  await write(next)
  return toUi(next)
}

export async function setUiLanguage(language: UiLanguage): Promise<UiSettings> {
  const current = await read()
  const next: PersistedSettings = { ...current, uiLanguage: sanitizeUiLanguage(language) }
  await write(next)
  return toUi(next)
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

export async function setAiFeatures(features: AiFeatureToggles): Promise<UiSettings> {
  const current = await read()
  const next: PersistedSettings = {
    ...current,
    aiFeatures: sanitizeAiFeatures(features)
  }
  await write(next)
  return toUi(next)
}

export async function setSenderGrouping(config: SenderGroupingConfig): Promise<UiSettings> {
  const current = await read()
  const next: PersistedSettings = {
    ...current,
    senderGrouping: sanitizeSenderGrouping(config)
  }
  await write(next)
  return toUi(next)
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
// Cross-device sync configuration
// ---------------------------------------------------------------------------

function requireSecureStorage(): void {
  if (!safeStorage.isEncryptionAvailable()) {
    throw i18nError('errors.deviceSync.secureStorage')
  }
}

function encryptValue(value: string, copy: PermissionCopyKey): Promise<string> {
  return withKeychainPermission(copy, () => {
    requireSecureStorage()
    return safeStorage.encryptString(value).toString('base64')
  })
}

async function decryptSecret(blob: string | null, copy: PermissionCopyKey): Promise<string | null> {
  if (!blob) return null
  try {
    return await withKeychainPermission(copy, () => {
      if (!safeStorage.isEncryptionAvailable()) return null
      return safeStorage.decryptString(Buffer.from(blob, 'base64'))
    })
  } catch (err) {
    if (isPermissionDeniedError(err)) throw err
    console.error('[settings] could not decrypt a device-sync secret:', err)
    return null
  }
}

function normalizeWebDavUrl(value: string | undefined): string {
  let url = (value ?? '').trim()
  if (!url) return ''
  if (!/^https?:\/\//i.test(url)) url = `https://${url}`
  return `${url.replace(/\/+$/, '')}/`
}

/**
 * Resolve a candidate setup into plaintext secrets, filling blank secrets
 * from the stored config. Used both by "Test connection" (no writes) and by
 * configure (which then encrypts and persists them).
 */
export async function resolveDeviceSyncSetup(
  setup: DeviceSyncSetup,
  copy: PermissionCopyKey = 'deviceSyncTest'
): Promise<DeviceSyncSecrets> {
  const current = await read()
  const previous = current.deviceSync
  const passphrase = setup.passphrase?.trim()
    ? setup.passphrase.trim()
    : await decryptSecret(previous.encryptedPassphrase, copy)

  if (setup.transport === 'webdav') {
    const input = setup.webdav
    const url = normalizeWebDavUrl(input?.url)
    const username = input?.username.trim() ?? ''
    const password = input?.password?.trim()
      ? input.password.trim()
      : await decryptSecret(previous.webdav?.encryptedPassword ?? null, copy)
    if (!url || !username) throw i18nError('errors.deviceSync.missingFields')
    if (!password) throw i18nError('errors.deviceSync.missingFields')
    if (!passphrase) throw i18nError('errors.deviceSync.missingPassphrase')
    return {
      transport: 'webdav',
      webdav: {
        url,
        username,
        password,
        directory: sanitizeDirectory(input?.directory),
        allowSelfSigned: Boolean(input?.allowSelfSigned)
      },
      folderPath: null,
      libsql: null,
      git: null,
      passphrase
    }
  }

  if (setup.transport === 'folder') {
    const path = setup.folder?.path.trim() ?? ''
    if (!path) throw i18nError('errors.deviceSync.missingFields')
    if (!passphrase) throw i18nError('errors.deviceSync.missingPassphrase')
    return {
      transport: 'folder',
      webdav: null,
      folderPath: path,
      libsql: null,
      git: null,
      passphrase
    }
  }

  if (setup.transport === 'git') {
    const repoPath = setup.git?.repoPath.trim() ?? ''
    if (!repoPath) throw i18nError('errors.deviceSync.missingFields')
    if (!passphrase) throw i18nError('errors.deviceSync.missingPassphrase')
    return {
      transport: 'git',
      webdav: null,
      folderPath: null,
      libsql: null,
      git: {
        repoPath,
        remote: setup.git?.remote?.trim() || 'origin',
        branch: setup.git?.branch?.trim() ?? ''
      },
      passphrase
    }
  }

  if (setup.transport !== 'libsql') {
    throw i18nError('errors.deviceSync.unsupportedTransport')
  }
  const databaseUrl = setup.libsql?.databaseUrl.trim() ?? ''
  const authToken = setup.libsql?.authToken?.trim()
    ? setup.libsql.authToken.trim()
    : await decryptSecret(previous.libsql?.encryptedToken ?? null, copy)
  if (!databaseUrl || !authToken) throw i18nError('errors.deviceSync.missingFields')
  return {
    transport: 'libsql',
    webdav: null,
    folderPath: null,
    libsql: { databaseUrl, authToken },
    git: null,
    passphrase
  }
}

/**
 * Persist a validated setup and enable sync. Secrets are encrypted with
 * safeStorage; the old Turso connection is kept under `libsql` so existing
 * users do not lose it when they try a file transport.
 */
export async function configureDeviceSync(setup: DeviceSyncSetup): Promise<UiSettings> {
  const secrets = await resolveDeviceSyncSetup(setup, 'deviceSyncSave')
  const current = await read()
  const previous = current.deviceSync
  const next: PersistedDeviceSync = {
    ...previous,
    enabled: true,
    transport: secrets.transport,
    lastSyncedAt: null,
    lastError: null,
    deviceCount: 0,
    lastPullCount: 0,
    lastPushCount: 0,
    lastPushedHash: null,
    remoteEtags: {}
  }

  if (secrets.transport === 'webdav' && secrets.webdav) {
    next.webdav = {
      preset: 'custom',
      url: secrets.webdav.url,
      username: secrets.webdav.username,
      encryptedPassword: await encryptValue(secrets.webdav.password, 'deviceSyncSave'),
      directory: secrets.webdav.directory,
      allowSelfSigned: secrets.webdav.allowSelfSigned
    }
  }
  if (secrets.transport === 'folder' && secrets.folderPath) {
    next.folderPath = secrets.folderPath
  }
  if (secrets.transport === 'libsql' && secrets.libsql) {
    next.libsql = {
      databaseUrl: secrets.libsql.databaseUrl,
      encryptedToken: await encryptValue(secrets.libsql.authToken, 'deviceSyncSave')
    }
  }
  if (secrets.transport === 'git' && secrets.git) {
    next.git = { ...secrets.git }
  }
  next.encryptedPassphrase = secrets.passphrase
    ? await encryptValue(secrets.passphrase, 'deviceSyncSave')
    : null

  const nextSettings: PersistedSettings = { ...current, deviceSync: next }
  await write(nextSettings)
  return toUi(nextSettings)
}

/** Drop stored credentials; remote snapshots are left untouched. */
export async function disconnectDeviceSync(): Promise<UiSettings> {
  const current = await read()
  const fresh = emptyDeviceSync()
  fresh.deviceId = current.deviceSync.deviceId
  fresh.deviceName = current.deviceSync.deviceName
  fresh.listenOnly = current.deviceSync.listenOnly
  const next: PersistedSettings = { ...current, deviceSync: fresh }
  await write(next)
  return toUi(next)
}

/**
 * Decrypted transport credentials for the engine. Null when sync is disabled
 * or a stored secret can no longer be decrypted (e.g. the settings file was
 * copied from another machine, where safeStorage keys differ).
 */
export async function getDeviceSyncSecrets(
  copy: PermissionCopyKey = 'deviceSyncSync'
): Promise<DeviceSyncSecrets | null> {
  const { deviceSync } = await read()
  if (!deviceSync.enabled || !deviceSync.transport) return null
  const passphrase = await decryptSecret(deviceSync.encryptedPassphrase, copy)

  if (deviceSync.transport === 'webdav') {
    if (!deviceSync.webdav?.encryptedPassword) return null
    const password = await decryptSecret(deviceSync.webdav.encryptedPassword, copy)
    if (!password) return null
    return {
      transport: 'webdav',
      webdav: {
        url: deviceSync.webdav.url,
        username: deviceSync.webdav.username,
        password,
        directory: deviceSync.webdav.directory,
        allowSelfSigned: deviceSync.webdav.allowSelfSigned
      },
      folderPath: null,
      libsql: null,
      git: null,
      passphrase
    }
  }

  if (deviceSync.transport === 'folder') {
    if (!deviceSync.folderPath) return null
    return {
      transport: 'folder',
      webdav: null,
      folderPath: deviceSync.folderPath,
      libsql: null,
      git: null,
      passphrase
    }
  }

  if (deviceSync.transport === 'git') {
    if (!deviceSync.git?.repoPath) return null
    return {
      transport: 'git',
      webdav: null,
      folderPath: null,
      libsql: null,
      git: { ...deviceSync.git },
      passphrase
    }
  }

  if (!deviceSync.libsql?.encryptedToken) return null
  const authToken = await decryptSecret(deviceSync.libsql.encryptedToken, copy)
  if (!authToken) return null
  return {
    transport: 'libsql',
    webdav: null,
    folderPath: null,
    libsql: { databaseUrl: deviceSync.libsql.databaseUrl, authToken },
    git: null,
    passphrase
  }
}

export async function getDeviceSyncConfig(): Promise<DeviceSyncConfig> {
  return toDeviceSyncUi((await read()).deviceSync)
}

/** Internal state the sync engine needs (cursor/hash), not for the renderer. */
export async function getDeviceSyncInternalState(): Promise<{
  lastPushedHash: string | null
  remoteEtags: Record<string, string>
}> {
  const { deviceSync } = await read()
  return { lastPushedHash: deviceSync.lastPushedHash, remoteEtags: deviceSync.remoteEtags }
}

export async function setDeviceSyncListenOnly(enabled: boolean): Promise<UiSettings> {
  const current = await read()
  const next: PersistedSettings = {
    ...current,
    deviceSync: { ...current.deviceSync, listenOnly: Boolean(enabled) }
  }
  await write(next)
  return toUi(next)
}

export async function setDeviceSyncDeviceName(name: string): Promise<UiSettings> {
  const current = await read()
  const trimmed = name.trim().slice(0, 100)
  if (!trimmed) return toUi(current)
  const next: PersistedSettings = {
    ...current,
    deviceSync: { ...current.deviceSync, deviceName: trimmed }
  }
  await write(next)
  return toUi(next)
}

export type DeviceSyncStatusPatch = {
  lastSyncedAt?: number | null
  lastError?: string | null
  deviceCount?: number
  lastPullCount?: number
  lastPushCount?: number
  lastPushedHash?: string | null
  remoteEtags?: Record<string, string>
}

export async function patchDeviceSyncStatus(patch: DeviceSyncStatusPatch): Promise<void> {
  const current = await read()
  const deviceSync: PersistedDeviceSync = { ...current.deviceSync }
  if (patch.lastSyncedAt !== undefined) deviceSync.lastSyncedAt = patch.lastSyncedAt
  if (patch.lastError !== undefined) deviceSync.lastError = patch.lastError
  if (patch.deviceCount !== undefined) deviceSync.deviceCount = patch.deviceCount
  if (patch.lastPullCount !== undefined) deviceSync.lastPullCount = patch.lastPullCount
  if (patch.lastPushCount !== undefined) deviceSync.lastPushCount = patch.lastPushCount
  if (patch.lastPushedHash !== undefined) deviceSync.lastPushedHash = patch.lastPushedHash
  if (patch.remoteEtags !== undefined) deviceSync.remoteEtags = patch.remoteEtags
  await write({ ...current, deviceSync })
}

/** Per-record timestamps used by the snapshot builder. */
export async function getSyncMeta(): Promise<SyncMeta> {
  return (await read()).syncMeta
}

/**
 * Apply a fully merged remote state. Unlike the user-facing setters, this
 * writes the given timestamps verbatim — it is the result of an LWW merge,
 * not a local edit, so it must not restamp anything.
 */
export async function applySyncedSettings(input: {
  categories: Category[]
  categoryUpdatedAt: Record<string, number>
  categoryDeletedAt: Record<string, number>
  summaryLanguage: SummaryLanguage
  uncategorizedAction: CategoryAction
  allowUncategorized: boolean
  uncategorizedCountMode: CategoryCountMode
  kvUpdatedAt: Record<string, number>
}): Promise<void> {
  const current = await read()
  const next: PersistedSettings = {
    ...current,
    categories: sanitizeCategories(input.categories),
    summaryLanguage: sanitizeSummaryLanguage(input.summaryLanguage),
    uncategorizedAction: sanitizeAction(input.uncategorizedAction),
    allowUncategorized: Boolean(input.allowUncategorized),
    uncategorizedCountMode: sanitizeCountMode(input.uncategorizedCountMode),
    syncMeta: {
      categoryUpdatedAt: sanitizeStampMap(input.categoryUpdatedAt),
      categoryDeletedAt: sanitizeStampMap(input.categoryDeletedAt),
      kvUpdatedAt: sanitizeStampMap(input.kvUpdatedAt)
    }
  }
  await write(next)
}
