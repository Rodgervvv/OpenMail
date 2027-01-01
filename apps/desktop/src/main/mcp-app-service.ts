import { app, BrowserWindow } from 'electron'
import type { McpCapability, McpMailScope } from '../shared/mcp'
import type {
  Account,
  AiRewriteMode,
  AppIconStyle,
  SummaryLanguage,
  ThemePreference,
  WindowStyle
} from '../shared/settings'
import { accountSyncFloorMs } from '../shared/settings'
import * as accountsStore from './accounts-store'
import { getPassword } from './accounts-store'
import { applyAppIcon } from './app-icon'
import { getUpdateState } from './auto-updater'
import { getDb } from './db'
import { listRemoteMailboxes } from './imap-extra'
import { connectImapClient, makeClient } from './imap-sync'
import {
  countStored as countMacContactsStored,
  getAuthStatus as getMacContactsAuthStatus
} from './mac-contacts'
import { contentVersion, type MessageRefInput, readMailMessage } from './mcp-mail-service'
import { applyMenuBarSettings, isMenuBarWindow, refreshMenuBarLanguage } from './menu-bar'
import { getSyncState } from './messages-store'
import * as store from './settings-store'
import { getUiSettings } from './settings-store'
import { getMailSyncState, reloadInterval, renameMailSyncAccount } from './sync-scheduler'
import { isLikelySensitive } from './verification'
import { applyThemeSource, applyWindowStyle } from './window-style'

export function publicAccount(account: Account, scope: McpMailScope): Record<string, unknown> {
  const folderAccess = scope.folders[account.id]
  return {
    id: account.id,
    email: account.email,
    label: account.label,
    provider: account.provider,
    folderScope: folderAccess === undefined || folderAccess === '*' ? '*' : folderAccess,
    syncWindow:
      account.fetchWindow === 'all'
        ? 'all'
        : account.fetchHistoryFromMs !== null
          ? new Date(account.fetchHistoryFromMs).toISOString()
          : 'follows-global-setting',
    lastInboxSyncAt: getSyncState(account.id).lastSyncMs,
    openSettings: { kind: 'settings', id: 'accounts' }
  }
}

export async function listScopedAccounts(
  scope: McpMailScope,
  options?: { probeServer?: boolean }
): Promise<{ accounts: Record<string, unknown>[]; omittedCount: number }> {
  const all = await accountsStore.list()
  const visible = all.filter((account) => scope.accountIds.includes(account.id))
  const result: Record<string, unknown>[] = []
  for (const account of visible) {
    const base = publicAccount(account, scope)
    if (options?.probeServer) {
      try {
        const mailboxes = await listRemoteMailboxes(account)
        base.connection = 'ok'
        base.readableMailboxCount = folderAccessCount(scope, account.id, mailboxes)
      } catch (error) {
        base.connection = 'error'
        base.connectionError = error instanceof Error ? error.message : String(error)
      }
    } else {
      base.connection = 'not_probed'
    }
    result.push(base)
  }
  return { accounts: result, omittedCount: all.length - visible.length }
}

function folderAccessCount(
  scope: McpMailScope,
  accountId: string,
  mailboxes: { path: string; specialUse: string | null }[]
): number {
  const access = scope.folders[accountId]
  if (access === '*' || access === undefined) return mailboxes.length
  const ids = new Set(access)
  return mailboxes.filter(
    (entry) =>
      ids.has(`mailbox:${entry.path}`) ||
      ids.has(entry.path) ||
      (entry.path.toUpperCase() === 'INBOX' && ids.has('inbox')) ||
      (entry.specialUse === '\\Sent' && ids.has('sent')) ||
      (entry.specialUse === '\\Drafts' && ids.has('drafts'))
  ).length
}

