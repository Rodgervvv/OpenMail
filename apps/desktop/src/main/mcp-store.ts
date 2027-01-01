import { createHash, randomBytes, randomUUID } from 'node:crypto'
import {
  MCP_CAPABILITIES,
  type McpActivityView,
  type McpApprovalStatus,
  type McpApprovalView,
  type McpCapability,
  type McpClientStatus,
  type McpClientView,
  type McpMailScope,
  type McpPermissionMode,
  type McpPermissions,
  type McpPreset,
  type McpTaskStatus,
  type McpTaskView,
  permissionsForPreset
} from '../shared/mcp'
import { getDb } from './db'

export type ClientRow = {
  id: string
  name: string
  token_hash: string
  preset: McpPreset
  grant_json: string
  scope_json: string
  created_at_ms: number
  approved_at_ms: number | null
  expires_at_ms: number | null
  revoked_at_ms: number | null
  last_used_at_ms: number | null
  revision: number
}

let taskChangeListener: (() => void) | null = null
export function setTaskChangeListener(listener: (() => void) | null): void {
  taskChangeListener = listener
}

type ApprovalRow = {
  id: string
  client_id: string
  client_revision: number
  tool: string
  capability: McpCapability
  kind: 'read' | 'action'
  input_hash: string
  input_json: string
  preview_json: string
  items_json: string | null
  status: McpApprovalStatus
  created_at_ms: number
  expires_at_ms: number
  decided_at_ms: number | null
  result_summary: string | null
  result_json: string | null
  error_text: string | null
  undo_id: string | null
  activity_id: string | null
  selected_item_ids_json: string | null
}

export type ApprovalRecord = Omit<McpApprovalView, 'clientName' | 'items' | 'title' | 'summary'> & {
  clientRevision: number
  decidedAt: number | null
  inputHash: string
  input: unknown
  items: McpApprovalView['items']
  activityId: string | null
  result: unknown
  selectedItemIds: string[] | null
}

