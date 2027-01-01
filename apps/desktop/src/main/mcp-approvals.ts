import { type ZodRawShape, z } from 'zod/v3'
import type {
  McpApprovalDecision,
  McpApprovalItem,
  McpApprovalStatus,
  McpApprovalView,
  McpCapability,
  McpClientView
} from '../shared/mcp'
import {
  MCP_CONFIRM_REQUIRED,
  MCP_HIGH_VOLUME_THRESHOLD,
  MCP_HIGH_VOLUME_WINDOW_MS,
  MCP_TOOL_CONFIRM_REQUIRED
} from '../shared/mcp'
import {
  type ApprovalRecord,
  addActivity,
  type ClientRow,
  claimApprovedAction,
  clientStatus,
  completeReadApproval,
  consumeReadApproval,
  createApprovalRecord,
  failApprovalExecution,
  getApprovalRecord,
  getClientRow,
  getIdempotentResponse,
  getServiceState,
  hashInput,
  listApprovalRecords,
  recentActivityCount,
  rejectPendingApprovalsForClient,
  saveIdempotentResponse,
  saveUndoRecord,
  setApprovalStatus,
  toClientView,
  updateActivityResult,
  updateActivitySummary,
  updateActivityUndo
} from './mcp-store'
import { runAsBackground } from './permission-gate'

function runExternalTool<T>(task: () => Promise<T>): Promise<T> {
  return runAsBackground(task)
}

export class McpAccessError extends Error {
  readonly code: string
  constructor(message: string, code = 'MCP_FORBIDDEN') {
    super(message)
    this.code = code
  }
}

export type ToolRunContext = {
  clientId: string
  clientName: string
  clientRevision?: number
  checkAccess: () => void
  signal?: AbortSignal
  progress?: (done: number, total?: number, message?: string) => void
  openNavigation?: (target: {
    path: string
    message?: { accountId: string; uid: number; uidValidity: number }
  }) => void | Promise<void>
}

export type PreparedItem = McpApprovalItem & {
  payload: unknown
}

export type PreparedCall = {
  frozenInput: Record<string, unknown>
  items?: PreparedItem[]
  /** Rich detail rendered ONLY inside OpenMail's trusted local UI. Never sent to MCP clients. */
  uiPreview: Record<string, unknown>
  /** Safe, non-sensitive one-line summary returned to the agent and written to activity. */
  agentSummary: string
  forceConfirm?: boolean
  confirmReason?: string
  /** True when sensitive mail is actually present and revealSensitive was requested. */
  touchesSensitive?: boolean
  /** Override the entry-level capability after prepare inspects what fields are actually written. */
  capabilityOverride?: McpCapability
}

export type ExecutionOutcome = {
  result: unknown
  summary: string
  status?: 'ok' | 'unknown' | 'failed'
  undoEntries?: unknown[]
  undoLabel?: string
  itemCount?: number
}

export type ToolDefinitionEntry = {
  name: string
  title: string
  description: string
  schema: ZodRawShape
  capability: McpCapability | null
  kind: 'read' | 'action'
  annotations?: {
    readOnlyHint?: boolean
    destructiveHint?: boolean
    idempotentHint?: boolean
    openWorldHint?: boolean
  }
  prepare: (args: Record<string, unknown>, ctx: ToolRunContext) => Promise<PreparedCall>
  run: (
    prepared: PreparedCall,
    selectedPayloads: unknown[] | null,
    ctx: ToolRunContext
  ) => Promise<ExecutionOutcome>
}

type ApprovalEnvelope = {
  v: 1
  prepared: PreparedCall
  agentSummary: string
  confirmReason: string
}

let toolResolver: (() => Map<string, ToolDefinitionEntry>) | null = null
let onStateChanged: (() => void) | null = null
let defaultOpenNavigation: ToolRunContext['openNavigation'] | undefined
const runningApprovals = new Set<string>()

const PRE_PAIRING_TOOLS = new Set(['openmail_health', 'openmail_capabilities'])

export function registerApprovalRuntime(deps: {
  getTools: () => Map<string, ToolDefinitionEntry>
  onChanged?: () => void
  openNavigation?: ToolRunContext['openNavigation']
}): void {
  toolResolver = deps.getTools
  onStateChanged = deps.onChanged ?? null
  defaultOpenNavigation = deps.openNavigation
}

function notifyChanged(): void {
  try {
    onStateChanged?.()
  } catch {
    // Broadcast is best-effort.
  }
}

