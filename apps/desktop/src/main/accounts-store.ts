import { randomUUID } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app, safeStorage } from 'electron'
import { i18nError } from '../shared/i18n'
import type { PermissionCopyKey } from '../shared/permissions'
import {
  type Account,
  type AccountDraft,
  type AccountUpdateDraft,
  type AiImportChoice,
  FETCH_WINDOW_DEFAULT,
  FETCH_WINDOWS,
  type FetchWindow,
  IMAP_PROVIDERS,
  type ImapProvider,
  type MailServerConfig,
  providerEntry,
  resolveFetchWindowMs
} from '../shared/settings'
import { deleteAllForAccount as deleteContactsForAccount } from './contacts-store'
import { loginName } from './imap-test'
import { normalizeServer } from './mail-server'
import { deleteAllForAccount } from './messages-store'
import { withKeychainPermission } from './permission-gate'

const IMAP_PROVIDER_VALUES = new Set<ImapProvider>(IMAP_PROVIDERS.map((p) => p.value))
const FETCH_WINDOW_VALUES = new Set<FetchWindow>(FETCH_WINDOWS.map((w) => w.value))

type PersistedAccount = {
  id: string
  provider: ImapProvider
  email: string
  /** Optional user-defined display label. */
  label?: string | null
  /** Login name for IMAP/SMTP; equals `email` when the user never changed it. */
  username?: string
  imap: MailServerConfig
  smtp: MailServerConfig
  /** How much history the account backfilled when added; null = legacy. */
  fetchWindow?: FetchWindow | null
  /** Fixed epoch-ms floor for this account; null means the global date. */
  fetchHistoryFromMs?: number | null
  /** One-shot AI choice for the first sync; cleared once handled. */
  aiImportChoice?: AiImportChoice | null
  /** App password, encrypted via safeStorage, base64-encoded. */
  encryptedPassword: string
  createdAt: string
}

/**
 * Accounts written before the server refactor stored a single IMAP
 * host/port and derived SMTP from a hard-coded preset table.
 */
type LegacyPersistedAccount = {
  id: string
  provider: ImapProvider
  email: string
  label?: string | null
  host: string
  port: number
  encryptedPassword: string
  createdAt: string
}

type PersistedFile = {
  accounts: PersistedAccount[]
}

const DEFAULT_FILE: PersistedFile = { accounts: [] }
let pendingWrite = Promise.resolve()

function changeAccounts<T>(operation: (file: PersistedFile) => Promise<T>): Promise<T> {
  const next = pendingWrite.then(async () => operation(await read()))
  pendingWrite = next.then(
    () => undefined,
    () => undefined
  )
  return next
}

function accountsPath(): string {
  return join(app.getPath('userData'), 'accounts.json')
}

function isProvider(value: unknown): value is ImapProvider {
  return typeof value === 'string' && IMAP_PROVIDER_VALUES.has(value as ImapProvider)
}

/**
 * Fold a legacy row into the current shape. IMAP keeps its stored host/port
 * on implicit TLS (the only mode the old client used); SMTP comes from the
 * provider preset, falling back to the old `imap` → `smtp` host guess.
 */
function migrateLegacy(row: LegacyPersistedAccount): PersistedAccount {
  const entry = isProvider(row.provider) ? providerEntry(row.provider) : null
  const smtpPreset = entry?.smtp ?? {
    host: row.host.replace(/^imap\./i, 'smtp.'),
    port: 465,
    encryption: 'ssl' as const
  }
  return {
    id: row.id,
    provider: isProvider(row.provider) ? row.provider : 'custom',
    email: row.email,
    label: row.label ?? null,
    username: row.email,
    imap: { host: row.host, port: row.port, encryption: 'ssl' },
    smtp: smtpPreset,
    encryptedPassword: row.encryptedPassword,
    createdAt: row.createdAt
  }
}

function normalizePersisted(
  row: PersistedAccount | LegacyPersistedAccount | null
): PersistedAccount | null {
  if (!row || typeof row !== 'object') return null
  if (!('imap' in row) || !row.imap || !('smtp' in row) || !row.smtp) {
    return 'host' in row && typeof row.host === 'string' ? migrateLegacy(row) : null
  }
  try {
    return {
      id: String(row.id),
      provider: isProvider(row.provider) ? row.provider : 'custom',
      email: String(row.email),
      label: row.label ?? null,
      username: String(row.username || row.email),
      imap: normalizeServer(row.imap, 'imap'),
      smtp: normalizeServer(row.smtp, 'smtp'),
      fetchWindow:
        row.fetchWindow && FETCH_WINDOW_VALUES.has(row.fetchWindow) ? row.fetchWindow : null,
      fetchHistoryFromMs:
        typeof row.fetchHistoryFromMs === 'number' ? row.fetchHistoryFromMs : null,
      aiImportChoice:
        row.aiImportChoice === 'analyze' || row.aiImportChoice === 'skip'
          ? row.aiImportChoice
          : null,
      encryptedPassword: String(row.encryptedPassword),
      createdAt: String(row.createdAt)
    }
  } catch {
    return null
  }
}

