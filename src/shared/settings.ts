import type { MessageKey, UiLanguage } from './i18n'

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
  summarize: true,
  draftReplies: true,
  digest: true,
  threadSummary: true,
  rewrite: true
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

export type UiSettings = {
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
  /** How strongly the material shows through the panels. */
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
 * `folder`) work with any provider the user already has and are readable
 * without a VPN from mainland China; `libsql` keeps the old Turso setup
 * working for existing users. Every transport stores one encrypted snapshot
 * per device, so devices never write the same file and never conflict.
 */
export type DeviceSyncTransport = 'webdav' | 'folder' | 'libsql'

/** WebDAV presets. `custom` covers NAS, Nextcloud and any other server. */
export type WebDavPreset = 'jianguoyun' | 'custom'

export const WEBDAV_PRESETS: {
  value: WebDavPreset
  labelKey: MessageKey
  /** Pre-filled server URL (empty when the user must supply their own). */
  url: string
}[] = [
  {
    value: 'jianguoyun',
    labelKey: 'deviceSync.presetJianguoyun',
    url: 'https://dav.jianguoyun.com/dav/'
  },
  { value: 'custom', labelKey: 'deviceSync.presetCustom', url: '' }
]

/** The default folder created under the WebDAV root / sync folder. */
export const DEVICE_SYNC_DIRECTORY = 'OpenMail'