export function assertServiceUsableForClient(clientId: string): ClientRow {
  const service = getServiceState()
  if (!service.enabled) throw new McpAccessError('OpenMail MCP service is disabled', 'MCP_DISABLED')
  if (service.paused) throw new McpAccessError('OpenMail MCP service is paused', 'MCP_PAUSED')
  const row = getClientRow(clientId)
  if (!row) throw new McpAccessError('MCP client no longer exists', 'MCP_CLIENT_REVOKED')
  const status = clientStatus(row)
  if (status === 'pending') {
    throw new McpAccessError(
      'MCP client is awaiting pairing approval in OpenMail (Settings -> MCP Service). Only openmail_health and openmail_capabilities are available before approval.',
      'MCP_PAIRING_REQUIRED'
    )
  }
  if (status === 'revoked')
    throw new McpAccessError('MCP client grant was revoked', 'MCP_CLIENT_REVOKED')
  if (status === 'expired')
    throw new McpAccessError('MCP client grant expired', 'MCP_CLIENT_EXPIRED')
  return row
}

export function clientViewForRow(row: ClientRow): McpClientView {
  return toClientView(row)
}

function stripControlArgs(args: Record<string, unknown>): {
  businessArgs: Record<string, unknown>
  approvalId?: string
  requestId?: string
} {
  const { approvalId, requestId, ...rest } = args
  const cleanApproval =
    typeof approvalId === 'string' && approvalId.trim() ? approvalId.trim() : undefined
  const cleanRequest =
    typeof requestId === 'string' && requestId.trim() && requestId.length <= 200
      ? requestId.trim()
      : undefined
  return { businessArgs: rest, approvalId: cleanApproval, requestId: cleanRequest }
}

function businessHash(toolName: string, businessArgs: Record<string, unknown>): string {
  return hashInput({ tool: toolName, input: businessArgs })
}

function selectedPayloads(prepared: PreparedCall, selectedIds: string[] | null): unknown[] | null {
  if (!prepared.items) return null
  if (!selectedIds) return prepared.items.map((item) => item.payload)
  const selected = new Set(selectedIds)
  return prepared.items.filter((item) => selected.has(item.id)).map((item) => item.payload)
}

function toToolRunContext(
  clientId: string,
  clientName: string,
  options?: ToolCallExtras,
  expectedRevision?: number
): ToolRunContext {
  return {
    clientId,
    clientName,
    clientRevision: expectedRevision,
    signal: options?.signal,
    progress: options?.progress,
    openNavigation: options?.openNavigation ?? defaultOpenNavigation,
    checkAccess: () => {
      const current = assertServiceUsableForClient(clientId)
      if (expectedRevision !== undefined && current.revision !== expectedRevision) {
        throw new McpAccessError(
          'MCP client authorization changed after this request started; refresh and retry',
          'MCP_CLIENT_CHANGED'
        )
      }
      options?.signal?.throwIfAborted()
    }
  }
}

export type ToolCallExtras = {
  signal?: AbortSignal
  progress?: (done: number, total?: number, message?: string) => void
  openNavigation?: ToolRunContext['openNavigation']
}

function envelopeConfirmReason(record: ApprovalRecord): string {
  const envelope = record.input as ApprovalEnvelope | null
  return envelope?.confirmReason || 'OpenMail requires confirmation for this request'
}

function awaitingPayload(record: ApprovalRecord): Record<string, unknown> {
  const envelope = record.input as ApprovalEnvelope | null
  return {
    status: 'awaiting_approval',
    approvalId: record.id,
    kind: record.kind,
    expiresAt: record.expiresAt,
    summary: envelope?.agentSummary ?? record.tool,
    itemCount: record.items?.length ?? null,
    confirmReason: envelopeConfirmReason(record),
    howToContinue:
      record.kind === 'read'
        ? 'Tell the user what to approve in OpenMail -> Settings -> MCP Service. After approval, retry this exact tool with the same arguments plus approvalId. A read approval is single-use.'
        : 'OpenMail will execute the approved frozen snapshot after the user confirms. Poll openmail_approvals_get with this approvalId, or retry this tool with approvalId to fetch the stored result. Never re-send with a new requestId.'
  }
}

