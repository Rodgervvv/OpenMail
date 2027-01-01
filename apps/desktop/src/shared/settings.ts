import type { MessageKey, UiLanguage } from './i18n'
import {
  IMAP_PROVIDERS,
  type ImapProvider,
  MAIL_PROVIDER_GROUPS,
  type MailEncryption,
  type MailProviderEntry,
  type MailProviderGroup,
  type MailServerConfig
} from './providers.generated'

export type { ImapProvider, MailEncryption, MailProviderEntry, MailProviderGroup, MailServerConfig }
export { IMAP_PROVIDERS, MAIL_PROVIDER_GROUPS }

// ---------------------------------------------------------------------------
// AI API — a user-defined endpoint, not a vendor enum
// ---------------------------------------------------------------------------

/**
 * Wire protocol the endpoint speaks. Everything OpenAI-shaped (OpenAI itself,
 * DeepSeek, Moonshot, OpenRouter, Groq, Ollama, LM Studio, vLLM, one-api /
 * new-api gateways…) is `openai-compatible`; Anthropic and Gemini keep their
 * own native protocols because their request shapes differ.
 */
export type AiApiProtocol = 'openai-compatible' | 'anthropic' | 'google'

export const AI_API_PROTOCOLS: {
  value: AiApiProtocol
  label: string
  /** Default base URL for this protocol. */
  defaultBaseUrl: string
  /** Placeholder base URL shown in the input when the field is empty. */
  baseUrlPlaceholder: string
  /** Placeholder model ID for protocols where we can't list models. */
  modelPlaceholder: string
}[] = [
  {
    value: 'openai-compatible',
    label: 'OpenAI-compatible',
    defaultBaseUrl: 'https://api.openai.com/v1',
    baseUrlPlaceholder: 'https://api.openai.com/v1',
    modelPlaceholder: 'gpt-4o-mini'
  },
  {
    value: 'anthropic',
    label: 'Anthropic',
    defaultBaseUrl: 'https://api.anthropic.com/v1',
    baseUrlPlaceholder: 'https://api.anthropic.com/v1',
    modelPlaceholder: 'claude-sonnet-5-5'
  },
  {
    value: 'google',
    label: 'Google Gemini',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    baseUrlPlaceholder: 'https://generativelanguage.googleapis.com/v1beta',
    modelPlaceholder: 'gemini-2.5-flash'
  }
]

export type AiAuthMode = 'bearer' | 'x-api-key' | 'none'

export const AI_AUTH_MODES: {
  value: AiAuthMode
  labelKey: MessageKey
  hintKey: MessageKey
}[] = [
  { value: 'bearer', labelKey: 'ai.authBearer', hintKey: 'ai.authBearerHint' },
  { value: 'x-api-key', labelKey: 'ai.authXApiKey', hintKey: 'ai.authXApiKeyHint' },
  { value: 'none', labelKey: 'ai.authNone', hintKey: 'ai.authNoneHint' }
]

export const AI_AUTH_MODE_DEFAULT: AiAuthMode = 'bearer'

/**
 * A user-defined AI API endpoint — enough to reach any hosted or local
 * model server. `extraHeaders` exists for gateways that require routing or
 * app-attribution headers (e.g. OpenRouter's `HTTP-Referer` / `X-Title`,
 * Cloudflare AI Gateway's `cf-aig-authorization`).
 */
export type AiApiConfig = {
  protocol: AiApiProtocol
  /**
   * Base URL without the trailing resource path — e.g.
   * `https://openrouter.ai/api/v1`, `http://localhost:11434/v1`. Requests go
   * to `<base>/chat/completions` (or the protocol's equivalent).
   */
  baseUrl: string
  /** Model ID as the endpoint names it, e.g. `deepseek-chat`. */
  model: string
  authMode: AiAuthMode
  /** Extra request headers for gateways; values may reference `${apiKey}`. */
  extraHeaders: string
}

export const AI_API_CONFIG_DEFAULT: AiApiConfig = {
  protocol: 'openai-compatible',
  baseUrl: AI_API_PROTOCOLS[0].defaultBaseUrl,
  model: '',
  authMode: AI_AUTH_MODE_DEFAULT,
  extraHeaders: ''
}

/**
 * Whether this endpoint needs an API key. Native protocols always do —
 * `authMode` only applies to OpenAI-compatible servers, where local ones
 * can run keyless.
 */
export function aiConfigRequiresKey(config: Pick<AiApiConfig, 'protocol' | 'authMode'>): boolean {
  return config.protocol !== 'openai-compatible' || config.authMode !== 'none'
}

export type AiModel = {
  id: string
  label: string
}

/**
 * Outcome of `settings.testAiApi`. `ok` means a chat completion round-tripped,
 * so protocol, URL, auth and model all work. Failures carry the HTTP status
 * (0 = network error) and the endpoint's message so the user can fix the right
 * field without reading logs.
 */
export type AiApiTestResult = {
  ok: boolean
  /** HTTP status of the probe; 0 means the endpoint was never reached. */
  status: number
  /** Short human-readable error (endpoint's own message when available). */
  error: string | null
  latencyMs: number
}

/**
 * Urgency the AI assigned to a message. `high` means it should be surfaced
 * above everything else (deadline today, money/security, direct ask);
 * `low` covers newsletters, notifications and marketing. `null` until the
 * AI has reviewed the message.
 */
export type AiPriority = 'high' | 'normal' | 'low'

/**
 * Bucket of AI calls the usage counter tracks. `categorize` covers the
 * background pass and manual re-analysis, `draft` covers reply drafting,
 * `test` covers the "Test connection" probe.
 */
export type AiUsageKind = 'categorize' | 'draft' | 'test' | 'digest' | 'thread' | 'rewrite'

export type AiTokenUsage = {
  inputTokens: number
  outputTokens: number
}

export type AiUsageBucket = AiTokenUsage & {
  calls: number
}

/** Aggregate usage reported by the main process (lifetime of this machine). */
export type AiUsageSummary = {
  /** Epoch ms when counters started (first recorded call). Null before that. */
  sinceMs: number | null
  total: AiUsageBucket
  byKind: Record<AiUsageKind, AiUsageBucket>
}

/**
 * Per-feature switches for the AI surface. Every feature can be turned off
 * without touching the endpoint configuration — a privacy/token saving knob
 * (e.g. on a machine that only listens to cloud-synced decisions).
 */
export type AiFeatureToggles = {
  /** Background categorization pass after each sync. */
  categorize: boolean
  /** Persist the one-line AI summary alongside the category. */
  summarize: boolean
  /** Allow "Draft with AI" / "Reply All with AI". */
  draftReplies: boolean
  /** Catch-up digest of a list bucket (on demand only). */
  digest: boolean
  /** "Summarize conversation" in the reader (on demand only). */
  threadSummary: boolean
  /** Proofread / rewrite the composer selection (on demand only). */
  rewrite: boolean
}

export const AI_FEATURES_DEFAULT: AiFeatureToggles = {
  categorize: true,
  summarize: false,
  draftReplies: true,
  digest: true,
  threadSummary: true,
  rewrite: true
}

/** Fresh profiles start with all AI disabled until explicitly enabled. */
export const AI_ENABLED_DEFAULT = false

/**
 * Resolve the local AI master switch. Explicit choices always win; profiles
 * predating the switch keep AI active only when an endpoint was configured.
 */
export function resolveAiEnabled(
  value: unknown,
  config: Pick<AiApiConfig, 'model'> | null
): boolean {
  if (typeof value === 'boolean') return value
  return Boolean(config?.model.trim())
}

