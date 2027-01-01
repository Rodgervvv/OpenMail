import { join } from 'node:path'
import { app, BrowserWindow } from 'electron'
import {
  type McpApi,
  type McpApprovalDecision,
  type McpApprovalView,
  type McpClientSecret,
  type McpClientView,
  type McpConnectionInfo,
  type McpCreateClientInput,
  type McpFolderScope,
  type McpMailScope,
  type McpPanelProposalView,
  type McpPermissions,
  type McpPreset,
  type McpRuleView,
  type McpSnapshot,
  type McpTaskView,
  type McpUpdateClientInput,
  permissionsForPreset
} from '../shared/mcp'
import type { AppNavigation, EmailAddress } from '../shared/settings'
import * as accountsStore from './accounts-store'
import { getDb } from './db'
import { deliverStoredDraft, deliveryMessageIdFor, frozenDraftHash } from './draft-delivery'
import {
  claimDraftForSending,
  getDraft,
  listDrafts as listStoredDrafts,
  recoverInterruptedDraftSends,
  updateDraft
} from './draft-store'
import { mailboxFolderId } from './imap-extra'
import { clearSearchSessionsForClient } from './mail-search'
import {
  listApprovalViews,
  pendingApprovalCount,
  registerApprovalRuntime,
  rejectAllPendingForClient,
  respondToApproval,
  toApprovalView
} from './mcp-approvals'
import { clearExportSnapshots, clearExportSnapshotsForClient } from './mcp-exports'
import {
  disconnectMcpSessionsForClient,
  getActiveMcpClientIds,
  getMcpHttpInfo,
  setMcpHttpServerHooks,
  startMcpHttpServer,
  stopMcpHttpServer
} from './mcp-http-server'
import {
  type AutomationRule,
  deleteAutomationRule,
  getAutomationRule,
  listAutomationRules,
  listPanelProposalInbox,
  rollbackAutomationRule,
  setAutomationRuleEnabled,
  setPanelProposalStatus,
  startMcpRuleEngine,
  stopMcpRuleEngine
} from './mcp-rules'
import {
  approveClientRow,
  cancelTasksForClient,
  clearActivity,
  clientStatus,
  deleteClientRow,
  expirePendingApprovals,
  expireUndoRecords,
  getApprovalRecord,
  getClientRow,
  getMetaValue,
  getServiceState,
  insertClient,
  listActivity,
  listClients,
  listTaskViews,
  newToken,
  normalizePermissions,
  normalizeScope,
  revokeClientRow,
  rotateClientToken,
  saveUndoRecord,
  setApprovalStatus,
  setServiceState,
  setTaskChangeListener,
  toClientView,
  updateClientRow
} from './mcp-store'
import { abortAllLiveTasks, abortLiveTasksForClient, controlTrackedTask } from './mcp-tasks'
import { getToolCatalog } from './mcp-tools'
import { undoById } from './mcp-undo'

type RuntimeDeps = {
  openNavigation: (target: AppNavigation) => void | Promise<void>
  getAppVersion?: () => string
}

let runtimeDeps: RuntimeDeps | null = null
let status: McpSnapshot['status'] = 'stopped'
let lastError: string | null = null
let maintenanceTimer: ReturnType<typeof setInterval> | null = null
let initialized = false
let broadcastTimer: ReturnType<typeof setTimeout> | null = null

function bridgePath(): string {
  return join(__dirname, 'mcp-bridge.js')
}

function currentEndpoint(): string | null {
  const info = getMcpHttpInfo()
  if (info.endpoint) return info.endpoint
  const saved = Number(getMetaValue('http_port') || '')
  return Number.isInteger(saved) && saved > 0 ? `http://127.0.0.1:${saved}/mcp` : null
}

function currentPort(): number | null {
  const info = getMcpHttpInfo()
  if (info.port) return info.port
  const saved = Number(getMetaValue('http_port') || '')
  return Number.isInteger(saved) && saved > 0 ? saved : null
}