export async function updateAccountMetadata(params: {
  scope: McpMailScope
  action:
    | { kind: 'label'; accountId: string; label: string | null }
    | { kind: 'reorder'; orderedIds: string[] }
}): Promise<{ accounts: Record<string, unknown>[]; snapshot: unknown }> {
  const all = await accountsStore.list()
  if (params.action.kind === 'label') {
    const { accountId, label } = params.action
    if (!params.scope.accountIds.includes(accountId)) throw new Error('Account is outside scope')
    if (label !== null && label.length > 120)
      throw new Error('Label must be at most 120 characters')
    const before = all.find((account) => account.id === accountId)
    if (!before) throw new Error('Account not found')
    const updated = await accountsStore.setLabel(accountId, label?.trim() || null)
    renameMailSyncAccount(updated)
    return {
      accounts: [publicAccount(updated, params.scope)],
      snapshot: {
        kind: 'accountLabel',
        accountId,
        previousLabel: before.label
      }
    }
  }
  if (new Set(params.action.orderedIds).size !== params.action.orderedIds.length) {
    throw new Error('orderedIds must not contain duplicates')
  }
  const outside = params.action.orderedIds.filter((id) => !params.scope.accountIds.includes(id))
  if (outside.length > 0) {
    throw new Error('orderedIds contains accounts outside your grant')
  }
  const unknown = params.action.orderedIds.filter((id) => !all.some((account) => account.id === id))
  if (unknown.length > 0) {
    throw new Error('orderedIds contains an account that no longer exists')
  }
  const scopedIds = params.action.orderedIds
  const uniqueScoped = [...new Set(scopedIds)]
  if (
    uniqueScoped.length !==
    params.scope.accountIds.filter((id) => all.some((account) => account.id === id)).length
  ) {
    throw new Error('orderedIds must list every granted account id exactly once')
  }
  // Merge scoped ordering into global list while preserving ungranted account positions.
  const scopedSet = new Set(uniqueScoped)
  let cursor = 0
  const merged = all.map((account) =>
    scopedSet.has(account.id) ? uniqueScoped[cursor++] : account.id
  )
  const updatedAll = await accountsStore.reorder(merged)
  return {
    accounts: updatedAll
      .filter((account) => params.scope.accountIds.includes(account.id))
      .map((account) => publicAccount(account, params.scope)),
    snapshot: { kind: 'accountOrder', previousOrder: all.map((account) => account.id) }
  }
}

export async function restoreAccountMetadata(snapshot: {
  kind: string
  accountId?: string
  previousLabel?: string | null
  previousOrder?: string[]
}): Promise<boolean> {
  if (snapshot.kind === 'accountLabel' && snapshot.accountId) {
    const updated = await accountsStore.setLabel(snapshot.accountId, snapshot.previousLabel ?? null)
    renameMailSyncAccount(updated)
    return true
  }
  if (snapshot.kind === 'accountOrder' && snapshot.previousOrder) {
    await accountsStore.reorder(snapshot.previousOrder)
    return true
  }
  return false
}

export async function testAccountConnectionReadOnly(
  account: Account
): Promise<{ ok: boolean; detail: string }> {
  const password = await getPassword(account.id, 'mail')
  if (!password) return { ok: false, detail: 'No saved IMAP credential' }
  const client = makeClient(account, password)
  try {
    await connectImapClient(client, account, 'mailNetwork')
    await client.list()
    return {
      ok: true,
      detail: 'IMAP login and mailbox listing succeeded (read-only, no messages opened)'
    }
  } catch (error) {
    return { ok: false, detail: error instanceof Error ? error.message : String(error) }
  } finally {
    try {
      await client.logout()
    } catch {
      client.close()
    }
  }
}

export const MCP_EDITABLE_SETTINGS = [
  'theme',
  'windowStyle',
  'iconStyle',
  'useSystemAccent',
  'uiLanguage',
  'pollIntervalMinutes',
  'menuBar.showUnreadCount'
] as const

export type McpEditableSettingsKey = (typeof MCP_EDITABLE_SETTINGS)[number]