/** Whether an endpoint has enough information to attempt a model call. */
export function isAiConfigured(settings: Pick<UiSettings, 'aiApi' | 'hasKey'>): boolean {
  const config = settings.aiApi
  if (!config?.model) return false
  return !aiConfigRequiresKey(config) || settings.hasKey
}

/** Whether all AI calls and AI-specific settings are currently available. */
export function isAiUsable(settings: Pick<UiSettings, 'aiEnabled' | 'aiApi' | 'hasKey'>): boolean {
  return settings.aiEnabled && isAiConfigured(settings)
}

/**
 * How long an archived message (removed from INBOX upstream) lingers in the
 * local cache before being deleted. Non-archived messages newer than
 * `syncFromMs` are kept indefinitely unless they're completed locally.
 */
export const ARCHIVE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000
/**
 * How long a completed message keeps its heavy cached row/body/attachments.
 * The lightweight completion tombstone remains so IMAP does not re-show it.
 */
export const COMPLETED_CACHE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000
export const PENDING_ARCHIVE_DEFER_MS = 5_000
export const PENDING_ARCHIVE_STALE_MS = 20_000

export const POLL_DEFAULT_MINUTES = 5
export const POLL_MIN_MINUTES = 1
export const POLL_MAX_MINUTES = 1440

export const LOAD_REMOTE_IMAGES_DEFAULT = true

/**
 * How much mail history a newly added account starts from. Chosen in the
 * add-account dialog; only applies to that account's initial sync. The
 * Settings sync date stays the global floor for every later sync.
 */
export type FetchWindow = '7d' | '30d' | 'all'

export const FETCH_WINDOWS: { value: FetchWindow; labelKey: MessageKey; hintKey: MessageKey }[] = [
  { value: '7d', labelKey: 'accounts.window7', hintKey: 'accounts.window7Hint' },
  { value: '30d', labelKey: 'accounts.window30', hintKey: 'accounts.window30Hint' },
  { value: 'all', labelKey: 'accounts.windowAll', hintKey: 'accounts.windowAllHint' }
]

export const FETCH_WINDOW_DEFAULT: FetchWindow = '7d'

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * Normalize a window to an epoch-ms floor: `null` means "all mail" (no floor),
 * a number is the fixed date the window was resolved against.
 */
export function resolveFetchWindowMs(window: FetchWindow, nowMs: number): number | null {
  if (window === '7d') return nowMs - 7 * DAY_MS
  if (window === '30d') return nowMs - 30 * DAY_MS
  return null
}

/**
 * Language the AI uses for generated summaries. `auto` keeps the previous
 * behavior (detect from the email body). Any other value forces the summary
 * into that language regardless of the original email.
 */
export type SummaryLanguage = 'auto' | 'en' | 'es' | 'pt' | 'fr' | 'de' | 'it' | 'ja' | 'zh'

export const SUMMARY_LANGUAGES: {
  value: SummaryLanguage
  /** Translation key for the dropdown label. */
  labelKey: MessageKey
  /** Passed to the model in the prompt when the user picks a fixed language. */
  promptName: string
}[] = [
  { value: 'auto', labelKey: 'ai.summaryAuto', promptName: '' },
  { value: 'en', labelKey: 'ai.summaryEnglish', promptName: 'English' },
  { value: 'es', labelKey: 'ai.summarySpanish', promptName: 'Spanish' },
  { value: 'pt', labelKey: 'ai.summaryPortuguese', promptName: 'Portuguese' },
  { value: 'fr', labelKey: 'ai.summaryFrench', promptName: 'French' },
  { value: 'de', labelKey: 'ai.summaryGerman', promptName: 'German' },
  { value: 'it', labelKey: 'ai.summaryItalian', promptName: 'Italian' },
  { value: 'ja', labelKey: 'ai.summaryJapanese', promptName: 'Japanese' },
  { value: 'zh', labelKey: 'ai.summaryChinese', promptName: 'Chinese' }
]

export const SUMMARY_LANGUAGE_DEFAULT: SummaryLanguage = 'auto'

export type ThemePreference = 'system' | 'light' | 'dark'

/**
 * Native window chrome. `default` keeps the standard opaque window; `vibrant`
 * uses macOS `NSVisualEffectView` materials behind the sidebar and the reader
 * column. `translucent` removes the vibrancy effect entirely and makes the
 * whole window see-through.
 */
export type WindowStyle = 'default' | 'vibrant' | 'translucent'

export const WINDOW_STYLES: {
  value: WindowStyle
  labelKey: MessageKey
  hintKey: MessageKey
}[] = [
  {
    value: 'default',
    labelKey: 'appearance.styleDefault',
    hintKey: 'appearance.styleDefaultHint'
  },
  {
    value: 'vibrant',
    labelKey: 'appearance.styleVibrant',
    hintKey: 'appearance.styleVibrantHint'
  },
  {
    value: 'translucent',
    labelKey: 'appearance.styleTranslucent',
    hintKey: 'appearance.styleTranslucentHint'
  }
]

export const WINDOW_STYLE_DEFAULT: WindowStyle = 'vibrant'

export type AppIconStyle = 'monogram' | 'monogram-light' | 'portal' | 'portal-dark'

export const APP_ICON_STYLES: {
  value: AppIconStyle
  labelKey: MessageKey
}[] = [
  { value: 'monogram', labelKey: 'appearance.iconMonogram' },
  { value: 'monogram-light', labelKey: 'appearance.iconMonogramLight' },
  { value: 'portal', labelKey: 'appearance.iconPortal' },
  { value: 'portal-dark', labelKey: 'appearance.iconPortalDark' }
]

export const APP_ICON_STYLE_DEFAULT: AppIconStyle = 'monogram'

export const THEME_PREFERENCES: {
  value: ThemePreference
  labelKey: MessageKey
  hintKey: MessageKey
}[] = [
  { value: 'system', labelKey: 'appearance.themeSystem', hintKey: 'appearance.themeSystemHint' },
  { value: 'light', labelKey: 'appearance.themeLight', hintKey: 'appearance.themeLightHint' },
  { value: 'dark', labelKey: 'appearance.themeDark', hintKey: 'appearance.themeDarkHint' }
]

export const THEME_DEFAULT: ThemePreference = 'system'

export const USE_SYSTEM_ACCENT_DEFAULT = false

/**
 * Menu-bar residency is opt-in so existing installs do not gain a new
 * always-visible system icon without asking. The unread count is a separate
 * preference because some people want quick access without the number.
 */
export type MenuBarSettings = {
  enabled: boolean
  showUnreadCount: boolean
}

export const MENU_BAR_DEFAULT: MenuBarSettings = {
  enabled: false,
  showUnreadCount: true
}

/**
 * What should happen to a message that lands in a category. Discriminated by
 * `kind`; some kinds carry an extra user-provided parameter (folder / command).
 */
export type CategoryAction =
  | { kind: 'none' }
  | { kind: 'markRead' }
  | { kind: 'complete' }
  | { kind: 'archive' }
  | { kind: 'delete' }
  | { kind: 'moveToFolder'; folder: string }
  | { kind: 'runCommand'; command: string }

export type CategoryActionKind = CategoryAction['kind']