async function read(): Promise<PersistedFile> {
  try {
    const raw = await readFile(accountsPath(), 'utf8')
    const parsed = JSON.parse(raw) as Partial<PersistedFile>
    const source = Array.isArray(parsed.accounts) ? parsed.accounts : []
    const accounts = source
      .map((row) => normalizePersisted(row as PersistedAccount | LegacyPersistedAccount))
      .filter((row): row is PersistedAccount => row !== null)
    return { accounts }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { ...DEFAULT_FILE, accounts: [] }
    throw err
  }
}

async function write(file: PersistedFile): Promise<void> {
  // Strip any legacy/unknown fields when persisting (e.g. the old `folders` cache).
  const clean: PersistedFile = {
    accounts: file.accounts.map((a) => ({
      id: a.id,
      provider: a.provider,
      email: a.email,
      label: a.label ?? null,
      username: a.username ?? a.email,
      imap: a.imap,
      smtp: a.smtp,
      fetchWindow: a.fetchWindow ?? null,
      fetchHistoryFromMs: a.fetchHistoryFromMs ?? null,
      aiImportChoice: a.aiImportChoice ?? null,
      encryptedPassword: a.encryptedPassword,
      createdAt: a.createdAt
    }))
  }
  const path = accountsPath()
  const pending = `${path}.${randomUUID()}.tmp`
  try {
    await writeFile(pending, JSON.stringify(clean, null, 2), { encoding: 'utf8', mode: 0o600 })
    await rename(pending, path)
  } catch (error) {
    await rm(pending, { force: true }).catch(() => {})
    throw error
  }
}

function toUi(account: PersistedAccount): Account {
  return {
    id: account.id,
    provider: account.provider,
    email: account.email,
    label: account.label ?? null,
    username: account.username ?? account.email,
    imap: account.imap,
    smtp: account.smtp,
    fetchWindow: account.fetchWindow ?? null,
    fetchHistoryFromMs: account.fetchHistoryFromMs ?? null,
    aiImportChoice: account.aiImportChoice ?? null,
    createdAt: account.createdAt
  }
}

export async function list(): Promise<Account[]> {
  const file = await read()
  return file.accounts.map(toUi)
}

function encryptPassword(password: string, copy: PermissionCopyKey): Promise<string> {
  return withKeychainPermission(copy, () => {
    if (!safeStorage.isEncryptionAvailable()) {
      throw i18nError('errors.secureStorageStorePassword')
    }
    return safeStorage.encryptString(password).toString('base64')
  })
}

export function add(draft: AccountDraft): Promise<Account> {
  return changeAccounts(async (file) => {
    const imap = normalizeServer(draft.imap, 'imap')
    const smtp = normalizeServer(draft.smtp, 'smtp')
    const email = draft.email.trim()
    const normalizedEmail = email.toLowerCase()
    if (file.accounts.some((a) => a.email.toLowerCase() === normalizedEmail)) {
      throw i18nError('errors.account.exists', { email })
    }

    // The window is frozen into an absolute date at add time so the account's
    // own backfill never drifts forward or gets pruned by the global setting.
    const fetchWindow =
      draft.fetchWindow && FETCH_WINDOW_VALUES.has(draft.fetchWindow)
        ? draft.fetchWindow
        : FETCH_WINDOW_DEFAULT
    const persisted: PersistedAccount = {
      id: randomUUID(),
      provider: isProvider(draft.provider) ? draft.provider : 'custom',
      email,
      label: null,
      username: loginName(draft),
      imap,
      smtp,
      fetchWindow,
      fetchHistoryFromMs: resolveFetchWindowMs(fetchWindow, Date.now()),
      aiImportChoice: draft.analyzeOnAdd ? 'analyze' : 'skip',
      encryptedPassword: await encryptPassword(draft.password, 'mailAccount'),
      createdAt: new Date().toISOString()
    }
    await write({ accounts: [...file.accounts, persisted] })
    return toUi(persisted)
  })
}