export function buildConnectionInfo(token: string): McpConnectionInfo {
  const endpoint = currentEndpoint()
  const port = currentPort()
  const path = bridgePath()
  const url = endpoint ?? 'http://127.0.0.1:<port>/mcp'
  const httpConfig = JSON.stringify(
    {
      mcpServers: {
        openmail: {
          type: 'http',
          url,
          headers: { Authorization: `Bearer ${token}` }
        }
      }
    },
    null,
    2
  )
  const stdioEnv: Record<string, string> = {
    ELECTRON_RUN_AS_NODE: '1',
    OPENMAIL_MCP_TOKEN: token
  }
  if (port) stdioEnv.OPENMAIL_MCP_PORT = String(port)
  else stdioEnv.OPENMAIL_MCP_URL = url
  const stdioConfig = JSON.stringify(
    {
      mcpServers: {
        openmail: {
          command: process.execPath,
          args: [path],
          env: stdioEnv
        }
      }
    },
    null,
    2
  )
  return {
    endpoint,
    httpConfig,
    stdioConfig,
    stdioCommand: process.execPath,
    bridgePath: path
  }
}

export function broadcastSnapshot(): void {
  if (broadcastTimer) return
  broadcastTimer = setTimeout(() => {
    broadcastTimer = null
    try {
      const snapshot = getMcpSnapshot()
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) win.webContents.send('mcp:changed', snapshot)
      }
    } catch (error) {
      console.error('[mcp] snapshot broadcast failed:', error)
    }
  }, 60)
  broadcastTimer.unref?.()
}

export function getMcpSnapshot(): McpSnapshot {
  const service = getServiceState()
  const info = getMcpHttpInfo()
  const clients = listClients()
  const approvals: McpApprovalView[] = listApprovalViews()
  const now = Date.now()
  return {
    service,
    status: !service.enabled
      ? 'stopped'
      : status === 'running' && info.endpoint
        ? 'running'
        : status === 'error'
          ? 'error'
          : status === 'starting'
            ? 'starting'
            : 'error',
    endpoint: service.enabled ? (info.endpoint ?? currentEndpoint()) : null,
    error: lastError,
    bridgePath: bridgePath(),
    activeConnections: info.activeSessions,
    activeTasks: listTaskViews(undefined, 200).filter(
      (t) => (t.status === 'running' || t.status === 'paused') && t.updatedAt > now - 60 * 60_000
    ),
    clients,
    approvals: approvals.sort((a, b) => {
      if (a.status === 'pending' && b.status !== 'pending') return -1
      if (a.status !== 'pending' && b.status === 'pending') return 1
      return b.createdAt - a.createdAt
    }),
    activity: listActivity().slice(0, 200),
    pendingCount: pendingApprovalCount() + clients.filter((c) => c.status === 'pending').length
  }
}

async function stopActiveTransports(reason: string): Promise<void> {
  setServiceState({ paused: reason === 'paused' })
  await stopMcpHttpServer()
  for (const client of listClients()) {
    clearSearchSessionsForClient(client.id)
  }
  clearExportSnapshots()
  cancelTasksForClient()
  const rows = getDb()
    .prepare(`SELECT id FROM mcp_approvals WHERE status IN ('pending', 'approved')`)
    .all() as { id: string }[]
  for (const row of rows) {
    setApprovalStatus(row.id, 'rejected', { decided: true, resultSummary: reason, error: reason })
  }
}

async function startHttpServer(): Promise<void> {
  if (!runtimeDeps) throw new Error('MCP runtime dependencies are not initialized')
  status = 'starting'
  lastError = null
  setMcpHttpServerHooks({
    deps: {
      getAppVersion: runtimeDeps.getAppVersion ?? (() => app.getVersion()),
      openNavigation: (target) => runtimeDeps?.openNavigation(target)
    },
    onActivity: () => broadcastSnapshot()
  })
  const preferred = Number(getMetaValue('http_port') || '') || undefined
  try {
    const result = await startMcpHttpServer(preferred)
    setServiceState({ enabled: true, paused: false })
    status = 'running'
    lastError = null
    if (result.port) {
      // Persisted for config generation while server runs (never auto-start enabled unless user turned it on).
      setServiceState({ enabled: true, paused: false })
      getDb()
        .prepare(
          'INSERT INTO mcp_meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
        )
        .run('http_port', String(result.port))
    }
  } catch (error) {
    status = 'error'
    lastError = error instanceof Error ? error.message : String(error)
    console.error('[mcp] failed to start HTTP server:', error)
    throw error
  }
}