export const CATEGORY_ACTIONS: {
  value: CategoryActionKind
  labelKey: MessageKey
  hintKey: MessageKey
}[] = [
  {
    value: 'none',
    labelKey: 'categories.actionNone',
    hintKey: 'categories.actionNoneHint'
  },
  {
    value: 'markRead',
    labelKey: 'categories.actionMarkRead',
    hintKey: 'categories.actionMarkReadHint'
  },
  {
    value: 'complete',
    labelKey: 'categories.actionComplete',
    hintKey: 'categories.actionCompleteHint'
  },
  {
    value: 'archive',
    labelKey: 'categories.actionArchive',
    hintKey: 'categories.actionArchiveHint'
  },
  {
    value: 'delete',
    labelKey: 'categories.actionDelete',
    hintKey: 'categories.actionDeleteHint'
  },
  {
    value: 'moveToFolder',
    labelKey: 'categories.actionMove',
    hintKey: 'categories.actionMoveHint'
  },
  {
    value: 'runCommand',
    labelKey: 'categories.actionRun',
    hintKey: 'categories.actionRunHint'
  }
]

/**
 * PascalCase name of any lucide-react icon. Stored as a plain string so the
 * main process can sanitize it without pulling in the icon library — the
 * renderer resolves the name to a component dynamically.
 */
export type CategoryIcon = string

export const CATEGORY_ICON_DEFAULT: CategoryIcon = 'Tag'

/** Whether the sidebar badge shows unread-only or the total in the category. */
export type CategoryCountMode = 'unread' | 'total'

export const CATEGORY_COUNT_MODES: {
  value: CategoryCountMode
  labelKey: MessageKey
  hintKey: MessageKey
}[] = [
  {
    value: 'unread',
    labelKey: 'categories.countUnread',
    hintKey: 'categories.countUnreadHint'
  },
  {
    value: 'total',
    labelKey: 'categories.countTotal',
    hintKey: 'categories.countTotalHint'
  }
]

export const CATEGORY_COUNT_MODE_DEFAULT: CategoryCountMode = 'unread'

/**
 * A user-defined bucket for incoming mail. The AI decides whether a message
 * belongs in this category by reading `instructions` as a natural-language
 * rule (e.g. "receipts from online purchases", "newsletters I signed up for").
 */
export type Category = {
  id: string
  name: string
  instructions: string
  action: CategoryAction
  icon: CategoryIcon
  countMode: CategoryCountMode
}

/**
 * Sender aggregation is a presentation preference: the same normalized
 * sender address is shown once per list, across every account. A sender is
 * enabled unless its address is in `disabledSenders`; switching the global
 * mode off never erases those exceptions.
 */
export type SenderGroupingConfig = {
  enabled: boolean
  disabledSenders: string[]
}

export const SENDER_GROUPING_DEFAULT: SenderGroupingConfig = {
  enabled: true,
  disabledSenders: []
}

export type UiSettings = {
  /**
   * Master switch for all AI configuration and model calls on this device.
   * Turning it off preserves saved configuration and generated results.
   */
  aiEnabled: boolean
  /**
   * The user-defined AI API endpoint. `hasKey` reports whether an API key
   * is on file without ever shipping it to the renderer. Both are null/false
   * until the user saves a working configuration.
   */
  aiApi: AiApiConfig | null
  hasKey: boolean
  /**
   * Epoch ms: the earliest date from which OpenMail syncs and categorizes
   * messages. Messages older than this are never cached; messages newer than
   * this are kept until they're archived upstream (and then removed locally
   * after `ARCHIVE_RETENTION_MS`).
   */
  syncFromMs: number
  /** How often the background sync runs, in minutes. */
  pollIntervalMinutes: number
  /**
   * Whether the email reader should fetch remote (http/https) images.
   * Off by default in privacy-focused clients to avoid tracking pixels —
   * we default to ON for usability but expose a setting to turn it off.
   */
  loadRemoteImages: boolean
  categories: Category[]
  /** Whether the AI may leave a message without any category match (`none`). */
  allowUncategorized: boolean
  /** Action applied when a message doesn't match any category. */
  uncategorizedAction: CategoryAction
  /** Whether the "Other" sidebar badge counts unread-only or every non-archived message. */
  uncategorizedCountMode: CategoryCountMode
  /** UI color scheme preference. `system` follows the OS setting. */
  theme: ThemePreference
  /** Native window chrome preference (vibrancy / translucency). */
  windowStyle: WindowStyle
  /** Icon style shown in the sidebar, About page and Dock or taskbar. */
  iconStyle: AppIconStyle
  /** Whether OpenMail stays available as a native menu-bar / tray extra. */
  menuBar: MenuBarSettings
  /** Honor the system accent color for selection and focus rings. */
  useSystemAccent: boolean
  /** Language used for AI-generated summaries (`auto` = detect per email). */
  summaryLanguage: SummaryLanguage
  /** Interface language. `system` follows the OS locale. */
  uiLanguage: UiLanguage
  /** Cross-device sync connection (disabled until the user sets one up). */
  deviceSync: DeviceSyncConfig
  /** User's preferences for AI-generated reply drafts. */
  aiReplyPreferences: AiReplyPreferences
  /** Per-feature AI switches (categorize / summarize / draft). */
  aiFeatures: AiFeatureToggles
  /** Inbox sender aggregation mode and per-address exceptions. */
  senderGrouping: SenderGroupingConfig
}

/**
 * Preferences the AI draft-reply feature applies to every generated email.
 * Free-form instructions get pasted into the system prompt verbatim, so the
 * user can describe tone, length, signature, language quirks, or anything
 * else in plain English (or any language). Keeping it unstructured is on
 * purpose — users ask for things we can't anticipate.
 */
export type AiReplyPreferences = {
  instructions: string
}

export const AI_REPLY_PREFERENCES_DEFAULT: AiReplyPreferences = {
  instructions: ''
}

// ---------------------------------------------------------------------------
// Cross-device sync
// ---------------------------------------------------------------------------

/**
 * Where the encrypted sync snapshots live. File transports (`webdav`,
 * `folder`, `git`) work with storage the user already controls; `libsql`
 * keeps the old Turso setup working for existing users. Every transport
 * stores one encrypted snapshot per device, so devices never write the same
 * file and never conflict.
 */
export type DeviceSyncTransport = 'webdav' | 'folder' | 'libsql' | 'git'

/**
 * New WebDAV setups are always user-supplied. The persisted shape keeps the
 * preset field for older settings files; legacy vendor presets are folded into
 * `custom` without promoting any provider.
 */
export type WebDavPreset = 'custom'

/** The default folder created under the WebDAV root / sync folder. */
export const DEVICE_SYNC_DIRECTORY = 'OpenMail'

export type WebDavConfig = {
  preset: WebDavPreset
  /** Base URL, e.g. `https://dav.example.com/dav/`. */
  url: string
  username: string
  hasPassword: boolean
  /** Subdirectory under the base URL. Defaults to `OpenMail`. */
  directory: string
  /** Accept self-signed certificates (common on local NAS servers). */
  allowSelfSigned: boolean
}

export type FolderConfig = {
  /** Absolute path the user picked; snapshots live under `<path>/OpenMail`. */
  path: string
}

export type LibsqlConfig = {
  /** e.g. `https://my-db-user.turso.io`. */
  databaseUrl: string
  hasToken: boolean
}

export type GitConfig = {
  /** Local clone whose configured remote receives the encrypted snapshots. */
  repoPath: string
  /** Remote name such as `origin`. Credentials stay in the system Git setup. */
  remote: string
  /** Remote branch. The transport never checks it out or changes the worktree. */
  branch: string
}

/**
 * What the renderer sees about cross-device sync. Secrets (passphrase,
 * passwords, tokens) are never exposed — only `has*` booleans.
 */