export async function readSafeSettings(scope: McpMailScope): Promise<Record<string, unknown>> {
  const settings = await getUiSettings()
  const syncState = await getMailSyncState()
  return {
    aiEnabled: settings.aiEnabled,
    hasAiModelConfigured: Boolean(settings.aiApi?.model),
    aiProtocol: settings.aiApi?.protocol ?? null,
    aiModel: settings.aiApi?.model ?? null,
    syncFromMs: settings.syncFromMs,
    pollIntervalMinutes: settings.pollIntervalMinutes,
    loadRemoteImages: settings.loadRemoteImages,
    theme: settings.theme,
    windowStyle: settings.windowStyle,
    iconStyle: settings.iconStyle,
    useSystemAccent: settings.useSystemAccent,
    summaryLanguage: settings.summaryLanguage,
    uiLanguage: settings.uiLanguage,
    menuBar: settings.menuBar,
    senderGrouping: settings.senderGrouping,
    deviceSync: {
      enabled: settings.deviceSync.enabled,
      syncing: settings.deviceSync.syncing ?? false,
      transport: settings.deviceSync.transport,
      lastSyncedAt: settings.deviceSync.lastSyncedAt,
      listenOnly: settings.deviceSync.listenOnly,
      lastError: settings.deviceSync.lastError
    },
    editableByMcp: MCP_EDITABLE_SETTINGS,
    settingsRequiringAppUi: [
      'aiApi (credentials)',
      'syncFromMs (changes sync window and prunes caches; use openmail_sync_plan_preview)',
      'categories / category actions (may run command actions; edit in Settings)',
      'deviceSync credentials'
    ],
    syncAccounts: syncState.accounts
      .filter((entry) => scope.accountIds.includes(entry.accountId))
      .map((entry) => ({
        accountId: entry.accountId,
        label: entry.label,
        folders: {
          inbox: entry.folders.inbox,
          sent: entry.folders.sent,
          drafts: entry.folders.drafts
        }
      }))
  }
}

export async function updateSafeSettings(params: {
  changes: Partial<Record<McpEditableSettingsKey, unknown>>
}): Promise<{ settings: Record<string, unknown>; snapshot: Record<string, unknown> }> {
  const keys = Object.keys(params.changes) as string[]
  const unsupported = keys.filter(
    (key) => !(MCP_EDITABLE_SETTINGS as readonly string[]).includes(key)
  )
  if (unsupported.length) {
    throw new Error(
      `Setting(s) not allowed via MCP: ${unsupported.join(', ')}. Allowed: ${MCP_EDITABLE_SETTINGS.join(', ')}`
    )
  }
  const before = await getUiSettings()
  type SettingAction =
    | { key: 'theme'; value: ThemePreference }
    | { key: 'windowStyle'; value: WindowStyle }
    | { key: 'iconStyle'; value: AppIconStyle }
    | { key: 'useSystemAccent'; value: boolean }
    | { key: 'uiLanguage'; value: Parameters<typeof store.setUiLanguage>[0] }
    | { key: 'pollIntervalMinutes'; value: number }
    | { key: 'menuBar.showUnreadCount'; value: boolean }
  const actions: SettingAction[] = []
  for (const key of keys as McpEditableSettingsKey[]) {
    const value = params.changes[key]
    if (key === 'theme') {
      if (!['system', 'light', 'dark'].includes(String(value))) throw new Error('Invalid theme')
      actions.push({ key, value: value as ThemePreference })
    } else if (key === 'windowStyle') {
      if (!['default', 'vibrant', 'translucent'].includes(String(value)))
        throw new Error('Invalid windowStyle')
      actions.push({ key, value: value as WindowStyle })
    } else if (key === 'iconStyle') {
      if (!['monogram', 'monogram-light', 'portal', 'portal-dark'].includes(String(value))) {
        throw new Error('Invalid iconStyle')
      }
      actions.push({ key, value: value as AppIconStyle })
    } else if (key === 'useSystemAccent') {
      if (typeof value !== 'boolean') throw new Error('useSystemAccent must be a boolean')
      actions.push({ key, value })
    } else if (key === 'uiLanguage') {
      if (!['system', 'en', 'zh-CN'].includes(String(value))) throw new Error('Invalid uiLanguage')
      actions.push({ key, value: value as Parameters<typeof store.setUiLanguage>[0] })
    } else if (key === 'pollIntervalMinutes') {
      const minutes = Number(value)
      if (!Number.isFinite(minutes) || minutes < 1 || minutes > 1440) {
        throw new Error('pollIntervalMinutes must be between 1 and 1440')
      }
      actions.push({ key, value: Math.round(minutes) })
    } else if (key === 'menuBar.showUnreadCount') {
      if (typeof value !== 'boolean') {
        throw new Error('menuBar.showUnreadCount must be a boolean')
      }
      actions.push({ key, value })
    }
  }
  const snapshot: Record<string, unknown> = {}
  for (const action of actions) {
    if (action.key === 'menuBar.showUnreadCount') snapshot.menuBar = before.menuBar
    else snapshot[action.key] = before[action.key]
  }
  let next = before
  try {
    for (const action of actions) {
      if (action.key === 'theme') {
        next = await store.setTheme(action.value)
        applyThemeSource(next.theme)
      } else if (action.key === 'windowStyle') {
        next = await store.setWindowStyle(action.value)
        for (const win of BrowserWindow.getAllWindows()) {
          if (!isMenuBarWindow(win)) applyWindowStyle(win, next.windowStyle)
        }
      } else if (action.key === 'iconStyle') {
        next = await store.setIconStyle(action.value)
        applyAppIcon(next.iconStyle)
      } else if (action.key === 'useSystemAccent') {
        next = await store.setUseSystemAccent(action.value)
      } else if (action.key === 'uiLanguage') {
        next = await store.setUiLanguage(action.value)
        await refreshMenuBarLanguage()
      } else if (action.key === 'pollIntervalMinutes') {
        next = await store.setPollIntervalMinutes(action.value)
        await reloadInterval()
      } else if (action.key === 'menuBar.showUnreadCount') {
        next = await store.setMenuBar({ ...next.menuBar, showUnreadCount: action.value })
        await applyMenuBarSettings(next.menuBar)
      }
    }
  } catch (error) {
    await restoreSafeSettings(snapshot)
    throw error
  }
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send('preferences:changed', next)
  }
  return { settings: await readSafeSettings({ accountIds: [], folders: {} }), snapshot }
}