export type UndoRecord = {
  id: string
  clientId: string
  label: string
  createdAt: number
  expiresAt: number
  status: 'available' | 'undone' | 'expired' | 'conflict'
  entries: unknown[]
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

export function newToken(): string {
  return `om_${randomBytes(32).toString('base64url')}`
}

export function hashInput(input: unknown): string {
  return createHash('sha256').update(stableStringify(input)).digest('hex')
}

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const record = value as Record<string, unknown>
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
    .join(',')}}`
}

export function normalizePermissions(
  preset: McpPreset,
  override?: Partial<McpPermissions>
): McpPermissions {
  const base = permissionsForPreset(preset)
  for (const capability of MCP_CAPABILITIES) {
    const mode = override?.[capability]
    if (mode === 'deny' || mode === 'ask' || mode === 'allow') base[capability] = mode
  }
  return base
}

export function normalizeScope(scope: McpMailScope): McpMailScope {
  const accountIds = [...new Set(scope.accountIds.filter((id) => typeof id === 'string' && id))]
  const folders: McpMailScope['folders'] = {}
  for (const id of accountIds) {
    const access = scope.folders[id]
    folders[id] = access === '*' || !Array.isArray(access) ? '*' : [...new Set(access)]
  }
  return { accountIds, folders }
}

function parsePermissions(preset: McpPreset, raw: string): McpPermissions {
  try {
    return normalizePermissions(preset, JSON.parse(raw) as Partial<McpPermissions>)
  } catch {
    return normalizePermissions(preset)
  }
}

function parseScope(raw: string): McpMailScope {
  try {
    return normalizeScope(JSON.parse(raw) as McpMailScope)
  } catch {
    return { accountIds: [], folders: {} }
  }
}

export function clientStatus(row: ClientRow, now = Date.now()): McpClientStatus {
  if (row.revoked_at_ms !== null) return 'revoked'
  if (row.approved_at_ms === null) return 'pending'
  if (row.expires_at_ms !== null && row.expires_at_ms <= now) return 'expired'
  return 'active'
}

export function toClientView(row: ClientRow): McpClientView {
  return {
    id: row.id,
    name: row.name,
    preset: row.preset,
    permissions: parsePermissions(row.preset, row.grant_json),
    scope: parseScope(row.scope_json),
    status: clientStatus(row),
    createdAt: row.created_at_ms,
    approvedAt: row.approved_at_ms,
    expiresAt: row.expires_at_ms,
    revokedAt: row.revoked_at_ms,
    lastUsedAt: row.last_used_at_ms,
    revision: row.revision
  }
}

export function getServiceState(): { enabled: boolean; paused: boolean } {
  const row = getDb().prepare('SELECT enabled, paused FROM mcp_service WHERE id = 1').get() as
    | { enabled: number; paused: number }
    | undefined
  return { enabled: row?.enabled === 1, paused: row?.paused === 1 }
}

export function setServiceState(next: { enabled?: boolean; paused?: boolean }): void {
  const current = getServiceState()
  getDb()
    .prepare('UPDATE mcp_service SET enabled = ?, paused = ? WHERE id = 1')
    .run((next.enabled ?? current.enabled) ? 1 : 0, (next.paused ?? current.paused) ? 1 : 0)
}

export function getMetaValue(key: string): string | null {
  const row = getDb().prepare('SELECT value FROM mcp_meta WHERE key = ?').get(key) as
    | { value: string }
    | undefined
  return row?.value ?? null
}

export function setMetaValue(key: string, value: string): void {
  getDb()
    .prepare(
      'INSERT INTO mcp_meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    )
    .run(key, value)
}

export function listClients(): McpClientView[] {
  const rows = getDb()
    .prepare('SELECT * FROM mcp_clients ORDER BY created_at_ms DESC')
    .all() as ClientRow[]
  return rows.map(toClientView)
}

export function getClientRow(id: string): ClientRow | null {
  return (
    (getDb().prepare('SELECT * FROM mcp_clients WHERE id = ?').get(id) as ClientRow | undefined) ??
    null
  )
}

export function authenticateToken(token: string): ClientRow | null {
  if (!token || token.length > 200) return null
  return (
    (getDb().prepare('SELECT * FROM mcp_clients WHERE token_hash = ?').get(hashToken(token)) as
      | ClientRow
      | undefined) ?? null
  )
}

export function touchClient(id: string): void {
  getDb().prepare('UPDATE mcp_clients SET last_used_at_ms = ? WHERE id = ?').run(Date.now(), id)
}

export function insertClient(input: {
  id?: string
  name: string
  token: string
  preset: McpPreset
  permissions: McpPermissions
  scope: McpMailScope
  expiresAt: number | null
}): McpClientView {
  const id = input.id ?? randomUUID()
  getDb()
    .prepare(
      `INSERT INTO mcp_clients
        (id, name, token_hash, preset, grant_json, scope_json, created_at_ms,
         approved_at_ms, expires_at_ms, revoked_at_ms, last_used_at_ms, revision)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL, NULL, 1)`
    )
    .run(
      id,
      input.name,
      hashToken(input.token),
      input.preset,
      JSON.stringify(input.permissions),
      JSON.stringify(normalizeScope(input.scope)),
      Date.now(),
      input.expiresAt
    )
  return toClientView(getClientRow(id) as ClientRow)
}

export function updateClientRow(
  id: string,
  expectedRevision: number,
  patch: {
    name?: string
    preset?: McpPreset
    permissions?: McpPermissions
    scope?: McpMailScope
    expiresAt?: number | null
  }
): McpClientView {
  const row = getClientRow(id)
  if (!row) throw new Error('MCP client not found')
  if (row.revision !== expectedRevision) throw new Error('MCP client changed; refresh and retry')
  const preset = patch.preset ?? row.preset
  const permissions = patch.permissions ?? parsePermissions(preset, row.grant_json)
  const scope = patch.scope ? normalizeScope(patch.scope) : parseScope(row.scope_json)
  getDb()
    .prepare(
      `UPDATE mcp_clients SET name = ?, preset = ?, grant_json = ?, scope_json = ?,
         expires_at_ms = ?, revision = revision + 1 WHERE id = ? AND revision = ?`
    )
    .run(
      patch.name ?? row.name,
      preset,
      JSON.stringify(permissions),
      JSON.stringify(scope),
      patch.expiresAt !== undefined ? patch.expiresAt : row.expires_at_ms,
      id,
      expectedRevision
    )
  const updated = getClientRow(id)
  if (!updated) throw new Error('MCP client not found')
  return toClientView(updated)
}

export function approveClientRow(id: string): McpClientView {
  const row = getClientRow(id)
  if (!row) throw new Error('MCP client not found')
  if (row.revoked_at_ms !== null) throw new Error('Revoked MCP clients cannot be approved')
  getDb()
    .prepare(
      `UPDATE mcp_clients SET approved_at_ms = COALESCE(approved_at_ms, ?),
         revision = revision + 1 WHERE id = ?`
    )
    .run(Date.now(), id)
  return toClientView(getClientRow(id) as ClientRow)
}

export function revokeClientRow(id: string): McpClientView {
  const row = getClientRow(id)
  if (!row) throw new Error('MCP client not found')
  getDb()
    .prepare(
      `UPDATE mcp_clients SET revoked_at_ms = COALESCE(revoked_at_ms, ?),
         revision = revision + 1 WHERE id = ?`
    )
    .run(Date.now(), id)
  return toClientView(getClientRow(id) as ClientRow)
}

export function rotateClientToken(id: string, token: string): void {
  const result = getDb()
    .prepare(
      `UPDATE mcp_clients SET token_hash = ?, revision = revision + 1
       WHERE id = ? AND revoked_at_ms IS NULL`
    )
    .run(hashToken(token), id)
  if (result.changes === 0) throw new Error('MCP client not found or revoked')
}

/**
 * Permanently remove a terminal authorization record. Activity keeps its
 * denormalized client name for audit, while transient client-owned records are
 * deleted in the same transaction so deleted grants cannot accumulate hidden
 * approval payloads, task results, or idempotency responses.
 */
export function deleteClientRow(id: string): void {
  const row = getClientRow(id)
  if (!row) throw new Error('MCP client not found')
  const status = clientStatus(row)
  if (status !== 'revoked' && status !== 'expired') {
    throw new Error('Revoke or wait for this MCP client to expire before deleting it')
  }
  const db = getDb()
  db.transaction(() => {
    db.prepare('DELETE FROM mcp_approvals WHERE client_id = ?').run(id)
    db.prepare('DELETE FROM mcp_tasks WHERE client_id = ?').run(id)
    db.prepare('DELETE FROM mcp_idempotency WHERE client_id = ?').run(id)
    db.prepare('DELETE FROM mcp_clients WHERE id = ?').run(id)
  })()
}

function approvalFromRow(row: ApprovalRow): ApprovalRecord {
  return {
    id: row.id,
    clientId: row.client_id,
    clientRevision: row.client_revision,
    tool: row.tool,
    capability: row.capability,
    kind: row.kind,
    inputHash: row.input_hash,
    input: safeJson(row.input_json),
    preview: safeJson(row.preview_json),
    items: row.items_json ? (safeJson(row.items_json) as McpApprovalView['items']) : null,
    createdAt: row.created_at_ms,
    expiresAt: row.expires_at_ms,
    status: row.status,
    decidedAt: row.decided_at_ms,
    resultSummary: row.result_summary,
    result: row.result_json ? safeJson(row.result_json) : null,
    error: row.error_text,
    undoId: row.undo_id,
    activityId: row.activity_id,
    selectedItemIds: row.selected_item_ids_json
      ? (safeJson(row.selected_item_ids_json) as string[])
      : null
  }
}

function safeJson(raw: string): unknown {
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

export function createApprovalRecord(params: {
  clientId: string
  tool: string
  capability: McpCapability
  kind: 'read' | 'action'
  inputHash: string
  input: unknown
  preview: unknown
  items?: McpApprovalView['items']
  activityId?: string
  ttlMs?: number
}): ApprovalRecord {
  const id = randomUUID()
  const now = Date.now()
  const ttl = params.ttlMs ?? 15 * 60_000
  const client = getClientRow(params.clientId)
  if (!client) throw new Error('MCP client not found')
  getDb()
    .prepare(
      `INSERT INTO mcp_approvals
        (id, client_id, client_revision, tool, capability, kind, input_hash, input_json, preview_json, items_json,
         status, created_at_ms, expires_at_ms, activity_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`
    )
    .run(
      id,
      params.clientId,
      client.revision,
      params.tool,
      params.capability,
      params.kind,
      params.inputHash,
      JSON.stringify(params.input ?? null),
      JSON.stringify(params.preview ?? null),
      params.items ? JSON.stringify(params.items) : null,
      now,
      now + ttl,
      params.activityId ?? null
    )
  return getApprovalRecord(id) as ApprovalRecord
}

export function getApprovalRecord(id: string): ApprovalRecord | null {
  expirePendingApprovals()
  const row = getDb().prepare('SELECT * FROM mcp_approvals WHERE id = ?').get(id) as
    | ApprovalRow
    | undefined
  return row ? approvalFromRow(row) : null
}

export function listApprovalRecords(): ApprovalRecord[] {
  expirePendingApprovals()
  return (
    getDb()
      .prepare('SELECT * FROM mcp_approvals ORDER BY created_at_ms DESC LIMIT 200')
      .all() as ApprovalRow[]
  ).map(approvalFromRow)
}

export function expirePendingApprovals(): number {
  return getDb()
    .prepare(
      `UPDATE mcp_approvals SET status = 'expired'
       WHERE status = 'pending' AND expires_at_ms <= ?`
    )
    .run(Date.now()).changes
}

export function setApprovalStatus(
  id: string,
  status: McpApprovalStatus,
  fields: {
    resultSummary?: string | null
    result?: unknown
    error?: string | null
    undoId?: string | null
    decided?: boolean
    selectedItemIds?: string[] | null
  } = {}
): ApprovalRecord {
  const row = getApprovalRecord(id)
  if (!row) throw new Error('Approval not found')
  getDb()
    .prepare(
      `UPDATE mcp_approvals SET status = ?, result_summary = ?, error_text = ?,
         result_json = ?, undo_id = ?, selected_item_ids_json = ?,
         decided_at_ms = CASE WHEN ? = 1 THEN COALESCE(decided_at_ms, ?) ELSE decided_at_ms END
       WHERE id = ?`
    )
    .run(
      status,
      fields.resultSummary !== undefined ? fields.resultSummary : row.resultSummary,
      fields.error !== undefined ? fields.error : row.error,
      fields.result !== undefined
        ? JSON.stringify(fields.result)
        : row.result === null
          ? null
          : JSON.stringify(row.result),
      fields.undoId !== undefined ? fields.undoId : row.undoId,
      fields.selectedItemIds !== undefined
        ? fields.selectedItemIds === null
          ? null
          : JSON.stringify(fields.selectedItemIds)
        : row.selectedItemIds === null
          ? null
          : JSON.stringify(row.selectedItemIds),
      fields.decided ? 1 : 0,
      Date.now(),
      id
    )
  return getApprovalRecord(id) as ApprovalRecord
}

/** Atomically claim a read approval exactly once. */
export function consumeReadApproval(id: string, inputHash: string, clientId: string): boolean {
  const changed = getDb()
    .prepare(
      `UPDATE mcp_approvals SET status = 'executing'
       WHERE id = ? AND client_id = ? AND input_hash = ? AND kind = 'read'
         AND status = 'approved' AND expires_at_ms > ?
         AND client_revision = (SELECT revision FROM mcp_clients WHERE id = ?)`
    )
    .run(id, clientId, inputHash, Date.now(), clientId).changes
  return changed === 1
}

export function completeReadApproval(id: string, result: unknown, summary: string): void {
  setApprovalStatus(id, 'completed', { result, resultSummary: summary })
}

export function failApprovalExecution(id: string, error: unknown, unknown = false): void {
  const message = error instanceof Error ? error.message : String(error)
  setApprovalStatus(id, unknown ? 'unknown' : 'failed', { error: message })
}

export function claimApprovedAction(
  id: string,
  clientId: string,
  inputHash: string
): ApprovalRecord {
  const changed = getDb()
    .prepare(
      `UPDATE mcp_approvals SET status = 'executing'
       WHERE id = ? AND client_id = ? AND input_hash = ? AND kind = 'action'
         AND status = 'approved' AND expires_at_ms > ?
         AND client_revision = (SELECT revision FROM mcp_clients WHERE id = ?)`
    )
    .run(id, clientId, inputHash, Date.now(), clientId).changes
  if (changed !== 1) {
    const existing = getApprovalRecord(id)
    if (
      existing?.status === 'completed' ||
      existing?.status === 'failed' ||
      existing?.status === 'unknown'
    ) {
      return existing
    }
    throw new Error('Approval is not active, already used, expired, or belongs to another client')
  }
  return getApprovalRecord(id) as ApprovalRecord
}

export function addActivity(entry: {
  clientId: string | null
  clientName: string
  tool: string
  summary: string
  status: McpActivityView['status']
  accountIds?: string[]
  undoId?: string | null
  capability?: McpCapability
  itemCount?: number
}): string {
  const id = randomUUID()
  getDb()
    .prepare(
      `INSERT INTO mcp_activity
        (id, at_ms, client_id, client_name, tool, summary, status, account_ids_json, undo_id, capability, item_count)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      id,
      Date.now(),
      entry.clientId,
      entry.clientName,
      entry.tool,
      entry.summary.slice(0, 500),
      entry.status,
      JSON.stringify([...new Set(entry.accountIds ?? [])]),
      entry.undoId ?? null,
      entry.capability ?? null,
      entry.itemCount ?? 0
    )
  getDb()
    .prepare(
      `DELETE FROM mcp_activity WHERE id IN (
         SELECT id FROM mcp_activity ORDER BY at_ms DESC LIMIT -1 OFFSET 1000
       )`
    )
    .run()
  return id
}