export async function executeToolEntry(
  entry: ToolDefinitionEntry,
  rawArgs: Record<string, unknown>,
  clientId: string,
  extras?: ToolCallExtras
): Promise<{ payload: unknown; isError?: boolean }> {
  // Validate and apply Zod defaults in one place so both MCP tool calls and internal resource
  // reads get identical input coercion (McpServer would otherwise only validate top-level tool calls).
  const parsedArgs = z.object(entry.schema).parse(rawArgs ?? {}) as Record<string, unknown>
  const control = stripControlArgs(parsedArgs)
  // openmail_approvals_get takes approvalId as its business argument, not a retry token.
  const isApprovalQuery = entry.name === 'openmail_approvals_get'
  const approvalId = isApprovalQuery ? undefined : control.approvalId
  const businessArgs = isApprovalQuery
    ? { ...control.businessArgs, approvalId: control.approvalId }
    : control.businessArgs
  const requestId = control.requestId

  if (PRE_PAIRING_TOOLS.has(entry.name)) {
    const row = getClientRow(clientId)
    if (!row) throw new McpAccessError('MCP client not found', 'MCP_CLIENT_REVOKED')
    if (clientStatus(row) === 'revoked') {
      throw new McpAccessError('MCP client grant was revoked', 'MCP_CLIENT_REVOKED')
    }
    const service = getServiceState()
    if (!service.enabled) {
      throw new McpAccessError('OpenMail MCP service is disabled', 'MCP_DISABLED')
    }
    const ctx: ToolRunContext = {
      clientId: row.id,
      clientName: row.name,
      signal: extras?.signal,
      progress: extras?.progress,
      openNavigation: extras?.openNavigation ?? defaultOpenNavigation,
      checkAccess: () => {
        const current = getClientRow(clientId)
        if (!current || clientStatus(current) === 'revoked') {
          throw new McpAccessError('MCP client grant was revoked', 'MCP_CLIENT_REVOKED')
        }
        if (!getServiceState().enabled) {
          throw new McpAccessError('OpenMail MCP service is disabled', 'MCP_DISABLED')
        }
      }
    }
    const prepared = await runExternalTool(() => entry.prepare(businessArgs, ctx))
    const outcome = await runExternalTool(() => entry.run(prepared, null, ctx))
    return { payload: outcome.result, isError: outcome.status === 'failed' }
  }

  const row = assertServiceUsableForClient(clientId)
  const client = toClientView(row)
  const ctx = toToolRunContext(clientId, row.name, extras, row.revision)
  ctx.checkAccess()

  if (!entry.capability) {
    const selfManagedActions = new Set(['openmail_undo', 'openmail_tasks_control'])
    if (entry.kind !== 'read' && !selfManagedActions.has(entry.name)) {
      throw new McpAccessError('Tool is unavailable for this client grant', 'MCP_CAPABILITY_DENIED')
    }
    const prepared = await runExternalTool(() => entry.prepare(businessArgs, ctx))
    let outcome: Awaited<ReturnType<typeof entry.run>>
    try {
      outcome = await runExternalTool(() => entry.run(prepared, null, ctx))
    } catch (error) {
      addActivity({
        clientId,
        clientName: row.name,
        tool: entry.name,
        summary: error instanceof Error ? error.message : String(error),
        status: 'failed',
        accountIds: extractAccountIds(prepared),
        capability: undefined
      })
      notifyChanged()
      throw error
    }
    const undoId = outcome.undoEntries?.length
      ? saveUndoRecord({
          clientId,
          label: outcome.undoLabel ?? entry.title,
          entries: outcome.undoEntries
        }).id
      : null
    addActivity({
      clientId,
      clientName: row.name,
      tool: entry.name,
      summary: outcome.summary,
      status: outcome.status === 'unknown' || outcome.status === 'failed' ? outcome.status : 'ok',
      accountIds: extractAccountIds(prepared),
      undoId,
      capability: undefined,
      itemCount: prepared.items?.length ?? 1
    })
    notifyChanged()
    return { payload: outcome.result, isError: outcome.status === 'failed' }
  }

  if (approvalId) {
    const retryRecord = getApprovalRecord(approvalId)
    const effectiveCap =
      (retryRecord?.input as ApprovalEnvelope | null)?.prepared?.capabilityOverride ??
      entry.capability
    const retryPerm = client.permissions[effectiveCap] ?? 'deny'
    if (retryPerm === 'deny') {
      throw new McpAccessError(
        `Capability "${effectiveCap}" is denied for this client grant`,
        'MCP_CAPABILITY_DENIED'
      )
    }
    return handleApprovalRetry(entry, approvalId, businessArgs, ctx)
  }

  const inputHash = businessHash(entry.name, businessArgs)
  if (requestId && entry.kind === 'action') {
    const cached = getIdempotentResponse(clientId, requestId, entry.name, inputHash)
    if (cached !== null) return { payload: cached }
  }

  const prepared = await runExternalTool(() => entry.prepare(businessArgs, ctx))
  ctx.checkAccess()
  const effectiveCap = prepared.capabilityOverride ?? entry.capability
  const effectivePermission = client.permissions[effectiveCap] ?? 'deny'
  if (effectivePermission === 'deny') {
    addActivity({
      clientId,
      clientName: row.name,
      tool: entry.name,
      summary: `Denied by permission policy (${effectiveCap})`,
      status: 'denied',
      accountIds: extractAccountIds(prepared),
      capability: effectiveCap
    })
    notifyChanged()
    throw new McpAccessError(
      `Capability "${effectiveCap}" is denied for this client grant`,
      'MCP_CAPABILITY_DENIED'
    )
  }

  if (businessArgs.revealSensitive === true && client.permissions['read.sensitive'] === 'deny') {
    addActivity({
      clientId,
      clientName: row.name,
      tool: entry.name,
      summary: 'Denied: read.sensitive is disabled for this client grant',
      status: 'denied',
      accountIds: extractAccountIds(prepared),
      capability: 'read.sensitive'
    })
    notifyChanged()
    throw new McpAccessError(
      'Capability "read.sensitive" is denied for this client grant',
      'MCP_CAPABILITY_DENIED'
    )
  }

  const mandatoryCap =
    MCP_CONFIRM_REQUIRED.includes(effectiveCap) &&
    (effectiveCap !== 'manage.rules' || entry.kind === 'action')
  const sensitivePromptNeeded =
    effectiveCap === 'read.sensitive' ||
    (prepared.touchesSensitive === true && businessArgs.revealSensitive === true)

  let needsApproval =
    (mandatoryCap && (effectiveCap !== 'read.sensitive' || sensitivePromptNeeded)) ||
    MCP_TOOL_CONFIRM_REQUIRED.has(entry.name) ||
    effectivePermission === 'ask'

  let confirmReason = prepared.confirmReason ?? 'Permission mode for this capability is "ask"'
  if (entry.kind === 'action' && !needsApproval && prepared.items && prepared.items.length >= 10) {
    needsApproval = true
    confirmReason = `Batch size ${prepared.items.length} reaches batch-preview threshold (10)`
  }
  if (entry.kind === 'action' && !needsApproval) {
    const prior = recentActivityCount(
      clientId,
      entry.capability,
      Date.now() - MCP_HIGH_VOLUME_WINDOW_MS
    )
    const nextCount = prior + Math.max(1, prepared.items?.length ?? 1)
    if (prior >= 20 && nextCount > MCP_HIGH_VOLUME_THRESHOLD) {
      needsApproval = true
      confirmReason = `Rolling write volume (${nextCount} items in 10 minutes) exceeds anti-splitting threshold`
    }
  }
  if (sensitivePromptNeeded && !needsApproval) {
    needsApproval = true
    confirmReason = 'Revealing protected sensitive mail requires explicit read.sensitive approval'
  }
  if (prepared.forceConfirm) {
    needsApproval = true
    confirmReason = prepared.confirmReason ?? 'This operation always requires confirmation'
  }

  if (needsApproval) {
    const activityId = addActivity({
      clientId,
      clientName: row.name,
      tool: entry.name,
      summary: prepared.agentSummary,
      status: 'awaiting',
      accountIds: extractAccountIds(prepared),
      capability: effectiveCap,
      itemCount: prepared.items?.length ?? 1
    })
    const envelope: ApprovalEnvelope = {
      v: 1,
      prepared,
      agentSummary: prepared.agentSummary,
      confirmReason
    }
    const record = createApprovalRecord({
      clientId,
      tool: entry.name,
      capability: effectiveCap,
      kind: entry.kind,
      inputHash,
      input: envelope,
      preview: prepared.uiPreview,
      items: prepared.items ?? null,
      activityId
    })
    notifyChanged()
    return { payload: awaitingPayload(record) }
  }

  return runFreshWithoutApproval(entry, prepared, ctx, inputHash, requestId)
}