export async function restoreSafeSettings(snapshot: Record<string, unknown>): Promise<boolean> {
  try {
    if ('theme' in snapshot) await store.setTheme(snapshot.theme as ThemePreference)
    if ('windowStyle' in snapshot) {
      const next = await store.setWindowStyle(snapshot.windowStyle as WindowStyle)
      for (const win of BrowserWindow.getAllWindows()) {
        if (!isMenuBarWindow(win)) applyWindowStyle(win, next.windowStyle)
      }
    }
    if ('iconStyle' in snapshot) {
      const next = await store.setIconStyle(snapshot.iconStyle as AppIconStyle)
      applyAppIcon(next.iconStyle)
    }
    if ('useSystemAccent' in snapshot)
      await store.setUseSystemAccent(Boolean(snapshot.useSystemAccent))
    if ('uiLanguage' in snapshot) {
      await store.setUiLanguage(snapshot.uiLanguage as Parameters<typeof store.setUiLanguage>[0])
      await refreshMenuBarLanguage()
    }
    if ('pollIntervalMinutes' in snapshot) {
      await store.setPollIntervalMinutes(Number(snapshot.pollIntervalMinutes))
      await reloadInterval()
    }
    if ('menuBar' in snapshot) {
      const next = await store.setMenuBar(
        snapshot.menuBar as Parameters<typeof store.setMenuBar>[0]
      )
      await applyMenuBarSettings(next.menuBar)
    }
    applyThemeSource((await getUiSettings()).theme)
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send('preferences:changed', await getUiSettings())
    }
    return true
  } catch {
    return false
  }
}