export async function initMcpService(deps: RuntimeDeps): Promise<void> {
  runtimeDeps = deps
  const interruptedSends = recoverInterruptedDraftSends()
  if (interruptedSends > 0) {
    console.warn(
      `[mcp] marked ${interruptedSends} interrupted draft send(s) as unknown; automatic resend is blocked`
    )
  }
  setTaskChangeListener(() => broadcastSnapshot())
  registerApprovalRuntime({
    getTools: () => getToolCatalog(),
    onChanged: () => broadcastSnapshot(),
    openNavigation: (target) => {
      // Convert tool-opened routes (/settings/mcp?section=drafts, mailbox paths) to AppNavigation.
      const [pathname, query] = target.path.split('?')
      const appTarget: AppNavigation = { path: pathname }
      if (target.message) appTarget.message = target.message
      if (query) {
        const params = new URLSearchParams(query)
        if (params.get('section') === 'drafts') {
          appTarget.path = '/settings/mcp'
        }
      }
      return runtimeDeps?.openNavigation(appTarget)
    }
  })
  startMcpRuleEngine()

  if (!maintenanceTimer) {
    maintenanceTimer = setInterval(() => {
      void runMaintenance().catch((err) => console.error('[mcp] maintenance error:', err))
    }, 20_000)
    maintenanceTimer.unref?.()
  }

  const service = getServiceState()
  if (service.enabled) {
    try {
      await startHttpServer()
      // Restore paused flag if user had paused before quitting.
      setServiceState({ enabled: true, paused: service.paused })
    } catch {
      // status + lastError already set
    }
  } else {
    status = 'stopped'
  }
  initialized = true
  broadcastSnapshot()
}

async function runMaintenance(): Promise<void> {
  expirePendingApprovals()
  expireUndoRecords()
  const now = Date.now()
  const staleIds: string[] = []
  for (const client of listClients()) {
    if (
      client.status === 'revoked' ||
      client.status === 'expired' ||
      (client.expiresAt !== null && client.expiresAt <= now && client.status === 'active')
    ) {
      staleIds.push(client.id)
    }
  }
  for (const id of staleIds) {
    rejectAllPendingForClient(id, 'Client grant expired or was revoked')
    abortLiveTasksForClient(id, 'Client grant expired or was revoked')
    cancelTasksForClient(id, 'Client grant expired or was revoked')
    clearSearchSessionsForClient(id)
    clearExportSnapshotsForClient(id)
  }
  for (const id of getActiveMcpClientIds()) {
    const row = getClientRow(id)
    if (!row || clientStatusUnsafe(row)) {
      rejectAllPendingForClient(id, 'Client grant is no longer active')
      abortLiveTasksForClient(id, 'Client grant is no longer active')
      clearExportSnapshotsForClient(id)
      await disconnectMcpSessionsForClient(id)
    }
  }
  if (staleIds.length > 0) broadcastSnapshot()
}

function clientStatusUnsafe(row: NonNullable<ReturnType<typeof getClientRow>>): boolean {
  return clientStatus(row) !== 'active' && clientStatus(row) !== 'pending'
}

export async function stopMcpService(): Promise<void> {
  if (maintenanceTimer) clearInterval(maintenanceTimer)
  maintenanceTimer = null
  if (broadcastTimer) clearTimeout(broadcastTimer)
  broadcastTimer = null
  stopMcpRuleEngine()
  setTaskChangeListener(null)
  abortAllLiveTasks('MCP service stopped')
  clearExportSnapshots()
  await stopMcpHttpServer()
  status = 'stopped'
}

export async function setMcpEnabled(enabled: boolean): Promise<McpSnapshot> {
  if (enabled) {
    await startHttpServer()
  } else {
    setServiceState({ enabled: false, paused: false })
    await stopActiveTransports('MCP service disabled')
    status = 'stopped'
    lastError = null
  }
  broadcastSnapshot()
  return getMcpSnapshot()
}

export async function setMcpPaused(paused: boolean): Promise<McpSnapshot> {
  setServiceState({ paused })
  if (paused) {
    await disconnectMcpSessionsForClient()
    clearSearchSessionsForClient()
    clearExportSnapshots()
    cancelTasksForClient(undefined, 'MCP service paused by user')
    abortAllLiveTasks('MCP service paused by user')
    const rows = getDb()
      .prepare(`SELECT id FROM mcp_approvals WHERE status IN ('pending', 'approved')`)
      .all() as { id: string }[]
    for (const row of rows) {
      setApprovalStatus(row.id, 'rejected', {
        decided: true,
        resultSummary: 'MCP service paused by user',
        error: 'MCP service paused by user'
      })
    }
  } else if (getServiceState().enabled && !getMcpHttpInfo().endpoint) {
    await startHttpServer()
  }
  broadcastSnapshot()
  return getMcpSnapshot()
}