export function updatePassword(id: string, password: string): Promise<Account> {
  return changeAccounts(async (file) => {
    const account = file.accounts.find((item) => item.id === id)
    if (!account) throw i18nError('errors.account.notFound')
    account.encryptedPassword = await encryptPassword(password, 'mailAccount')
    await write(file)
    return toUi(account)
  })
}

export function update(id: string, draft: AccountUpdateDraft): Promise<Account> {
  return changeAccounts(async (file) => {
    const account = file.accounts.find((item) => item.id === id)
    if (!account) throw i18nError('errors.account.notFound')

    const email = draft.email.trim()
    const normalizedEmail = email.toLowerCase()
    if (
      file.accounts.some((item) => item.id !== id && item.email.toLowerCase() === normalizedEmail)
    ) {
      throw i18nError('errors.account.exists', { email })
    }

    const fetchWindow =
      draft.fetchWindow === null
        ? null
        : draft.fetchWindow && FETCH_WINDOW_VALUES.has(draft.fetchWindow)
          ? draft.fetchWindow
          : null
    const fetchWindowChanged = account.fetchWindow !== fetchWindow

    account.provider = isProvider(draft.provider) ? draft.provider : 'custom'
    account.email = email
    account.label = draft.label?.trim() || null
    account.username = loginName(draft)
    account.imap = normalizeServer(draft.imap, 'imap')
    account.smtp = normalizeServer(draft.smtp, 'smtp')
    account.fetchWindow = fetchWindow
    if (fetchWindowChanged) {
      account.fetchHistoryFromMs =
        fetchWindow === null ? null : resolveFetchWindowMs(fetchWindow, Date.now())
    }
    if (draft.password) {
      account.encryptedPassword = await encryptPassword(draft.password, 'mailAccount')
    }

    await write(file)
    return toUi(account)
  })
}

export function remove(id: string): Promise<void> {
  return changeAccounts(async (file) => {
    await write({ accounts: file.accounts.filter((a) => a.id !== id) })
    try {
      deleteAllForAccount(id)
      deleteContactsForAccount(id)
    } catch (err) {
      // DB may not be initialized in tests / pre-init; safe to ignore.
      console.warn('[accounts] failed to clear cached messages on remove:', err)
    }
  })
}

/**
 * Apply a new global sync date to every account: each one stops using its
 * add-time fetch window and follows the Settings date again, which keeps the
 * Settings page the single authoritative source after a deliberate change.
 */
export function resetFetchWindows(): Promise<void> {
  return changeAccounts(async (file) => {
    for (const account of file.accounts) {
      account.fetchWindow = null
      account.fetchHistoryFromMs = null
    }
    await write(file)
  })
}

export function setLabel(id: string, label: string | null): Promise<Account> {
  return changeAccounts(async (file) => {
    const account = file.accounts.find((a) => a.id === id)
    if (!account) throw new Error(`No account with id ${id}`)
    const trimmed = label?.trim() ?? ''
    account.label = trimmed.length > 0 ? trimmed : null
    await write(file)
    return toUi(account)
  })
}

/** Consume or clear the one-shot AI choice after the first sync. */
export function setAiImportChoice(id: string, choice: AiImportChoice | null): Promise<void> {
  return changeAccounts(async (file) => {
    const account = file.accounts.find((a) => a.id === id)
    if (!account) return
    if ((account.aiImportChoice ?? null) === choice) return
    account.aiImportChoice = choice
    await write(file)
  })
}

/**
 * Reorder accounts to match the given sequence of ids. Any ids missing from the
 * input are kept at the end in their previous order; unknown ids are ignored.
 */
export function reorder(orderedIds: string[]): Promise<Account[]> {
  return changeAccounts(async (file) => {
    const byId = new Map(file.accounts.map((a) => [a.id, a]))
    const seen = new Set<string>()
    const reordered: PersistedAccount[] = []
    for (const id of orderedIds) {
      const account = byId.get(id)
      if (!account || seen.has(id)) continue
      reordered.push(account)
      seen.add(id)
    }
    for (const account of file.accounts) {
      if (!seen.has(account.id)) reordered.push(account)
    }
    await write({ accounts: reordered })
    return reordered.map(toUi)
  })
}

export async function getPassword(
  id: string,
  copy: PermissionCopyKey = 'mail'
): Promise<string | null> {
  const file = await read()
  const account = file.accounts.find((a) => a.id === id)
  if (!account) return null
  return withKeychainPermission(copy, () => {
    if (!safeStorage.isEncryptionAvailable()) {
      throw i18nError('errors.secureStorageReadPassword')
    }
    return safeStorage.decryptString(Buffer.from(account.encryptedPassword, 'base64'))
  })
}