function extractAccountIds(prepared: PreparedCall): string[] {
  const ids = new Set<string>()
  const visit = (value: unknown, depth: number): void => {
    if (depth > 5 || !value || typeof value !== 'object') return
    if (Array.isArray(value)) {
      for (const item of value.slice(0, 200)) visit(item, depth + 1)
      return
    }
    const obj = value as Record<string, unknown>
    if (typeof obj.accountId === 'string') ids.add(obj.accountId)
    for (const key of Object.keys(obj)) {
      if (key === 'bodyText' || key === 'bodyHtml' || key === 'uiPreview') continue
      visit(obj[key], depth + 1)
    }
  }
  visit(prepared.frozenInput, 0)
  for (const item of prepared.items ?? []) visit(item.payload, 0)
  return [...ids].slice(0, 50)
}

async function runFreshWithoutApproval(
  entry: ToolDefinitionEntry,
  prepared: PreparedCall,
  ctx: ToolRunContext,
  inputHash: string,
  requestId?: string
): Promise<{ payload: unknown; isError?: boolean }> {
  try {
    const outcome = await runExternalTool(() => entry.run(prepared, null, ctx))
    ctx.checkAccess()
    let undoId: string | null = null
    if (outcome.undoEntries?.length) {
      undoId = saveUndoRecord({
        clientId: ctx.clientId,
        label: outcome.undoLabel ?? entry.title,
        entries: outcome.undoEntries
      }).id
    }
    const status = outcome.status ?? 'ok'
    addActivity({
      clientId: ctx.clientId,
      clientName: ctx.clientName,
      tool: entry.name,
      summary: outcome.summary,
      status,
      accountIds: extractAccountIds(prepared),
      undoId,
      capability: prepared.capabilityOverride ?? entry.capability ?? undefined,
      itemCount: outcome.itemCount ?? prepared.items?.length ?? 1
    })
    const resultPayload =
      undoId && outcome.result && typeof outcome.result === 'object'
        ? { ...(outcome.result as Record<string, unknown>), undoId }
        : outcome.result
    if (requestId && entry.kind === 'action' && status !== 'unknown') {
      saveIdempotentResponse(ctx.clientId, requestId, entry.name, inputHash, resultPayload)
    }
    notifyChanged()
    return { payload: resultPayload, isError: status === 'failed' }
  } catch (error) {
    ctx.checkAccess()
    const message = safeErrorMessage(error)
    addActivity({
      clientId: ctx.clientId,
      clientName: ctx.clientName,
      tool: entry.name,
      summary: `Failed: ${message.slice(0, 200)}`,
      status: 'failed',
      accountIds: extractAccountIds(prepared),
      capability: prepared.capabilityOverride ?? entry.capability ?? undefined
    })
    notifyChanged()
    throw error
  }
}