export async function testMcpConnection(): Promise<{ ok: boolean; detail: string }> {
  const info = getMcpHttpInfo()
  if (!info.endpoint || !info.port) {
    return { ok: false, detail: 'MCP service is not running. Turn on the service first.' }
  }
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 3000)
    try {
      const res = await fetch(`http://127.0.0.1:${info.port}/healthz`, {
        signal: controller.signal
      })
      if (!res.ok) return { ok: false, detail: `Health check returned HTTP ${res.status}` }
      const body = (await res.json()) as { ok?: boolean; state?: string }
      return {
        ok: Boolean(body.ok),
        detail: body.ok
          ? `Reachable on 127.0.0.1:${info.port} (${body.state ?? 'running'})`
          : 'Unexpected health response'
      }
    } finally {
      clearTimeout(timer)
    }
  } catch (error) {
    return { ok: false, detail: error instanceof Error ? error.message : String(error) }
  }
}

function validateName(name: unknown): string {
  const clean = String(name ?? '').trim()
  if (!clean || clean.length > 80) throw new Error('Client name must be 1-80 characters')
  return clean
}

function validatePreset(preset: unknown): McpPreset {
  if (
    preset === 'readonly' ||
    preset === 'organize' ||
    preset === 'communicate' ||
    preset === 'custom'
  ) {
    return preset
  }
  throw new Error('Invalid permission preset')
}

async function normalizeScopeAsync(
  accountIdsInput: unknown,
  foldersInput: unknown
): Promise<McpMailScope> {
  if (!Array.isArray(accountIdsInput)) throw new Error('accountIds must be an array')
  const existing = new Set((await accountsStore.list()).map((a) => a.id))
  const accountIds = [...new Set(accountIdsInput.map((id) => String(id)))].filter((id) =>
    existing.has(id)
  )
  if (accountIds.length === 0) throw new Error('Select at least one valid mail account to grant')
  const folders: Record<string, McpFolderScope> = {}
  const rawFolders = (foldersInput ?? {}) as Record<string, unknown>
  for (const id of accountIds) {
    const raw = rawFolders[id]
    if (Array.isArray(raw)) {
      folders[id] = [...new Set(raw.map((f) => String(f)).filter(Boolean))].slice(0, 500)
    } else {
      folders[id] = '*'
    }
  }
  return normalizeScope({ accountIds, folders })
}

export async function createMcpClient(input: McpCreateClientInput): Promise<McpClientSecret> {
  const name = validateName(input.name)
  const preset = validatePreset(input.preset)
  const scope = await normalizeScopeAsync(input.accountIds, input.folders)
  const daysRaw = input.expiresInDays
  const expiresAt =
    daysRaw === null
      ? null
      : (() => {
          const days = Number(daysRaw ?? 30)
          const bounded = Number.isFinite(days) ? Math.min(Math.max(days, 1), 365) : 30
          return Date.now() + bounded * 86_400_000
        })()
  const token = newToken()
  const permissions: McpPermissions = normalizePermissions(preset, input.permissions)
  const view = insertClient({ name, token, preset, permissions, scope, expiresAt })
  broadcastSnapshot()
  return { client: view, token, connection: buildConnectionInfo(token) }
}