export function updateActivityUndo(id: string, status: McpActivityView['status']): void {
  getDb().prepare('UPDATE mcp_activity SET status = ? WHERE id = ?').run(status, id)
}

export function listActivity(filter?: {
  clientId?: string
  accountId?: string
}): McpActivityView[] {
  const now = Date.now()
  expireUndoRecords(now)
  const rows = getDb()
    .prepare('SELECT * FROM mcp_activity ORDER BY at_ms DESC LIMIT 200')
    .all() as {
    id: string
    at_ms: number
    client_id: string | null
    client_name: string
    tool: string
    summary: string
    status: McpActivityView['status']
    account_ids_json: string
    undo_id: string | null
  }[]
  const undo = new Map(listUndoRecords(now).map((record) => [record.id, record]))
  return rows
    .map((row) => {
      const record = row.undo_id ? undo.get(row.undo_id) : undefined
      return {
        id: row.id,
        at: row.at_ms,
        clientId: row.client_id,
        clientName: row.client_name,
        tool: row.tool,
        summary: row.summary,
        status: row.status,
        accountIds: safeParseArray(row.account_ids_json),
        undoId: row.undo_id,
        undoable: record?.status === 'available',
        undoExpiresAt: record?.expiresAt ?? null
      }
    })
    .filter((entry) => !filter?.clientId || entry.clientId === filter.clientId)
    .filter((entry) => !filter?.accountId || entry.accountIds.includes(filter.accountId))
}