export function previewSyncPlan(params: {
  scope: McpMailScope
  accounts: Account[]
  proposedSyncFromMs?: number
}): Record<string, unknown>[] {
  return params.accounts
    .filter((account) => params.scope.accountIds.includes(account.id))
    .map((account) => {
      const currentFloor = accountSyncFloorMs(account, storeValueFallback(account))
      const currentCount = Number(
        (
          getDb()
            .prepare('SELECT COUNT(*) AS n FROM messages WHERE account_id = ?')
            .get(account.id) as { n: number }
        ).n
      )
      const wouldDrop =
        params.proposedSyncFromMs !== undefined
          ? Number(
              (
                getDb()
                  .prepare(
                    'SELECT COUNT(*) AS n FROM messages WHERE account_id = ? AND date_ms < ?'
                  )
                  .get(account.id, params.proposedSyncFromMs) as { n: number }
              ).n
            )
          : 0
      return {
        accountId: account.id,
        currentFloorMs: currentFloor,
        currentCachedCount: currentCount,
        proposedSyncFromMs: params.proposedSyncFromMs ?? null,
        estimatedLocalMessagesOlderThanProposal: wouldDrop,
        warning:
          wouldDrop > 0
            ? 'Applying syncFromMs in Settings resets per-account windows, prunes older local cache rows, and triggers regular sync (which may run AI categorization). MCP never applies this silently.'
            : null
      }
    })
}

function storeValueFallback(_account: Account): number {
  return 0
}

export function searchScopedContacts(params: {
  scope: McpMailScope
  query: string
  accountIds?: string[]
  limit?: number
  includeSystemContacts: boolean
}): { items: unknown[]; sourceNote: string } {
  const accountIds = (params.accountIds ?? params.scope.accountIds).filter((id) =>
    params.scope.accountIds.includes(id)
  )
  if (accountIds.length === 0) return { items: [], sourceNote: 'No accounts in scope' }
  const limit = Math.max(1, Math.min(params.limit ?? 30, 100))
  const q = params.query.trim().toLowerCase()
  const like = `%${q.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`
  const placeholders = accountIds.map(() => '?').join(',')
  const rows = getDb()
    .prepare(
      `SELECT account_id, address, display_name, first_seen_ms, last_seen_ms, sent_count, received_count
       FROM contacts
       WHERE account_id IN (${placeholders})
         ${q ? "AND (instr(lower(address), ?) > 0 OR instr(lower(COALESCE(display_name, '')), ?) > 0)" : ''}
       ORDER BY last_seen_ms DESC, (sent_count + received_count) DESC
       LIMIT ?`
    )
    .all(...accountIds, ...(q ? [q, q] : []), limit * 3) as {
    account_id: string
    address: string
    display_name: string | null
    first_seen_ms: number
    last_seen_ms: number
    sent_count: number
    received_count: number
  }[]
  void like
  const byAddress = new Map<
    string,
    {
      accountIds: string[]
      displayName: string | null
      lastSeenMs: number
      sentCount: number
      receivedCount: number
    }
  >()
  for (const row of rows) {
    const existing = byAddress.get(row.address)
    if (!existing) {
      byAddress.set(row.address, {
        accountIds: [row.account_id],
        displayName: row.display_name,
        lastSeenMs: row.last_seen_ms,
        sentCount: row.sent_count,
        receivedCount: row.received_count
      })
    } else {
      if (!existing.accountIds.includes(row.account_id)) existing.accountIds.push(row.account_id)
      existing.lastSeenMs = Math.max(existing.lastSeenMs, row.last_seen_ms)
      existing.sentCount += row.sent_count
      existing.receivedCount += row.received_count
    }
  }
  const items = [...byAddress.entries()]
    .sort((a, b) => b[1].lastSeenMs - a[1].lastSeenMs)
    .slice(0, limit)
    .map(([address, info]) => ({
      address,
      displayName: info.displayName,
      accountIds: info.accountIds,
      lastSeenMs: info.lastSeenMs,
      sentCount: info.sentCount,
      receivedCount: info.receivedCount,
      source: 'authorized-mail-correspondence'
    }))
  if (!params.includeSystemContacts) {
    return {
      items,
      sourceNote:
        'Derived only from messages in granted accounts. macOS Contacts names and Mac-only contacts are not read, matched, or merged.'
    }
  }
  const macWhere = q
    ? 'WHERE instr(lower(address), ?) > 0 OR instr(lower(display_name), ?) > 0'
    : ''
  const macRows = getDb()
    .prepare(
      `SELECT address, display_name, imported_at_ms FROM mac_contacts ${macWhere} ORDER BY display_name LIMIT ?`
    )
    .all(...(q ? [q, q] : []), limit) as {
    address: string
    display_name: string
    imported_at_ms: number
  }[]
  const macByAddress = new Map(macRows.map((row) => [row.address.toLowerCase(), row.display_name]))
  const merged: Record<string, unknown>[] = items.map((item) => {
    const row = item as { address: string; displayName: string | null; source: string }
    const macName = macByAddress.get(row.address.toLowerCase())
    return macName ? { ...row, displayName: macName, source: 'correspondence+mac-contacts' } : row
  })
  for (const row of macRows) {
    if (merged.length >= limit) break
    if (!merged.some((item) => item.address === row.address)) {
      merged.push({
        address: row.address,
        displayName: row.display_name,
        accountIds: [],
        lastSeenMs: row.imported_at_ms,
        sentCount: 0,
        receivedCount: 0,
        source: 'mac-contacts-only'
      })
    }
  }
  return {
    items: merged,
    sourceNote: 'System contacts capability enabled; Mac names merged explicitly.'
  }
}