export async function updateMcpClient(input: McpUpdateClientInput): Promise<McpClientView> {
  const currentRow = getClientRow(input.id)
  if (!currentRow) throw new Error('MCP client not found')
  const current = toClientView(currentRow)
  if (input.name !== undefined) validateName(input.name)
  const nextPreset = input.preset !== undefined ? validatePreset(input.preset) : current.preset
  let nextPermissions: McpPermissions | undefined
  if (input.permissions !== undefined) {
    const base =
      input.preset !== undefined && input.preset !== current.preset
        ? permissionsForPreset(nextPreset)
        : current.permissions
    nextPermissions = normalizePermissions(nextPreset, { ...base, ...input.permissions })
  } else if (input.preset !== undefined && input.preset !== current.preset) {
    nextPermissions = permissionsForPreset(nextPreset)
  }
  let nextScope: McpMailScope | undefined
  if (input.accountIds !== undefined || input.folders !== undefined) {
    nextScope = await normalizeScopeAsync(
      input.accountIds ?? current.scope.accountIds,
      input.folders ?? current.scope.folders
    )
  }
  let nextExpiresAt: number | null | undefined = input.expiresAt
  if (nextExpiresAt !== undefined && nextExpiresAt !== null) {
    const time = Number(nextExpiresAt)
    if (!Number.isFinite(time)) throw new Error('Invalid expiration timestamp')
    nextExpiresAt = Math.max(time, Date.now() + 60_000)
  }
  const updated = updateClientRow(input.id, input.expectedRevision, {
    name: input.name !== undefined ? validateName(input.name) : undefined,
    preset: input.preset,
    permissions: nextPermissions,
    scope: nextScope,
    expiresAt: nextExpiresAt
  })
  // Every authorization edit invalidates work approved under the previous grant revision.
  rejectAllPendingForClient(input.id, 'Client authorization changed; request approval again')
  abortLiveTasksForClient(input.id, 'Client authorization changed')
  cancelTasksForClient(input.id, 'Client authorization changed')
  await disconnectMcpSessionsForClient(input.id)
  clearSearchSessionsForClient(input.id)
  clearExportSnapshotsForClient(input.id)
  broadcastSnapshot()
  return updated
}

export async function approveMcpClient(id: string): Promise<McpClientView> {
  if (!getServiceState().enabled) {
    throw new Error('Enable the MCP service before approving a client')
  }
  const view = approveClientRow(id)
  broadcastSnapshot()
  return view
}

export async function revokeMcpClient(id: string): Promise<McpClientView> {
  const view = revokeClientRow(id)
  rejectAllPendingForClient(id, 'Client authorization was revoked by the user')
  abortLiveTasksForClient(id, 'Client grant revoked')
  cancelTasksForClient(id, 'Client authorization was revoked by the user')
  clearSearchSessionsForClient(id)
  clearExportSnapshotsForClient(id)
  await disconnectMcpSessionsForClient(id)
  broadcastSnapshot()
  return view
}

export async function deleteMcpClient(id: string): Promise<void> {
  const row = getClientRow(id)
  if (!row) throw new Error('MCP client not found')
  const status = clientStatus(row)
  if (status !== 'revoked' && status !== 'expired') {
    throw new Error('Revoke or wait for this MCP client to expire before deleting it')
  }
  rejectAllPendingForClient(id, 'Client authorization was deleted by the user')
  abortLiveTasksForClient(id, 'Client grant deleted')
  cancelTasksForClient(id, 'Client authorization was deleted by the user')
  clearSearchSessionsForClient(id)
  clearExportSnapshotsForClient(id)
  await disconnectMcpSessionsForClient(id)
  deleteClientRow(id)
  broadcastSnapshot()
}

export async function rotateMcpClient(id: string): Promise<McpClientSecret> {
  const token = newToken()
  rotateClientToken(id, token)
  rejectAllPendingForClient(id, 'Client credentials were rotated')
  abortLiveTasksForClient(id, 'Client credentials were rotated')
  cancelTasksForClient(id, 'Client credentials were rotated')
  clearSearchSessionsForClient(id)
  clearExportSnapshotsForClient(id)
  await disconnectMcpSessionsForClient(id)
  const row = getClientRow(id)
  if (!row) throw new Error('MCP client not found')
  broadcastSnapshot()
  return { client: toClientView(row), token, connection: buildConnectionInfo(token) }
}

export async function respondMcpApproval(
  id: string,
  decision: McpApprovalDecision,
  selectedItemIds?: string[]
): Promise<McpApprovalView> {
  const view = await respondToApproval(id, decision, selectedItemIds)
  broadcastSnapshot()
  return view
}

export async function undoMcpFromUi(undoId: string): Promise<{ ok: boolean; message: string }> {
  const result = await undoById(undoId)
  broadcastSnapshot()
  return result
}

export function clearMcpActivity(): McpSnapshot {
  clearActivity()
  broadcastSnapshot()
  return getMcpSnapshot()
}