async function handleApprovalRetry(
  entry: ToolDefinitionEntry,
  approvalId: string,
  businessArgs: Record<string, unknown>,
  ctx: ToolRunContext
): Promise<{ payload: unknown; isError?: boolean }> {
  ctx.checkAccess()
  const record = getApprovalRecord(approvalId)
  if (!record || record.clientId !== ctx.clientId) {
    throw new McpAccessError('Approval not found for this client', 'MCP_APPROVAL_NOT_FOUND')
  }
  if (record.clientRevision !== ctx.clientRevision) {
    throw new McpAccessError(
      'Client authorization changed since this approval was issued; request a new approval',
      'MCP_APPROVAL_STALE'
    )
  }
  if (record.tool !== entry.name) {
    throw new McpAccessError('Approval was issued for a different tool')
  }
  if (record.inputHash !== businessHash(entry.name, businessArgs)) {
    throw new McpAccessError(
      'Arguments do not match the approved request; request a new approval with the updated arguments'
    )
  }
  const envelope = record.input as ApprovalEnvelope

  if (record.kind === 'read') {
    if (record.status === 'pending') {
      return { payload: awaitingPayload(record) }
    }
    // Read approvals are strictly single-use: never serve cached sensitive bodies on replay.
    if (!consumeReadApproval(record.id, record.inputHash, ctx.clientId)) {
      throw new McpAccessError(
        `Read approval is ${record.status} and cannot be used again; call the tool without approvalId to request a fresh approval`,
        'MCP_APPROVAL_CONSUMED'
      )
    }
    try {
      ctx.checkAccess()
      const payloads = selectedPayloads(envelope.prepared, record.selectedItemIds)
      const outcome = await runExternalTool(() => entry.run(envelope.prepared, payloads, ctx))
      ctx.checkAccess()
      completeReadApproval(record.id, { delivered: true }, outcome.summary)
      if (record.activityId) {
        updateActivitySummary(
          record.activityId,
          outcome.summary,
          outcome.status === 'unknown' ? 'unknown' : 'ok'
        )
      }
      notifyChanged()
      return { payload: outcome.result }
    } catch (error) {
      failApprovalExecution(record.id, safeErrorMessage(error))
      if (record.activityId)
        updateActivitySummary(record.activityId, safeErrorMessage(error), 'failed')
      notifyChanged()
      throw error
    }
  }

  if (record.status === 'approved') {
    const claimed = tryClaimAction(record, ctx)
    if (claimed) await runClaimedAction(entry, claimed.id)
  }
  const current = getApprovalRecord(record.id) as ApprovalRecord
  if (current.status === 'pending') return { payload: awaitingPayload(current) }
  return {
    payload: {
      status: current.status,
      approvalId: current.id,
      summary: envelope.agentSummary,
      resultSummary: current.resultSummary,
      result: current.result,
      error: current.error,
      undoId: current.undoId
    },
    isError: current.status === 'failed' || current.status === 'rejected'
  }
}