export function getMacContactsSummary(): Record<string, unknown> {
  return {
    authorization: getMacContactsAuthStatus(),
    storedAddresses: countMacContactsStored(),
    note: 'OpenMail system permission does not grant MCP access; read.systemContacts must also be allowed on the client grant.'
  }
}

export function readExistingAnalysis(params: {
  refs: MessageRefInput[]
  scope: McpMailScope
  accounts: Account[]
}): Record<string, unknown>[] {
  const db = getDb()
  return params.refs
    .filter((ref) => params.scope.accountIds.includes(ref.accountId))
    .map((ref) => {
      const row = db
        .prepare(
          `SELECT m.category_id, m.ai_summary, m.ai_priority, m.ai_needs_reply, m.categorized_at,
                  m.subject, m.snippet, m.body_text, m.is_verification, m.message_id
           FROM messages m WHERE m.account_id = ? AND m.uid_validity = ? AND m.uid = ?`
        )
        .get(ref.accountId, ref.uidValidity, ref.uid) as
        | {
            category_id: string | null
            ai_summary: string | null
            ai_priority: string | null
            ai_needs_reply: number | null
            categorized_at: number | null
            subject: string | null
            snippet: string | null
            body_text: string | null
            is_verification: number
            message_id: string | null
          }
        | undefined
      if (!row) return { ref, available: false }
      const sensitive =
        row.is_verification === 1 ||
        isLikelySensitive(row.subject, `${row.snippet ?? ''} ${row.body_text ?? ''}`)
      return {
        ref,
        available: true,
        categoryId: row.category_id,
        summary: sensitive ? null : row.ai_summary,
        priority: row.ai_priority,
        needsReply: row.ai_needs_reply === null ? null : row.ai_needs_reply === 1,
        analyzedAt: row.categorized_at,
        source: row.categorized_at ? 'openmail-local-cache' : 'unanalyzed',
        redacted: sensitive
      }
    })
}

export type AiOperation =
  | { kind: 'summarizeThread'; anchor: MessageRefInput }
  | { kind: 'digest'; refs: MessageRefInput[]; label?: string }
  | {
      kind: 'rewrite'
      mode: AiRewriteMode
      text: string
      context?: string
      draftId?: string
      expectedRevision?: number
    }
  | {
      kind: 'draftReply'
      sourceRef: MessageRefInput
      prompt: string
      existingBodyText?: string
      mode?: 'reply' | 'replyAll' | 'forward' | 'new'
    }
  | { kind: 'analyze'; refs: MessageRefInput[]; writeback?: boolean }