export function openMcpTarget(target: Parameters<McpApi['openTarget']>[0]): Promise<void> | void {
  const open = runtimeDeps?.openNavigation
  if (!open) return
  if (target.kind === 'message') {
    if (!target.accountId || target.uid === undefined || target.uidValidity === undefined) return
    const folder = target.folder || 'inbox'
    const path = folder.startsWith('mailbox:')
      ? `/mailbox/${encodeURIComponent(target.accountId)}/${encodeURIComponent(folder.slice('mailbox:'.length))}`
      : folder === 'inbox'
        ? '/mail/inbox'
        : `/mail/${encodeURIComponent(folder)}`
    return open({
      path,
      message: { accountId: target.accountId, uid: target.uid, uidValidity: target.uidValidity }
    })
  }
  if (target.kind === 'board' && target.id) {
    return open({ path: `/boards/${encodeURIComponent(target.id)}` })
  }
  if (target.kind === 'draft') {
    const params = new URLSearchParams({ section: 'drafts' })
    if (target.id) params.set('draftId', target.id)
    return open({ path: `/settings/mcp?${params.toString()}` })
  }
  return open({ path: target.id === 'accounts' ? '/settings/accounts' : '/settings/mcp' })
}

export async function mcpUiListAccounts(): Promise<
  { id: string; email: string; label: string | null; provider: string }[]
> {
  const list = await accountsStore.list()
  return list.map((a) => ({ id: a.id, email: a.email, label: a.label, provider: a.provider }))
}

export async function mcpUiListFolderOptions(
  accountId: string
): Promise<{ folder: string; name: string; path: string }[]> {
  const rows = getDb()
    .prepare(
      `SELECT path, name, special_use, delimiter FROM mailboxes WHERE account_id = ? ORDER BY position ASC, name ASC`
    )
    .all(accountId) as {
    path: string
    name: string
    special_use: string | null
    delimiter: string
  }[]
  const out = rows.map((row) => ({
    folder: mailboxFolderId({ path: row.path, specialUse: row.special_use, flags: [] }),
    name: row.name || row.path,
    path: row.path
  }))
  if (!out.some((entry) => entry.folder === 'inbox')) {
    out.unshift({ folder: 'inbox', name: 'Inbox', path: 'INBOX' })
  }
  return out
}

export function mcpUiListDrafts() {
  return listStoredDrafts()
}

function cleanUiAddresses(list: EmailAddress[] | undefined): EmailAddress[] | undefined {
  if (!list) return undefined
  if (!Array.isArray(list)) throw new Error('Recipients must be a list')
  return list.map((item) => {
    const address = String(item?.address ?? '')
      .trim()
      .replace(/[\r\n<>]/g, '')
    if (!address?.includes('@') || /\s/.test(address)) {
      throw new Error(`Invalid recipient address: ${item?.address ?? ''}`)
    }
    return {
      address,
      name: item?.name
        ? String(item.name)
            .replace(/[\r\n]/g, ' ')
            .trim()
        : null
    }
  })
}

export function mcpUiUpdateDraft(
  id: string,
  expectedRevision: number,
  patch: {
    to?: EmailAddress[]
    cc?: EmailAddress[]
    bcc?: EmailAddress[]
    subject?: string
    bodyText?: string
    bodyHtml?: string | null
  }
) {
  return updateDraft(id, expectedRevision, {
    to: cleanUiAddresses(patch.to),
    cc: cleanUiAddresses(patch.cc),
    bcc: cleanUiAddresses(patch.bcc),
    subject: patch.subject !== undefined ? String(patch.subject).slice(0, 998) : undefined,
    bodyText: patch.bodyText !== undefined ? String(patch.bodyText) : undefined,
    bodyHtml: patch.bodyHtml
  })
}