export type DeviceSyncConfig = {
  enabled: boolean
  /** Runtime activity, supplied by the device sync bridge. */
  syncing?: boolean
  transport: DeviceSyncTransport | null
  webdav: WebDavConfig | null
  folder: FolderConfig | null
  libsql: LibsqlConfig | null
  git: GitConfig | null
  /** A passphrase is on file. Required for file transports. */
  hasPassphrase: boolean
  /** Epoch ms of the last successful sync, or null before the first. */
  lastSyncedAt: number | null
  /** Human-readable message from the last failure (cleared on success). */
  lastError: string | null
  /** Stable per-install id used as the remote snapshot file name. */
  deviceId: string
  deviceName: string
  /**
   * When true, the background AI pass is skipped on this device — it only
   * consumes decisions made elsewhere. Per-device preference, not synced.
   */
  listenOnly: boolean
  /** How many device snapshots were visible on the last successful sync. */
  deviceCount: number
  /** Records merged from other devices during the last sync. */
  lastPullCount: number
  /** Records pushed to the remote during the last sync. */
  lastPushCount: number
}

export type WebDavSetup = {
  preset: WebDavPreset
  url?: string
  username: string
  /** Empty/undefined keeps the stored password. */
  password?: string
  directory: string
  allowSelfSigned?: boolean
}

export type FolderSetup = {
  path: string
}

export type LibsqlSetup = {
  databaseUrl: string
  /** Empty/undefined keeps the stored token. */
  authToken?: string
}

export type GitSetup = {
  repoPath: string
  /** Defaults to `origin`. */
  remote?: string
  /** Empty uses the repository's currently checked-out branch. */
  branch?: string
}

/** Payload for `deviceSync.test` / `deviceSync.configure`. */
export type DeviceSyncSetup = {
  transport: DeviceSyncTransport
  webdav?: WebDavSetup
  folder?: FolderSetup
  libsql?: LibsqlSetup
  git?: GitSetup
  /**
   * Encryption passphrase. Empty/undefined keeps the stored one. Required on
   * first setup for `webdav`, `folder` and `git`.
   */
  passphrase?: string
}

export type DeviceSyncApi = {
  get: () => Promise<DeviceSyncConfig>
  /** Validate a candidate setup without persisting anything. */
  test: (setup: DeviceSyncSetup) => Promise<void>
  /** Persist the setup, run a first sync, and return the resulting config. */
  configure: (setup: DeviceSyncSetup) => Promise<DeviceSyncConfig>
  /** Drop stored credentials and disable sync. Remote data is untouched. */
  disconnect: () => Promise<DeviceSyncConfig>
  /** Pull remote snapshots, merge, and push this device's snapshot. */
  syncNow: () => Promise<DeviceSyncConfig>
  /** Toggle "listen only" mode — when on, the background AI pass is skipped. */
  setListenOnly: (enabled: boolean) => Promise<DeviceSyncConfig>
  /** Rename this device (shown to the user; also identifies the snapshot). */
  setDeviceName: (name: string) => Promise<DeviceSyncConfig>
  /** Open a folder picker for the local-folder transport. */
  pickFolder: () => Promise<string | null>
  /** Fires after every sync with the fresh status. */
  onChanged: (handler: (config: DeviceSyncConfig) => void) => () => void
}

/** Payload for `settings.setAiApi` — the key is optional (kept when omitted). */
export type AiApiCredentials = AiApiConfig & {
  /** Plaintext key, encrypted with safeStorage before touching disk. */
  apiKey?: string
  /** When true, drop the stored key (local servers that need no auth). */
  clearKey?: boolean
}

export type SettingsApi = {
  /** Persist the local AI master switch without touching saved AI config. */
  setAiEnabled: (enabled: boolean) => Promise<UiSettings>
  get: () => Promise<UiSettings>
  /** Persist the endpoint config; resolves after a live chat round-trip. */
  setAiApi: (credentials: AiApiCredentials) => Promise<UiSettings>
  /** Best-effort `/models` listing against the given (or saved) config. */
  listModels: (config: AiApiConfig, apiKey?: string) => Promise<AiModel[]>
  /** One real chat completion against a candidate config — no model-ID listing. */
  testAiApi: (credentials: AiApiCredentials) => Promise<AiApiTestResult>
  setSyncFromMs: (ms: number) => Promise<UiSettings>
  setPollIntervalMinutes: (minutes: number) => Promise<UiSettings>
  setLoadRemoteImages: (enabled: boolean) => Promise<UiSettings>
  setCategories: (
    categories: Category[],
    uncategorizedAction: CategoryAction,
    allowUncategorized: boolean,
    uncategorizedCountMode: CategoryCountMode
  ) => Promise<UiSettings>
  /** Persist a new category order. Ids not present are kept at the end. */
  reorderCategories: (orderedIds: string[]) => Promise<UiSettings>
  setTheme: (theme: ThemePreference) => Promise<UiSettings>
  setWindowStyle: (style: WindowStyle) => Promise<UiSettings>
  setIconStyle: (style: AppIconStyle) => Promise<UiSettings>
  /** Persist the menu-bar residency and unread-count switches. */
  setMenuBar: (settings: MenuBarSettings) => Promise<UiSettings>
  setUseSystemAccent: (enabled: boolean) => Promise<UiSettings>
  setSummaryLanguage: (language: SummaryLanguage) => Promise<UiSettings>
  setUiLanguage: (language: UiLanguage) => Promise<UiSettings>
  setAiReplyPreferences: (preferences: AiReplyPreferences) => Promise<UiSettings>
  /** Persist the per-feature AI switches. */
  setAiFeatures: (features: AiFeatureToggles) => Promise<UiSettings>
  /** Persist inbox sender aggregation state (global mode + disabled addresses). */
  setSenderGrouping: (config: SenderGroupingConfig) => Promise<UiSettings>
  /** Lifetime AI call/token counters for the Settings usage panel. */
  getAiUsage: () => Promise<AiUsageSummary>
  /** Zero the usage counters (the user asked; not automatic). */
  resetAiUsage: () => Promise<AiUsageSummary>
}

// ---------------------------------------------------------------------------
// Email accounts
// ---------------------------------------------------------------------------

/**
 * How a mail server secures the connection:
 *  - `ssl`      implicit TLS from the first byte (IMAP 993 / SMTP 465)
 *  - `starttls` plain connection upgraded to TLS via STARTTLS (IMAP 143 / SMTP 587)
 *  - `none`     cleartext — only sensible for a local bridge or trusted LAN
 *
 * The union itself is generated from the shared provider contract; the
 * picker labels below stay in this app.
 */

export const MAIL_ENCRYPTIONS: {
  value: MailEncryption
  labelKey: MessageKey
  hintKey: MessageKey
}[] = [
  { value: 'ssl', labelKey: 'accounts.encSsl', hintKey: 'accounts.encSslHint' },
  { value: 'starttls', labelKey: 'accounts.encStarttls', hintKey: 'accounts.encStarttlsHint' },
  { value: 'none', labelKey: 'accounts.encNone', hintKey: 'accounts.encNoneHint' }
]

export type MailServerKind = 'imap' | 'smtp'

/** Usual port per encryption mode, used to keep port and encryption in sync. */
export const MAIL_SERVER_PORTS: Record<MailServerKind, Record<MailEncryption, number>> = {
  imap: { ssl: 993, starttls: 143, none: 143 },
  smtp: { ssl: 465, starttls: 587, none: 25 }
}

export const MAIL_SERVER_DEFAULT: Record<MailServerKind, MailServerConfig> = {
  imap: { host: '', port: 993, encryption: 'ssl' },
  smtp: { host: '', port: 465, encryption: 'ssl' }
}