function tryClaimAction(record: ApprovalRecord, ctx: ToolRunContext): ApprovalRecord | null {
  try {
    ctx.checkAccess()
    claimApprovedAction(record.id, ctx.clientId, record.inputHash)
    return getApprovalRecord(record.id)
  } catch {
    return null
  }
}

export async function respondToApproval(
  approvalId: string,
  decision: McpApprovalDecision,
  selectedItemIds?: string[]
): Promise<McpApprovalView> {
  const record = getApprovalRecord(approvalId)
  if (!record) throw new Error('Approval not found')
  if (record.status !== 'pending') {
    return toApprovalView(record)
  }

  if (decision === 'reject') {
    setApprovalStatus(record.id, 'rejected', { decided: true, resultSummary: 'Rejected by user' })
    if (record.activityId) updateActivityUndo(record.activityId, 'denied')
    notifyChanged()
    return toApprovalView(getApprovalRecord(record.id) as ApprovalRecord)
  }

  assertServiceUsableForClient(record.clientId)
  const currentClient = getClientRow(record.clientId)
  if (!currentClient || currentClient.revision !== record.clientRevision) {
    setApprovalStatus(record.id, 'rejected', {
      decided: true,
      resultSummary: 'Client authorization changed; approval invalidated',
      error: 'Client authorization changed after this request was created'
    })
    if (record.activityId) updateActivityUndo(record.activityId, 'denied')
    notifyChanged()
    throw new McpAccessError(
      'Client authorization changed since this approval was issued; request a new approval',
      'MCP_APPROVAL_STALE'
    )
  }
  const recordItems = record.items ?? null
  if (selectedItemIds !== undefined) {
    if (!Array.isArray(selectedItemIds)) throw new Error('selectedItemIds must be an array')
    if (recordItems) {
      const allowed = new Set(recordItems.map((item) => item.id))
      for (const id of selectedItemIds) {
        if (typeof id !== 'string' || !allowed.has(id)) {
          throw new Error('selectedItemIds contains an item not in this approval')
        }
      }
    } else if (selectedItemIds.length > 0) {
      throw new Error('This approval does not support partial selection')
    }
  }
  if (recordItems && selectedItemIds && selectedItemIds.length === 0) {
    setApprovalStatus(record.id, 'rejected', {
      decided: true,
      selectedItemIds: [],
      resultSummary: 'User excluded all items'
    })
    if (record.activityId) updateActivityUndo(record.activityId, 'denied')
    notifyChanged()
    return toApprovalView(getApprovalRecord(record.id) as ApprovalRecord)
  }

  const updated = setApprovalStatus(record.id, 'approved', {
    decided: true,
    selectedItemIds: selectedItemIds !== undefined ? selectedItemIds : null
  })
  if (updated.kind === 'action') {
    const entry = toolResolver?.().get(updated.tool)
    if (!entry) throw new Error(`Tool ${updated.tool} is not available in this build`)
    if (
      tryClaimAction(
        updated,
        toToolRunContext(record.clientId, '', undefined, updated.clientRevision)
      )
    ) {
      void runClaimedAction(entry, updated.id)
    }
  }
  notifyChanged()
  return toApprovalView(getApprovalRecord(record.id) as ApprovalRecord)
}