export function updateActivitySummary(
  id: string,
  summary: string,
  status?: McpActivityView['status']
): void {
  getDb()
    .prepare('UPDATE mcp_activity SET summary = ?, status = COALESCE(?, status) WHERE id = ?')
    .run(summary.slice(0, 500), status ?? null, id)
}

function safeParseArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string')
      : []
  } catch {
    return []
  }
}

export function clearActivity(): void {
  // Undo records remain available even after the visible audit rows are cleared.
  getDb().prepare('DELETE FROM mcp_activity').run()
}

export function saveUndoRecord(params: {
  clientId: string
  label: string
  entries: unknown[]
  ttlMs?: number
}): UndoRecord {
  const now = Date.now()
  const record: UndoRecord = {
    id: randomUUID(),
    clientId: params.clientId,
    label: params.label,
    createdAt: now,
    expiresAt: now + (params.ttlMs ?? 24 * 60 * 60_000),
    status: 'available',
    entries: params.entries
  }
  getDb()
    .prepare(
      `INSERT INTO mcp_undo (id, client_id, label, created_at_ms, expires_at_ms, status, entries_json)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      record.id,
      record.clientId,
      record.label,
      record.createdAt,
      record.expiresAt,
      record.status,
      JSON.stringify(record.entries)
    )
  return record
}

function undoFromRow(row: {
  id: string
  client_id: string
  label: string
  created_at_ms: number
  expires_at_ms: number
  status: UndoRecord['status']
  entries_json: string
}): UndoRecord {
  return {
    id: row.id,
    clientId: row.client_id,
    label: row.label,
    createdAt: row.created_at_ms,
    expiresAt: row.expires_at_ms,
    status: row.status,
    entries: Array.isArray(safeJson(row.entries_json))
      ? (safeJson(row.entries_json) as unknown[])
      : []
  }
}

export function getUndoRecord(id: string): UndoRecord | null {
  expireUndoRecords()
  const row = getDb().prepare('SELECT * FROM mcp_undo WHERE id = ?').get(id) as
    | Parameters<typeof undoFromRow>[0]
    | undefined
  return row ? undoFromRow(row) : null
}

export function listUndoRecords(now = Date.now()): UndoRecord[] {
  void now
  const rows = getDb().prepare('SELECT * FROM mcp_undo').all() as Parameters<
    typeof undoFromRow
  >[0][]
  return rows.map(undoFromRow)
}

export function setUndoStatus(id: string, status: UndoRecord['status']): void {
  getDb().prepare('UPDATE mcp_undo SET status = ? WHERE id = ?').run(status, id)
}

export function expireUndoRecords(now = Date.now()): void {
  getDb()
    .prepare(
      `UPDATE mcp_undo SET status = 'expired'
       WHERE status = 'available' AND expires_at_ms <= ?`
    )
    .run(now)
  getDb()
    .prepare(`DELETE FROM mcp_undo WHERE expires_at_ms < ?`)
    .run(now - 7 * 24 * 60 * 60_000)
}

export function getIdempotentResponse(
  clientId: string,
  requestKey: string,
  tool: string,
  inputHash: string
): unknown | null {
  const row = getDb()
    .prepare(
      `SELECT tool, input_hash, response_json FROM mcp_idempotency
       WHERE client_id = ? AND request_key = ?`
    )
    .get(clientId, requestKey) as
    | { tool: string; input_hash: string; response_json: string }
    | undefined
  if (!row) return null
  if (row.tool !== tool || row.input_hash !== inputHash) {
    throw new Error('requestId was already used for a different operation')
  }
  return safeJson(row.response_json)
}

export function saveIdempotentResponse(
  clientId: string,
  requestKey: string,
  tool: string,
  inputHash: string,
  response: unknown
): void {
  getDb()
    .prepare(
      `INSERT INTO mcp_idempotency
        (client_id, request_key, tool, input_hash, response_json, created_at_ms)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(client_id, request_key) DO NOTHING`
    )
    .run(clientId, requestKey, tool, inputHash, JSON.stringify(response), Date.now())
}

export function approvalPermission(grant: McpPermissions, cap: McpCapability): McpPermissionMode {
  return grant[cap] ?? 'deny'
}

export function updateActivityResult(
  id: string,
  status: McpActivityView['status'],
  options: { undoId?: string | null; summary?: string } = {}
): void {
  getDb()
    .prepare(
      'UPDATE mcp_activity SET status = ?, undo_id = COALESCE(?, undo_id), summary = COALESCE(?, summary) WHERE id = ?'
    )
    .run(status, options.undoId ?? null, options.summary ?? null, id)
}

export function rejectPendingApprovalsForClient(clientId: string, reason: string): void {
  getDb()
    .prepare(
      `UPDATE mcp_approvals SET status = 'rejected', error_text = ?, decided_at_ms = ? WHERE client_id = ? AND status IN ('pending', 'approved')`
    )
    .run(reason.slice(0, 300), Date.now(), clientId)
}

export function cancelTasksForClient(
  clientId?: string,
  message = 'Cancelled because authorization or service state changed'
): number {
  const result = getDb()
    .prepare(
      `UPDATE mcp_tasks SET status = 'cancelled', message = ?, updated_at_ms = ?
       WHERE status IN ('running', 'paused') ${clientId ? 'AND client_id = ?' : ''}`
    )
    .run(...(clientId ? [message, Date.now(), clientId] : [message, Date.now()]))
  return Number(result.changes)
}

export function recentActivityCount(
  clientId: string,
  capability: McpCapability,
  sinceMs: number
): number {
  const row = getDb()
    .prepare(
      `SELECT COALESCE(SUM(item_count), COUNT(*)) AS count
       FROM mcp_activity
       WHERE client_id = ? AND capability = ? AND status IN ('ok', 'unknown') AND at_ms >= ?`
    )
    .get(clientId, capability, sinceMs) as { count: number }
  return Number(row.count)
}

export function upsertTaskView(task: McpTaskView): McpTaskView {
  getDb()
    .prepare(
      `INSERT INTO mcp_tasks
        (id, client_id, tool, status, progress, total, message, result_json, created_at_ms, updated_at_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         status = excluded.status, progress = excluded.progress, total = excluded.total,
         message = excluded.message, result_json = COALESCE(excluded.result_json, mcp_tasks.result_json),
         updated_at_ms = excluded.updated_at_ms`
    )
    .run(
      task.id,
      task.clientId,
      task.tool,
      task.status,
      task.progress,
      task.total,
      task.message.slice(0, 500),
      task.result !== undefined ? JSON.stringify(task.result) : null,
      task.createdAt,
      task.updatedAt
    )
  taskChangeListener?.()
  return task
}

export function getTaskView(id: string, clientId?: string): McpTaskView | null {
  const row = getDb().prepare('SELECT * FROM mcp_tasks WHERE id = ?').get(id) as
    | {
        id: string
        client_id: string
        tool: string
        status: McpTaskStatus
        progress: number
        total: number | null
        message: string
        result_json: string | null
        created_at_ms: number
        updated_at_ms: number
      }
    | undefined
  if (!row || (clientId && row.client_id !== clientId)) return null
  return {
    id: row.id,
    clientId: row.client_id,
    tool: row.tool,
    status: row.status,
    progress: row.progress,
    total: row.total,
    message: row.message,
    ...(row.result_json ? { result: safeJson(row.result_json) } : {}),
    createdAt: row.created_at_ms,
    updatedAt: row.updated_at_ms
  }
}

export function listTaskViews(clientId?: string, limit = 50): McpTaskView[] {
  const rows = getDb()
    .prepare('SELECT id FROM mcp_tasks ORDER BY updated_at_ms DESC LIMIT ?')
    .all(limit) as { id: string }[]
  return rows
    .map((row) => getTaskView(row.id, clientId))
    .filter((task): task is McpTaskView => task !== null)
}