// Provider presets are generated from packages/contracts/providers.json.
// Edit the contract and run `npm run contracts:generate` instead.

/** Look up a provider entry by value. */
export function providerEntry(value: ImapProvider): MailProviderEntry {
  return IMAP_PROVIDERS.find((p) => p.value === value) ?? IMAP_PROVIDERS[IMAP_PROVIDERS.length - 1]
}

/**
 * Match an email address's domain against the presets. Used by the
 * add-account form to offer the right servers as soon as the address is
 * typed. Business domains (exmail, Microsoft 365, Aliyun enterprise) can't
 * be guessed, so they only match when the user picks the provider.
 */
export function detectProviderByEmail(email: string): MailProviderEntry | null {
  const at = email.lastIndexOf('@')
  if (at < 0) return null
  const domain = email
    .slice(at + 1)
    .trim()
    .toLowerCase()
  if (!domain) return null
  return IMAP_PROVIDERS.find((p) => p.domains.includes(domain)) ?? null
}

/** Form payload used to test + create an account. */
export type AccountDraft = {
  provider: ImapProvider
  email: string
  password: string
  /** Login name when it differs from the address; empty means "use the email". */
  username?: string
  imap: MailServerConfig
  smtp: MailServerConfig
  /** How much history the first sync pulls; older mail is never cached. */
  fetchWindow?: FetchWindow
  /**
   * Whether to start an AI categorization pass as soon as the first import
   * finishes. The add-account form asks the user; absent/false means skip the
   * first automatic pass.
   */
  analyzeOnAdd?: boolean
}

/** Editable account settings; a null fetch window follows the global setting. */
export type AccountUpdateDraft = Omit<AccountDraft, 'password' | 'fetchWindow' | 'analyzeOnAdd'> & {
  label: string | null
  password?: string
  fetchWindow: FetchWindow | null
}

/** What to do with AI after a new account's first import. */
export type AiImportChoice = 'analyze' | 'skip'

/** What the renderer sees — never includes the password. */
export type Account = {
  id: string
  provider: ImapProvider
  email: string
  /** User-defined display label. Falls back to email when null. */
  label: string | null
  /** Login name used for IMAP and SMTP. */
  username: string
  imap: MailServerConfig
  smtp: MailServerConfig
  /**
   * One-shot instruction for the first sync after the account is added:
   * `analyze` starts a bounded AI pass, `skip` suppresses that pass. Cleared
   * after the first successful sync. `null` for accounts created before this
   * choice existed.
   */
  aiImportChoice: AiImportChoice | null
  /**
   * The fetch window chosen when the account was added. Null for accounts
   * created before this existed — they follow the global Settings sync date.
   * `all` means no date floor at all.
   */
  fetchWindow: FetchWindow | null
  /**
   * Epoch ms: the fixed floor this account's mail syncs from. Computed when
   * the account is added (`null` for an all-mail window). Later syncs keep
   * pulling from this date, so the initial backfill is never pruned away by
   * the global Settings date.
   */
  fetchHistoryFromMs: number | null
  createdAt: string
}

/**
 * Earliest message date an account syncs from. The account's own window wins
 * over the global Settings date; a `null` result means "no floor — all mail".
 */
export function accountSyncFloorMs(
  account: Pick<Account, 'fetchWindow' | 'fetchHistoryFromMs'>,
  globalSyncFromMs: number
): number | null {
  if (account.fetchWindow === 'all') return null
  if (account.fetchWindow !== null && account.fetchHistoryFromMs !== null) {
    return account.fetchHistoryFromMs
  }
  return globalSyncFromMs
}

/** Friendly display name for an account — label if set, otherwise email. */
export function accountDisplayName(account: Account): string {
  return account.label?.trim() || account.email
}

export type AccountSetupPhase = 'incoming' | 'outgoing' | 'saving'

export type AccountsApi = {
  list: () => Promise<Account[]>
  /** Attempts an IMAP login; resolves on success, rejects with a readable error on failure. */
  test: (draft: AccountDraft) => Promise<void>
  /** Tests first, then persists. Rejects without saving if the test fails. */
  add: (draft: AccountDraft, operationId?: string) => Promise<Account>
  /** Tests updated settings first; omitted password keeps the existing credential. */
  update: (id: string, draft: AccountUpdateDraft, operationId?: string) => Promise<Account>
  updatePassword: (id: string, password: string, operationId?: string) => Promise<Account>
  onSetupProgress: (handler: (operationId: string, phase: AccountSetupPhase) => void) => () => void
  remove: (id: string) => Promise<void>
  /** Set or clear the display label. Pass null/empty to clear. */
  setLabel: (id: string, label: string | null) => Promise<Account>
  /** Persist a new display order. Ids not present are kept at the end. */
  reorder: (orderedIds: string[]) => Promise<Account[]>
}

/** A selectable folder or label reported by an account's IMAP server. */
export type Mailbox = {
  accountId: string
  /** Server-side mailbox path used for IMAP selection. */
  path: string
  /** Native display name returned by the server. */
  name: string
  delimiter: string
  parentPath: string
  specialUse: string | null
  position: number
  /** Server-reported unread count from the latest mailbox status refresh. */
  unseenCount: number | null
  /** Server-reported total message count from the latest mailbox status refresh. */
  messageCount: number | null
}

export type MailboxesApi = {
  list: () => Promise<Mailbox[]>
  /** Refresh one server mailbox into the local read-only cache. */
  sync: (accountId: string, path: string) => Promise<void>
}

// ---------------------------------------------------------------------------
// Cached messages
// ---------------------------------------------------------------------------

export type EmailAddress = {
  name: string | null
  address: string
}

/**
 * A cached server folder. Native account folders use `mailbox:<server path>`
 * so their UID space and message identity stay separate from the canonical
 * inbox/sent/drafts caches.
 */
export type MessageFolder = 'inbox' | 'sent' | 'drafts' | `mailbox:${string}`

export function nativeMailboxFolder(path: string): MessageFolder {
  return `mailbox:${path}`
}

export function nativeMailboxPath(folder: MessageFolder): string | null {
  return folder.startsWith('mailbox:') ? folder.slice('mailbox:'.length) : null
}

/** Sidebar mail views. Unread and flagged are filters over the inbox folder. */
export type MailView = 'inbox' | 'unread' | 'flagged' | 'drafts' | 'sent'

export const MAIL_VIEWS: {
  id: MailView
  labelKey: MessageKey
  allLabelKey: MessageKey
}[] = [
  { id: 'inbox', labelKey: 'nav.inbox', allLabelKey: 'nav.allInboxes' },
  { id: 'unread', labelKey: 'nav.unread', allLabelKey: 'nav.allUnread' },
  { id: 'flagged', labelKey: 'nav.flagged', allLabelKey: 'nav.allFlagged' },
  { id: 'drafts', labelKey: 'nav.drafts', allLabelKey: 'nav.allDrafts' },
  { id: 'sent', labelKey: 'nav.sent', allLabelKey: 'nav.allSent' }
]

export function isMailView(value: unknown): value is MailView {
  return MAIL_VIEWS.some((view) => view.id === value)
}