export async function runScopedAiOperation(params: {
  operation: AiOperation
  accounts: Account[]
  scope: McpMailScope
  revealSensitive: boolean
}): Promise<{ result: unknown; writebackResults?: unknown[]; redactedExcluded?: number }> {
  const [{ getConfiguredAiClient }, settings, digestMod, draftReplyMod, categorizeMod] =
    await Promise.all([
      import('./ai-client'),
      getUiSettings(),
      import('./ai-digest'),
      import('./ai-draft-reply'),
      import('./ai-categorize')
    ])
  const op = params.operation
  const ai = await getConfiguredAiClient('aiUse')

  if (op.kind === 'rewrite') {
    let text = op.text
    let sourceDraft: ReturnType<typeof import('./draft-store').getDraft> | null = null
    if (op.draftId) {
      const { getDraft } = await import('./draft-store')
      sourceDraft = getDraft(op.draftId)
      if (!sourceDraft || !params.scope.accountIds.includes(sourceDraft.accountId)) {
        throw new Error('Draft not found or outside account scope')
      }
      if (op.expectedRevision !== undefined && sourceDraft.revision !== op.expectedRevision) {
        throw new Error('Draft changed; refresh before rewriting')
      }
      text = op.text || sourceDraft.bodyText
    }
    const result = await digestMod.rewriteText({
      mode: op.mode,
      text,
      context: op.context,
      model: ai.model
    })
    return { result: { ...result, source: 'ai-model', model: settings.aiApi?.model ?? null } }
  }

  if (op.kind === 'digest') {
    const allowedIds = new Set(
      op.refs
        .filter((ref) => params.scope.accountIds.includes(ref.accountId))
        .map((ref) => `${ref.accountId}|${ref.folder}|${ref.uidValidity}|${ref.uid}`)
    )
    const scoped = op.refs.filter((ref) =>
      allowedIds.has(`${ref.accountId}|${ref.folder}|${ref.uidValidity}|${ref.uid}`)
    )
    let redactedExcluded = 0
    const previews: {
      subject: string | null
      from: string
      date: number
      preview: string
      seen: boolean
    }[] = []
    for (const ref of scoped.slice(0, 60)) {
      const account = params.accounts.find((item) => item.id === ref.accountId)
      if (!account) continue
      const msg = await readMailMessage({
        account,
        scope: params.scope,
        ref,
        source: 'cached',
        revealSensitive: params.revealSensitive
      })
      if (msg.redacted) {
        redactedExcluded += 1
        continue
      }
      previews.push({
        subject: msg.message.subject,
        from: msg.message.from?.name ?? msg.message.from?.address ?? '',
        date: msg.message.date,
        preview: (msg.message.aiSummary ?? msg.message.snippet ?? '').slice(0, 240),
        seen: msg.message.seen
      })
    }
    if (previews.length === 0)
      throw new Error('No readable non-protected messages available for digest')
    const result = await digestMod.digestBucket({
      bucketLabel: op.label ?? 'Authorized OpenMail selection',
      previews,
      summaryLanguage: settings.summaryLanguage as SummaryLanguage,
      model: ai.model
    })
    return { result: { ...result, redactedExcluded, source: 'ai-model' }, redactedExcluded }
  }

  if (op.kind === 'summarizeThread') {
    const { readScopedThread } = await import('./mcp-mail-service')
    const thread = await readScopedThread({
      accounts: params.accounts,
      scope: params.scope,
      anchor: op.anchor,
      includeBodies: true,
      revealSensitive: params.revealSensitive
    })
    const usable = thread.items.filter((item) => !item.redacted)
    if (usable.length === 0) throw new Error('No non-protected messages available in this thread')
    const summary = await digestMod.summarizeThread({
      threadKey: `${thread.threadKey ?? 'thread'}:mcp-scope:${params.scope.accountIds.join(',')}`,
      subject: usable[0].message.subject,
      messages: usable.map((item) => ({
        from: item.message.from?.name ?? item.message.from?.address ?? '',
        date: item.message.date,
        body: item.message.bodyText ?? item.message.snippet ?? ''
      })),
      summaryLanguage: settings.summaryLanguage as SummaryLanguage,
      model: ai.model
    })
    return {
      result: {
        ...summary,
        source: 'ai-model',
        model: settings.aiApi?.model ?? null,
        scopeAccountIds: params.scope.accountIds,
        positionsCovered: usable.length
      }
    }
  }

  if (op.kind === 'draftReply') {
    const account = params.accounts.find((item) => item.id === op.sourceRef.accountId)
    if (!account) throw new Error('Source account outside scope')
    const source = await readMailMessage({
      account,
      scope: params.scope,
      ref: op.sourceRef,
      source: 'cached',
      revealSensitive: params.revealSensitive
    })
    const sourceMessage = source.redacted ? null : source.message
    const body = await draftReplyMod.draftReply(
      {
        source: sourceMessage,
        userPrompt: op.prompt,
        mode: op.mode ?? 'reply',
        from: { name: account.label, address: account.email },
        existingBodyText: op.existingBodyText ?? '',
        preferences: settings.aiReplyPreferences
      },
      ai.model
    )
    return {
      result: {
        bodyText: body,
        source: 'ai-model',
        model: settings.aiApi?.model ?? null,
        savedAsDraft: false,
        note: 'Model output is a proposal. Use openmail_drafts_create to persist it as an editable draft, never auto-sent.'
      }
    }
  }

  // kind === 'analyze': return verdicts to the agent, optionally write back to local analysis fields only.
  const results: unknown[] = []
  const writebacks: unknown[] = []
  for (const ref of op.refs.slice(0, 20)) {
    if (!params.scope.accountIds.includes(ref.accountId)) continue
    const account = params.accounts.find((item) => item.id === ref.accountId)
    if (!account) continue
    const loaded = await readMailMessage({
      account,
      scope: params.scope,
      ref,
      source: 'cached',
      revealSensitive: params.revealSensitive
    })
    if (loaded.redacted) {
      results.push({ ref, skipped: 'protected-sensitive' })
      continue
    }
    const verdict = await categorizeMod.categorizeMessage({
      message: loaded.message,
      categories: settings.categories,
      allowUncategorized: settings.allowUncategorized,
      model: ai.model,
      summaryLanguage: settings.summaryLanguage
    })
    const { usage } = verdict as unknown as {
      usage?: { inputTokens?: number; outputTokens?: number }
    }
    void usage
    results.push({ ref, verdict, source: 'ai-model', model: settings.aiApi?.model ?? null })
    if (op.writeback) {
      // writeback permission is enforced by the tool registry (requires write.analysis) and never runs category actions.
      const { applyExactLocalMailPatch } = await import('./mcp-mail-service')
      writebacks.push(
        applyExactLocalMailPatch(
          account,
          params.scope,
          { ...ref, expectedRevision: loaded.revision },
          {
            categoryId: verdict.categoryId,
            summary: verdict.summary,
            priority: verdict.priority,
            needsReply: verdict.needsReply
          }
        )
      )
    }
  }
  return { result: results, writebackResults: writebacks }
}

export async function getAppHealth(params: {
  scope: McpMailScope
  permissions: Record<string, string>
}): Promise<Record<string, unknown>> {
  const settings = await getUiSettings()
  return {
    app: {
      name: app.getName(),
      version: app.getVersion(),
      platform: process.platform,
      arch: process.arch
    },
    update: getUpdateState(),
    aiEnabled: settings.aiEnabled,
    hasAiModelConfigured: Boolean(settings.aiApi?.model),
    windowCount: BrowserWindow.getAllWindows().length,
    scope: {
      grantedAccounts: params.scope.accountIds.length,
      folders: params.scope.folders,
      capabilities: Object.entries(params.permissions)
        .filter(([, mode]) => mode !== 'deny')
        .map(([capability, mode]) => ({ capability: capability as McpCapability, mode }))
    },
    guarantees: {
      localOnly: true,
      credentialsExposed: false,
      databasePathExposed: false,
      shellCommandsExposed: false,
      publicPortExposed: false,
      readMarksMessagesSeen: false,
      readTriggersAutoClassification: false
    }
  }
}

export { accountSyncFloorMs, contentVersion }