export async function mcpUiSendDraft(
  id: string,
  expectedRevision: number
): Promise<{ status: 'sent' | 'unknown' | 'failed'; detail: string; messageId?: string }> {
  const current = getDraft(id)
  if (!current) throw new Error('Draft not found')
  if (current.status !== 'draft')
    throw new Error(`Draft cannot be sent from status "${current.status}"`)
  if (current.revision !== expectedRevision) throw new Error('Draft changed; reload before sending')
  if (current.to.length + current.cc.length + current.bcc.length === 0) {
    throw new Error('Draft has no recipients')
  }
  const accounts = await accountsStore.list()
  const account = accounts.find((a) => a.id === current.accountId)
  if (!account) throw new Error('Sender account no longer exists')
  const hash = frozenDraftHash(current)
  const messageId = deliveryMessageIdFor(current.id, hash)
  const claimed = claimDraftForSending(current.id, current.revision, messageId)
  if (!claimed) throw new Error('Draft is already being sent or was modified')
  broadcastSnapshot()
  const { addActivity } = await import('./mcp-store')
  try {
    const result = await deliverStoredDraft(account, claimed, { expectedSignatureHash: hash })
    addActivity({
      clientId: null,
      clientName: 'OpenMail user (MCP settings)',
      tool: 'ui:sendDraft',
      summary: result.detail,
      status: result.status === 'sent' ? 'ok' : result.status === 'unknown' ? 'unknown' : 'failed',
      accountIds: [account.id],
      itemCount: 1
    })
    broadcastSnapshot()
    return { status: result.status, detail: result.detail, messageId: result.messageId }
  } catch (error) {
    const refreshed = getDraft(id)
    const detail = error instanceof Error ? error.message : String(error)
    addActivity({
      clientId: null,
      clientName: 'OpenMail user (MCP settings)',
      tool: 'ui:sendDraft',
      summary: detail,
      status: refreshed?.status === 'unknown' ? 'unknown' : 'failed',
      accountIds: [account.id],
      itemCount: 1
    })
    broadcastSnapshot()
    if (refreshed?.status === 'unknown') {
      return { status: 'unknown', detail: refreshed.statusDetail || detail, messageId }
    }
    return { status: 'failed', detail }
  }
}

export function mcpUiListRules(): McpRuleView[] {
  return listAutomationRules() as unknown as McpRuleView[]
}

export async function mcpUiManageRule(input: {
  action: 'setEnabled' | 'rollback' | 'delete'
  id: string
  expectedRevision?: number
  enabled?: boolean
}): Promise<{ ok: boolean; rule?: McpRuleView; undoId?: string | null; message: string }> {
  try {
    const { addActivity } = await import('./mcp-store')
    const before = getAutomationRule(input.id)
    if (!before) throw new Error('Rule not found')
    if (input.expectedRevision !== undefined && before.revision !== input.expectedRevision) {
      throw new Error('Rule changed; refresh and retry')
    }
    let updated: AutomationRule | null = null
    let undoEntry: Record<string, unknown> | null = null
    let undoLabel = ''
    if (input.action === 'setEnabled') {
      updated = setAutomationRuleEnabled(
        input.id,
        Boolean(input.enabled),
        input.expectedRevision ?? before.revision
      )
      undoEntry = { type: 'ruleSnapshot', previous: before, expectedRevision: updated.revision }
      undoLabel = 'Undo rule enable/disable'
    } else if (input.action === 'rollback') {
      updated = rollbackAutomationRule(input.id, input.expectedRevision ?? before.revision)
      undoEntry = { type: 'ruleSnapshot', previous: before, expectedRevision: updated.revision }
      undoLabel = 'Undo rule rollback'
    } else {
      deleteAutomationRule(input.id, input.expectedRevision ?? before.revision)
      undoEntry = { type: 'ruleSnapshot', deleted: before, expectedRevision: before.revision }
      undoLabel = 'Restore deleted rule'
    }
    const undoId = undoEntry
      ? saveUndoRecord({ clientId: 'ui', label: undoLabel, entries: [undoEntry] }).id
      : null
    addActivity({
      clientId: null,
      clientName: 'OpenMail user (MCP settings)',
      tool: `ui:rules.${input.action}`,
      summary: `${input.action} rule ${updated?.name ?? before.name}`,
      status: 'ok',
      accountIds: updated?.accountIds ?? before.accountIds,
      undoId,
      itemCount: 1
    })
    broadcastSnapshot()
    return {
      ok: true,
      rule: (updated ?? undefined) as unknown as McpRuleView | undefined,
      undoId,
      message: `${input.action} succeeded`
    }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
}

export function mcpUiListPanelProposals(): (McpPanelProposalView & { clientName: string })[] {
  return listPanelProposalInbox() as unknown as (McpPanelProposalView & { clientName: string })[]
}

export function mcpUiRespondPanelProposal(
  id: string,
  decision: 'approve' | 'reject'
): McpPanelProposalView {
  const result = setPanelProposalStatus(id, decision === 'approve' ? 'approved' : 'rejected')
  broadcastSnapshot()
  return result as unknown as McpPanelProposalView
}

export function _debugInitialized(): boolean {
  return initialized
}

export { getApprovalRecord, toApprovalView }

export function mcpUiControlTask(id: string, action: 'pause' | 'resume' | 'cancel'): McpTaskView {
  const task = controlTrackedTask(id, undefined, action, `User ${action}d from OpenMail Settings`)
  broadcastSnapshot()
  return task
}