/** A message the cache knows about, in one of the synced server folders. */
export type Message = {
  accountId: string
  folder: MessageFolder
  uid: number
  uidValidity: number
  messageId: string | null
  subject: string | null
  from: EmailAddress | null
  to: EmailAddress[]
  cc: EmailAddress[]
  /** Epoch ms — IMAP internal date or Date header. */
  date: number
  flags: string[]
  seen: boolean
  flagged: boolean
  /** Short plain-text preview (~200 chars). */
  snippet: string | null
  /** Locally detected one-time-code mail (verification / login / 2FA). */
  isVerification: boolean
  /** The code to show/copy for a verification email, when one was found. */
  verificationCode: string | null
  /** User category id assigned by the AI, or null for uncategorized. */
  categoryId: string | null
  /**
   * One-sentence AI-generated summary in the email's own language, written when
   * the message is categorized. Null until categorization has run — the UI
   * falls back to `snippet` in that case.
   */
  aiSummary: string | null
  /**
   * Urgency verdict from the same AI call that produced the category.
   * Null when the message was never analyzed, or when the user re-tagged it
   * manually (a manual verdict invalidates the AI's).
   */
  aiPriority: AiPriority | null
  /**
   * Whether the email asks the user for something (a question, a decision,
   * an action, a deadline) and probably needs a reply. Null until analyzed.
   */
  aiNeedsReply: boolean | null
  /**
   * Epoch ms at which the message was last categorized (by the AI or
   * manually). Null means the message has never been categorized — distinct
   * from `categoryId === null`, which is the explicit "no matching category"
   * result.
   */
  categorizedAt: number | null
  /**
   * Epoch ms at which the message was archived (removed from INBOX upstream
   * by an explicit server-side action or another mail client). Null means it
   * still exists in the synced INBOX window.
   */
  archivedAt: number | null
  /**
   * Epoch ms at which the message was marked completed in OpenMail. Null
   * means it is still active locally. Completion never mutates the IMAP server.
   */
  completedAt: number | null
  /**
   * Raw In-Reply-To header (without angle brackets). Null when absent or the
   * row predates thread tracking.
   */
  inReplyTo: string | null
  /**
   * Stable conversation key — the bare Message-Id of the thread root. Derived
   * at sync time from References/In-Reply-To so messages in the same thread
   * share one value across accounts. Falls back to the message's own id.
   */
  threadKey: string | null
}

/** An inline attachment referenced by a `cid:` URL inside the HTML body. */
export type InlineAttachment = {
  /** Content-ID value from the MIME part (without angle brackets). */
  contentId: string
  mime: string
  /** Base64-encoded bytes. Rendered as a `data:` URL by the renderer. */
  dataBase64: string
}

/** Full message including bodies, returned by `messages.get`. */
export type MessageWithBody = Message & {
  bodyText: string | null
  bodyHtml: string | null
  inlineAttachments: InlineAttachment[]
}

export type MessagesQuery = {
  /** Omit for the unified inbox across all accounts. */
  accountId?: string
  limit?: number
  /**
   * Cached folder to list. Defaults to the inbox. Sent and drafts are listed
   * from their own cache table; categories, archive and completion do not
   * apply there.
   */
  folder?: MessageFolder
  /** A native account folder. Special folders reuse their canonical cache. */
  mailboxPath?: string
  /** Inbox only: return unread messages (`\Seen` not set). */
  unread?: boolean
  /** Inbox only: return messages with `\Flagged` set. */
  flagged?: boolean
  /** Inbox only: return locally detected verification-code messages. */
  verification?: boolean
  /**
   * The Inbox bucket: every non-archived, non-completed message, regardless of
   * whether the AI has categorized it.
   */
  inbox?: boolean
  /** Only return categorized messages that didn't match any user category. */
  other?: boolean
  /** Only return messages assigned to this category id. */
  categoryId?: string
  /** Only return messages that have been archived (`archived_at_ms` set). */
  archived?: boolean
  /** Only return recently completed messages that still have cached content. */
  completed?: boolean
  /** Only return messages the AI flagged as high priority. */
  important?: boolean
  /** Only return messages the AI flagged as needing a reply. */
  needsReply?: boolean
}

/**
 * Sidebar-badge counts. Inbox counts are unread active messages (not archived
 * upstream and not completed locally).
 */
export type MessageCounts = {
  /** unread active messages, keyed by account id. */
  inboxUnread: Record<string, number>
  /** unread active messages across all accounts. */
  inboxUnreadTotal: number
  /** unread messages per category id. */
  categoryUnread: Record<string, number>
  /** total non-archived messages per category id (read + unread). */
  categoryTotal: Record<string, number>
  /** unread messages categorized as "other" (AI reviewed, no match). */
  otherUnread: number
  /** total non-archived messages categorized as "other" (read + unread). */
  otherTotal: number
  /** unread archived messages, keyed by account id. */
  archiveUnread: Record<string, number>
  /** unread archived messages across all accounts. */
  archiveUnreadTotal: number
  /** recent completed messages, keyed by account id. */
  completedRecent: Record<string, number>
  /** recent completed messages across all accounts. */
  completedRecentTotal: number
  /** unread active messages the AI flagged as high priority. */
  importantUnread: number
  /** active (non-archived, non-completed) messages needing a reply. */
  needsReplyTotal: number
  /** unread active messages needing a reply. */
  needsReplyUnread: number
  /** unread active verification-code messages. */
  verificationUnread: number
  /** flagged active inbox messages, keyed by account id. */
  flagged: Record<string, number>
  /** flagged active inbox messages across all accounts. */
  flaggedTotal: number
  /** cached drafts, keyed by account id. */
  drafts: Record<string, number>
  /** cached drafts across all accounts. */
  draftsTotal: number
  /** cached sent messages, keyed by account id. */
  sent: Record<string, number>
  /** cached sent messages across all accounts. */
  sentTotal: number
}

/**
 * Outgoing message composed by the user in the Compose dialog and sent over
 * SMTP. `to` is required; `cc` may be empty. `inReplyToMessageId` (the RFC
 * 2822 Message-Id of the message being replied to) lets the main process
 * set proper In-Reply-To / References headers so threads stay intact.
 */
export type EmailDraft = {
  accountId: string
  to: EmailAddress[]
  cc: EmailAddress[]
  /** Optional blind recipients. Used by agent drafts; omitted by the composer. */
  bcc?: EmailAddress[]
  subject: string
  bodyText: string
  bodyHtml: string | null
  /** Raw Message-Id (without angle brackets) of the message being replied to. */
  inReplyToMessageId?: string | null
  /** RFC 5322 Message-Id chosen by the caller, without angle brackets. */
  messageId?: string | null
  /** In-memory attachments; never persisted in renderer settings. */
  attachments?: { filename: string; content: Buffer; contentType?: string }[]
}

/**
 * A user-initiated archive / unarchive batch that's parked for a few seconds
 * so Cmd+Z (or the toast's Undo button) can cancel it before anything hits
 * IMAP. Every list view and every sidebar count renders *as if* the batch
 * were already applied by overlaying this queue on top of the real IMAP-backed
 * `archivedAt` state. Stale queued actions older than
 * `PENDING_ARCHIVE_STALE_MS` are ignored and later cleaned up.
 */
export type PendingArchiveBatch = {
  id: number
  mode: 'archive' | 'unarchive'
  /** Epoch ms at which the batch fires unless cancelled. */
  scheduledAt: number
  createdAt: number
  entries: { accountId: string; uid: number; subject: string | null }[]
}

export type CompletedBatch = {
  id: number
  mode: 'complete' | 'uncomplete'
  createdAt: number
  entries: { accountId: string; uid: number; subject: string | null }[]
}