async function runClaimedAction(entry: ToolDefinitionEntry, approvalId: string): Promise<void> {
  if (runningApprovals.has(approvalId)) return
  runningApprovals.add(approvalId)
  const initial = getApprovalRecord(approvalId)
  if (!initial) {
    runningApprovals.delete(approvalId)
    return
  }
  const clientId = initial?.clientId ?? ''
  const clientName = getClientRow(clientId)?.name ?? 'Unknown client'
  const ctx = toToolRunContext(clientId, clientName, undefined, initial.clientRevision)
  try {
    ctx.checkAccess()
    const record = getApprovalRecord(approvalId) as ApprovalRecord
    if (record.clientRevision !== ctx.clientRevision) {
      throw new McpAccessError(
        'Client authorization changed since this approval was issued',
        'MCP_APPROVAL_STALE'
      )
    }
    const envelope = record.input as ApprovalEnvelope
    const payloads = selectedPayloads(envelope.prepared, record.selectedItemIds)
    const outcome = await runExternalTool(() => entry.run(envelope.prepared, payloads, ctx))
    ctx.checkAccess()
    let undoId: string | null = null
    if (outcome.undoEntries?.length) {
      undoId = saveUndoRecord({
        clientId,
        label: outcome.undoLabel ?? entry.title,
        entries: outcome.undoEntries
      }).id
    }
    const status: McpApprovalStatus =
      outcome.status === 'unknown'
        ? 'unknown'
        : outcome.status === 'failed'
          ? 'failed'
          : 'completed'
    const result =
      undoId && outcome.result && typeof outcome.result === 'object'
        ? { ...(outcome.result as Record<string, unknown>), undoId }
        : outcome.result
    setApprovalStatus(approvalId, status, {
      result,
      resultSummary: outcome.summary,
      undoId,
      error: status === 'failed' ? outcome.summary : null
    })
    if (record.activityId) {
      updateActivityResult(
        record.activityId,
        status === 'unknown' ? 'unknown' : status === 'failed' ? 'failed' : 'ok',
        { undoId, summary: outcome.summary }
      )
    }
  } catch (error) {
    const message = safeErrorMessage(error)
    if (process.env.OPENMAIL_MCP_DEBUG) console.error('[mcp-action-failed]', initial?.tool, error)
    const stillValid = (() => {
      try {
        ctx.checkAccess()
        return true
      } catch {
        return false
      }
    })()
    const finalStatus: McpApprovalStatus = stillValid ? 'failed' : 'rejected'
    setApprovalStatus(approvalId, finalStatus, {
      error: stillValid
        ? message
        : `Stopped before completion because authorization ended (${message})`
    })
    const record = getApprovalRecord(approvalId)
    if (record?.activityId) {
      updateActivityUndo(record.activityId, stillValid ? 'failed' : 'denied')
    }
  } finally {
    runningApprovals.delete(approvalId)
    notifyChanged()
  }
}

function safeErrorMessage(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text
    .replace(/om_[A-Za-z0-9_-]{16,}/g, 'om_[redacted]')
    .replace(/(?:\/Users\/|\/home\/|[A-Z]:\\Users\\)[^\s"']+/g, '[local-path]')
    .slice(0, 600)
}

export function toApprovalView(record: ApprovalRecord, clientName?: string): McpApprovalView {
  const name = clientName ?? getClientRow(record.clientId)?.name ?? 'Removed client'
  const envelope = record.input as ApprovalEnvelope | null
  return {
    id: record.id,
    clientId: record.clientId,
    clientName: name,
    tool: record.tool,
    capability: record.capability,
    title: record.tool,
    summary: envelope?.agentSummary ?? record.resultSummary ?? record.tool,
    preview: record.preview,
    items: record.items,
    createdAt: record.createdAt,
    expiresAt: record.expiresAt,
    status: record.status,
    resultSummary: record.resultSummary,
    error: record.error,
    undoId: record.undoId,
    kind: record.kind
  }
}

export function listApprovalViews(): McpApprovalView[] {
  return listApprovalRecords().map((record) => toApprovalView(record))
}

export function rejectAllPendingForClient(clientId: string, reason: string): void {
  rejectPendingApprovalsForClient(clientId, reason)
  notifyChanged()
}

export function pendingApprovalCount(): number {
  return listApprovalRecords().filter((item) => item.status === 'pending').length
}