export type WebDavConfig = {
  preset: WebDavPreset
  /** Base URL, e.g. `https://dav.jianguoyun.com/dav/`. */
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

/**
 * What the renderer sees about cross-device sync. Secrets (passphrase,
 * passwords, tokens) are never exposed — only `has*` booleans.
 */
export type DeviceSyncConfig = {
  enabled: boolean
  transport: DeviceSyncTransport | null
  webdav: WebDavConfig | null
  folder: FolderConfig | null
  libsql: LibsqlConfig | null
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

/** Payload for `deviceSync.test` / `deviceSync.configure`. */
export type DeviceSyncSetup = {
  transport: DeviceSyncTransport
  webdav?: WebDavSetup
  folder?: FolderSetup
  libsql?: LibsqlSetup
  /**
   * Encryption passphrase. Empty/undefined keeps the stored one. Required on
   * first setup for `webdav` and `folder`.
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
  setUseSystemAccent: (enabled: boolean) => Promise<UiSettings>
  setSummaryLanguage: (language: SummaryLanguage) => Promise<UiSettings>
  setUiLanguage: (language: UiLanguage) => Promise<UiSettings>
  setAiReplyPreferences: (preferences: AiReplyPreferences) => Promise<UiSettings>
  /** Persist the per-feature AI switches. */
  setAiFeatures: (features: AiFeatureToggles) => Promise<UiSettings>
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
 */
export type MailEncryption = 'ssl' | 'starttls' | 'none'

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

/** One mail server — incoming or outgoing — as the user configured it. */
export type MailServerConfig = {
  host: string
  port: number
  encryption: MailEncryption
}

export const MAIL_SERVER_DEFAULT: Record<MailServerKind, MailServerConfig> = {
  imap: { host: '', port: 993, encryption: 'ssl' },
  smtp: { host: '', port: 465, encryption: 'ssl' }
}

/**
 * Provider presets, grouped for the picker. Hosts, ports and encryption
 * follow each provider's official third-party-client instructions; the
 * help links point at the page where the user enables IMAP and generates
 * an app password / authorization code.
 *
 * `domains` powers the email-address autodetection in the add-account form.
 * `authHintKey` is the message shown when the provider rejects a login —
 * almost always because a regular password was used instead of an app
 * password or 授权码.
 */
export type ImapProvider =
  | 'gmail'
  | 'icloud'
  | 'outlook'
  | 'office365'
  | 'yahoo'
  | 'fastmail'
  | 'zoho'
  | 'gmx'
  | 'yandex'
  | 'proton'
  | 'qq'
  | 'exmail'
  | 'netease163'
  | 'netease126'
  | 'yeah'
  | 'aliyun'
  | 'aliyun-ent'
  | 'sina'
  | 'mail139'
  | 'mail189'
  | 'sohu'
  | 'custom'

export type MailProviderGroup = 'international' | 'china'

export const MAIL_PROVIDER_GROUPS: { value: MailProviderGroup; labelKey: MessageKey }[] = [
  { value: 'international', labelKey: 'accounts.groupInternational' },
  { value: 'china', labelKey: 'accounts.groupChina' }
]

export type MailProviderEntry = {
  value: ImapProvider
  labelKey: MessageKey
  /** Picker group; `custom` sits outside the groups. */
  group: MailProviderGroup | null
  domains: string[]
  /** Preset servers; null for `custom`. */
  imap: MailServerConfig | null
  smtp: MailServerConfig | null
  /** Short "how to enable IMAP / get a password" text with an optional link. */
  helpKey?: MessageKey
  helpUrl?: string
  /** Error shown when this provider rejects the credentials. */
  authHintKey?: MessageKey
}

export const IMAP_PROVIDERS: MailProviderEntry[] = [
  {
    value: 'gmail',
    labelKey: 'accounts.providerGmail',
    group: 'international',
    domains: ['gmail.com', 'googlemail.com'],
    imap: { host: 'imap.gmail.com', port: 993, encryption: 'ssl' },
    smtp: { host: 'smtp.gmail.com', port: 465, encryption: 'ssl' },
    helpKey: 'accounts.helpGmail',
    helpUrl: 'https://myaccount.google.com/apppasswords',
    authHintKey: 'errors.imap.gmailAuth'
  },
  {
    value: 'icloud',
    labelKey: 'accounts.providerIcloud',
    group: 'international',
    domains: ['icloud.com', 'me.com', 'mac.com'],
    imap: { host: 'imap.mail.me.com', port: 993, encryption: 'ssl' },
    smtp: { host: 'smtp.mail.me.com', port: 587, encryption: 'starttls' },
    helpKey: 'accounts.helpIcloud',
    helpUrl: 'https://support.apple.com/en-us/102342',
    authHintKey: 'errors.imap.icloudAuth'
  },
  {
    value: 'outlook',
    labelKey: 'accounts.providerOutlook',
    group: 'international',
    domains: ['outlook.com', 'hotmail.com', 'live.com', 'msn.com'],
    imap: { host: 'outlook.office365.com', port: 993, encryption: 'ssl' },
    smtp: { host: 'smtp-mail.outlook.com', port: 587, encryption: 'starttls' },
    helpKey: 'accounts.helpOutlook',
    authHintKey: 'errors.imap.outlookAuth'
  },
  {
    value: 'office365',
    labelKey: 'accounts.providerOffice365',
    group: 'international',
    domains: [],
    imap: { host: 'outlook.office365.com', port: 993, encryption: 'ssl' },
    smtp: { host: 'smtp.office365.com', port: 587, encryption: 'starttls' },
    helpKey: 'accounts.helpOffice365',
    authHintKey: 'errors.imap.outlookAuth'
  },
  {
    value: 'yahoo',
    labelKey: 'accounts.providerYahoo',
    group: 'international',
    domains: ['yahoo.com', 'ymail.com', 'rocketmail.com'],
    imap: { host: 'imap.mail.yahoo.com', port: 993, encryption: 'ssl' },
    smtp: { host: 'smtp.mail.yahoo.com', port: 465, encryption: 'ssl' },
    helpKey: 'accounts.helpYahoo',
    helpUrl: 'https://help.yahoo.com/kb/generate-third-party-passwords-sln15241.html',
    authHintKey: 'errors.imap.yahooAuth'
  },
  {
    value: 'fastmail',
    labelKey: 'accounts.providerFastmail',
    group: 'international',
    domains: ['fastmail.com', 'fastmail.fm'],
    imap: { host: 'imap.fastmail.com', port: 993, encryption: 'ssl' },
    smtp: { host: 'smtp.fastmail.com', port: 465, encryption: 'ssl' },
    helpKey: 'accounts.helpFastmail',
    helpUrl: 'https://www.fastmail.help/hc/en-us/articles/1500000278342',
    authHintKey: 'errors.imap.fastmailAuth'
  },
  {
    value: 'zoho',
    labelKey: 'accounts.providerZoho',
    group: 'international',
    domains: ['zoho.com', 'zohomail.com'],
    imap: { host: 'imap.zoho.com', port: 993, encryption: 'ssl' },
    smtp: { host: 'smtp.zoho.com', port: 465, encryption: 'ssl' },
    helpKey: 'accounts.helpZoho',
    helpUrl: 'https://www.zoho.com/mail/help/imap-access.html',
    authHintKey: 'errors.imap.zohoAuth'
  },
  {
    value: 'gmx',
    labelKey: 'accounts.providerGmx',
    group: 'international',
    domains: ['gmx.net', 'gmx.de', 'gmx.at', 'gmx.ch', 'gmx.us'],
    imap: { host: 'imap.gmx.net', port: 993, encryption: 'ssl' },
    smtp: { host: 'smtp.gmx.net', port: 465, encryption: 'ssl' }
  },
  {
    value: 'yandex',
    labelKey: 'accounts.providerYandex',
    group: 'international',
    domains: ['yandex.com', 'yandex.ru', 'ya.ru'],
    imap: { host: 'imap.yandex.com', port: 993, encryption: 'ssl' },
    smtp: { host: 'smtp.yandex.com', port: 465, encryption: 'ssl' },
    helpKey: 'accounts.helpYandex',
    helpUrl: 'https://yandex.com/support/mail/mail-clients.html',
    authHintKey: 'errors.imap.yandexAuth'
  },
  {
    value: 'proton',
    labelKey: 'accounts.providerProton',
    group: 'international',
    domains: ['proton.me', 'protonmail.com', 'pm.me'],
    imap: { host: '127.0.0.1', port: 1143, encryption: 'starttls' },
    smtp: { host: '127.0.0.1', port: 1025, encryption: 'starttls' },
    helpKey: 'accounts.helpProton',
    helpUrl: 'https://proton.me/mail/bridge',
    authHintKey: 'errors.imap.protonAuth'
  },
  {
    value: 'qq',
    labelKey: 'accounts.providerQq',
    group: 'china',
    domains: ['qq.com', 'vip.qq.com', 'foxmail.com'],
    imap: { host: 'imap.qq.com', port: 993, encryption: 'ssl' },
    smtp: { host: 'smtp.qq.com', port: 465, encryption: 'ssl' },
    helpKey: 'accounts.helpQq',
    helpUrl: 'https://service.mail.qq.com/detail/0/75',
    authHintKey: 'errors.imap.qqAuth'
  },
  {
    value: 'exmail',
    labelKey: 'accounts.providerExmail',
    group: 'china',
    domains: [],
    imap: { host: 'imap.exmail.qq.com', port: 993, encryption: 'ssl' },
    smtp: { host: 'smtp.exmail.qq.com', port: 465, encryption: 'ssl' },
    helpKey: 'accounts.helpExmail',
    helpUrl: 'https://service.exmail.qq.com/',
    authHintKey: 'errors.imap.exmailAuth'
  },
  {
    value: 'netease163',
    labelKey: 'accounts.providerNetease163',
    group: 'china',
    domains: ['163.com'],
    imap: { host: 'imap.163.com', port: 993, encryption: 'ssl' },
    smtp: { host: 'smtp.163.com', port: 465, encryption: 'ssl' },
    helpKey: 'accounts.helpNetease',
    helpUrl: 'https://help.mail.163.com/faq.do',
    authHintKey: 'errors.imap.neteaseAuth'
  },
  {
    value: 'netease126',
    labelKey: 'accounts.providerNetease126',
    group: 'china',
    domains: ['126.com'],
    imap: { host: 'imap.126.com', port: 993, encryption: 'ssl' },
    smtp: { host: 'smtp.126.com', port: 465, encryption: 'ssl' },
    helpKey: 'accounts.helpNetease',
    helpUrl: 'https://help.mail.163.com/faq.do',
    authHintKey: 'errors.imap.neteaseAuth'
  },
  {
    value: 'yeah',
    labelKey: 'accounts.providerYeah',
    group: 'china',
    domains: ['yeah.net'],
    imap: { host: 'imap.yeah.net', port: 993, encryption: 'ssl' },
    smtp: { host: 'smtp.yeah.net', port: 465, encryption: 'ssl' },
    helpKey: 'accounts.helpNetease',
    helpUrl: 'https://help.mail.163.com/faq.do',
    authHintKey: 'errors.imap.neteaseAuth'
  },
  {
    value: 'aliyun',
    labelKey: 'accounts.providerAliyun',
    group: 'china',
    domains: ['aliyun.com'],
    imap: { host: 'imap.aliyun.com', port: 993, encryption: 'ssl' },
    smtp: { host: 'smtp.aliyun.com', port: 465, encryption: 'ssl' },
    helpKey: 'accounts.helpAliyun',
    helpUrl: 'https://help.aliyun.com/zh/mail/',
    authHintKey: 'errors.imap.aliyunAuth'
  },
  {
    value: 'aliyun-ent',
    labelKey: 'accounts.providerAliyunEnt',
    group: 'china',
    domains: [],
    imap: { host: 'imap.qiye.aliyun.com', port: 993, encryption: 'ssl' },
    smtp: { host: 'smtp.qiye.aliyun.com', port: 465, encryption: 'ssl' },
    helpKey: 'accounts.helpAliyunEnt',
    helpUrl: 'https://help.aliyun.com/zh/mail/',
    authHintKey: 'errors.imap.aliyunAuth'
  },
  {
    value: 'sina',
    labelKey: 'accounts.providerSina',
    group: 'china',
    domains: ['sina.com', 'sina.cn'],
    imap: { host: 'imap.sina.com', port: 993, encryption: 'ssl' },
    smtp: { host: 'smtp.sina.com', port: 465, encryption: 'ssl' },
    helpKey: 'accounts.helpSina',
    helpUrl: 'https://mail.sina.com.cn/',
    authHintKey: 'errors.imap.sinaAuth'
  },
  {
    value: 'mail139',
    labelKey: 'accounts.provider139',
    group: 'china',
    domains: ['139.com'],
    imap: { host: 'imap.139.com', port: 993, encryption: 'ssl' },
    smtp: { host: 'smtp.139.com', port: 465, encryption: 'ssl' },
    helpKey: 'accounts.help139',
    helpUrl: 'https://mail.139.com/'
  },
  {
    value: 'mail189',
    labelKey: 'accounts.provider189',
    group: 'china',
    domains: ['189.cn'],
    imap: { host: 'imap.189.cn', port: 993, encryption: 'ssl' },
    smtp: { host: 'smtp.189.cn', port: 465, encryption: 'ssl' },
    helpKey: 'accounts.help189',
    helpUrl: 'https://mail.189.cn/'
  },
  {
    value: 'sohu',
    labelKey: 'accounts.providerSohu',
    group: 'china',
    domains: ['sohu.com'],
    imap: { host: 'imap.sohu.com', port: 993, encryption: 'ssl' },
    smtp: { host: 'smtp.sohu.com', port: 465, encryption: 'ssl' },
    helpKey: 'accounts.helpSohu',
    helpUrl: 'https://mail.sohu.com/'
  },
  {
    value: 'custom',
    labelKey: 'accounts.providerCustom',
    group: null,
    domains: [],
    imap: null,
    smtp: null
  }
]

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
}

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

export type AccountsApi = {
  list: () => Promise<Account[]>
  /** Attempts an IMAP login; resolves on success, rejects with a readable error on failure. */
  test: (draft: AccountDraft) => Promise<void>
  /** Tests first, then persists. Rejects without saving if the test fails. */
  add: (draft: AccountDraft) => Promise<Account>
  remove: (id: string) => Promise<void>
  /** Set or clear the display label. Pass null/empty to clear. */
  setLabel: (id: string, label: string | null) => Promise<Account>
  /** Persist a new display order. Ids not present are kept at the end. */
  reorder: (orderedIds: string[]) => Promise<Account[]>
}

// ---------------------------------------------------------------------------
// Cached messages
// ---------------------------------------------------------------------------

export type EmailAddress = {
  name: string | null
  address: string
}

/** A single cached message in INBOX. */
export type Message = {
  accountId: string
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
  subject: string
  bodyText: string
  bodyHtml: string | null
  /** Raw Message-Id (without angle brackets) of the message being replied to. */
  inReplyToMessageId?: string | null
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
  get: (accountId: string, uid: number) => Promise<MessageWithBody | null>
  /** Flip the \Seen flag; updates local cache optimistically and pushes to IMAP. */
  setSeen: (accountId: string, uid: number, seen: boolean) => Promise<void>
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
  onChanged: (handler: () => void) => () => void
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

/** Outcome of a manual fetch across every account. */
export type FetchSummary = {
  added: number
  /** Accounts whose fetch failed (their error is logged, not fatal). */
  failed: number
}

export type SyncApi = {
  /** Trigger an immediate sync (single account or all). */
  trigger: (accountId?: string) => Promise<void>
  /** Pull new mail from every account now, then report how much arrived. */
  fetchAll: () => Promise<FetchSummary>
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
 * `uid`) or a whole visible bucket (the list view's current `query`). The
 * main process clears the cached verdict and re-runs the AI pass immediately.
 */
export type AiReanalyzeRequest = { accountId: string; uid: number } | { query: MessagesQuery }

export type AiReanalyzeResult = {
  /** How many messages were queued for re-analysis. */
  queued: number
}

export type AiApi = {
  /** Classify a cached message using the configured provider + categories. */
  categorize: (accountId: string, uid: number) => Promise<CategorizationResult>
  /** Generate a reply body from the user's instruction + source message. */
  draftReply: (request: AiDraftReplyRequest) => Promise<string>
  /** Clear the cached verdict and let the AI (re-)review these messages. */
  reanalyze: (request: AiReanalyzeRequest) => Promise<AiReanalyzeResult>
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
  /**
   * Bundle the app's log files with version + device info and prompt the user
   * to save it. Reveals the saved file in Finder on success.
   */
  exportLogs: () => Promise<ExportLogsResult>
  onUpdateState: (handler: (state: UpdateState) => void) => () => void
}