export type MessagesApi = {
  list: (query: MessagesQuery) => Promise<Message[]>
  get: (accountId: string, uid: number, folder?: MessageFolder) => Promise<MessageWithBody | null>
  /** Flip the \Seen flag; updates local cache optimistically and pushes to IMAP. */
  setSeen: (
    accountId: string,
    uid: number,
    seen: boolean,
    folder?: MessageFolder,
    background?: boolean
  ) => Promise<void>
  /** Flip the IMAP \Flagged flag (the "flagged" mailbox). */
  setFlagged: (accountId: string, uid: number, flagged: boolean) => Promise<void>
  /** Manually assign (or clear, when `categoryId` is null) the category for a message. */
  setCategory: (accountId: string, uid: number, categoryId: string | null) => Promise<void>
  /**
   * Enqueue an archive batch. Lists and counts treat the entries as archived
   * immediately; the real IMAP move fires when the defer window closes,
   * unless `cancelPendingBatch` lands first. Pass a single entry to archive
   * one message; pass many for a real server-side archive batch.
   */
  archive: (entries: { accountId: string; uid: number }[]) => Promise<PendingArchiveBatch>
  /** Enqueue an unarchive batch — symmetric to `archive`. */
  unarchive: (entries: { accountId: string; uid: number }[]) => Promise<PendingArchiveBatch>
  /** Mark messages completed locally. This never mutates the email server. */
  complete: (entries: { accountId: string; uid: number }[]) => Promise<CompletedBatch>
  /** Remove the local completed marker so messages can show in active buckets again. */
  uncomplete: (entries: { accountId: string; uid: number }[]) => Promise<CompletedBatch>
  /** Cancel a pending batch — removes its rows without touching IMAP. */
  cancelPendingBatch: (batchId: number) => Promise<void>
  /** Snapshot of batches currently waiting to commit (oldest → newest). */
  listPendingBatches: () => Promise<PendingArchiveBatch[]>
  /** Send an email via the account's SMTP server. */
  send: (draft: EmailDraft) => Promise<void>
  /** Aggregate counts for sidebar badges. */
  counts: () => Promise<MessageCounts>
  /** Manual override of the AI "needs a reply" verdict (stamps `categorized_at`). */
  setNeedsReply: (accountId: string, uid: number, needsReply: boolean) => Promise<void>
  /** Manual override of the AI priority verdict (`null` clears it). */
  setPriority: (accountId: string, uid: number, priority: AiPriority | null) => Promise<void>
  onChanged: (handler: (change: MessagesChange) => void) => () => void
  onMoveFailed: (handler: (failure: MailMoveFailure) => void) => () => void
}

export type MailMoveFailure = Pick<PendingArchiveBatch, 'id' | 'mode' | 'entries'> & {
  retryable: PendingArchiveBatch['entries']
}

export type MessagesChange = {
  accountId?: string
  folder?: MessageFolder
  /** Genuinely new arrivals, scoped to account and folder. History imports are omitted. */
  received?: { uid: number; uidValidity: number }[]
}

// ---------------------------------------------------------------------------
// Contacts — derived address book, one row per (account, address).
// ---------------------------------------------------------------------------

/**
 * A contact is an email address we've interacted with via a given account.
 * Same address seen from two of your accounts shows up as two separate
 * contacts — the autocomplete can then offer account-aware suggestions.
 *
 * `displayName` is the most recent non-empty "Name" we saw for that address.
 * `sentCount` / `receivedCount` power autocomplete ranking alongside recency.
 */
export type Contact = {
  /**
   * Which of the user's email accounts interacted with this address. A
   * sentinel `__macos__` means the entry came from the macOS Contacts app
   * and we've never exchanged email with them from any local account.
   */
  accountId: string
  /** Lowercased, trimmed. Always `something@domain`. */
  address: string
  /**
   * Best available display name. If the address exists in the user's
   * macOS Contacts app, the Mac name overrides whatever shows up in
   * received email headers (the user's address book is authoritative).
   */
  displayName: string | null
  firstSeenMs: number
  lastSeenMs: number
  /** Number of times we sent something TO this address (SMTP + historical). */
  sentCount: number
  /** Number of times we received something carrying this address. */
  receivedCount: number
  /** Whether the display name came from macOS Contacts. */
  fromMacContacts: boolean
}

export type MacContactsStatus =
  /** Not macOS — the feature isn't available at all. */
  | 'unsupported'
  /** macOS, permission not asked yet. Calling `requestAccess` will prompt. */
  | 'notDetermined'
  /** Granted. Safe to call `importNow`. */
  | 'authorized'
  /** User said no. Has to re-grant in System Settings. */
  | 'denied'
  /** Blocked by parental controls / MDM. */
  | 'restricted'

export type MacContactsState = {
  status: MacContactsStatus
  /** Number of address rows currently in `mac_contacts`. */
  storedAddresses: number
  /** Epoch ms of the last successful import, or null before the first. */
  lastImportedAt: number | null
}

export type MacContactsImportResult = {
  contactsRead: number
  addressesStored: number
}

export type ContactsQuery = {
  /** Omit for a cross-account search. */
  accountId?: string
  /** Empty string returns the most-recent contacts. */
  query: string
  limit?: number
}

export type ContactsApi = {
  search: (query: ContactsQuery) => Promise<Contact[]>
  /** Current state of the macOS Contacts integration. */
  macState: () => Promise<MacContactsState>
  /** Ask macOS for permission. Returns the resulting status. */
  macRequestAccess: () => Promise<MacContactsStatus>
  /** Full refresh of imported Mac contacts. */
  macImport: () => Promise<MacContactsImportResult>
  /** Drop every imported Mac contact. */
  macDisconnect: () => Promise<MacContactsState>
}

export type MailSyncFailure =
  | 'permission'
  | 'offline'
  | 'timeout'
  | 'connection'
  | 'credentials'
  | 'server'
  | 'unknown'

export type MailFolderSyncStatus = {
  phase: 'idle' | 'checking' | 'receiving' | 'succeeded' | 'failed' | 'unavailable'
  round: number
  received: number
  manual: boolean
  retrying: boolean
  lastSuccessfulAt: number | null
  finishedAt: number | null
  failure: MailSyncFailure | null
}

export type MailAccountSyncStatus = {
  accountId: string
  email: string
  label: string | null
  folders: Record<MessageFolder, MailFolderSyncStatus>
}

export type MailSyncSnapshot = {
  revision: number
  accounts: MailAccountSyncStatus[]
}

export type MailFetchRequest = {
  accountIds?: string[]
  /** Continue the displayed result for the affected accounts. */
  retry?: boolean
}

/** Outcome of a manual fetch across the requested accounts. */
export type FetchSummary = {
  added: number
  failed: number
}

export type SyncApi = {
  /** Trigger an immediate sync (single account or all). */
  trigger: (accountId?: string) => Promise<void>
  /** Pull new mail from all accounts or a specified set. */
  fetchAll: (request?: MailFetchRequest) => Promise<FetchSummary>
  getState: () => Promise<MailSyncSnapshot>
  onState: (handler: (snapshot: MailSyncSnapshot) => void) => () => void
}

// ---------------------------------------------------------------------------
// AI categorization
// ---------------------------------------------------------------------------

/**
 * Result of classifying a single message against the user's categories.
 * `categoryId` is `null` when no category matched (→ uncategorized bucket).
 */
export type CategorizationResult = {
  categoryId: string | null
  reason: string
  /** One-sentence summary in the email's language. Empty string when unavailable. */
  summary: string
  /** Urgency verdict from the same model call. */
  priority: AiPriority
  /** Whether the email asks the user for an answer/action. */
  needsReply: boolean
  /** AI verdict: a one-time code / verification / login mail. */
  isVerification: boolean
  /** The code extracted by the model; empty unless `isVerification` is true. */
  verificationCode: string
  /** Tokens the call consumed, when the endpoint reported them. */
  usage?: AiTokenUsage
}

/**
 * Request to the `ai.draftReply` handler. The renderer passes a minimal
 * `source` snapshot (from the compose dialog's state) so the main process
 * doesn't need to re-fetch the message being replied to.
 */
export type AiDraftReplyRequest = {
  userPrompt: string
  mode: 'new' | 'reply' | 'replyAll' | 'forward'
  from: EmailAddress
  existingBodyText: string
  source: {
    accountId: string
    uid: number
  } | null
}

/**
 * Request for the "Analyze again" action. Either one message (`accountId` +
 * `uid`) or a whole visible bucket (the list view's current `query`).
 */
export type AiReanalyzeRequest = { accountId: string; uid: number } | { query: MessagesQuery }

export type AiReanalyzeResult = {
  /** How many messages were queued for re-analysis. */
  queued: number
}

export type AiAnalysisProgress = {
  status: 'queued' | 'running' | 'finished' | 'cancelled'
  total: number
  succeeded: number
  failed: number
}

export type AiApi = {
  /** Classify a cached message using the configured provider + categories. */
  categorize: (accountId: string, uid: number) => Promise<CategorizationResult>
  /** Generate a reply body from the user's instruction + source message. */
  draftReply: (request: AiDraftReplyRequest) => Promise<string>
  /** Review the messages again, retaining existing results until replaced. */
  reanalyze: (request: AiReanalyzeRequest, operationId?: string) => Promise<AiReanalyzeResult>
  onAnalysisProgress: (
    handler: (operationId: string, progress: AiAnalysisProgress) => void
  ) => () => void
  /** One-paragraph catch-up digest of the messages currently in a bucket. */
  digest: (request: AiDigestRequest) => Promise<AiDigestResult>
  /** Summarize the whole conversation this message belongs to. */
  summarizeThread: (accountId: string, uid: number) => Promise<AiThreadSummary>
  /** Proofread or rewrite the text the user selected in the composer. */
  rewrite: (request: AiRewriteRequest) => Promise<AiRewriteResult>
}

export type AiDigestRequest = {
  /**
   * Which list bucket to summarize. Mirrors `MessagesQuery`'s bucket flags
   * (exactly one should be set), or neither for the unified inbox.
   */
  query: MessagesQuery
}

export type AiDigestResult = {
  /** 2–4 bullet gist of the bucket, in the user's summary language. */
  points: string[]
  /** How many messages the digest covered. */
  covered: number
  /** Epoch ms the digest was produced. */
  generatedAt: number
}

export type AiThreadSummary = {
  /** 2–4 bullets describing the conversation's arc and open questions. */
  points: string[]
  /** Number of messages in the conversation that were read. */
  messageCount: number
  /** Subject/participants preview, for the card header. */
  subject: string | null
  generatedAt: number
}

/** `proofread` fixes spelling/grammar only; `rewrite` rephrases the selection. */
export type AiRewriteMode = 'proofread' | 'rewrite' | 'shorter' | 'formal'

export type AiRewriteRequest = {
  mode: AiRewriteMode
  /** The selected text, as plain text. */
  text: string
  /** Optional surrounding context (the rest of the draft). */
  context?: string
}

export type AiRewriteResult = {
  /** Replacement text for the selection. */
  text: string
}

// ---------------------------------------------------------------------------
// App meta / updates
// ---------------------------------------------------------------------------

export type UpdateStatus =
  | 'idle'
  | 'dev'
  | 'checking'
  | 'available'
  | 'not-available'
  | 'downloading'
  | 'downloaded'
  | 'error'

export type UpdateState = {
  status: UpdateStatus
  /** The version advertised by the update server, when known. */
  version?: string
  /** Human-readable message (error text or status detail). */
  message?: string
  /** Download progress 0..1 while status === 'downloading'. */
  progress?: number
  /**
   * The update was downloaded but cannot be installed in-app because the
   * running build is ad-hoc signed (unsigned builds fail Squirrel's signature
   * check, so the relaunch would silently do nothing). The user installs it
   * manually from the downloaded file instead.
   */
  manualInstall?: boolean
  /** Exact artifact reported by the updater after a manual-install download. */
  downloadedFile?: string
}

export type AppInfo = {
  version: string
  name: string
  homepage: string
  author: string
}

/**
 * Result of an `app.exportLogs` call. `saved` is false when the user cancels
 * the save dialog; otherwise `path` points at the file that was written.
 */
export type ExportLogsResult = {
  saved: boolean
  path?: string
}

export type AppCommand = 'compose'

/** A request from the native menu-bar surface to the main window. */
export type AppNavigation = {
  /** Hash-router path, e.g. `/mail/inbox` or `/settings/menu-bar`. */
  path: string
  /** Optional message to select after the inbox finishes loading. */
  message?: {
    accountId: string
    uid: number
    uidValidity: number
  }
  /** Optional command to run after navigation. */
  command?: AppCommand
}

/** Actions exposed only to the dedicated menu-bar popover renderer. */
export type MenuBarApi = {
  /** Hide the popover, reveal the main window and deliver a navigation intent. */
  open: (target?: AppNavigation) => Promise<void>
  /** Reveal the main window and open the compose dialog. */
  compose: () => Promise<void>
  /** Hide the popover without changing the main window. */
  hide: () => Promise<void>
  /** Quit OpenMail completely, including the resident menu-bar icon. */
  quit: () => Promise<void>
}

export type AppApi = {
  info: () => Promise<AppInfo>
  /** The OS UI locale, e.g. `zh-Hans-CN`. Used to resolve the `system` language. */
  locale: () => Promise<string>
  /** The macOS system accent color as `#rrggbb`, or null when unavailable. */
  getAccentColor: () => Promise<string | null>
  /** Fires whenever the user changes the system accent color. */
  onAccentColorChanged: (handler: (color: string | null) => void) => () => void
  /**
   * The OS color scheme as reported by the main process. The renderer uses
   * this instead of `prefers-color-scheme`, which can lag behind the OS in
   * Electron 39 (issues #40312 / #39942).
   */
  getSystemColorScheme: () => Promise<'dark' | 'light'>
  /** Fires whenever the OS color scheme changes. */
  onSystemColorSchemeChanged: (handler: (scheme: 'dark' | 'light') => void) => () => void
  getUpdateState: () => Promise<UpdateState>
  checkForUpdates: () => Promise<UpdateState>
  /**
   * Quit the app and install a previously downloaded update. Only takes effect
   * when the current update status is `downloaded`; otherwise it's a no-op.
   */
  quitAndInstall: () => Promise<void>
  /** Open an external URL in the user's default browser. */
  openExternal: (url: string) => Promise<void>
  /** Copy plain text (e.g. a verification code) to the clipboard. */
  copyText: (text: string) => Promise<void>
  /**
   * Bundle the app's log files with version + device info and prompt the user
   * to save it. Reveals the saved file in Finder on success.
   */
  exportLogs: (operationId?: string) => Promise<ExportLogsResult>
  onLogsWriting: (handler: (operationId: string) => void) => () => void
  onUpdateState: (handler: (state: UpdateState) => void) => () => void
  /** Navigation intents sent by the native menu-bar controller. */
  onNavigate: (handler: (target: AppNavigation) => void) => () => void
  /** Fires when theme, icon, accent, or interface language changes. */
  onPreferencesChanged: (handler: () => void) => () => void
}
