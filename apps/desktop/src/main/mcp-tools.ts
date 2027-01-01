import { createHash } from 'node:crypto'
import { z } from 'zod/v3'
import {
  MCP_CONFIRM_REQUIRED,
  type McpClientView,
  type McpFolderScope,
  type McpMailScope
} from '../shared/mcp'
import type { Account, EmailAddress } from '../shared/settings'
import type { SmartBoardRule } from '../shared/smart-boards'
import { smartBoardRefKey } from '../shared/smart-boards'
import * as accountsStore from './accounts-store'
import { listMessageAttachments } from './attachment-store'
import { getDb } from './db'
import { requestDeviceSyncSoon } from './device-sync'
import { deliverStoredDraft, frozenDraftHash, saveDraftToServer } from './draft-delivery'
import {
  claimDraftForSending,
  clearDraftServerLocationIfMatches,
  createDraft,
  getDraft,
  listDrafts,
  type snapshotDraft,
  transitionDraftStatus,
  updateDraft
} from './draft-store'
import {
  createRemoteMailbox,
  deleteRemoteDraft,
  deleteRemoteMailbox,
  listRemoteMailboxes,
  mailboxFolderId,
  refreshMcpFolderCache,
  renameRemoteMailbox
} from './imap-extra'
import { getMailChanges } from './mail-changes'
import { runMailSearch } from './mail-search'
import {
  type AiOperation,
  getAppHealth,
  getMacContactsSummary,
  listScopedAccounts,
  MCP_EDITABLE_SETTINGS,
  type McpEditableSettingsKey,
  previewSyncPlan,
  readExistingAnalysis,
  readSafeSettings,
  runScopedAiOperation,
  searchScopedContacts,
  testAccountConnectionReadOnly,
  updateAccountMetadata,
  updateSafeSettings
} from './mcp-app-service'
import type { PreparedCall, ToolDefinitionEntry, ToolRunContext } from './mcp-approvals'
import {
  applyBoardDefinitionFrozen,
  applyBoardItemAction,
  boardScopeAccountIds,
  canManageBoardDefinition,
  listScopedBoards,
  previewBoardChange,
  removeCustomBoard,
  ruleBoardWithinGrant,
  sanitizeBoardDefinitionForApply,
  setBoardEnabledState
} from './mcp-boards-service'
import { readExportChunk, saveExportSnapshot } from './mcp-exports'
import {
  applyExactLocalMailPatch,
  applyServerMailAction,
  assertFolderInScope,
  findCachedExact,
  getMailAttachment,
  type LocalMailPatch,
  listFolderInventory,
  type MessageRefInput,
  readMailMessage,
  readScopedThread,
  snapshotLocalMail
} from './mcp-mail-service'
import {
  createAutomationRule,
  createPanelProposal,
  deleteAutomationRule,
  getAutomationRule,
  getPanelProposal,
  getPreviousAutomationRuleActions,
  listAutomationRules,
  listPanelProposals,
  matchRuleWithAttachments,
  RULE_CONDITION_FIELDS,
  type RuleAction,
  type RuleCondition,
  rollbackAutomationRule,
  ruleHitReferences,
  setAutomationRuleEnabled,
  updateAutomationRule
} from './mcp-rules'
import { folderAliasesForAccount } from './mcp-scope'
import { controlTrackedTask, runTrackedTask } from './mcp-tasks'
import { undoById } from './mcp-undo'
import { listMailboxes } from './native-mailbox-store'
import { getUiSettings } from './settings-store'
import { ensureBoardsReady, listDefinitions } from './smart-boards'
import { notifyChanged as notifySchedulerChanged } from './sync-scheduler'
import { isLikelySensitive } from './verification'

const approvalIdField = z
  .string()
  .min(1)
  .optional()
  .describe('Approval id returned by an awaiting_approval result')
const requestIdField = z
  .string()
  .min(1)
  .max(200)
  .optional()
  .describe('Idempotency key for side-effecting calls; reusing with different args is rejected')

const refSchema = z.object({
  accountId: z.string().min(1),
  folder: z
    .string()
    .min(1)
    .describe('Canonical folder id: inbox, sent, drafts, or mailbox:<server path>'),
  uidValidity: z.number().int().min(0),
  uid: z.number().int().positive(),
  messageId: z.string().nullable().optional(),
  expectedRevision: z.string().optional()
})

const addressSchema = z.object({
  name: z.string().max(200).nullable().optional(),
  address: z.string().min(3).max(320)
})

const boardClauseSchema = z.object({
  field: z.enum(['subject', 'sender', 'account', 'category', 'text', 'deadline', 'validity']),
  terms: z.array(z.string().min(1).max(120)).min(1).max(12)
})

const boardRuleSchema = z.object({
  scope: z.enum(['built-in', 'matching']).default('matching'),
  accountIds: z.array(z.string()).optional(),
  include: z.array(boardClauseSchema).max(8).default([]),
  exclude: z.array(boardClauseSchema).max(8).default([]),
  groups: z
    .array(z.object({ label: z.string().max(32), when: z.array(boardClauseSchema).min(1).max(8) }))
    .max(8)
    .default([]),
  grouping: z.enum(['built-in', 'account', 'platform', 'none']).default('none'),
  sort: z.enum(['built-in', 'newest', 'deadline']).default('newest')
})

const ruleConditionSchema = z.object({
  field: z.enum(RULE_CONDITION_FIELDS),
  operator: z.enum(['contains', 'equals', 'notContains']),
  value: z.string().min(1).max(300)
})

const ruleActionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('markRead') }),
  z.object({
    type: z.literal('setCategory'),
    categoryId: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/)
  }),
  z.object({ type: z.literal('setPriority'), priority: z.enum(['high', 'normal', 'low']) }),
  z.object({ type: z.literal('setNeedsReply'), value: z.boolean() }),
  z.object({ type: z.literal('completeLocal') }),
  z.object({
    type: z.literal('suppressFromBoard'),
    boardId: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/)
  })
])

type SchemaShape = Record<string, z.ZodTypeAny>

export type ToolRegistration = ToolDefinitionEntry & {
  schema: SchemaShape
}

function okResult(
  result: unknown,
  summary: string,
  extra?: Partial<Awaited<ReturnType<ToolDefinitionEntry['run']>>>
): Awaited<ReturnType<ToolDefinitionEntry['run']>> {
  return { result, summary, ...extra }
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function bool(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined
}

function isFolderInScopeSafe(scope: McpMailScope, accountId: string, folder: string): boolean {
  try {
    assertFolderInScope(scope, accountId, folder)
    return true
  } catch {
    return false
  }
}

function isRetryableRemoteError(error: unknown): boolean {
  const code = (error as { code?: string; serverResponseCode?: string } | null)?.code
  return !['PERMISSION_DENIED', 'MCP_CLIENT_REVOKED', 'MCP_DISABLED'].includes(String(code ?? ''))
}

function strArray(value: unknown): string[] | undefined {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : undefined
}

async function scopedAccounts(
  ctx: ToolRunContext
): Promise<{ scope: McpMailScope; client: McpClientView; accounts: Account[] }> {
  const { toClientView, getClientRow } = await import('./mcp-store')
  const row = getClientRow(ctx.clientId)
  if (!row) throw new Error('MCP client no longer exists')
  const client = toClientView(row)
  const all = await accountsStore.list()
  const accounts = all.filter((account) => client.scope.accountIds.includes(account.id))
  // Effective scope never resurrects deleted accounts.
  const scope: McpMailScope = {
    accountIds: accounts.map((account) => account.id),
    folders: Object.fromEntries(
      accounts.map((account) => [account.id, client.scope.folders[account.id] ?? '*'])
    )
  }
  return { scope, client, accounts }
}

async function accountForScope(scope: McpMailScope, accountId: string): Promise<Account> {
  if (!scope.accountIds.includes(accountId)) {
    throw new Error('Account is outside this client grant')
  }
  const all = await accountsStore.list()
  const account = all.find((item) => item.id === accountId)
  if (!account) throw new Error('Account was removed from OpenMail')
  return account
}

function toRef(value: unknown): MessageRefInput & { messageId?: string | null } {
  const obj = (value ?? {}) as Record<string, unknown>
  const accountId = str(obj.accountId)
  const folder = str(obj.folder)
  const uid = num(obj.uid)
  const uidValidity = num(obj.uidValidity)
  if (!accountId || !folder || uid === undefined || uidValidity === undefined) {
    throw new Error('Each message reference needs accountId, folder, uid, and uidValidity')
  }
  return {
    accountId,
    folder,
    uid,
    uidValidity,
    expectedMessageId: str(obj.expectedMessageId) ?? str(obj.messageId) ?? undefined,
    expectedRevision: str(obj.expectedRevision)
  }
}

function refKey(ref: {
  accountId: string
  folder: string
  uidValidity: number
  uid: number
}): string {
  return `${ref.accountId}|${ref.folder}|${ref.uidValidity}|${ref.uid}`
}

function isMessageSensitive(msg: {
  isVerification?: boolean
  subject: string | null
  snippet?: string | null
  bodyText?: string | null
}): boolean {
  return (
    Boolean(msg.isVerification) ||
    isLikelySensitive(msg.subject, `${msg.snippet ?? ''} ${(msg.bodyText ?? '').slice(0, 4000)}`)
  )
}

async function describeRefsForUi(
  refs: MessageRefInput[],
  scope: McpMailScope
): Promise<{
  items: { id: string; label: string; detail?: string }[]
  previewMessages: Record<string, unknown>[]
  touchesSensitive: boolean
}> {
  const items: { id: string; label: string; detail?: string }[] = []
  const previewMessages: Record<string, unknown>[] = []
  let touchesSensitive = false
  for (const ref of refs.slice(0, 500)) {
    assertFolderInScope(scope, ref.accountId, ref.folder)
    const local = findCachedExact(ref)
    const message = local?.message
    const sensitive = message ? isMessageSensitive(message) : false
    if (sensitive) touchesSensitive = true
    const key = refKey(ref)
    items.push({
      id: key,
      label: message?.subject || (sensitive ? '[Protected sensitive message]' : '(no subject)'),
      detail: `${ref.accountId} · ${ref.folder} · uid ${ref.uid}${sensitive ? ' · sensitive' : ''}`
    })
    previewMessages.push({
      ref: { ...ref, expectedRevision: local?.revision },
      revision: local?.revision ?? null,
      subject: message?.subject ?? null,
      from: message?.from ?? null,
      to: message?.to ?? [],
      cc: message?.cc ?? [],
      date: message?.date ?? null,
      seen: message?.seen ?? null,
      categoryId: message?.categoryId ?? null,
      aiPriority: message?.aiPriority ?? null,
      aiNeedsReply: message?.aiNeedsReply ?? null,
      snippet: sensitive ? null : (message?.snippet ?? null),
      bodyPreview: message ? (message.bodyText ?? '').slice(0, 4000) : null,
      sensitive
    })
  }
  return { items, previewMessages, touchesSensitive }
}

function pickSelectedRefs(
  prepared: PreparedCall,
  selectedPayloads: unknown[] | null,
  fallback?: MessageRefInput[]
): MessageRefInput[] {
  if (selectedPayloads !== null) return selectedPayloads.map(toRef)
  if (Array.isArray(prepared.frozenInput.refs))
    return (prepared.frozenInput.refs as unknown[]).map(toRef)
  return fallback ?? []
}

function isInboxFolder(accountId: string, folder: string): boolean {
  return folderAliasesForAccount(accountId, folder).has('inbox')
}

async function assertRefsBelongToBoard(
  scope: McpMailScope,
  boardId: string,
  refs: MessageRefInput[]
): Promise<void> {
  const result = await listScopedBoards({ scope, boardId, includeItems: true })
  const present = new Set<string>()
  for (const view of result.views) {
    for (const item of view.items) {
      present.add(`${item.message.accountId}|${item.message.uidValidity}|${item.message.uid}`)
    }
  }
  const missing = refs.filter(
    (ref) => !present.has(`${ref.accountId}|${ref.uidValidity}|${ref.uid}`)
  )
  if (missing.length > 0) {
    throw new Error('One or more refs are not active items in this board within your grant')
  }
}

async function assertRuleBoardActionsInScope(
  actions: RuleAction[],
  scope: McpMailScope
): Promise<void> {
  const boardIds = [
    ...new Set(
      actions
        .filter(
          (action): action is Extract<RuleAction, { type: 'suppressFromBoard' }> =>
            action.type === 'suppressFromBoard'
        )
        .map((action) => action.boardId)
    )
  ]
  if (boardIds.length === 0) return
  await ensureBoardsReady()
  for (const boardId of boardIds) {
    if (!ruleBoardWithinGrant(boardId, scope)) {
      throw new Error('Rule board action targets a board outside your granted scope')
    }
  }
}

function notifyMailChanged(): void {
  try {
    notifySchedulerChanged()
  } catch {
    // Renderer notification is best-effort in headless tests.
  }
  try {
    requestDeviceSyncSoon()
  } catch {
    // Device sync may be disabled/unconfigured.
  }
}

function makeEntry<T extends SchemaShape>(
  def: Omit<ToolDefinitionEntry, 'prepare' | 'run'> & {
    schema: T
    prepare: (args: Record<string, unknown>, ctx: ToolRunContext) => Promise<PreparedCall>
    run: ToolDefinitionEntry['run']
  }
): ToolRegistration {
  return def
}

export function isEntryAlwaysConfirmed(entry: {
  name: string
  capability: string | null
}): boolean {
  return Boolean(
    (entry.capability && MCP_CONFIRM_REQUIRED.includes(entry.capability as never)) ||
      MCP_ALWAYS_CONFIRMED_TOOLS.has(entry.name) ||
      (entry.name.startsWith('openmail_rules_') &&
        entry.name !== 'openmail_rules_list' &&
        entry.name !== 'openmail_rules_preview' &&
        entry.name !== 'openmail_rules_hits')
  )
}

/**
 * Authoritative confirmation prediction shared by openmail_capabilities and execution.
 * Rules read tools are reads; capability-level mandatory confirmation only applies to writes.
 */
export function willAlwaysConfirmEntry(entry: {
  name: string
  capability: string | null
  kind: string
}): boolean {
  if (
    entry.name === 'openmail_rules_list' ||
    entry.name === 'openmail_rules_preview' ||
    entry.name === 'openmail_rules_hits'
  ) {
    return false
  }
  return isEntryAlwaysConfirmed(entry)
}

const MCP_ALWAYS_CONFIRMED_TOOLS = new Set([
  'openmail_mail_trash',
  'openmail_folders_delete',
  'openmail_mail_export',
  'openmail_boards_apply',
  'openmail_boards_remove',
  'openmail_settings_update',
  'openmail_accounts_update',
  'openmail_ai_run'
])

export function isEntryVisible(
  entry: { name: string; capability: string | null },
  permissions: Record<string, string>
): boolean {
  if (!entry.capability) return true
  if (permissions[entry.capability] !== 'deny') return true
  if (entry.name === 'openmail_mail_update_local') {
    return (
      permissions['write.analysis'] !== 'deny' ||
      permissions['write.completion'] !== 'deny' ||
      permissions['write.mailFlags'] !== 'deny'
    )
  }
  if (entry.name === 'openmail_ai_run') {
    return permissions['use.ai'] !== 'deny'
  }
  return false
}

export function buildToolCatalog(): Map<string, ToolRegistration> {
  const entries: ToolRegistration[] = [
    // ------------------------------------------------------------------
    // 0. Health, capabilities, approvals, tasks, undo, navigation
    // ------------------------------------------------------------------
    makeEntry({
      name: 'openmail_health',
      title: 'OpenMail connection and client status',
      description:
        'Returns MCP service state, this client pairing/permission status, and whether full mail tools are unlocked. Works before pairing approval and never returns message bodies.',
      capability: null,
      kind: 'read',
      annotations: { readOnlyHint: true },
      schema: {},
      prepare: async () => ({
        frozenInput: {},
        uiPreview: {},
        agentSummary: 'Checked OpenMail MCP health'
      }),
      run: async (_prepared, _selected, ctx) => {
        const { getServiceState, toClientView, getClientRow } = await import('./mcp-store')
        const row = getClientRow(ctx.clientId)
        const service = getServiceState()
        return okResult(
          {
            service:
              service.enabled && !service.paused
                ? 'running'
                : service.paused
                  ? 'paused'
                  : 'stopped',
            client: row
              ? {
                  id: row.id,
                  name: row.name,
                  status: toClientView(row).status,
                  preset: row.preset,
                  approved: row.approved_at_ms !== null
                }
              : null,
            mailAccessReady: Boolean(
              row && toClientView(row).status === 'active' && service.enabled && !service.paused
            ),
            nextStep:
              row && toClientView(row).status === 'pending'
                ? 'Ask the user to approve this client in OpenMail -> Settings -> MCP Service, then call openmail_capabilities.'
                : 'Call openmail_capabilities to inspect granted accounts, folders, and tools.'
          },
          'OpenMail MCP health checked'
        )
      }
    }),
    makeEntry({
      name: 'openmail_capabilities',
      title: 'Discover granted MCP capabilities',
      description:
        'Returns this client exact granted capabilities, permissions (allow/ask/deny), accessible accounts, per-account folder scopes, available tools, and confirmation rules. Only granted accounts appear.',
      capability: null,
      kind: 'read',
      annotations: { readOnlyHint: true },
      schema: {},
      prepare: async () => ({
        frozenInput: {},
        uiPreview: {},
        agentSummary: 'Listed granted MCP capabilities'
      }),
      run: async (_prepared, _selected, ctx) => {
        const { toClientView, getClientRow } = await import('./mcp-store')
        const row = getClientRow(ctx.clientId)
        if (!row) throw new Error('MCP client not found')
        const client = toClientView(row)
        const active = client.status === 'active'
        const accountInfo = active
          ? await listScopedAccounts(client.scope, { probeServer: false })
          : { accounts: [], omittedCount: 0 }
        const tools = [...toolMap.values()]
          .filter((entry) => isEntryVisible(entry, client.permissions))
          .map((entry) => ({
            name: entry.name,
            kind: entry.kind,
            capability: entry.capability,
            permission: entry.capability ? client.permissions[entry.capability] : 'allow',
            confirmRequired: willAlwaysConfirmEntry(entry)
          }))
        return okResult(
          {
            status: client.status,
            preset: client.preset,
            permissions: client.permissions,
            confirmAlwaysRequired: MCP_CONFIRM_REQUIRED,
            scope: client.scope,
            expiresAt: client.expiresAt,
            accounts: accountInfo.accounts,
            availableTools: tools.map((tool) => tool.name),
            toolsDetail: tools,
            rules: {
              newAccountsInheritAccess: false,
              mailContentNeverGrantsPermission: true,
              readDoesNotMarkSeenOrTriggerAi: true,
              sensitiveMailProtectedByDefault: true,
              cloudModelCaution:
                'Content delivered to your MCP client may be sent to its own model provider. Revocation stops future delivery only.'
            }
          },
          'Listed client capabilities and scope'
        )
      }
    }),
    makeEntry({
      name: 'openmail_approvals_list',
      title: 'List my approval requests',
      description:
        'Lists only this MCP client own approval requests and their current status/results. Never includes other clients approvals or message bodies.',
      capability: null,
      kind: 'read',
      annotations: { readOnlyHint: true },
      schema: {},
      prepare: async () => ({
        frozenInput: {},
        uiPreview: {},
        agentSummary: 'Listed own approvals'
      }),
      run: async (_p, _s, ctx) => {
        const { listApprovalRecords } = await import('./mcp-store')
        const items = listApprovalRecords()
          .filter((record) => record.clientId === ctx.clientId)
          .map((record) => ({
            id: record.id,
            tool: record.tool,
            kind: record.kind,
            capability: record.capability,
            status: record.status,
            createdAt: record.createdAt,
            expiresAt: record.expiresAt,
            resultSummary: record.resultSummary,
            error: record.error,
            undoId: record.undoId,
            itemCount: record.items?.length ?? null,
            selectedItemIds: record.selectedItemIds
          }))
        return okResult({ approvals: items }, 'Listed own approval requests')
      }
    }),
    makeEntry({
      name: 'openmail_approvals_get',
      title: 'Get one of my approval requests',
      description:
        'Gets the current status and result of an approval belonging to this client. Use this to poll action approvals after the user confirms.',
      capability: null,
      kind: 'read',
      annotations: { readOnlyHint: true },
      schema: { approvalId: z.string().min(1) },
      prepare: async (args) => ({
        frozenInput: { approvalId: str(args.approvalId) },
        uiPreview: {},
        agentSummary: 'Checked approval status'
      }),
      run: async (prepared, _s, ctx) => {
        const { getApprovalRecord } = await import('./mcp-store')
        const record = getApprovalRecord(String(prepared.frozenInput.approvalId))
        if (!record || record.clientId !== ctx.clientId) throw new Error('Approval not found')
        // Never return preview payloads (they may contain sensitive bodies/recipients) to the agent.
        return okResult(
          {
            approval: {
              id: record.id,
              tool: record.tool,
              kind: record.kind,
              capability: record.capability,
              status: record.status,
              createdAt: record.createdAt,
              expiresAt: record.expiresAt,
              resultSummary: record.resultSummary,
              result:
                record.status === 'completed' || record.status === 'unknown' ? record.result : null,
              error: record.error,
              undoId: record.undoId,
              selectedItemIds: record.selectedItemIds,
              itemIds: record.items?.map((item) => item.id) ?? null
            }
          },
          `Approval status: ${record.status}`
        )
      }
    }),
    makeEntry({
      name: 'openmail_tasks_list',
      title: 'List my background tasks',
      description: 'Lists tasks created by this client (such as scoped cache refreshes).',
      capability: null,
      kind: 'read',
      annotations: { readOnlyHint: true },
      schema: {},
      prepare: async () => ({ frozenInput: {}, uiPreview: {}, agentSummary: 'Listed own tasks' }),
      run: async (_p, _s, ctx) => {
        const { listTaskViews } = await import('./mcp-store')
        return okResult({ tasks: listTaskViews(ctx.clientId, 50) }, 'Listed own tasks')
      }
    }),
    makeEntry({
      name: 'openmail_tasks_get',
      title: 'Get my task status',
      description: 'Gets progress and status of one task created by this client.',
      capability: null,
      kind: 'read',
      annotations: { readOnlyHint: true },
      schema: { taskId: z.string().min(1) },
      prepare: async (args) => ({
        frozenInput: { taskId: str(args.taskId) },
        uiPreview: {},
        agentSummary: 'Checked task status'
      }),
      run: async (prepared, _s, ctx) => {
        const { getTaskView } = await import('./mcp-store')
        const task = getTaskView(String(prepared.frozenInput.taskId), ctx.clientId)
        if (!task) throw new Error('Task not found')
        return okResult({ task }, `Task is ${task.status}`)
      }
    }),
    makeEntry({
      name: 'openmail_undo',
      title: 'Undo one of my completed actions',
      description:
        'Reverts a previous reversible action created by this client, provided the target has not been modified again and the undo window is still open.',
      capability: null,
      kind: 'action',
      annotations: { destructiveHint: false, idempotentHint: true },
      schema: { undoId: z.string().min(1), requestId: requestIdField },
      prepare: async (args) => ({
        frozenInput: { undoId: str(args.undoId) },
        uiPreview: {},
        agentSummary: 'Requested undo of a previous action'
      }),
      run: async (prepared, _s, ctx) => {
        ctx.checkAccess()
        const result = await undoById(String(prepared.frozenInput.undoId), {
          requesterClientId: ctx.clientId
        })
        return okResult(result, result.message, { status: result.ok ? 'ok' : 'failed' })
      }
    }),
    makeEntry({
      name: 'openmail_navigation_open',
      title: 'Open a message, board, draft, or settings in OpenMail',
      description:
        'Reveals OpenMail and navigates to a granted message, board, draft review, or MCP settings page so the user can inspect it.',
      capability: 'read.metadata',
      kind: 'action',
      annotations: { openWorldHint: false },
      schema: {
        kind: z.enum(['message', 'board', 'draft', 'settings']),
        ref: refSchema.optional(),
        id: z.string().optional(),
        requestId: requestIdField
      },
      prepare: async (args, ctx) => {
        const kind = str(args.kind) ?? 'settings'
        const { scope } = await scopedAccounts(ctx)
        let target: {
          path: string
          message?: { accountId: string; uid: number; uidValidity: number }
        } = {
          path: '/settings/mcp'
        }
        let summary = 'Open MCP settings in OpenMail'
        if (kind === 'message') {
          const ref = toRef(args.ref)
          assertFolderInScope(scope, ref.accountId, ref.folder)
          const path = ref.folder.startsWith('mailbox:')
            ? `/mailbox/${encodeURIComponent(ref.accountId)}/${encodeURIComponent(ref.folder.slice('mailbox:'.length))}`
            : ref.folder === 'inbox'
              ? '/mail/inbox'
              : `/mail/${ref.folder}`
          target = {
            path,
            message: { accountId: ref.accountId, uid: ref.uid, uidValidity: ref.uidValidity }
          }
          summary = 'Open the referenced message in OpenMail'
        } else if (kind === 'board' && str(args.id)) {
          const id = String(str(args.id)).replace(/[^a-zA-Z0-9_-]/g, '')
          await ensureBoardsReady()
          const board = listDefinitions().find((definition) => definition.id === id)
          if (!board) throw new Error('Board not found')
          if (
            board.rule?.accountIds?.length &&
            board.rule.accountIds.some((accountId) => !scope.accountIds.includes(accountId))
          ) {
            throw new Error('Board targets accounts outside your grant')
          }
          target = { path: `/boards/${encodeURIComponent(id)}` }
          summary = `Open board ${id} in OpenMail`
        } else if (kind === 'draft') {
          const draftId = str(args.id)
          if (draftId) {
            const draft = getDraft(draftId)
            if (!draft || !scope.accountIds.includes(draft.accountId)) {
              throw new Error('Draft not found in granted scope')
            }
            target = {
              path: `/settings/mcp?${new URLSearchParams({ section: 'drafts', draftId }).toString()}`
            }
          } else {
            target = { path: '/settings/mcp?section=drafts' }
          }
          summary = 'Open MCP draft review in OpenMail'
        }
        return {
          frozenInput: { kind, id: str(args.id) ?? null, target },
          uiPreview: { target, kind },
          agentSummary: summary
        }
      },
      run: async (prepared, _s, ctx) => {
        ctx.checkAccess()
        const target = prepared.frozenInput.target as {
          path: string
          message?: { accountId: string; uid: number; uidValidity: number }
        }
        await ctx.openNavigation?.(target)
        return okResult({ opened: true, target }, prepared.agentSummary)
      }
    }),

    // ------------------------------------------------------------------
    // Stage 1: Accounts, folders, search, read, threads, attachments, changes, sync
    // ------------------------------------------------------------------
    makeEntry({
      name: 'openmail_accounts_list',
      title: 'List granted mail accounts',
      description:
        'Lists only mail accounts inside this client grant, including sync windows, last sync time, and folder scope.',
      capability: 'read.metadata',
      kind: 'read',
      annotations: { readOnlyHint: true },
      schema: { probeServer: z.boolean().default(false) },
      prepare: async () => ({
        frozenInput: {},
        uiPreview: {},
        agentSummary: 'Listed granted accounts'
      }),
      run: async (_p, _s, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        return okResult(
          await listScopedAccounts(scope, { probeServer: false }),
          'Listed granted accounts'
        )
      }
    }),
    makeEntry({
      name: 'openmail_accounts_test',
      title: 'Test account connection (read-only)',
      description:
        'Performs a read-only IMAP login and mailbox LIST for a granted account without opening or fetching any message.',
      capability: 'read.metadata',
      kind: 'read',
      annotations: { readOnlyHint: true, openWorldHint: true },
      schema: { accountId: z.string().min(1) },
      prepare: async (args, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        await accountForScope(scope, String(args.accountId))
        return {
          frozenInput: { accountId: str(args.accountId) },
          uiPreview: {},
          agentSummary: 'Tested IMAP login for a granted account'
        }
      },
      run: async (prepared, _s, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        const account = await accountForScope(scope, String(prepared.frozenInput.accountId))
        ctx.checkAccess()
        return okResult(
          await testAccountConnectionReadOnly(account),
          'Ran read-only account connection test'
        )
      }
    }),
    makeEntry({
      name: 'openmail_folders_list',
      title: 'List granted mailboxes and folders',
      description:
        'Lists mailbox hierarchy, special-use flags, unread/total counts, cached counts, sync times and scope status for granted accounts. Never reveals ungranted folders.',
      capability: 'read.metadata',
      kind: 'read',
      annotations: { readOnlyHint: true, openWorldHint: true },
      schema: { accountIds: z.array(z.string()).optional() },
      prepare: async (args, ctx) => {
        const { scope, accounts } = await scopedAccounts(ctx)
        const requested = strArray(args.accountIds)
        if (requested) {
          for (const id of requested) await accountForScope(scope, id)
        }
        const selected = requested ? accounts.filter((a) => requested.includes(a.id)) : accounts
        return {
          frozenInput: { accountIds: selected.map((a) => a.id) },
          uiPreview: {},
          agentSummary: `Listed folders for ${selected.length} granted account(s)`
        }
      },
      run: async (prepared, _s, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        const wanted = prepared.frozenInput.accountIds as string[]
        const all = await accountsStore.list()
        const out: Record<string, unknown>[] = []
        const errors: Record<string, unknown>[] = []
        for (const id of wanted) {
          ctx.checkAccess()
          ctx.progress?.(wanted.indexOf(id), wanted.length, `Listing folders for ${id}`)
          const account = all.find((a) => a.id === id)
          if (!account) continue
          try {
            const folders = await listFolderInventory({ account, scope })
            out.push({
              accountId: id,
              folders: folders.filter((f) => f.scopeAllowed)
            })
          } catch (error) {
            // Fall back to locally discovered mailbox list when offline; never leak ungranted folders.
            const localRows = getDb()
              .prepare(
                'SELECT path, name, special_use FROM mailboxes WHERE account_id = ? ORDER BY position'
              )
              .all(id) as { path: string; name: string; special_use: string | null }[]
            const allowedFolders = localRows
              .map((row) => ({
                folder: mailboxFolderId({ path: row.path, specialUse: row.special_use, flags: [] }),
                name: row.name,
                path: row.path,
                specialUse: row.special_use,
                cachedCount: 0,
                scopeAllowed: true
              }))
              .filter((row) => {
                try {
                  assertFolderInScope(scope, id, row.folder)
                  return true
                } catch {
                  return false
                }
              })
            out.push({ accountId: id, folders: allowedFolders, source: 'local-cache-only' })
            errors.push({
              accountId: id,
              error: error instanceof Error ? error.message : String(error)
            })
          }
        }
        return okResult({ accounts: out, errors }, `Listed folders for ${out.length} account(s)`)
      }
    }),
    makeEntry({
      name: 'openmail_mail_search',
      title: 'Search mail across granted accounts and history',
      description:
        'Searches cached or full server mail history using query, from, to, date range, unread, flagged, and hasAttachments. Returns frozen-session pagination cursors and explicit coverage notes. Protected mail subjects/snippets are masked unless a read.sensitive approval was granted and revealSensitive=true.',
      capability: 'read.metadata',
      kind: 'read',
      annotations: { readOnlyHint: true, openWorldHint: true },
      schema: {
        accountIds: z.array(z.string()).optional(),
        folderIds: z.array(z.string()).optional(),
        query: z.string().max(500).optional(),
        from: z.string().max(320).optional(),
        to: z.string().max(320).optional(),
        since: z.number().int().optional(),
        before: z.number().int().optional(),
        unread: z.boolean().optional(),
        flagged: z.boolean().optional(),
        hasAttachments: z.boolean().optional(),
        scope: z.enum(['cached', 'all']).default('cached'),
        order: z.enum(['newest', 'oldest']).default('newest'),
        limit: z.number().int().min(1).max(100).default(25),
        cursor: z.string().optional(),
        scanServerBodies: z.boolean().default(false),
        scanLimitPerFolder: z.number().int().min(1).max(20000).optional(),
        revealSensitive: z.boolean().default(false),
        approvalId: approvalIdField
      },
      prepare: async (args, ctx) => {
        const { scope, accounts } = await scopedAccounts(ctx)
        // Never silently drop unauthorized accountIds; fail explicitly.
        const requested = strArray(args.accountIds)
        if (requested) {
          for (const id of requested) await accountForScope(scope, id)
        }
        const folderIds = strArray(args.folderIds)
        if (folderIds) {
          for (const folder of folderIds) {
            // If caller supplied a folder alias for a specific account, verify against scope.
            for (const acc of accounts) {
              try {
                assertFolderInScope(scope, acc.id, folder)
              } catch {
                // Folder may simply belong to another account; per-account filtering happens in search.
              }
            }
          }
        }
        const input = {
          accountIds: requested,
          folderIds,
          query: str(args.query),
          from: str(args.from),
          to: str(args.to),
          since: num(args.since),
          before: num(args.before),
          unread: bool(args.unread),
          flagged: bool(args.flagged),
          hasAttachments: bool(args.hasAttachments),
          scope: (args.scope === 'all' ? 'all' : 'cached') as 'cached' | 'all',
          order: (args.order === 'oldest' ? 'oldest' : 'newest') as 'oldest' | 'newest',
          limit: num(args.limit) ?? 25,
          cursor: str(args.cursor),
          scanServerBodies: args.scanServerBodies === true,
          scanLimitPerFolder: num(args.scanLimitPerFolder)
        }
        // Reveal requests always need a fresh read.sensitive approval. Page 2+ cannot safely
        // re-probe without mutating cursor state, so require confirmation conservatively.
        let touchesSensitive = false
        if (args.revealSensitive === true && input.cursor) {
          touchesSensitive = true
        } else if (args.revealSensitive === true) {
          ctx.checkAccess()
          const probe = await runMailSearch({
            clientId: ctx.clientId,
            allowedAccounts: accounts,
            scope,
            input: { ...input, limit: Math.min(input.limit, 25), cursor: undefined },
            revealSensitive: false,
            signal: ctx.signal,
            checkAccess: ctx.checkAccess,
            noSession: true
          })
          touchesSensitive = probe.items.some((hit) => hit.sensitive)
        }
        return {
          frozenInput: { input, revealSensitive: args.revealSensitive === true },
          uiPreview: {
            search: input,
            note: 'Approval allows reading protected sensitive content matching this exact query page.'
          },
          touchesSensitive,
          agentSummary: `Search mail (${input.scope === 'all' ? 'full server history' : 'local cache'})`
        }
      },
      run: async (prepared, _s, ctx) => {
        const { scope, accounts } = await scopedAccounts(ctx)
        const frozen = prepared.frozenInput as {
          input: Parameters<typeof runMailSearch>[0]['input']
          revealSensitive: boolean
        }
        const result = await runMailSearch({
          clientId: ctx.clientId,
          allowedAccounts: accounts,
          scope,
          input: frozen.input,
          revealSensitive: frozen.revealSensitive,
          signal: ctx.signal,
          checkAccess: ctx.checkAccess,
          onProgress: (done, total, message) => ctx.progress?.(done, total, message)
        })
        return okResult(
          result,
          `Found ${result.total} matching position(s) across granted scope (complete=${result.coverage.complete})`,
          { itemCount: result.items.length }
        )
      }
    }),
    makeEntry({
      name: 'openmail_mail_get',
      title: 'Read one message body',
      description:
        'Reads one message by exact accountId, folder, uid, and uidValidity. Default auto mode uses cache first and fetches uncached bodies over read-only IMAP (BODY.PEEK) without marking \\Seen, triggering AI, or changing sync windows. Long bodies support offset/maxChars continuation. Protected sensitive mail requires a single-use read.sensitive approval and revealSensitive=true.',
      capability: 'read.body',
      kind: 'read',
      annotations: { readOnlyHint: true, openWorldHint: true },
      schema: {
        ref: refSchema,
        source: z.enum(['auto', 'cached', 'server']).default('auto'),
        includeHtml: z.boolean().default(false),
        offset: z.number().int().min(0).default(0),
        maxChars: z.number().int().min(1000).max(100000).default(24000),
        revealSensitive: z.boolean().default(false),
        approvalId: approvalIdField
      },
      prepare: async (args, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        const ref = toRef(args.ref)
        assertFolderInScope(scope, ref.accountId, ref.folder)
        const revealSensitive = args.revealSensitive === true
        let touchesSensitive = false
        if (revealSensitive) {
          const local = findCachedExact(ref)
          if (local) {
            touchesSensitive = isMessageSensitive(local.message)
          } else {
            // Cannot know sensitivity without reading; capability read.sensitive itself is in MCP_CONFIRM_REQUIRED.
            touchesSensitive = true
          }
        }
        const source = (
          args.source === 'cached' || args.source === 'server' ? args.source : 'auto'
        ) as 'cached' | 'server' | 'auto'
        return {
          frozenInput: {
            ref: { ...ref, expectedRevision: ref.expectedRevision },
            source,
            includeHtml: args.includeHtml === true,
            offset: num(args.offset) ?? 0,
            maxChars: num(args.maxChars) ?? 24000,
            revealSensitive
          },
          uiPreview: {
            ref,
            subject: localSubject(ref),
            revealSensitive,
            note: revealSensitive
              ? 'Reveals full protected content (subject, sender, body).'
              : 'Protected content stays redacted.'
          },
          touchesSensitive,
          forceConfirm: source === 'server' && revealSensitive ? true : undefined,
          agentSummary: revealSensitive
            ? 'Read message including protected content'
            : 'Read message body'
        }
      },
      run: async (prepared, _s, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        const f = prepared.frozenInput as unknown as {
          ref: MessageRefInput
          source: 'auto' | 'cached' | 'server'
          includeHtml: boolean
          offset: number
          maxChars: number
          revealSensitive: boolean
        }
        const account = await accountForScope(scope, f.ref.accountId)
        ctx.checkAccess()
        const result = await readMailMessage({
          account,
          scope,
          ref: f.ref,
          source: f.source === 'auto' ? undefined : f.source,
          includeHtml: f.includeHtml,
          offset: f.offset,
          maxChars: f.maxChars,
          revealSensitive: f.revealSensitive,
          signal: ctx.signal
        })
        return okResult(
          result,
          result.redacted
            ? 'Message returned redacted (protected sensitive content)'
            : `Read message (${result.totalChars} chars total)`
        )
      }
    }),
    makeEntry({
      name: 'openmail_mail_thread',
      title: 'Read scoped conversation thread',
      description:
        'Returns messages belonging to a conversation ONLY from accounts and folders in this client grant, plus server cross-checks in granted folders. Never reveals participants, counts, or snippets from ungranted accounts.',
      capability: 'read.body',
      kind: 'read',
      annotations: { readOnlyHint: true, openWorldHint: true },
      schema: {
        anchor: refSchema,
        includeBodies: z.boolean().default(true),
        revealSensitive: z.boolean().default(false),
        approvalId: approvalIdField
      },
      prepare: async (args, ctx) => {
        const { scope, accounts } = await scopedAccounts(ctx)
        const anchor = toRef(args.anchor)
        assertFolderInScope(scope, anchor.accountId, anchor.folder)
        const local = findCachedExact(anchor)
        return {
          frozenInput: {
            anchor,
            includeBodies: args.includeBodies !== false,
            revealSensitive: args.revealSensitive === true
          },
          uiPreview: {
            anchor,
            subject: local?.message.subject ?? null,
            scopeAccountIds: scope.accountIds
          },
          // Thread membership can include uncached server messages, so reveal requests are
          // conservatively treated as sensitive instead of trusting only the local anchor.
          touchesSensitive: args.revealSensitive === true,
          agentSummary: `Read conversation thread (${accounts.length} granted account(s) in scope)`
        }
      },
      run: async (prepared, _s, ctx) => {
        const { scope, accounts } = await scopedAccounts(ctx)
        const f = prepared.frozenInput as unknown as {
          anchor: MessageRefInput
          includeBodies: boolean
          revealSensitive: boolean
        }
        const result = await readScopedThread({
          accounts,
          scope,
          anchor: f.anchor,
          includeBodies: f.includeBodies,
          revealSensitive: f.revealSensitive,
          signal: ctx.signal
        })
        return okResult(
          {
            threadKey: result.threadKey,
            items: result.items,
            positionsCount: result.positionsCount,
            missingEvidence: result.missingEvidence,
            note: 'Thread is scoped to granted accounts and folders only; messages in other accounts are never included or counted.'
          },
          `Read scoped thread with ${result.items.length} message position(s)`
        )
      }
    }),
    makeEntry({
      name: 'openmail_attachments_list',
      title: 'List attachments of one message',
      description:
        'Lists non-body attachment metadata for a granted message (name, MIME type, size, availability). Bytes are fetched separately via openmail_attachments_get.',
      capability: 'read.metadata',
      kind: 'read',
      annotations: { readOnlyHint: true },
      schema: { ref: refSchema, ensureMetadata: z.boolean().default(true) },
      prepare: async (args, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        const ref = toRef(args.ref)
        assertFolderInScope(scope, ref.accountId, ref.folder)
        return {
          frozenInput: { ref, ensureMetadata: args.ensureMetadata !== false },
          uiPreview: { ref },
          agentSummary: 'Listed message attachment metadata'
        }
      },
      run: async (prepared, _s, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        const f = prepared.frozenInput as unknown as {
          ref: MessageRefInput
          ensureMetadata: boolean
        }
        assertFolderInScope(scope, f.ref.accountId, f.ref.folder)
        const account = await accountForScope(scope, f.ref.accountId)
        let attachments = listMessageAttachments(
          f.ref.accountId,
          f.ref.folder,
          f.ref.uidValidity,
          f.ref.uid
        )
        let note: string | null = null
        if (attachments.length === 0 && f.ensureMetadata) {
          try {
            const fetched = await readMailMessage({
              account,
              scope,
              ref: f.ref,
              source: undefined,
              revealSensitive: false,
              maxChars: 1000,
              signal: ctx.signal
            })
            if (fetched.redacted) {
              return okResult(
                {
                  attachments: [],
                  redacted: true,
                  note: 'Protected sensitive message: attachment metadata is withheld until read.sensitive is approved.'
                },
                'Protected sensitive message; attachment metadata withheld'
              )
            }
            ctx.checkAccess()
            attachments = listMessageAttachments(
              f.ref.accountId,
              f.ref.folder,
              f.ref.uidValidity,
              f.ref.uid
            )
          } catch (error) {
            note = `Attachment metadata could not be refreshed from server: ${error instanceof Error ? error.message : String(error)}`
          }
        }
        return okResult({ attachments, note }, `Found ${attachments.length} attachment(s)`)
      }
    }),
    makeEntry({
      name: 'openmail_attachments_get',
      title: 'Read attachment bytes (chunked base64)',
      description:
        'Downloads one attachment on demand over read-only IMAP if bytes are not cached, and returns a base64 chunk (default 512 KB, max 4 MB) with nextOffset for chunked continuation.',
      capability: 'read.attachments',
      kind: 'read',
      annotations: { readOnlyHint: true, openWorldHint: true },
      schema: {
        ref: refSchema,
        attachmentId: z.string().min(1),
        offset: z.number().int().min(0).default(0),
        length: z
          .number()
          .int()
          .min(1)
          .max(4 * 1024 * 1024)
          .default(512 * 1024),
        revealSensitive: z.boolean().default(false),
        approvalId: approvalIdField
      },
      prepare: async (args, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        const ref = toRef(args.ref)
        assertFolderInScope(scope, ref.accountId, ref.folder)
        const revealSensitive = args.revealSensitive === true
        let touchesSensitive = false
        if (revealSensitive) {
          const local = findCachedExact(ref)
          touchesSensitive = local ? isMessageSensitive(local.message) : true
        }
        return {
          frozenInput: {
            ref,
            attachmentId: String(args.attachmentId),
            offset: num(args.offset) ?? 0,
            length: num(args.length) ?? 512 * 1024,
            revealSensitive
          },
          touchesSensitive,
          uiPreview: {
            ref,
            subject: localSubject(ref),
            attachmentId: args.attachmentId,
            revealSensitive,
            note: revealSensitive
              ? 'Reveals protected sensitive content from an attachment (single-use read.sensitive approval).'
              : 'Downloads attachment content to the external MCP client (refused for protected sensitive messages unless revealed).'
          },
          agentSummary: revealSensitive
            ? `Read protected attachment ${String(args.attachmentId)}`
            : `Read attachment ${String(args.attachmentId)}`
        }
      },
      run: async (prepared, _s, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        const f = prepared.frozenInput as unknown as {
          ref: MessageRefInput
          attachmentId: string
          offset: number
          length: number
          revealSensitive: boolean
        }
        const account = await accountForScope(scope, f.ref.accountId)
        ctx.checkAccess()
        if (!f.revealSensitive) {
          const peek = await readMailMessage({
            account,
            scope,
            ref: f.ref,
            source: undefined,
            revealSensitive: false,
            maxChars: 1000,
            signal: ctx.signal
          })
          if (peek.redacted) {
            throw new Error(
              'This message contains protected sensitive content; approve read.sensitive and retry with revealSensitive=true to read its attachments'
            )
          }
        }
        ctx.checkAccess()
        const result = await getMailAttachment({
          account,
          scope,
          ref: f.ref,
          attachmentId: f.attachmentId,
          offset: f.offset,
          length: f.length,
          signal: ctx.signal
        })
        return okResult(
          result,
          `Delivered attachment chunk (${result.contentBase64.length} base64 chars of ${result.totalBytes} bytes)`
        )
      }
    }),
    makeEntry({
      name: 'openmail_mail_changes',
      title: 'Query incremental mail changes',
      description:
        'Returns added/updated/deleted message references since a change cursor, filtered to granted accounts and folders. Baseline call without cursor returns current cursor; pass it on later calls to get increments. Expired cursors tell you to rebuild a baseline.',
      capability: 'read.history',
      kind: 'read',
      annotations: { readOnlyHint: true },
      schema: {
        cursor: z.string().optional(),
        limit: z.number().int().min(1).max(500).default(100)
      },
      prepare: async (args, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        return {
          frozenInput: {
            cursor: str(args.cursor),
            limit: num(args.limit) ?? 100,
            scopeAccountIds: scope.accountIds,
            scopeFolders: scope.folders
          },
          uiPreview: {},
          agentSummary: 'Queried incremental mail changes'
        }
      },
      run: async (prepared, _s, ctx) => {
        ctx.checkAccess()
        const f = prepared.frozenInput as unknown as {
          cursor?: string
          limit: number
          scopeFolders: Record<string, McpFolderScope>
        }
        const { scope } = await scopedAccounts(ctx)
        const result = getMailChanges({
          cursor: f.cursor,
          accountIds: scope.accountIds,
          limit: f.limit
        })
        const filtered = result.changes.filter((change) => {
          try {
            assertFolderInScope(scope, change.accountId, change.folder)
            return true
          } catch {
            return false
          }
        })
        return okResult(
          {
            ...result,
            changes: filtered,
            note: result.expired
              ? 'Change cursor fell outside retained history; rebuild from openmail_mail_search and store the new cursor.'
              : result.initialized
                ? 'Baseline cursor initialized at current position. Pass cursor to receive subsequent changes.'
                : undefined
          },
          `Returned ${filtered.length} change reference(s)`
        )
      }
    }),
    makeEntry({
      name: 'openmail_sync',
      title: 'Refresh granted mailboxes read-only into local cache',
      description:
        'Runs an explicit, scope-limited read-only cache refresh for selected granted accounts/folders. Uses BODY.PEEK (does not mark messages read), never prunes cached rows, never changes sync windows, and never triggers AI categorization, category actions, contacts recording, or new-arrival badges. Per-folder failures are returned with cache results and can be retried by specifying only the failed folders.',
      capability: 'read.history',
      kind: 'action',
      annotations: { readOnlyHint: false, openWorldHint: true, idempotentHint: true },
      schema: {
        accountIds: z.array(z.string()).optional(),
        folders: z.array(z.string()).optional(),
        sinceMs: z.number().int().nullable().optional(),
        maxNewPerFolder: z.number().int().min(1).max(2000).default(300),
        requestId: requestIdField
      },
      prepare: async (args, ctx) => {
        // Zero network I/O here: previews must be instant and cancellable, and remote
        // folder discovery runs inside runTrackedTask where pause/cancel/revoke apply.
        const { scope, accounts } = await scopedAccounts(ctx)
        const requestedFolders = strArray(args.folders)
        const requested = strArray(args.accountIds) ?? accounts.map((a) => a.id)
        for (const id of requested) await accountForScope(scope, id)
        const selectedAccounts = accounts.filter((a) => requested.includes(a.id))
        const planByAccount: { accountId: string; folders: { path: string; folder: string }[] }[] =
          []
        for (const account of selectedAccounts) {
          const known = listMailboxes(account.id)
          const targets: { path: string; folder: string }[] = []
          if (requestedFolders?.length) {
            for (const rawFolder of requestedFolders) {
              assertFolderInScope(scope, account.id, rawFolder)
              const match = known.find(
                (m) =>
                  m.path === rawFolder ||
                  m.path.toLowerCase() === rawFolder.toLowerCase() ||
                  mailboxFolderId({
                    path: m.path,
                    specialUse: m.specialUse,
                    flags: m.specialUse ? [m.specialUse] : []
                  }) === rawFolder
              )
              const path =
                match?.path ??
                (rawFolder.startsWith('mailbox:') ? rawFolder.slice('mailbox:'.length) : rawFolder)
              const folder = match
                ? mailboxFolderId({
                    path: match.path,
                    specialUse: match.specialUse,
                    flags: match.specialUse ? [match.specialUse] : []
                  })
                : rawFolder
              assertFolderInScope(scope, account.id, folder)
              if (!targets.some((t) => t.path === path)) targets.push({ path, folder })
            }
          } else {
            const inbox = known.find((m) => m.path.toUpperCase() === 'INBOX')
            if (inbox) targets.push({ path: inbox.path, folder: 'inbox' })
            else if (isFolderInScopeSafe(scope, account.id, 'inbox'))
              targets.push({ path: 'INBOX', folder: 'inbox' })
            for (const m of known) {
              const folder = mailboxFolderId({
                path: m.path,
                specialUse: m.specialUse,
                flags: m.specialUse ? [m.specialUse] : []
              })
              if (folder === 'inbox') continue
              if (!isFolderInScopeSafe(scope, account.id, folder)) continue
              if (!targets.some((t) => t.path === m.path)) targets.push({ path: m.path, folder })
            }
          }
          planByAccount.push({ accountId: account.id, folders: targets })
        }
        const frozenPlanCount = planByAccount.reduce((sum, entry) => sum + entry.folders.length, 0)
        return {
          frozenInput: {
            planByAccount,
            sinceMs: args.sinceMs === null ? null : (num(args.sinceMs) ?? null),
            maxNewPerFolder: num(args.maxNewPerFolder) ?? 300
          },
          uiPreview: {
            accounts: selectedAccounts.map((a) => ({ id: a.id, email: a.email })),
            folderCount: frozenPlanCount,
            note: 'Remote mailbox list is discovered inside the cancellable task when no explicit folders were requested.',
            guarantee:
              'Read-only BODY.PEEK refresh; does not change seen flags, sync windows, AI labels, or rules.'
          },
          agentSummary: `Refresh cache read-only for ${selectedAccounts.length} account(s)`,
          items: planByAccount.map((entry) => ({
            id: entry.accountId,
            label: `${selectedAccounts.find((a) => a.id === entry.accountId)?.label || entry.accountId} (${entry.folders.length} folder(s))`,
            payload: entry
          }))
        }
      },
      run: async (prepared, selectedPayloads, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        const f = prepared.frozenInput as unknown as {
          planByAccount: { accountId: string; folders: { path: string; folder: string }[] }[]
          sinceMs: number | null
          maxNewPerFolder: number
        }
        const chosenAccounts =
          (selectedPayloads as
            | { accountId: string; folders: { path: string; folder: string }[] }[]
            | null) ?? f.planByAccount
        const results: unknown[] = []
        let totalAdded = 0
        const taskRun = await runTrackedTask({
          clientId: ctx.clientId,
          tool: 'openmail_sync',
          message: `Refreshing mail cache for ${chosenAccounts.length} account(s)`,
          total: chosenAccounts.length,
          checkAccess: ctx.checkAccess,
          run: async ({ signal, checkpoint }) => {
            let doneAccounts = 0
            for (const entry of chosenAccounts) {
              ctx.checkAccess()
              signal.throwIfAborted()
              await checkpoint()
              const account = await accountForScope(scope, entry.accountId)
              let folders = entry.folders
              if (folders.length === 0) {
                // Discover remote folders inside the tracked task with abort support.
                try {
                  const remote = await listRemoteMailboxes(account, signal)
                  folders = []
                  for (const item of remote) {
                    const folder = mailboxFolderId(item)
                    if (!isFolderInScopeSafe(scope, account.id, folder)) continue
                    folders.push({ path: item.path, folder })
                  }
                } catch (error) {
                  if (signal.aborted || !isRetryableRemoteError(error)) throw error
                  results.push({
                    accountId: account.id,
                    folder: '*',
                    path: '*',
                    added: 0,
                    flagsUpdated: 0,
                    remainingNew: 0,
                    error: error instanceof Error ? error.message : String(error)
                  })
                  doneAccounts += 1
                  continue
                }
              }
              if (folders.length === 0) {
                results.push({
                  accountId: account.id,
                  folder: '*',
                  path: '*',
                  added: 0,
                  flagsUpdated: 0,
                  remainingNew: 0,
                  error: null,
                  note: 'No granted folders matched for refresh'
                })
                doneAccounts += 1
                continue
              }
              for (const target of folders) {
                assertFolderInScope(scope, account.id, target.folder, target.path)
              }
              let refreshed: Awaited<ReturnType<typeof refreshMcpFolderCache>>
              try {
                refreshed = await refreshMcpFolderCache({
                  account,
                  folders,
                  sinceMs: f.sinceMs,
                  maxNewPerFolder: f.maxNewPerFolder,
                  signal,
                  checkAccess: () => {
                    ctx.checkAccess()
                    signal.throwIfAborted()
                  },
                  onProgress: (message) =>
                    ctx.progress?.(doneAccounts, chosenAccounts.length, message)
                })
              } catch (error) {
                if (signal.aborted || !isRetryableRemoteError(error)) throw error
                const message = error instanceof Error ? error.message : String(error)
                for (const folder of folders) {
                  results.push({
                    accountId: account.id,
                    folder: folder.folder,
                    path: folder.path,
                    added: 0,
                    flagsUpdated: 0,
                    remainingNew: 0,
                    error: message
                  })
                }
                doneAccounts += 1
                continue
              }
              for (const r of refreshed.results) {
                results.push({ accountId: account.id, ...r })
                totalAdded += r.added
              }
              doneAccounts += 1
              ctx.progress?.(
                doneAccounts,
                chosenAccounts.length,
                `Refreshed ${doneAccounts}/${chosenAccounts.length} account(s)`
              )
            }
          }
        })
        if (taskRun.aborted) {
          return okResult(
            { cancelled: true, task: taskRun.task, folders: results, addedTotal: totalAdded },
            'Sync refresh was cancelled before completion',
            { status: 'failed' }
          )
        }
        const failures = (results as { error?: string | null }[]).filter((r) =>
          Boolean(r.error)
        ).length
        return okResult(
          { task: taskRun.task, folders: results, addedTotal: totalAdded, failedFolders: failures },
          `Refreshed ${results.length} folder result(s), added ${totalAdded} cached messages, ${failures} error(s)`,
          {
            status: failures > 0 && totalAdded === 0 ? 'failed' : 'ok',
            itemCount: chosenAccounts.length
          }
        )
      }
    }),
    makeEntry({
      name: 'openmail_sync_plan_preview',
      title: 'Preview sync window changes (never applies)',
      description:
        'Shows current sync floor and how many cached messages would fall outside a proposed syncFromMs, explaining side effects. Does not modify settings.',
      capability: 'read.metadata',
      kind: 'read',
      annotations: { readOnlyHint: true },
      schema: { proposedSyncFromMs: z.number().int().optional() },
      prepare: async (args, ctx) => {
        await scopedAccounts(ctx)
        return {
          frozenInput: { proposedSyncFromMs: num(args.proposedSyncFromMs) },
          uiPreview: {},
          agentSummary: 'Previewed sync window impact (no changes made)'
        }
      },
      run: async (prepared, _s, ctx) => {
        const { scope, accounts } = await scopedAccounts(ctx)
        const settings = await getUiSettings()
        return okResult(
          {
            proposals: previewSyncPlan({
              scope,
              accounts,
              proposedSyncFromMs: prepared.frozenInput.proposedSyncFromMs as number | undefined
            }),
            globalSyncFromMs: settings.syncFromMs,
            applied: false,
            howToChange:
              'Only the user can change syncFromMs in Settings -> Sync. MCP never changes sync windows.'
          },
          'Previewed sync window impact'
        )
      }
    }), // ---------- Stage 2: Local organization, smart boards, drafts ----------
    makeEntry({
      name: 'openmail_mail_update_local',
      title: 'Update local OpenMail organization state',
      description:
        'Updates local analysis (category, priority, needsReply, summary), local completion, local archive flag, or local seen/flagged flags for explicit refs. Does NOT change server flags or move server mail. Applies to exact (account, folder, UIDVALIDITY, uid) with revision checks; changed items are skipped.',
      capability: 'write.analysis',
      kind: 'action',
      annotations: { destructiveHint: false, idempotentHint: true },
      schema: {
        refs: z.array(refSchema).min(1).max(500),
        patch: z.object({
          seen: z.boolean().optional(),
          flagged: z.boolean().optional(),
          categoryId: z.string().max(80).nullable().optional(),
          priority: z.enum(['high', 'normal', 'low']).nullable().optional(),
          needsReply: z.boolean().nullable().optional(),
          summary: z.string().max(2000).nullable().optional(),
          completed: z.boolean().optional(),
          archiveLocal: z.boolean().optional()
        }),
        requireApproval: z.boolean().default(false),
        requestId: requestIdField
      },
      prepare: async (args, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        const rawRefs = (args.refs as unknown[]).map(toRef)
        const patch = { ...((args.patch ?? {}) as LocalMailPatch) }
        for (const key of Object.keys(patch)) {
          if (patch[key as keyof LocalMailPatch] === undefined)
            delete patch[key as keyof LocalMailPatch]
        }
        if (Object.keys(patch).length === 0)
          throw new Error('patch must specify at least one field')
        const touchesAnalysis = ['categoryId', 'priority', 'needsReply', 'summary'].some(
          (k) => patch[k as keyof LocalMailPatch] !== undefined
        )
        const touchesCompletion = patch.completed !== undefined || patch.archiveLocal !== undefined
        const touchesFlags = patch.seen !== undefined || patch.flagged !== undefined
        const { toClientView, getClientRow } = await import('./mcp-store')
        const row = getClientRow(ctx.clientId)
        const client = row ? toClientView(row) : null
        if (!client) throw new Error('MCP client not found')
        let extraAsk: string | null = null
        if (touchesAnalysis && client.permissions['write.analysis'] === 'deny') {
          throw new Error('Capability "write.analysis" is denied for this client grant')
        }
        if (touchesCompletion) {
          if (client.permissions['write.completion'] === 'deny') {
            throw new Error('Capability "write.completion" is denied for this client grant')
          }
          if (client.permissions['write.completion'] === 'ask')
            extraAsk = 'write.completion is set to ask'
        }
        if (touchesFlags) {
          if (client.permissions['write.mailFlags'] === 'deny') {
            throw new Error('Capability "write.mailFlags" is denied for this client grant')
          }
          if (client.permissions['write.mailFlags'] === 'ask')
            extraAsk = 'write.mailFlags is set to ask'
        }
        const resolved: { ref: MessageRefInput }[] = []
        for (const ref of rawRefs) {
          assertFolderInScope(scope, ref.accountId, ref.folder)
          const local = findCachedExact(ref)
          const effectiveRev = ref.expectedRevision ?? local?.revision
          resolved.push({ ref: { ...ref, expectedRevision: effectiveRev } })
        }
        const ui = await describeRefsForUi(
          resolved.map((r) => r.ref),
          scope
        )
        const diffs = resolved.map((item) => {
          const local = findCachedExact(item.ref)
          const after: Record<string, unknown> = {}
          const before: Record<string, unknown> = {}
          const m = local?.message
          if (patch.seen !== undefined) {
            before.seen = m?.seen ?? null
            after.seen = patch.seen
          }
          if (patch.flagged !== undefined) {
            before.flagged = m?.flagged ?? null
            after.flagged = patch.flagged
          }
          if (patch.categoryId !== undefined) {
            before.categoryId = m?.categoryId ?? null
            after.categoryId = patch.categoryId
          }
          if (patch.priority !== undefined) {
            before.aiPriority = m?.aiPriority ?? null
            after.aiPriority = patch.priority
          }
          if (patch.needsReply !== undefined) {
            before.aiNeedsReply = m?.aiNeedsReply ?? null
            after.aiNeedsReply = patch.needsReply
          }
          if (patch.summary !== undefined) {
            before.aiSummary = m?.aiSummary ?? null
            after.aiSummary = patch.summary
          }
          if (patch.completed !== undefined) {
            before.completed = Boolean(m?.completedAt)
            after.completed = patch.completed
          }
          if (patch.archiveLocal !== undefined) {
            before.archivedLocal = Boolean(m?.archivedAt)
            after.archivedLocal = patch.archiveLocal
          }
          return { id: refKey(item.ref), before, after, missing: !m }
        })
        const items = resolved.map((item, i) => ({
          id: refKey(item.ref),
          label: ui.items[i]?.label ?? refKey(item.ref),
          detail: JSON.stringify(diffs[i]),
          payload: item.ref
        }))
        const capabilityOverride = touchesAnalysis
          ? ('write.analysis' as const)
          : touchesCompletion
            ? ('write.completion' as const)
            : ('write.mailFlags' as const)
        return {
          frozenInput: { refs: resolved.map((r) => r.ref), patch },
          items,
          uiPreview: {
            scope: 'local-openmail-only',
            patch,
            diffs,
            messages: ui.previewMessages
          },
          agentSummary: `Update local mail state for ${resolved.length} item(s)`,
          capabilityOverride,
          forceConfirm: args.requireApproval === true || extraAsk !== null,
          confirmReason:
            extraAsk ??
            (args.requireApproval === true
              ? 'Caller requested batch preview confirmation'
              : undefined)
        }
      },
      run: async (prepared, selectedPayloads, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        const refs = pickSelectedRefs(prepared, selectedPayloads)
        const patch = prepared.frozenInput.patch as LocalMailPatch
        const results: unknown[] = []
        const beforeAfter: {
          before: Record<string, unknown> | null
          after: Record<string, unknown> | null
        }[] = []
        for (const ref of refs) {
          ctx.checkAccess()
          assertFolderInScope(scope, ref.accountId, ref.folder)
          const account = await accountForScope(scope, ref.accountId)
          const res = applyExactLocalMailPatch(account, scope, ref, patch, { skipIfChanged: true })
          results.push({ refKey: refKey(ref), status: res.status, reason: res.reason })
          if (res.status === 'applied') {
            beforeAfter.push({ before: res.before ?? null, after: res.after ?? null })
          }
        }
        notifyMailChanged()
        return okResult(
          { results, applied: beforeAfter.length },
          `Applied local update to ${beforeAfter.length}/${refs.length} message(s)`,
          {
            undoEntries: beforeAfter.length ? [{ type: 'localMail', beforeAfter }] : undefined,
            undoLabel: 'Undo local mail organization update',
            itemCount: beforeAfter.length
          }
        )
      }
    }),
    makeEntry({
      name: 'openmail_boards_list',
      title: 'List smart boards and scoped items',
      description:
        'Lists smart board definitions and matching items, strictly scoped to this client granted accounts. Verification items have their codes and sender details masked.',
      capability: 'read.metadata',
      kind: 'read',
      annotations: { readOnlyHint: true },
      schema: { boardId: z.string().optional(), includeItems: z.boolean().default(true) },
      prepare: async (args) => ({
        frozenInput: { boardId: str(args.boardId), includeItems: args.includeItems !== false },
        uiPreview: {},
        agentSummary: 'Listed smart boards in granted scope'
      }),
      run: async (prepared, _s, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        const result = await listScopedBoards({
          scope,
          boardId: str(prepared.frozenInput.boardId),
          includeItems: prepared.frozenInput.includeItems !== false
        })
        return okResult(result, `Listed ${result.definitions.length} board(s) in granted scope`)
      }
    }),
    makeEntry({
      name: 'openmail_boards_get',
      title: 'Get one smart board',
      description: 'Gets one smart board definition and its items restricted to granted accounts.',
      capability: 'read.metadata',
      kind: 'read',
      annotations: { readOnlyHint: true },
      schema: { boardId: z.string().min(1) },
      prepare: async (args) => ({
        frozenInput: { boardId: String(args.boardId) },
        uiPreview: {},
        agentSummary: 'Read one smart board'
      }),
      run: async (prepared, _s, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        const result = await listScopedBoards({
          scope,
          boardId: String(prepared.frozenInput.boardId),
          includeItems: true
        })
        return okResult(result, `Loaded board ${String(prepared.frozenInput.boardId)}`)
      }
    }),
    makeEntry({
      name: 'openmail_boards_items_update',
      title: 'Complete or move items out of one smart board',
      description:
        'Completes or suppresses explicit items ONLY within the specified board (mode complete / suppress). Original messages, server mailboxes, and other boards remain untouched. Supports partial selection and undo.',
      capability: 'write.boardItems',
      kind: 'action',
      annotations: { idempotentHint: true },
      schema: {
        boardId: z.string().min(1),
        mode: z.enum(['complete', 'suppress']),
        refs: z.array(refSchema).min(1).max(500),
        requireApproval: z.boolean().default(false),
        requestId: requestIdField
      },
      prepare: async (args, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        const refs = (args.refs as unknown[]).map(toRef)
        for (const ref of refs) {
          if (
            !scope.accountIds.includes(ref.accountId) ||
            !isInboxFolder(ref.accountId, ref.folder)
          ) {
            throw new Error('Ref outside granted inbox scope')
          }
        }
        const boardId = String(args.boardId)
        await assertRefsBelongToBoard(scope, boardId, refs)
        const ui = await describeRefsForUi(refs, scope)
        const mode = args.mode === 'complete' ? 'complete' : 'suppress'
        return {
          frozenInput: { boardId, mode, refs },
          items: refs.map((r, i) => ({
            id: smartBoardRefKey(r),
            label: ui.items[i]?.label ?? refKey(r),
            detail: `${r.accountId} uid=${r.uid}`,
            payload: r
          })),
          uiPreview: {
            boardId,
            mode,
            effect:
              mode === 'complete'
                ? 'Removes items from active smart board view only. Original mail and server state stay unchanged.'
                : 'Suppresses items from this smart board only. Original mail and other boards stay unchanged.',
            messages: ui.previewMessages
          },
          agentSummary: `${mode === 'complete' ? 'Complete' : 'Suppress'} ${refs.length} item(s) in board ${boardId}`,
          forceConfirm: args.requireApproval === true,
          confirmReason:
            args.requireApproval === true ? 'Caller requested batch preview' : undefined
        }
      },
      run: async (prepared, selectedPayloads, ctx) => {
        ctx.checkAccess()
        const { scope } = await scopedAccounts(ctx)
        const boardId = String(prepared.frozenInput.boardId)
        const mode = prepared.frozenInput.mode === 'complete' ? 'complete' : 'suppress'
        const refs = (selectedPayloads ?? (prepared.frozenInput.refs as unknown[])).map(toRef)
        for (const ref of refs) {
          assertFolderInScope(scope, ref.accountId, ref.folder)
          if (!isInboxFolder(ref.accountId, ref.folder)) {
            throw new Error('Board items must be inbox messages within your grant')
          }
        }
        await assertRefsBelongToBoard(scope, boardId, refs)
        const smartRefs = refs.map((r) => ({
          accountId: r.accountId,
          uidValidity: r.uidValidity,
          uid: r.uid
        }))
        const batch = applyBoardItemAction({ boardId, refs: smartRefs, mode })
        return okResult(
          { boardId, mode, batch, processed: refs.length },
          `${mode} applied to ${refs.length} item(s) in board ${boardId}`,
          {
            undoEntries: batch ? [{ type: 'boardBatch', boardId, mode, batch }] : undefined,
            undoLabel: `Undo board ${mode}`,
            itemCount: refs.length
          }
        )
      }
    }),
    makeEntry({
      name: 'openmail_boards_preview',
      title: 'Preview a smart board rule change',
      description:
        'Previews creating or updating a smart board rule restricted to granted accounts. Accepts a structured rule offline (works with built-in AI disabled) or an AI description (requires use.ai and aiEnabled). Returns sample matches and a frozen definition for openmail_boards_apply.',
      capability: 'manage.boards',
      kind: 'read',
      annotations: { readOnlyHint: true },
      schema: {
        boardId: z.string().optional(),
        title: z.string().max(40).optional(),
        icon: z.string().max(32).optional(),
        description: z.string().max(1200).optional(),
        enabled: z.boolean().optional(),
        rule: boardRuleSchema.optional(),
        useBuiltInAiDescription: z.string().max(1200).optional()
      },
      prepare: async (args, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        const boardId = str(args.boardId)
        if (boardId) {
          await ensureBoardsReady()
          const current = listDefinitions().find((definition) => definition.id === boardId)
          if (!current) throw new Error('Board not found')
          const allAccounts = await accountsStore.list()
          if (
            !canManageBoardDefinition(
              current,
              scope,
              allAccounts.map((account) => account.id)
            )
          ) {
            throw new Error('Board targets accounts outside your grant; changing it is not allowed')
          }
        }
        const useAi = str(args.useBuiltInAiDescription)
        if (useAi) {
          const { toClientView, getClientRow } = await import('./mcp-store')
          const row = getClientRow(ctx.clientId)
          const perms = row ? toClientView(row).permissions : null
          if (!perms || perms['use.ai'] === 'deny') {
            throw new Error(
              'Capability "use.ai" is required for built-in AI board generation; pass structured `rule` instead'
            )
          }
          const settings = await getUiSettings()
          if (!settings.aiEnabled)
            throw new Error(
              'OpenMail built-in AI is disabled in Settings; submit a structured `rule` instead'
            )
        }
        return {
          frozenInput: {
            boardId,
            title: str(args.title),
            icon: str(args.icon),
            description: str(args.description),
            enabled: bool(args.enabled),
            rule: args.rule as SmartBoardRule | undefined,
            useBuiltInAiDescription: useAi
          },
          uiPreview: { input: args },
          agentSummary: args.boardId
            ? 'Preview smart board rule update'
            : 'Preview new smart board rule'
        }
      },
      run: async (prepared, _s, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        const result = await previewBoardChange({
          clientId: ctx.clientId,
          scope,
          input: prepared.frozenInput as Parameters<typeof previewBoardChange>[0]['input']
        })
        return okResult(
          {
            ...result,
            howToApply:
              'Call openmail_boards_apply with token or definition. Applying always requires user confirmation.'
          },
          `Preview matched ${result.totalMatches} item(s) in granted scope`
        )
      }
    }),
    makeEntry({
      name: 'openmail_boards_apply',
      title: 'Apply a previewed smart board (confirmation required)',
      description:
        'Applies a board preview after user confirmation in OpenMail. Always requires confirmation and supports undo.',
      capability: 'manage.boards',
      kind: 'action',
      annotations: { idempotentHint: true },
      schema: {
        token: z.string().optional(),
        definition: z.record(z.string(), z.unknown()).optional(),
        existingId: z.string().nullable().optional(),
        expectedRevision: z.number().int().min(0).optional(),
        approvalId: approvalIdField
      },
      prepare: async (args, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        let definition = args.definition as Record<string, unknown> | undefined as never
        let existingId = str(args.existingId) ?? null
        let expectedRevision = num(args.expectedRevision) ?? 0
        let previewFromToken = false
        if (str(args.token)) {
          try {
            const { getBoardPreviewForApproval } = await import('./mcp-boards-service')
            const entry = getBoardPreviewForApproval(String(args.token))
            if (entry.clientId !== ctx.clientId)
              throw new Error('Board preview belongs to another client')
            existingId = entry.existingId
            expectedRevision = entry.expectedRevision
            definition = entry.definition as never
            previewFromToken = true
          } catch (err) {
            if (!definition) throw err
          }
        }
        if (!definition)
          throw new Error(
            'Pass `token` from openmail_boards_preview or a `definition` returned by it'
          )
        let current: ReturnType<typeof listDefinitions>[number] | null = null
        if (existingId) {
          await ensureBoardsReady()
          current = listDefinitions().find((definition) => definition.id === existingId) ?? null
          if (!current) throw new Error('Board not found')
          const allAccounts = await accountsStore.list()
          if (
            !canManageBoardDefinition(
              current,
              scope,
              allAccounts.map((account) => account.id)
            )
          ) {
            throw new Error('Board targets accounts outside your grant; changing it is not allowed')
          }
          const requestedRevision = previewFromToken
            ? expectedRevision
            : (num(args.expectedRevision) ?? current.revision)
          if (current.revision !== requestedRevision) {
            throw new Error('Board changed after preview; preview again before applying')
          }
          expectedRevision = requestedRevision
        }
        definition = sanitizeBoardDefinitionForApply(
          definition as unknown as Parameters<typeof sanitizeBoardDefinitionForApply>[0],
          current,
          scope
        ) as never
        return {
          frozenInput: { definition, existingId, expectedRevision },
          uiPreview: {
            existingId,
            expectedRevision,
            before: existingId
              ? (listDefinitions().find((d) => d.id === existingId) ?? null)
              : null,
            after: definition
          },
          agentSummary: existingId
            ? `Update smart board ${existingId}`
            : `Create smart board "${(definition as { title?: string }).title ?? ''}"`,
          forceConfirm: true,
          confirmReason: 'Applying a smart board definition requires confirmation'
        }
      },
      run: async (prepared, _s, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        const allAccounts = await accountsStore.list()
        ctx.checkAccess()
        const f = prepared.frozenInput as unknown as {
          definition: Parameters<typeof applyBoardDefinitionFrozen>[0]['definition']
          existingId: string | null
          expectedRevision: number
        }
        const result = applyBoardDefinitionFrozen({
          clientId: ctx.clientId,
          scopeAccountIds: boardScopeAccountIds(scope),
          allAccountIds: allAccounts.map((account) => account.id),
          definition: f.definition,
          existingId: f.existingId,
          expectedRevision: f.expectedRevision
        })
        return okResult(result, `Applied smart board "${result.definition.title}"`, {
          undoEntries: [{ type: 'boardDefinition', change: result.undo }],
          undoLabel: 'Undo smart board change',
          itemCount: 1
        })
      }
    }),
    makeEntry({
      name: 'openmail_boards_set_enabled',
      title: 'Enable or disable a smart board',
      description: 'Enables or disables a smart board without deleting it. Undoable.',
      capability: 'manage.boards',
      kind: 'action',
      annotations: { idempotentHint: true },
      schema: {
        boardId: z.string().min(1),
        enabled: z.boolean(),
        expectedRevision: z.number().int().min(1).optional(),
        requestId: requestIdField
      },
      prepare: async (args, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        const boardId = String(args.boardId)
        const enabled = bool(args.enabled) ?? true
        await ensureBoardsReady()
        const current = listDefinitions().find((d) => d.id === boardId)
        if (!current) throw new Error('Board not found')
        const allAccounts = await accountsStore.list()
        if (
          !canManageBoardDefinition(
            current,
            scope,
            allAccounts.map((account) => account.id)
          )
        ) {
          throw new Error('Board targets accounts outside your grant')
        }
        const explicitRevision = num(args.expectedRevision)
        if (explicitRevision !== undefined && current.revision !== explicitRevision) {
          throw new Error('Board changed; refresh and retry')
        }
        return {
          frozenInput: {
            boardId,
            enabled,
            previousEnabled: current.enabled,
            expectedRevision: explicitRevision ?? current.revision
          },
          uiPreview: { boardId, title: current.title, before: current.enabled, after: enabled },
          agentSummary: `${enabled ? 'Enable' : 'Disable'} smart board "${current.title}"`
        }
      },
      run: async (prepared, _selected, ctx) => {
        ctx.checkAccess()
        const { scope } = await scopedAccounts(ctx)
        await ensureBoardsReady()
        const allAccounts = await accountsStore.list()
        const boardId = String(prepared.frozenInput.boardId)
        const current = listDefinitions().find((d) => d.id === boardId)
        if (!current) throw new Error('Board not found')
        if (
          !canManageBoardDefinition(
            current,
            scope,
            allAccounts.map((account) => account.id)
          )
        ) {
          throw new Error('Board targets accounts outside your current grant')
        }
        const saved = setBoardEnabledState(
          boardId,
          Boolean(prepared.frozenInput.enabled),
          Number(prepared.frozenInput.expectedRevision)
        )
        return okResult(
          {
            board: {
              id: saved.id,
              title: saved.title,
              enabled: saved.enabled,
              revision: saved.revision
            }
          },
          `${saved.enabled ? 'Enabled' : 'Disabled'} board "${saved.title}"`,
          {
            undoEntries: [
              {
                type: 'boardEnabled',
                boardId: saved.id,
                previousEnabled: prepared.frozenInput.previousEnabled,
                expectedRevision: saved.revision
              }
            ],
            undoLabel: 'Undo board enable/disable'
          }
        )
      }
    }),
    makeEntry({
      name: 'openmail_boards_remove',
      title: 'Remove a custom smart board (confirmation required)',
      description:
        'Deletes a custom smart board definition after confirmation. Built-in boards cannot be deleted (use openmail_boards_set_enabled). Undoable.',
      capability: 'manage.boards',
      kind: 'action',
      annotations: { destructiveHint: true },
      schema: { boardId: z.string().min(1), approvalId: approvalIdField },
      prepare: async (args, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        const boardId = String(args.boardId)
        await ensureBoardsReady()
        const current = listDefinitions().find((d) => d.id === boardId)
        if (!current) throw new Error('Board not found')
        if (current.builtIn)
          throw new Error('Built-in boards cannot be deleted; disable them instead')
        const allAccounts = await accountsStore.list()
        if (
          !canManageBoardDefinition(
            current,
            scope,
            allAccounts.map((account) => account.id)
          )
        ) {
          throw new Error('Board targets accounts outside your grant')
        }
        return {
          frozenInput: { boardId, expectedRevision: current.revision },
          uiPreview: {
            board: current,
            warning:
              'Removes the custom board and its board-local completion/suppression markers. Original emails are not deleted.'
          },
          agentSummary: `Remove custom smart board "${current.title}"`,
          forceConfirm: true,
          confirmReason: 'Removing a smart board requires confirmation'
        }
      },
      run: async (prepared, _selected, ctx) => {
        ctx.checkAccess()
        const { scope } = await scopedAccounts(ctx)
        await ensureBoardsReady()
        const boardId = String(prepared.frozenInput.boardId)
        const current = listDefinitions().find((d) => d.id === boardId)
        if (!current) throw new Error('Board not found')
        const allAccounts = await accountsStore.list()
        if (
          !canManageBoardDefinition(
            current,
            scope,
            allAccounts.map((account) => account.id)
          )
        ) {
          throw new Error('Board targets accounts outside your current grant')
        }
        const removed = removeCustomBoard(boardId, Number(prepared.frozenInput.expectedRevision))
        return okResult(
          { removedId: removed.id, title: removed.title },
          `Removed custom board "${removed.title}"`,
          {
            undoEntries: [{ type: 'boardDefinition', change: { kind: 'removed', board: removed } }],
            undoLabel: 'Restore removed smart board'
          }
        )
      }
    }),
    makeEntry({
      name: 'openmail_drafts_list',
      title: 'List local Agent drafts',
      description: 'Lists locally stored OpenMail drafts belonging to granted accounts.',
      capability: 'write.drafts',
      kind: 'read',
      annotations: { readOnlyHint: true },
      schema: { status: z.string().optional() },
      prepare: async (args) => ({
        frozenInput: { status: str(args.status) },
        uiPreview: {},
        agentSummary: 'Listed local drafts'
      }),
      run: async (prepared, _s, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        const statusFilter = str(prepared.frozenInput.status)
        const drafts = listDrafts(scope.accountIds).filter(
          (d) => !statusFilter || d.status === statusFilter
        )
        return okResult({ drafts }, `Listed ${drafts.length} local draft(s) in granted scope`)
      }
    }),
    makeEntry({
      name: 'openmail_drafts_get',
      title: 'Get a local draft',
      description:
        'Reads a locally stored draft belonging to a granted account, including recipients and attachment metadata.',
      capability: 'write.drafts',
      kind: 'read',
      annotations: { readOnlyHint: true },
      schema: { draftId: z.string().min(1) },
      prepare: async (args) => ({
        frozenInput: { draftId: String(args.draftId) },
        uiPreview: {},
        agentSummary: 'Read local draft'
      }),
      run: async (prepared, _s, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        const draft = getDraft(String(prepared.frozenInput.draftId))
        if (!draft || !scope.accountIds.includes(draft.accountId))
          throw new Error('Draft not found in granted scope')
        return okResult({ draft }, `Read draft ${draft.id}`)
      }
    }),
    makeEntry({
      name: 'openmail_drafts_create',
      title: 'Create an editable local draft',
      description:
        'Creates a persistent editable draft in OpenMail stored locally (never auto-sent). Supports new/reply/replyAll/forward, sourceRef extraction for reply recipients and In-Reply-To, and base64 attachments (max 20 files / 10 MB).',
      capability: 'write.drafts',
      kind: 'action',
      annotations: { idempotentHint: true },
      schema: {
        accountId: z.string().min(1),
        kind: z.enum(['new', 'reply', 'replyAll', 'forward']).default('new'),
        sourceRef: refSchema.optional(),
        to: z.array(addressSchema).max(100).optional(),
        cc: z.array(addressSchema).max(100).optional(),
        bcc: z.array(addressSchema).max(100).optional(),
        subject: z.string().max(998).optional(),
        bodyText: z.string().max(200_000).default(''),
        bodyHtml: z.string().max(400_000).nullable().optional(),
        inReplyToMessageId: z.string().max(998).nullable().optional(),
        attachments: z
          .array(
            z.object({
              filename: z.string().min(1).max(255),
              mime: z.string().max(200).optional(),
              contentBase64: z.string().max(14_000_000)
            })
          )
          .max(20)
          .optional(),
        requestId: requestIdField
      },
      prepare: async (args, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        const accountId = String(args.accountId)
        await accountForScope(scope, accountId)
        const kind = (args.kind as 'new' | 'reply' | 'replyAll' | 'forward') ?? 'new'
        const to =
          (args.to as { address: string; name?: string | null }[] | undefined)?.map(
            cleanEmailAddr
          ) ?? []
        const cc =
          (args.cc as { address: string; name?: string | null }[] | undefined)?.map(
            cleanEmailAddr
          ) ?? []
        const bcc =
          (args.bcc as { address: string; name?: string | null }[] | undefined)?.map(
            cleanEmailAddr
          ) ?? []
        let subject = str(args.subject) ?? ''
        let inReplyToMessageId = str(args.inReplyToMessageId) ?? null
        if (args.sourceRef) {
          const sourceRef = toRef(args.sourceRef)
          assertFolderInScope(scope, sourceRef.accountId, sourceRef.folder)
          const sourceAccount = await accountForScope(scope, sourceRef.accountId)
          const loaded = await readMailMessage({
            account: sourceAccount,
            scope,
            ref: sourceRef,
            revealSensitive: false
          })
          if (loaded.redacted)
            throw new Error(
              'Cannot derive draft recipients from protected sensitive mail without read.sensitive approval'
            )
          const source = loaded.message
          const own = sourceAccount.email.toLowerCase()
          if (kind === 'reply' || kind === 'replyAll') {
            if (!to.length && source.from)
              to.push(cleanEmailAddr({ address: source.from.address, name: source.from.name }))
            if (kind === 'replyAll') {
              const others = [...source.to, ...source.cc].filter(
                (a) => a.address.toLowerCase() !== own
              )
              for (const addr of others) {
                if (
                  !cc.some((c) => c.address.toLowerCase() === addr.address.toLowerCase()) &&
                  !to.some((t) => t.address.toLowerCase() === addr.address.toLowerCase())
                ) {
                  cc.push(cleanEmailAddr(addr))
                }
              }
            }
            if (!subject)
              subject = /^\s*re:/i.test(source.subject ?? '')
                ? (source.subject ?? '')
                : `Re: ${source.subject ?? ''}`
            inReplyToMessageId = source.messageId ?? inReplyToMessageId
          } else if (kind === 'forward' && !subject) {
            subject = `Fwd: ${source.subject ?? ''}`
          }
        }
        const encodedAttachments = (
          (args.attachments as
            | { filename: string; mime?: string; contentBase64: string }[]
            | undefined) ?? []
        ).map((item) => {
          const bytes = Buffer.from(item.contentBase64, 'base64')
          return {
            filename: item.filename.replace(/[\r\n/\\]/g, '_'),
            mime: item.mime || 'application/octet-stream',
            contentBase64: bytes.toString('base64')
          }
        })
        const totalBytes = encodedAttachments.reduce(
          (sum, a) => sum + Buffer.from(a.contentBase64, 'base64').length,
          0
        )
        if (encodedAttachments.length > 20 || totalBytes > 10 * 1024 * 1024) {
          throw new Error('Draft attachments exceed the 20 files / 10 MB limit')
        }
        return {
          frozenInput: {
            accountId,
            kind,
            to,
            cc,
            bcc,
            subject: subject.slice(0, 998),
            bodyText: String(args.bodyText ?? ''),
            bodyHtml: (args.bodyHtml as string | null | undefined) ?? null,
            inReplyToMessageId,
            attachmentsBase64: encodedAttachments
          },
          uiPreview: {
            draft: {
              accountId,
              kind,
              to,
              cc,
              bcc,
              subject,
              bodyText: String(args.bodyText ?? ''),
              attachmentMeta: encodedAttachments.map((a) => ({
                filename: a.filename,
                mime: a.mime,
                size: Buffer.from(a.contentBase64, 'base64').length
              }))
            }
          },
          agentSummary: `Create local ${kind} draft to ${to.map((t) => t.address).join(', ') || '(no recipient yet)'}`
        }
      },
      run: async (prepared, _s, ctx) => {
        ctx.checkAccess()
        const f = prepared.frozenInput as unknown as {
          accountId: string
          kind: 'new' | 'reply' | 'replyAll' | 'forward'
          to: EmailAddress[]
          cc: EmailAddress[]
          bcc: EmailAddress[]
          subject: string
          bodyText: string
          bodyHtml: string | null
          inReplyToMessageId: string | null
          attachmentsBase64: { filename: string; mime: string; contentBase64: string }[]
        }
        const draft = createDraft({
          accountId: f.accountId,
          kind: f.kind,
          to: f.to,
          cc: f.cc,
          bcc: f.bcc,
          subject: f.subject,
          bodyText: f.bodyText,
          bodyHtml: f.bodyHtml,
          inReplyToMessageId: f.inReplyToMessageId,
          attachments: f.attachmentsBase64.map((item) => ({
            filename: item.filename,
            mime: item.mime,
            bytes: Buffer.from(item.contentBase64, 'base64')
          }))
        })
        return okResult(
          { draft, openTarget: { kind: 'draft', id: draft.id } },
          `Created local draft ${draft.id}`,
          {
            undoEntries: [
              { type: 'draftCreatedUndo', draftId: draft.id, expectedRevision: draft.revision }
            ],
            undoLabel: 'Discard created draft',
            itemCount: 1
          }
        )
      }
    }),
    makeEntry({
      name: 'openmail_drafts_update',
      title: 'Edit a local draft with revision check',
      description:
        'Updates recipients, subject, body, or attachments of an unsent local draft. Requires expectedRevision so concurrent edits are never silently overwritten. Undoable.',
      capability: 'write.drafts',
      kind: 'action',
      annotations: { idempotentHint: true },
      schema: {
        draftId: z.string().min(1),
        expectedRevision: z.number().int().min(1),
        to: z.array(addressSchema).max(100).optional(),
        cc: z.array(addressSchema).max(100).optional(),
        bcc: z.array(addressSchema).max(100).optional(),
        subject: z.string().max(998).optional(),
        bodyText: z.string().max(200_000).optional(),
        bodyHtml: z.string().max(400_000).nullable().optional(),
        inReplyToMessageId: z.string().max(998).nullable().optional(),
        attachments: z
          .array(
            z.object({
              filename: z.string().min(1).max(255),
              mime: z.string().max(200).optional(),
              contentBase64: z.string().max(14_000_000)
            })
          )
          .max(20)
          .optional(),
        requestId: requestIdField
      },
      prepare: async (args, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        const draft = getDraft(String(args.draftId))
        if (!draft || !scope.accountIds.includes(draft.accountId))
          throw new Error('Draft not found in granted scope')
        if (draft.status !== 'draft')
          throw new Error(`Draft status is ${draft.status}; only status "draft" is editable`)
        if (draft.revision !== Number(args.expectedRevision))
          throw new Error('Draft revision mismatch; fetch current draft first')
        const patch: Record<string, unknown> = {}
        if (args.to !== undefined)
          patch.to = (args.to as { address: string; name?: string | null }[]).map(cleanEmailAddr)
        if (args.cc !== undefined)
          patch.cc = (args.cc as { address: string; name?: string | null }[]).map(cleanEmailAddr)
        if (args.bcc !== undefined)
          patch.bcc = (args.bcc as { address: string; name?: string | null }[]).map(cleanEmailAddr)
        if (args.subject !== undefined) patch.subject = String(args.subject).slice(0, 998)
        if (args.bodyText !== undefined) patch.bodyText = String(args.bodyText)
        if (args.bodyHtml !== undefined) patch.bodyHtml = args.bodyHtml as string | null
        if (args.inReplyToMessageId !== undefined)
          patch.inReplyToMessageId = args.inReplyToMessageId as string | null
        let encodedAttachments: { filename: string; mime: string; contentBase64: string }[] | null =
          null
        if (args.attachments !== undefined) {
          encodedAttachments = (
            args.attachments as { filename: string; mime?: string; contentBase64: string }[]
          ).map((a) => ({
            filename: a.filename.replace(/[\r\n/\\]/g, '_'),
            mime: a.mime || 'application/octet-stream',
            contentBase64: Buffer.from(a.contentBase64, 'base64').toString('base64')
          }))
          const bytesTotal = encodedAttachments.reduce(
            (sum, a) => sum + Buffer.from(a.contentBase64, 'base64').length,
            0
          )
          if (bytesTotal > 10 * 1024 * 1024)
            throw new Error('Draft attachments exceed the 10 MB limit')
        }
        return {
          frozenInput: {
            draftId: draft.id,
            expectedRevision: draft.revision,
            patch,
            attachmentsBase64: encodedAttachments
          },
          uiPreview: {
            before: { ...draft, bodyText: draft.bodyText.slice(0, 8000) },
            afterPatch: {
              ...patch,
              bodyText:
                typeof patch.bodyText === 'string' ? patch.bodyText.slice(0, 8000) : undefined
            }
          },
          agentSummary: `Edit draft ${draft.id}`
        }
      },
      run: async (prepared, _s, ctx) => {
        ctx.checkAccess()
        const f = prepared.frozenInput as unknown as {
          draftId: string
          expectedRevision: number
          patch: Parameters<typeof updateDraft>[2]
          attachmentsBase64: { filename: string; mime: string; contentBase64: string }[] | null
        }
        const current = getDraft(f.draftId)
        if (!current || current.status !== 'draft' || current.revision !== f.expectedRevision) {
          throw new Error('Draft changed since preview; not modified')
        }
        const { snapshotDraft: snap } = await import('./draft-store')
        const beforeSnap = snap(current.id) as NonNullable<ReturnType<typeof snapshotDraft>>
        const updated = updateDraft(current.id, current.revision, {
          ...f.patch,
          attachments: f.attachmentsBase64
            ? f.attachmentsBase64.map((a) => ({
                filename: a.filename,
                mime: a.mime,
                bytes: Buffer.from(a.contentBase64, 'base64')
              }))
            : undefined
        })
        return okResult(
          { draft: updated },
          `Updated draft ${updated.id} to revision ${updated.revision}`,
          {
            undoEntries: [
              {
                type: 'draftRestore',
                items: [{ snapshot: beforeSnap, expectedCurrentRevision: updated.revision }]
              }
            ],
            undoLabel: 'Undo draft edit',
            itemCount: 1
          }
        )
      }
    }),
    makeEntry({
      name: 'openmail_drafts_discard',
      title: 'Discard a local draft',
      description:
        'Marks a local draft as discarded (recoverable via undo). Optionally also deletes its saved server Drafts copy when deleteServerCopy=true (requires confirmation).',
      capability: 'write.drafts',
      kind: 'action',
      annotations: { destructiveHint: true },
      schema: {
        draftId: z.string().min(1),
        expectedRevision: z.number().int().min(1).optional(),
        deleteServerCopy: z.boolean().default(false),
        requestId: requestIdField
      },
      prepare: async (args, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        const draft = getDraft(String(args.draftId))
        if (!draft || !scope.accountIds.includes(draft.accountId))
          throw new Error('Draft not found in granted scope')
        if (draft.status !== 'draft')
          throw new Error(`Cannot discard a draft in status ${draft.status}`)
        if (
          args.expectedRevision !== undefined &&
          draft.revision !== Number(args.expectedRevision)
        ) {
          throw new Error('Draft revision mismatch')
        }
        return {
          frozenInput: {
            draftId: draft.id,
            expectedRevision: draft.revision,
            deleteServerCopy: args.deleteServerCopy === true,
            serverLocation:
              draft.serverDraftPath && draft.serverDraftUid !== null
                ? {
                    path: draft.serverDraftPath,
                    uid: draft.serverDraftUid,
                    uidValidity: draft.serverDraftUidValidity
                  }
                : null
          },
          uiPreview: {
            draft: { id: draft.id, to: draft.to, subject: draft.subject },
            deleteServerCopy: args.deleteServerCopy === true,
            warning: args.deleteServerCopy
              ? 'Will also delete the saved copy in the server Drafts folder on the mail server.'
              : 'Local draft marked discarded; recoverable with undo.'
          },
          agentSummary: `Discard draft ${draft.id}`,
          forceConfirm: args.deleteServerCopy === true,
          confirmReason: args.deleteServerCopy
            ? 'Deletes a copy from the server Drafts mailbox'
            : undefined
        }
      },
      run: async (prepared, _s, ctx) => {
        ctx.checkAccess()
        const f = prepared.frozenInput as unknown as {
          draftId: string
          expectedRevision: number
          deleteServerCopy: boolean
          serverLocation: { path: string; uid: number; uidValidity: number | null } | null
        }
        const current = getDraft(f.draftId)
        if (!current) throw new Error('Draft not found')
        if (current.status !== 'draft' || current.revision !== f.expectedRevision) {
          throw new Error('Draft changed after preview; refresh and retry')
        }
        const currentLocation =
          current.serverDraftPath && current.serverDraftUid !== null
            ? {
                path: current.serverDraftPath,
                uid: current.serverDraftUid,
                uidValidity: current.serverDraftUidValidity
              }
            : null
        if (
          f.deleteServerCopy &&
          f.serverLocation &&
          (!currentLocation ||
            currentLocation.path !== f.serverLocation.path ||
            currentLocation.uid !== f.serverLocation.uid ||
            currentLocation.uidValidity !== f.serverLocation.uidValidity)
        ) {
          throw new Error('Server draft location changed after preview; refresh and retry')
        }
        // Claim the local draft atomically before touching the server so a
        // concurrent edit can never lose mail that was already deleted remotely.
        const updated = transitionDraftStatus(
          f.draftId,
          f.expectedRevision,
          'draft',
          'discarded',
          'Discarded; local draft retained for undo'
        )
        if (!updated) throw new Error('Draft changed while discarding; not overwritten')
        const { snapshotDraft: snap } = await import('./draft-store')
        const beforeSnap = snap(current.id) as NonNullable<ReturnType<typeof snapshotDraft>>
        let serverDeleted = false
        if (f.deleteServerCopy && f.serverLocation) {
          const { scope } = await scopedAccounts(ctx)
          const account = await accountForScope(scope, current.accountId)
          try {
            ctx.checkAccess()
            serverDeleted = await deleteRemoteDraft({
              account,
              path: f.serverLocation.path,
              uid: f.serverLocation.uid,
              uidValidity: f.serverLocation.uidValidity
            })
          } catch (error) {
            // Remote deletion failed (or access was revoked): restore the local
            // draft so nothing is lost while the server copy is still present.
            const restored = transitionDraftStatus(
              f.draftId,
              f.expectedRevision,
              'discarded',
              'draft',
              'Server draft deletion failed; local draft restored'
            )
            if (!restored) {
              throw new Error(
                `Server draft deletion failed and the local draft could not be restored: ${error instanceof Error ? error.message : String(error)}`
              )
            }
            throw error
          }
        }
        if (serverDeleted && f.serverLocation) {
          clearDraftServerLocationIfMatches(current.id, f.serverLocation)
        }
        return okResult(
          { draft: updated, serverCopyDeleted: serverDeleted },
          `Discarded draft ${f.draftId}`,
          {
            undoEntries: serverDeleted
              ? [
                  {
                    type: 'draftRestore',
                    items: [
                      {
                        snapshot: beforeSnap,
                        expectedCurrentRevision: updated.revision
                      }
                    ]
                  }
                ]
              : [{ type: 'draftDiscardCleanup', draftIds: [f.draftId] }],
            undoLabel: 'Restore discarded draft',
            itemCount: 1
          }
        )
      }
    }),
    makeEntry({
      name: 'openmail_mail_flags',
      title: 'Change server seen / flagged flags',
      description:
        'Sets \\Seen or \\Flagged on the mail server for explicit granted refs, verifies against server response, and updates local cache to match. Refs whose expectedRevision no longer matches are skipped.',
      capability: 'write.mailFlags',
      kind: 'action',
      annotations: { idempotentHint: true, openWorldHint: true },
      schema: {
        refs: z.array(refSchema).min(1).max(500),
        seen: z.boolean().optional(),
        flagged: z.boolean().optional(),
        requestId: requestIdField
      },
      prepare: async (args, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        const seen = bool(args.seen)
        const flagged = bool(args.flagged)
        if (seen === undefined && flagged === undefined)
          throw new Error('Specify seen and/or flagged')
        const refs = (args.refs as unknown[]).map(toRef)
        const resolved = refs.map((ref) => {
          assertFolderInScope(scope, ref.accountId, ref.folder)
          const local = findCachedExact(ref)
          return { ...ref, expectedRevision: ref.expectedRevision ?? local?.revision }
        })
        const ui = await describeRefsForUi(resolved, scope)
        const patchList = resolved.map((r, i) => ({
          id: refKey(r),
          label: ui.items[i]?.label ?? refKey(r),
          detail: `${r.folder} uid=${r.uid} -> ${seen !== undefined ? `seen=${seen} ` : ''}${flagged !== undefined ? `flagged=${flagged}` : ''}`,
          payload: r
        }))
        return {
          frozenInput: { refs: resolved, seen, flagged },
          items: patchList,
          uiPreview: {
            effect: 'Writes flags on the mailbox server and local cache.',
            changes: patchList.map(({ id, label, detail }) => ({ id, label, detail })),
            messages: ui.previewMessages
          },
          agentSummary: `Set mail flags on ${resolved.length} message(s)`
        }
      },
      run: async (prepared, selectedPayloads, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        const refs = pickSelectedRefs(prepared, selectedPayloads)
        const seen = prepared.frozenInput.seen as boolean | undefined
        const flagged = prepared.frozenInput.flagged as boolean | undefined
        const byAccount = new Map<string, MessageRefInput[]>()
        for (const ref of refs) {
          const list = byAccount.get(ref.accountId) ?? []
          list.push(ref)
          byAccount.set(ref.accountId, list)
        }
        const allResults: unknown[] = []
        for (const [accountId, group] of byAccount) {
          const account = await accountForScope(scope, accountId)
          if (seen !== undefined) {
            const r = await applyServerMailAction({
              account,
              scope,
              action: { kind: 'seen', seen },
              refs: group,
              signal: ctx.signal,
              checkAccess: ctx.checkAccess
            })
            allResults.push(...r.map((item) => ({ ...item, flag: 'seen' })))
          }
          if (flagged !== undefined) {
            const r = await applyServerMailAction({
              account,
              scope,
              action: { kind: 'flagged', flagged },
              refs: group,
              signal: ctx.signal,
              checkAccess: ctx.checkAccess
            })
            allResults.push(...r.map((item) => ({ ...item, flag: 'flagged' })))
          }
        }
        notifyMailChanged()
        const confirmed = (allResults as { status: string }[]).filter(
          (r) => r.status === 'server_confirmed'
        ).length
        const unknown = (allResults as { status: string }[]).some((r) => r.status === 'unknown')
        return okResult(
          { results: allResults },
          `Server flag changes: ${confirmed} confirmed of ${allResults.length}`,
          { status: unknown ? 'unknown' : 'ok', itemCount: refs.length }
        )
      }
    }),
    ...(['move', 'archive', 'unarchive', 'trash'] as const).map(
      (actionKind): ToolRegistration =>
        makeEntry({
          name:
            actionKind === 'move'
              ? 'openmail_mail_move'
              : actionKind === 'archive'
                ? 'openmail_mail_archive'
                : actionKind === 'unarchive'
                  ? 'openmail_mail_unarchive'
                  : 'openmail_mail_trash',
          title:
            actionKind === 'move'
              ? 'Move server messages to a destination folder'
              : actionKind === 'archive'
                ? 'Archive server messages to the server Archive folder'
                : actionKind === 'unarchive'
                  ? 'Move archived server messages back to INBOX or destination'
                  : 'Move server messages to Trash (confirmation required)',
          description:
            actionKind === 'move'
              ? 'Executes IMAP MOVE on granted messages to destination (mailbox path, mailbox:<path>, or special inbox/sent/archive/trash/junk). Verifies Message-Id and UIDVALIDITY before moving; on connection loss checks destination by Message-Id and reports server_confirmed or unknown (never blind-retry). Undoable via server reverse-move when destination UID is known.'
              : actionKind === 'archive'
                ? 'Moves granted messages from their current folder to the account server Archive mailbox. Server-confirmed result per item; undo moves them back.'
                : actionKind === 'unarchive'
                  ? 'Moves granted messages from Archive or current folder back to INBOX (or explicit destination). Server-confirmed per item.'
                  : 'Moves granted messages to the server Trash mailbox. Always requires human confirmation in OpenMail. Recoverable via undo if destination UID was resolved.',
          capability: 'move.mail',
          kind: 'action',
          annotations: { destructiveHint: actionKind === 'trash', openWorldHint: true },
          schema: {
            refs: z.array(refSchema).min(1).max(500),
            destination:
              actionKind === 'move' || actionKind === 'unarchive'
                ? z.string().min(1)
                : z.string().optional(),
            createDestination:
              actionKind === 'move' ? z.boolean().default(false) : z.boolean().optional(),
            approvalId: approvalIdField,
            requestId: requestIdField
          },
          prepare: async (args, ctx) => {
            const { scope } = await scopedAccounts(ctx)
            const refs = (args.refs as unknown[]).map(toRef)
            if (actionKind === 'move' && !str(args.destination))
              throw new Error('destination is required for openmail_mail_move')
            const resolved = refs.map((ref) => {
              assertFolderInScope(scope, ref.accountId, ref.folder)
              const local = findCachedExact(ref)
              return {
                ...ref,
                expectedMessageId: ref.expectedMessageId ?? local?.message.messageId ?? undefined,
                expectedRevision: ref.expectedRevision ?? local?.revision
              }
            })
            const ui = await describeRefsForUi(resolved, scope)
            const dest =
              actionKind === 'move'
                ? str(args.destination)
                : actionKind === 'archive'
                  ? 'archive'
                  : actionKind === 'trash'
                    ? 'trash'
                    : (str(args.destination) ?? 'inbox')
            const items = resolved.map((r, i) => ({
              id: refKey(r),
              label: ui.items[i]?.label ?? refKey(r),
              detail: `${r.accountId} · ${r.folder} -> ${dest} (uid=${r.uid}, revision=${r.expectedRevision ?? 'none'})`,
              payload: r
            }))
            return {
              frozenInput: {
                refs: resolved,
                destination: dest,
                createDestination: args.createDestination === true
              },
              items,
              uiPreview: {
                effect:
                  actionKind === 'archive'
                    ? 'Server mailbox move: moves mail out of its current folder into server Archive on the mail server.'
                    : actionKind === 'trash'
                      ? 'Server mailbox move: moves mail into server Trash (Deleted Items).'
                      : 'Server mailbox move on the mail server (other synced devices will see this move).',
                destination: dest,
                changes: items.map(({ id, label, detail }) => ({ id, label, detail })),
                messages: ui.previewMessages
              },
              agentSummary: `${actionKind} ${resolved.length} server message(s) -> ${dest}`,
              forceConfirm: actionKind === 'trash' ? true : undefined,
              confirmReason:
                actionKind === 'trash'
                  ? 'Moving mail to Trash always requires confirmation'
                  : undefined
            }
          },
          run: async (prepared, selectedPayloads, ctx) => {
            const { scope } = await scopedAccounts(ctx)
            const refs = pickSelectedRefs(prepared, selectedPayloads)
            const destination = String(prepared.frozenInput.destination)
            const createDestination = prepared.frozenInput.createDestination === true
            const byAccount = new Map<string, MessageRefInput[]>()
            for (const ref of refs) {
              const list = byAccount.get(ref.accountId) ?? []
              list.push(ref)
              byAccount.set(ref.accountId, list)
            }
            const serverMovesForUndo: {
              accountId: string
              moves: {
                originalRef: MessageRefInput
                location?: {
                  folder: string
                  uid: number | null
                  uidValidity: number | null
                  path: string
                }
              }[]
              localBeforeAfter: {
                before: Record<string, unknown> | null
                after: Record<string, unknown> | null
              }[]
            }[] = []
            const results: unknown[] = []
            for (const [accountId, group] of byAccount) {
              ctx.checkAccess()
              const account = await accountForScope(scope, accountId)
              const beforeMap = new Map<string, Record<string, unknown> | null>()
              const db = getDb()
              for (const r of group)
                beforeMap.set(
                  refKey(r),
                  snapshotLocalMail(db, r.accountId, r.uidValidity, r.uid, r.folder)
                )
              const action =
                actionKind === 'move'
                  ? { kind: 'move' as const, destination, createDestination }
                  : actionKind === 'archive'
                    ? { kind: 'archive' as const }
                    : actionKind === 'unarchive'
                      ? {
                          kind: 'unarchive' as const,
                          destination: str(prepared.frozenInput.destination) ?? undefined
                        }
                      : { kind: 'trash' as const }
              const batch = await applyServerMailAction({
                account,
                scope,
                action,
                refs: group,
                signal: ctx.signal,
                checkAccess: ctx.checkAccess
              })
              results.push(...batch)
              const moves = batch.filter((item) => item.status === 'server_confirmed')
              const confirmedMoves = moves.map((m) => ({
                originalRef: m.ref,
                location: m.serverLocation
              }))
              const touchedKeys = new Set(moves.map((m) => refKey(m.ref)))
              const localBeforeAfter = group
                .filter((r) => touchedKeys.has(refKey(r)))
                .map((r) => ({
                  before: beforeMap.get(refKey(r)) ?? null,
                  after: snapshotLocalMail(db, r.accountId, r.uidValidity, r.uid, r.folder)
                }))
              if (confirmedMoves.length) {
                serverMovesForUndo.push({ accountId, moves: confirmedMoves, localBeforeAfter })
              }
            }
            notifyMailChanged()
            const counts = { server_confirmed: 0, skipped_conflict: 0, unknown: 0, failed: 0 }
            for (const r of results as { status: string }[]) {
              if (r.status in counts) counts[r.status as keyof typeof counts] += 1
            }
            const status = counts.unknown > 0 ? 'unknown' : 'ok'
            return okResult(
              { results, counts },
              `Server ${actionKind}: ${counts.server_confirmed} confirmed, ${counts.skipped_conflict} skipped, ${counts.failed} failed, ${counts.unknown} unknown`,
              {
                status,
                undoEntries: serverMovesForUndo.length
                  ? serverMovesForUndo.map((m) => ({ type: 'serverMove', ...m }))
                  : undefined,
                undoLabel: `Undo server ${actionKind}`,
                itemCount: refs.length
              }
            )
          }
        })
    ),
    makeEntry({
      name: 'openmail_folders_create',
      title: 'Create a server folder',
      description:
        'Creates a new mailbox/folder on the mail server of a granted account. Refreshes mailbox list afterwards.',
      capability: 'manage.folders',
      kind: 'action',
      annotations: { openWorldHint: true },
      schema: {
        accountId: z.string().min(1),
        path: z.string().min(1).max(500),
        requestId: requestIdField
      },
      prepare: async (args, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        const accountId = String(args.accountId)
        await accountForScope(scope, accountId)
        if (Array.isArray(scope.folders[accountId])) {
          throw new Error('Folder creation requires folder scope "*" for this account')
        }
        const path = String(args.path).trim()
        if (!path || path.toUpperCase() === 'INBOX') throw new Error('Invalid folder path')
        return {
          frozenInput: { accountId, path },
          uiPreview: {
            accountId,
            path,
            effect: 'Creates a folder on the mail server (visible to all clients of that mailbox).'
          },
          agentSummary: `Create server folder "${path}"`
        }
      },
      run: async (prepared, _s, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        const account = await accountForScope(scope, String(prepared.frozenInput.accountId))
        ctx.checkAccess()
        await createRemoteMailbox(account, String(prepared.frozenInput.path))
        return okResult(
          { created: prepared.frozenInput.path },
          `Created server folder "${String(prepared.frozenInput.path)}"`
        )
      }
    }),
    makeEntry({
      name: 'openmail_folders_rename',
      title: 'Rename a server folder',
      description: 'Renames a non-INBOX folder on the mail server of a granted account.',
      capability: 'manage.folders',
      kind: 'action',
      annotations: { openWorldHint: true },
      schema: {
        accountId: z.string().min(1),
        path: z.string().min(1),
        nextPath: z.string().min(1).max(500),
        requestId: requestIdField
      },
      prepare: async (args, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        const accountId = String(args.accountId)
        await accountForScope(scope, accountId)
        if (Array.isArray(scope.folders[accountId]))
          throw new Error('Renaming folders requires folder scope "*"')
        const path = String(args.path)
        if (path.toUpperCase() === 'INBOX') throw new Error('INBOX cannot be renamed via MCP')
        return {
          frozenInput: { accountId, path, nextPath: String(args.nextPath) },
          uiPreview: { accountId, before: path, after: args.nextPath },
          agentSummary: `Rename server folder "${path}" to "${String(args.nextPath)}"`
        }
      },
      run: async (prepared, _s, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        const account = await accountForScope(scope, String(prepared.frozenInput.accountId))
        ctx.checkAccess()
        await renameRemoteMailbox(
          account,
          String(prepared.frozenInput.path),
          String(prepared.frozenInput.nextPath)
        )
        return okResult(
          { renamed: prepared.frozenInput.nextPath },
          `Renamed folder to "${String(prepared.frozenInput.nextPath)}"`
        )
      }
    }),
    makeEntry({
      name: 'openmail_folders_delete',
      title: 'Delete a server folder (confirmation required)',
      description:
        'Deletes a non-INBOX folder on the mail server, which deletes its server-side contents according to provider rules. Always requires human confirmation. Cannot be undone.',
      capability: 'manage.folders',
      kind: 'action',
      annotations: { destructiveHint: true, openWorldHint: true },
      schema: {
        accountId: z.string().min(1),
        path: z.string().min(1),
        approvalId: approvalIdField
      },
      prepare: async (args, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        const accountId = String(args.accountId)
        await accountForScope(scope, accountId)
        if (Array.isArray(scope.folders[accountId]))
          throw new Error('Deleting folders requires folder scope "*"')
        const path = String(args.path)
        if (path.toUpperCase() === 'INBOX') throw new Error('INBOX cannot be deleted')
        return {
          frozenInput: { accountId, path },
          uiPreview: {
            accountId,
            path,
            warning:
              'DESTRUCTIVE SERVER ACTION: Deletes this folder and its messages on the mail server. Cannot be undone by OpenMail.'
          },
          agentSummary: `Delete server folder "${path}"`,
          forceConfirm: true,
          confirmReason: 'Deleting a server folder always requires confirmation'
        }
      },
      run: async (prepared, _s, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        const account = await accountForScope(scope, String(prepared.frozenInput.accountId))
        ctx.checkAccess()
        await deleteRemoteMailbox(account, String(prepared.frozenInput.path))
        return okResult(
          { deleted: prepared.frozenInput.path },
          `Deleted server folder "${String(prepared.frozenInput.path)}"`
        )
      }
    }),
    makeEntry({
      name: 'openmail_drafts_save_server',
      title: 'Save a local draft to the server Drafts folder',
      description:
        'Uploads a local draft over IMAP APPEND to the server Drafts mailbox and records its server location, removing the prior server copy after a successful append.',
      capability: 'write.drafts',
      kind: 'action',
      annotations: { openWorldHint: true, idempotentHint: true },
      schema: {
        draftId: z.string().min(1),
        expectedRevision: z.number().int().min(1),
        requestId: requestIdField
      },
      prepare: async (args, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        const draft = getDraft(String(args.draftId))
        if (!draft || !scope.accountIds.includes(draft.accountId))
          throw new Error('Draft not found in granted scope')
        if (draft.revision !== Number(args.expectedRevision))
          throw new Error('Draft revision mismatch')
        return {
          frozenInput: { draftId: draft.id, expectedRevision: draft.revision },
          uiPreview: {
            draft: { to: draft.to, cc: draft.cc, bcc: draft.bcc, subject: draft.subject },
            effect: 'Saves a copy to server Drafts; does not send.'
          },
          agentSummary: 'Save draft to server Drafts mailbox'
        }
      },
      run: async (prepared, _s, ctx) => {
        ctx.checkAccess()
        const { scope } = await scopedAccounts(ctx)
        const current = getDraft(String(prepared.frozenInput.draftId))
        if (!current || current.revision !== Number(prepared.frozenInput.expectedRevision)) {
          throw new Error('Draft changed after preview')
        }
        const account = await accountForScope(scope, current.accountId)
        const saved = await saveDraftToServer(
          account,
          current,
          Number(prepared.frozenInput.expectedRevision)
        )
        return okResult({ draft: saved }, `Saved draft ${saved.id} to server Drafts`)
      }
    }),
    makeEntry({
      name: 'openmail_drafts_delete_server',
      title: 'Delete a server Drafts copy',
      description:
        'Deletes the saved server Drafts copy linked to a local draft. Does not delete the local draft record.',
      capability: 'write.drafts',
      kind: 'action',
      annotations: { destructiveHint: true, openWorldHint: true },
      schema: { draftId: z.string().min(1), requestId: requestIdField },
      prepare: async (args, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        const draft = getDraft(String(args.draftId))
        if (!draft || !scope.accountIds.includes(draft.accountId))
          throw new Error('Draft not found in granted scope')
        const serverLocation =
          draft.serverDraftPath && draft.serverDraftUid !== null
            ? {
                path: draft.serverDraftPath,
                uid: draft.serverDraftUid,
                uidValidity: draft.serverDraftUidValidity
              }
            : null
        return {
          frozenInput: {
            draftId: draft.id,
            expectedRevision: draft.revision,
            serverLocation
          },
          uiPreview: {
            draftId: draft.id,
            serverDraftPath: serverLocation?.path ?? null,
            serverDraftUid: serverLocation?.uid ?? null
          },
          agentSummary: 'Delete draft copy from server Drafts'
        }
      },
      run: async (prepared, _s, ctx) => {
        ctx.checkAccess()
        const { scope } = await scopedAccounts(ctx)
        const f = prepared.frozenInput as unknown as {
          draftId: string
          expectedRevision: number
          serverLocation: { path: string; uid: number; uidValidity: number | null } | null
        }
        if (!f.serverLocation) {
          return okResult(
            { deleted: false, note: 'No server draft copy is linked to this draft' },
            'No linked server draft copy'
          )
        }
        const current = getDraft(f.draftId)
        if (!current) throw new Error('Draft not found')
        const currentLocation =
          current.serverDraftPath && current.serverDraftUid !== null
            ? {
                path: current.serverDraftPath,
                uid: current.serverDraftUid,
                uidValidity: current.serverDraftUidValidity
              }
            : null
        if (
          current.revision !== f.expectedRevision ||
          !currentLocation ||
          currentLocation.path !== f.serverLocation.path ||
          currentLocation.uid !== f.serverLocation.uid ||
          currentLocation.uidValidity !== f.serverLocation.uidValidity
        ) {
          throw new Error('Server draft location changed after preview; refresh and retry')
        }
        assertFolderInScope(scope, current.accountId, 'drafts')
        const account = await accountForScope(scope, current.accountId)
        const deleted = await deleteRemoteDraft({
          account,
          path: f.serverLocation.path,
          uid: f.serverLocation.uid,
          uidValidity: f.serverLocation.uidValidity
        })
        if (deleted) clearDraftServerLocationIfMatches(current.id, f.serverLocation)
        return okResult(
          { deleted },
          deleted ? 'Deleted server draft copy' : 'Server draft copy was not found'
        )
      }
    }),
    makeEntry({
      name: 'openmail_mail_send',
      title: 'Send a stored draft after explicit confirmation',
      description:
        'Sends one stored local draft via SMTP ONLY after a human approves the frozen snapshot in OpenMail. Confirmation always required (send.email). Freezes To/Cc/Bcc/subject/body/attachments hash and account; if the draft changes before execution, send is refused. Claims sending atomically and uses a deterministic Message-ID with Sent-folder lookup on interruption. Never auto-retries unknown delivery.',
      capability: 'send.email',
      kind: 'action',
      annotations: { destructiveHint: true, openWorldHint: true },
      schema: {
        draftId: z.string().min(1),
        expectedRevision: z.number().int().min(1),
        requestId: requestIdField,
        approvalId: approvalIdField
      },
      prepare: async (args, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        const draft = getDraft(String(args.draftId))
        if (!draft || !scope.accountIds.includes(draft.accountId))
          throw new Error('Draft not found in granted scope')
        if (draft.status !== 'draft') {
          throw new Error(
            draft.status === 'unknown'
              ? 'This draft is in status "unknown": delivery could not be confirmed. Open OpenMail -> Settings -> MCP Service to inspect Sent before composing a new send. Automatic resend is blocked.'
              : `Draft status is "${draft.status}"; only editable status "draft" can be sent`
          )
        }
        if (draft.revision !== Number(args.expectedRevision)) {
          throw new Error(
            `Draft changed (current revision ${draft.revision}, requested ${args.expectedRevision}); review and re-approve`
          )
        }
        if (!draft.to.length && !draft.cc.length && !draft.bcc.length)
          throw new Error('Draft has no recipients')
        const frozenHash = frozenDraftHash(draft)
        const account = await accountForScope(scope, draft.accountId)
        return {
          frozenInput: {
            draftId: draft.id,
            expectedRevision: draft.revision,
            frozenHash,
            deliveryMessageId: deliveryMessageIdForPreview(draft.id, frozenHash)
          },
          uiPreview: {
            warning:
              'External email delivery. Email leaving OpenMail cannot be recalled or undone.',
            from: { email: account.email, label: account.label },
            to: draft.to,
            cc: draft.cc,
            bcc: draft.bcc,
            subject: draft.subject,
            bodyText: draft.bodyText,
            bodyHtmlIncluded: Boolean(draft.bodyHtml),
            inReplyToMessageId: draft.inReplyToMessageId,
            attachments: draft.attachments,
            frozenHash,
            revision: draft.revision
          },
          agentSummary: `Send email to ${draft.to.map((t) => t.address).join(', ')} (${draft.subject || 'no subject'})`,
          forceConfirm: true,
          confirmReason: 'Sending email always requires explicit human confirmation in OpenMail'
        }
      },
      run: async (prepared, _s, ctx) => {
        ctx.checkAccess()
        const f = prepared.frozenInput as unknown as {
          draftId: string
          expectedRevision: number
          frozenHash: string
        }
        const { scope } = await scopedAccounts(ctx)
        const draft = getDraft(f.draftId)
        if (!draft || !scope.accountIds.includes(draft.accountId))
          throw new Error('Draft not found in granted scope')
        if (
          draft.status !== 'draft' ||
          draft.revision !== f.expectedRevision ||
          frozenDraftHash(draft) !== f.frozenHash
        ) {
          throw new Error(
            'Draft content, recipients, or revision changed after approval; nothing was sent. Request a new approval.'
          )
        }
        const messageId = deliveryMessageIdForPreview(draft.id, f.frozenHash)
        const claimed = claimDraftForSending(draft.id, draft.revision, messageId)
        if (!claimed)
          throw new Error(
            'Draft could not be claimed for sending (already sending or status changed)'
          )
        const account = await accountForScope(scope, draft.accountId)
        try {
          const result = await deliverStoredDraft(account, claimed, {
            signal: ctx.signal,
            expectedSignatureHash: f.frozenHash
          })
          return okResult(
            result,
            result.status === 'sent'
              ? `Email sent (Message-ID ${result.messageId})`
              : result.detail,
            {
              status:
                result.status === 'sent'
                  ? 'ok'
                  : result.status === 'unknown'
                    ? 'unknown'
                    : 'failed',
              itemCount: 1
            }
          )
        } catch (error) {
          const after = getDraft(draft.id)
          if (after?.status === 'unknown') {
            return okResult(
              { status: 'unknown', messageId, detail: after.statusDetail },
              'SMTP delivery result is unknown; automatic retry blocked',
              { status: 'unknown', itemCount: 1 }
            )
          }
          throw error
        }
      }
    }),

    // Stage 4: App management, contacts, analysis, AI on demand, rules, panel proposals
    makeEntry({
      name: 'openmail_app_info',
      title: 'Get OpenMail app and runtime health',
      description:
        'Returns app version, platform, update status, built-in AI enabled state, and privacy guarantees. Never exposes passwords, API keys, file paths, or ungranted accounts.',
      capability: 'read.metadata',
      kind: 'read',
      annotations: { readOnlyHint: true },
      schema: {},
      prepare: async () => ({
        frozenInput: {},
        uiPreview: {},
        agentSummary: 'Read OpenMail app info'
      }),
      run: async (_p, _s, ctx) => {
        const { client, scope } = await scopedAccounts(ctx)
        return okResult(
          await getAppHealth({ scope, permissions: client.permissions }),
          'Read OpenMail app info'
        )
      }
    }),
    makeEntry({
      name: 'openmail_settings_get',
      title: 'Read non-secret application preferences',
      description:
        'Reads non-secret UI/sync/AI-enablement preferences and lists which settings are editable via MCP. Never returns API keys, passwords, or credentials.',
      capability: 'read.metadata',
      kind: 'read',
      annotations: { readOnlyHint: true },
      schema: {},
      prepare: async () => ({ frozenInput: {}, uiPreview: {}, agentSummary: 'Read safe settings' }),
      run: async (_p, _s, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        return okResult(await readSafeSettings(scope), 'Read safe application settings')
      }
    }),
    makeEntry({
      name: 'openmail_settings_update',
      title: 'Update whitelisted preferences (confirmation required)',
      description: `Updates only whitelisted appearance/poll preferences (${MCP_EDITABLE_SETTINGS.join(', ')}). Always requires human confirmation. Cannot change API keys, credentials, categories with command actions, or syncFromMs. Undoable.`,
      capability: 'manage.settings',
      kind: 'action',
      annotations: { idempotentHint: true },
      schema: {
        changes: z.record(z.string(), z.unknown()),
        approvalId: approvalIdField
      },
      prepare: async (args, ctx) => {
        await scopedAccounts(ctx)
        const raw = args.changes as Record<string, unknown>
        const changes: Partial<Record<McpEditableSettingsKey, unknown>> = {}
        for (const key of Object.keys(raw)) {
          if (!(MCP_EDITABLE_SETTINGS as readonly string[]).includes(key)) {
            throw new Error(
              `Setting "${key}" cannot be modified via MCP. Allowed: ${MCP_EDITABLE_SETTINGS.join(', ')}`
            )
          }
          changes[key as McpEditableSettingsKey] = raw[key]
        }
        if (!Object.keys(changes).length) throw new Error('No valid settings in changes')
        const before = await readSafeSettings({ accountIds: [], folders: {} })
        const snapshot: Record<string, unknown> = {}
        for (const key of Object.keys(changes)) {
          if (key === 'menuBar.showUnreadCount') snapshot.menuBar = before.menuBar
          else snapshot[key] = before[key]
        }
        return {
          frozenInput: { changes, snapshot },
          uiPreview: {
            before: Object.fromEntries(Object.keys(changes).map((k) => [k, before[k]])),
            changes
          },
          agentSummary: `Update settings: ${Object.keys(changes).join(', ')}`,
          forceConfirm: true,
          confirmReason: 'Modifying application preferences always requires confirmation'
        }
      },
      run: async (prepared, _s, ctx) => {
        ctx.checkAccess()
        const changes = prepared.frozenInput.changes as Partial<
          Record<McpEditableSettingsKey, unknown>
        >
        const result = await updateSafeSettings({ changes })
        return okResult(
          { updated: Object.keys(changes), settings: result.settings },
          `Updated preferences: ${Object.keys(changes).join(', ')}`,
          {
            undoEntries: [{ type: 'settings', snapshot: prepared.frozenInput.snapshot }],
            undoLabel: 'Restore previous preferences'
          }
        )
      }
    }),
    makeEntry({
      name: 'openmail_accounts_update',
      title: 'Update account label or account order (confirmation required)',
      description:
        'Changes a granted account label or reorders granted accounts while preserving ungranted accounts positions. Always requires confirmation. Undoable.',
      capability: 'manage.accounts',
      kind: 'action',
      annotations: { idempotentHint: true },
      schema: {
        action: z.discriminatedUnion('kind', [
          z.object({
            kind: z.literal('label'),
            accountId: z.string().min(1),
            label: z.string().max(120).nullable()
          }),
          z.object({ kind: z.literal('reorder'), orderedIds: z.array(z.string()).min(1).max(100) })
        ]),
        approvalId: approvalIdField
      },
      prepare: async (args, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        const action = args.action as Parameters<typeof updateAccountMetadata>[0]['action']
        if (action.kind === 'label' && !scope.accountIds.includes(action.accountId)) {
          throw new Error('Account outside granted scope')
        }
        return {
          frozenInput: { action },
          uiPreview: {
            action,
            note: 'Updates OpenMail account display label or sidebar ordering.'
          },
          agentSummary: action.kind === 'label' ? 'Update account label' : 'Reorder accounts',
          forceConfirm: true,
          confirmReason: 'Account metadata changes always require confirmation'
        }
      },
      run: async (prepared, _s, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        ctx.checkAccess()
        const result = await updateAccountMetadata({
          scope,
          action: prepared.frozenInput.action as Parameters<
            typeof updateAccountMetadata
          >[0]['action']
        })
        return okResult({ accounts: result.accounts }, 'Updated account metadata', {
          undoEntries: [{ type: 'accountMetadata', snapshot: result.snapshot }],
          undoLabel: 'Restore previous account label/order'
        })
      }
    }),
    makeEntry({
      name: 'openmail_contacts_search',
      title: 'Search contacts from granted mail and/or system contacts',
      description:
        'Searches contacts formed from correspondence in granted accounts only by default. macOS Contacts names and Mac-only addresses are read, matched, or merged ONLY when includeSystemContacts=true and read.systemContacts is approved.',
      capability: 'read.contacts',
      kind: 'read',
      annotations: { readOnlyHint: true },
      schema: {
        query: z.string().max(200).default(''),
        accountIds: z.array(z.string()).optional(),
        limit: z.number().int().min(1).max(100).default(30),
        includeSystemContacts: z.boolean().default(false),
        approvalId: approvalIdField
      },
      prepare: async (args, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        const includeSystem = args.includeSystemContacts === true
        if (includeSystem) {
          const { toClientView, getClientRow } = await import('./mcp-store')
          const row = getClientRow(ctx.clientId)
          const perms = row ? toClientView(row).permissions : null
          if (!perms || perms['read.systemContacts'] === 'deny') {
            throw new Error('Capability "read.systemContacts" is denied for this client grant')
          }
        }
        const requested = strArray(args.accountIds)
        if (requested) {
          for (const id of requested) await accountForScope(scope, id)
        }
        return {
          frozenInput: {
            query: str(args.query) ?? '',
            accountIds: requested ?? scope.accountIds,
            scopeSnapshot: scope,
            limit: num(args.limit) ?? 30,
            includeSystemContacts: includeSystem
          },
          uiPreview: {
            query: str(args.query) ?? '',
            includeSystemContacts: includeSystem,
            note: includeSystem
              ? 'Will read macOS Contacts names/addresses in addition to mail correspondence.'
              : 'Reads mail-derived contacts from granted accounts only.'
          },
          capabilityOverride: includeSystem ? 'read.systemContacts' : 'read.contacts',
          forceConfirm: includeSystem ? true : undefined,
          confirmReason: includeSystem
            ? 'Access to macOS Contacts requires separate confirmation'
            : undefined,
          agentSummary: includeSystem
            ? 'Search contacts (including system contacts)'
            : 'Search contacts from granted mail'
        }
      },
      run: async (prepared) => {
        const f = prepared.frozenInput as unknown as {
          query: string
          accountIds: string[]
          scopeSnapshot: McpMailScope
          limit: number
          includeSystemContacts: boolean
        }
        const result = searchScopedContacts({
          scope: { ...f.scopeSnapshot, accountIds: f.accountIds },
          query: f.query,
          limit: f.limit,
          includeSystemContacts: f.includeSystemContacts
        })
        const mac = f.includeSystemContacts ? getMacContactsSummary() : null
        return okResult(
          { ...result, systemContactsInfo: mac },
          `Found ${result.items.length} contact(s)`
        )
      }
    }),
    makeEntry({
      name: 'openmail_analysis_get',
      title: 'Read existing cached AI analysis results',
      description:
        'Reads existing local category/summary/priority/needsReply analysis for granted messages without calling any model or incurring cost. Protected sensitive mail summaries are redacted unless approved.',
      capability: 'read.analysis',
      kind: 'read',
      annotations: { readOnlyHint: true },
      schema: { refs: z.array(refSchema).min(1).max(100) },
      prepare: async (args, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        const refs = (args.refs as unknown[]).map(toRef)
        for (const r of refs) assertFolderInScope(scope, r.accountId, r.folder)
        return {
          frozenInput: { refs, scopeSnapshot: scope },
          uiPreview: {},
          agentSummary: 'Read existing analysis results'
        }
      },
      run: async (prepared) => {
        const f = prepared.frozenInput as unknown as {
          refs: MessageRefInput[]
          scopeSnapshot: McpMailScope
        }
        return okResult(
          {
            analysis: readExistingAnalysis({ refs: f.refs, scope: f.scopeSnapshot, accounts: [] })
          },
          'Read existing cached analysis'
        )
      }
    }),
    makeEntry({
      name: 'openmail_analysis_propose',
      title: 'Submit external agent analysis suggestions (write back)',
      description:
        'Writes back analysis produced by the external Agent itself (categoryId, summary, priority, needsReply) to local OpenMail fields only. Never calls OpenMail built-in AI and never runs category actions or commands. Undoable.',
      capability: 'write.analysis',
      kind: 'action',
      annotations: { idempotentHint: true },
      schema: {
        items: z
          .array(
            z.object({
              ref: refSchema,
              categoryId: z.string().max(80).nullable().optional(),
              summary: z.string().max(2000).nullable().optional(),
              priority: z.enum(['high', 'normal', 'low']).nullable().optional(),
              needsReply: z.boolean().nullable().optional()
            })
          )
          .min(1)
          .max(500),
        requireApproval: z.boolean().default(false),
        requestId: requestIdField
      },
      prepare: async (args, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        const entries = args.items as {
          ref: unknown
          categoryId?: string | null
          summary?: string | null
          priority?: 'high' | 'normal' | 'low' | null
          needsReply?: boolean | null
        }[]
        const preparedItems = entries.map((entry, idx) => {
          const ref = toRef(entry.ref)
          assertFolderInScope(scope, ref.accountId, ref.folder)
          const local = findCachedExact(ref)
          const expectedRevision = ref.expectedRevision ?? local?.revision
          const patch: LocalMailPatch = {}
          if (entry.categoryId !== undefined) patch.categoryId = entry.categoryId
          if (entry.summary !== undefined) patch.summary = entry.summary
          if (entry.priority !== undefined) patch.priority = entry.priority
          if (entry.needsReply !== undefined) patch.needsReply = entry.needsReply
          return {
            id: refKey(ref),
            label: local?.message.subject || `Item ${idx + 1}`,
            detail: `category=${patch.categoryId ?? 'unchanged'}, priority=${patch.priority ?? 'unchanged'}, needsReply=${String(patch.needsReply)}`,
            payload: { ref: { ...ref, expectedRevision }, patch }
          }
        })
        return {
          frozenInput: { items: preparedItems.map((p) => p.payload) },
          items: preparedItems,
          uiPreview: {
            note: 'External Agent analysis proposals applied to local fields only (no category actions, no model calls).',
            proposals: preparedItems.map(({ id, label, detail, payload }) => ({
              id,
              label,
              detail,
              patch: (payload as { patch: unknown }).patch
            }))
          },
          agentSummary: `Write external analysis suggestions for ${preparedItems.length} message(s)`,
          forceConfirm: args.requireApproval === true,
          confirmReason:
            args.requireApproval === true ? 'Caller requested batch preview' : undefined
        }
      },
      run: async (prepared, selectedPayloads, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        const list = (selectedPayloads ?? (prepared.frozenInput.items as unknown[])) as {
          ref: MessageRefInput
          patch: LocalMailPatch
        }[]
        const results: unknown[] = []
        const beforeAfter: {
          before: Record<string, unknown> | null
          after: Record<string, unknown> | null
        }[] = []
        for (const item of list) {
          ctx.checkAccess()
          assertFolderInScope(scope, item.ref.accountId, item.ref.folder)
          const account = await accountForScope(scope, item.ref.accountId)
          const res = applyExactLocalMailPatch(account, scope, item.ref, item.patch, {
            skipIfChanged: true
          })
          results.push({ refKey: refKey(item.ref), status: res.status })
          if (res.status === 'applied')
            beforeAfter.push({ before: res.before ?? null, after: res.after ?? null })
        }
        notifyMailChanged()
        return okResult(
          { results, applied: beforeAfter.length },
          `Applied ${beforeAfter.length}/${list.length} external analysis suggestions`,
          {
            undoEntries: beforeAfter.length ? [{ type: 'localMail', beforeAfter }] : undefined,
            undoLabel: 'Undo external analysis writeback',
            itemCount: beforeAfter.length
          }
        )
      }
    }),
    makeEntry({
      name: 'openmail_ai_run',
      title: 'Run OpenMail built-in AI on demand (paid model call)',
      description:
        'Runs an explicit on-demand OpenMail built-in AI operation after human confirmation: summarizeThread, digest, rewrite, draftReply (returns text only, never auto-saves or auto-sends), or analyze (returns verdicts; writeback=true also requires write.analysis and writes local analysis fields only, never category actions). Respects OpenMail built-in AI master switch and per-feature toggles. When aiEnabled=false, external Agents can still search, read, organize, and draft without this tool.',
      capability: 'use.ai',
      kind: 'action',
      annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: true },
      schema: {
        operation: z.discriminatedUnion('kind', [
          z.object({ kind: z.literal('summarizeThread'), anchor: refSchema }),
          z.object({
            kind: z.literal('digest'),
            refs: z.array(refSchema).min(1).max(60),
            label: z.string().max(100).optional()
          }),
          z.object({
            kind: z.literal('rewrite'),
            mode: z.enum(['proofread', 'concise', 'formal', 'friendly', 'expand']),
            text: z.string().max(50000).default(''),
            context: z.string().max(5000).optional(),
            draftId: z.string().optional(),
            expectedRevision: z.number().int().optional()
          }),
          z.object({
            kind: z.literal('draftReply'),
            sourceRef: refSchema,
            prompt: z.string().min(1).max(4000),
            existingBodyText: z.string().max(50000).optional(),
            mode: z.enum(['reply', 'replyAll', 'forward', 'new']).optional()
          }),
          z.object({
            kind: z.literal('analyze'),
            refs: z.array(refSchema).min(1).max(20),
            writeback: z.boolean().default(false)
          })
        ]),
        approvalId: approvalIdField
      },
      prepare: async (args, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        const op = args.operation as AiOperation
        const settings = await getUiSettings()
        if (!settings.aiEnabled) {
          throw new Error(
            'OpenMail built-in AI is disabled (Settings -> AI -> Enable AI). External Agents can still complete search, read, organize, draft, and analysis_propose without built-in AI.'
          )
        }
        const toggleForKind: Record<AiOperation['kind'], boolean> = {
          summarizeThread: settings.aiFeatures.threadSummary,
          digest: settings.aiFeatures.digest,
          rewrite: settings.aiFeatures.rewrite,
          draftReply: settings.aiFeatures.draftReplies,
          analyze: settings.aiFeatures.categorize
        }
        if (!toggleForKind[op.kind]) {
          throw new Error(
            `Built-in AI feature "${op.kind}" is disabled in Settings -> AI. Enable it in OpenMail settings or perform the analysis yourself.`
          )
        }
        if (op.kind === 'analyze' && op.writeback) {
          const { toClientView, getClientRow } = await import('./mcp-store')
          const row = getClientRow(ctx.clientId)
          const perms = row ? toClientView(row).permissions : null
          if (!perms || perms['write.analysis'] === 'deny') {
            throw new Error('writeback=true also requires capability "write.analysis"')
          }
        }
        const refsToCheck: MessageRefInput[] = []
        if ('anchor' in op) refsToCheck.push(toRef(op.anchor))
        if ('sourceRef' in op) refsToCheck.push(toRef(op.sourceRef))
        if ('refs' in op) refsToCheck.push(...(op.refs as unknown[]).map(toRef))
        for (const ref of refsToCheck) assertFolderInScope(scope, ref.accountId, ref.folder)
        let touchesSensitive = false
        if (args.revealSensitive === true) touchesSensitive = true
        void touchesSensitive
        return {
          frozenInput: { operation: op, scopeSnapshot: scope },
          uiPreview: {
            operationKind: op.kind,
            refs: refsToCheck,
            note: 'Calls the configured paid AI model. Model output is returned to the external Agent.'
          },
          forceConfirm: true,
          confirmReason:
            'On-demand paid model calls always require explicit confirmation of cost and data scope',
          agentSummary: `Run built-in AI operation: ${op.kind}`
        }
      },
      run: async (prepared, _s, ctx) => {
        ctx.checkAccess()
        const { scope } = await scopedAccounts(ctx)
        const { accounts } = await scopedAccounts(ctx)
        const f = prepared.frozenInput as unknown as { operation: AiOperation }
        // Always pass revealSensitive=false to built-in AI unless user explicitly approved read.sensitive separately;
        // protected mail is excluded from model payloads by default (redactedExcluded count returned).
        const { getAiUsage } = await import('./settings-store')
        const beforeUsage = (await getAiUsage()).total
        const result = await runScopedAiOperation({
          operation: f.operation,
          accounts,
          scope,
          revealSensitive: false
        })
        const afterUsage = (await getAiUsage()).total
        const delta = {
          calls: afterUsage.calls - beforeUsage.calls,
          inputTokens: afterUsage.inputTokens - beforeUsage.inputTokens,
          outputTokens: afterUsage.outputTokens - beforeUsage.outputTokens
        }
        const usageRecord =
          result && typeof result === 'object' ? (result as Record<string, unknown>) : { result }
        return okResult(
          {
            ...usageRecord,
            usageDelta: delta,
            note: 'Paid model usage is recorded in OpenMail settings; use openmail_ai_usage_get for cumulative totals.'
          },
          `Completed built-in AI operation ${f.operation.kind} (+${delta.inputTokens + delta.outputTokens} tokens)`
        )
      }
    }),
    makeEntry({
      name: 'openmail_rules_list',
      title: 'List persistent MCP automation rules',
      description:
        'Lists persistent MCP rules and their hit counts. Rules only run local safe actions (markRead, setCategory, setPriority, setNeedsReply, completeLocal, suppressFromBoard); never run commands, move server mail, or send mail.',
      capability: 'manage.rules',
      kind: 'read',
      annotations: { readOnlyHint: true },
      schema: {},
      prepare: async (_args, ctx) => {
        await scopedAccounts(ctx)
        return {
          frozenInput: {},
          uiPreview: {},
          agentSummary: 'Listed persistent rules'
        }
      },
      run: async (_prepared, _selected, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        const rules = listAutomationRules().filter(
          (rule) =>
            rule.accountIds.every(
              (id) => scope.accountIds.includes(id) && isFolderInScopeSafe(scope, id, 'inbox')
            ) &&
            rule.actions.every(
              (action) =>
                action.type !== 'suppressFromBoard' || ruleBoardWithinGrant(action.boardId, scope)
            )
        )
        return okResult({ rules }, 'Listed persistent rules')
      }
    }),
    makeEntry({
      name: 'openmail_rules_preview',
      title: 'Dry-run a persistent rule against cached samples',
      description:
        'Evaluates rule conditions against cached INBOX messages in granted accounts and returns estimated match count and sample subjects without executing any action or mutating state.',
      capability: 'manage.rules',
      kind: 'read',
      annotations: { readOnlyHint: true },
      schema: {
        conditions: z.array(ruleConditionSchema).min(1).max(12),
        accountIds: z.array(z.string()).optional(),
        limit: z.number().int().min(1).max(100).default(20)
      },
      prepare: async (args, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        const accountIds = strArray(args.accountIds) ?? scope.accountIds
        for (const id of accountIds) {
          await accountForScope(scope, id)
          if (!isFolderInScopeSafe(scope, id, 'inbox')) {
            throw new Error('Rule preview requires access to the inbox folder')
          }
        }
        return {
          frozenInput: {
            conditions: args.conditions as RuleCondition[],
            accountIds,
            limit: num(args.limit) ?? 20
          },
          uiPreview: {},
          agentSummary: 'Preview rule conditions on cached mail'
        }
      },
      run: async (prepared, _s, ctx) => {
        ctx.checkAccess()
        const f = prepared.frozenInput as unknown as {
          conditions: RuleCondition[]
          accountIds: string[]
          limit: number
        }
        // Validate conditions using a dummy safe action + accountIds check (rule never stored).
        const { validateRuleDefinition } = await import('./mcp-rules')
        validateRuleDefinition({
          name: 'Preview rule',
          conditions: f.conditions,
          actions: [{ type: 'markRead' }],
          accountIds: f.accountIds
        })
        const placeholders = f.accountIds.map(() => '?').join(',')
        const rows = getDb()
          .prepare(
            `SELECT account_id, uid_validity, uid, message_id, subject, from_name, from_address, to_json, cc_json,
                    category_id, seen, snippet, body_text, flags_json
             FROM messages WHERE account_id IN (${placeholders}) ORDER BY date_ms DESC LIMIT 2000`
          )
          .all(...f.accountIds) as Record<string, unknown>[]
        const matches: unknown[] = []
        let scanned = 0
        for (const row of rows) {
          ctx.checkAccess()
          scanned += 1
          const bodyText = (row.body_text as string | null) ?? null
          const subject = (row.subject as string | null) ?? null
          if (
            isLikelySensitive(
              subject,
              `${(row.snippet as string | null) ?? ''} ${(bodyText ?? '').slice(0, 2000)}`
            )
          )
            continue
          let to: EmailAddress[] = []
          try {
            to = JSON.parse(String(row.to_json ?? '[]')) as EmailAddress[]
          } catch {
            to = []
          }
          const hasAttachments =
            getDb()
              .prepare(
                'SELECT 1 AS ok FROM message_attachments WHERE account_id = ? AND folder = ? AND uid_validity = ? AND uid = ? LIMIT 1'
              )
              .get(row.account_id, 'inbox', row.uid_validity, row.uid) !== undefined
          const msg = {
            subject,
            from: row.from_address
              ? {
                  name: (row.from_name as string | null) ?? null,
                  address: String(row.from_address)
                }
              : null,
            to,
            categoryId: (row.category_id as string | null) ?? null,
            seen: Number(row.seen ?? 0) === 1,
            snippet: (row.snippet as string | null) ?? null,
            bodyText
          }
          if (matchRuleWithAttachments(f.conditions, msg, hasAttachments)) {
            matches.push({
              accountId: row.account_id,
              folder: 'inbox',
              uidValidity: row.uid_validity,
              uid: row.uid,
              messageId: row.message_id,
              subject,
              dateScanned: true
            })
          }
        }
        return okResult(
          {
            matched: matches.length,
            scanned,
            samples: matches.slice(0, f.limit),
            note: 'Samples exclude protected sensitive messages. Conditions are evaluated over cached local text only.'
          },
          `Preview matched ${matches.length} cached sample(s)`
        )
      }
    }),
    ...(
      [
        ['openmail_rules_create', 'Create a persistent local-only automation rule'],
        ['openmail_rules_update', 'Update a persistent automation rule'],
        ['openmail_rules_set_enabled', 'Pause or resume a persistent automation rule'],
        ['openmail_rules_rollback', 'Roll back a persistent rule to its previous version'],
        ['openmail_rules_delete', 'Delete a persistent automation rule']
      ] as const
    ).map(([toolName, title]): ToolRegistration => {
      const isCreate = toolName === 'openmail_rules_create'
      const isUpdate = toolName === 'openmail_rules_update'
      const isEnabled = toolName === 'openmail_rules_set_enabled'
      const isRollback = toolName === 'openmail_rules_rollback'
      const shape: SchemaShape = {
        approvalId: approvalIdField,
        requestId: requestIdField
      }
      if (isCreate) {
        shape.name = z.string().min(1).max(120)
        shape.conditions = z.array(ruleConditionSchema).min(1).max(12)
        shape.actions = z.array(ruleActionSchema).min(1).max(6)
        shape.accountIds = z.array(z.string().min(1)).min(1).max(50)
      } else {
        shape.id = z.string().min(1)
      }
      if (isUpdate) {
        shape.expectedRevision = z.number().int().min(1)
        shape.name = z.string().min(1).max(120).optional()
        shape.conditions = z.array(ruleConditionSchema).min(1).max(12).optional()
        shape.actions = z.array(ruleActionSchema).min(1).max(6).optional()
        shape.accountIds = z.array(z.string().min(1)).min(1).max(50).optional()
      }
      if (isEnabled) shape.enabled = z.boolean()
      if (isRollback) shape.expectedRevision = z.number().int().min(1)
      if (isEnabled || toolName === 'openmail_rules_delete') {
        shape.expectedRevision = z.number().int().min(1).optional()
      }

      return makeEntry({
        name: toolName,
        title: `${title} (confirmation required)`,
        description: `${title}. Always requires user confirmation in OpenMail (manage.rules). Rules only apply local safe actions on cached INBOX items for listed accounts and never execute commands, server moves, or sending. Rules stop running if the owning client grant is revoked or expires.`,
        capability: 'manage.rules',
        kind: 'action',
        annotations: { destructiveHint: toolName === 'openmail_rules_delete' },
        schema: shape,
        prepare: async (args, ctx) => {
          const { scope } = await scopedAccounts(ctx)
          const existing = !isCreate ? getAutomationRule(String(args.id)) : null
          if (!isCreate && !existing) throw new Error('Rule not found')
          if (
            existing &&
            !existing.accountIds.every(
              (id) => scope.accountIds.includes(id) && isFolderInScopeSafe(scope, id, 'inbox')
            )
          ) {
            throw new Error('Rule not found or its account scope is outside your grant')
          }
          const explicitRevision = num(args.expectedRevision)
          if (
            existing &&
            explicitRevision !== undefined &&
            existing.revision !== explicitRevision
          ) {
            throw new Error('Rule changed; refresh and retry')
          }
          if (isRollback && existing) {
            const previousActions = getPreviousAutomationRuleActions(existing.id)
            if (!previousActions) throw new Error('No previous rule version to roll back to')
            await assertRuleBoardActionsInScope(previousActions, scope)
          }
          const requestedAccountIds = isUpdate ? strArray(args.accountIds) : undefined
          const accountIds = isCreate
            ? (strArray(args.accountIds) ?? [])
            : (requestedAccountIds ?? existing?.accountIds ?? [])
          for (const id of accountIds) {
            await accountForScope(scope, id)
            if (!isFolderInScopeSafe(scope, id, 'inbox')) {
              throw new Error('Rule actions require inbox folder access for every account')
            }
          }
          const { validateRuleDefinition } = await import('./mcp-rules')
          if (isCreate || isUpdate) {
            validateRuleDefinition({
              name: String(args.name ?? existing?.name ?? 'Rule'),
              conditions:
                (args.conditions as RuleCondition[] | undefined) ?? existing?.conditions ?? [],
              actions: (args.actions as RuleAction[] | undefined) ??
                existing?.actions ?? [{ type: 'markRead' }],
              accountIds: accountIds.length ? accountIds : (existing?.accountIds ?? [])
            })
            await assertRuleBoardActionsInScope(
              (args.actions as RuleAction[] | undefined) ??
                existing?.actions ?? [{ type: 'markRead' }],
              scope
            )
          }
          const frozen: Record<string, unknown> = isCreate
            ? {
                input: {
                  name: String(args.name),
                  conditions: args.conditions,
                  actions: args.actions,
                  accountIds
                },
                existingRevision: null,
                existedBefore: null
              }
            : {
                id: String(args.id),
                expectedRevision: explicitRevision ?? existing?.revision ?? 0,
                enabled: bool(args.enabled),
                patch: isUpdate
                  ? {
                      name: str(args.name),
                      conditions: args.conditions,
                      actions: args.actions,
                      accountIds: strArray(args.accountIds)
                    }
                  : {},
                previousSnapshot: existing
              }
          return {
            frozenInput: frozen,
            uiPreview: {
              operation: title,
              before: existing ?? null,
              rule: isCreate ? frozen.input : undefined,
              patch: frozen.patch,
              enabled: frozen.enabled,
              allowedActionsNote:
                'Only local analysis/read/completion/board-suppression actions are permitted; no commands, no server moves, no sending.'
            },
            agentSummary: `${title}`
          }
        },
        run: async (prepared, _s, ctx) => {
          ctx.checkAccess()
          const { scope } = await scopedAccounts(ctx)
          const f = prepared.frozenInput as Record<string, unknown>
          if (isCreate) {
            const input = f.input as Parameters<typeof createAutomationRule>[0]
            for (const id of input.accountIds) {
              await accountForScope(scope, id)
              if (!isFolderInScopeSafe(scope, id, 'inbox')) {
                throw new Error('Rule actions require inbox folder access for every account')
              }
            }
            const { validateRuleDefinition: validate } = await import('./mcp-rules')
            validate(input)
            await assertRuleBoardActionsInScope(input.actions, scope)
            const created = createAutomationRule(input, ctx.clientId)
            return okResult({ rule: created }, `Created rule "${created.name}"`, {
              undoEntries: [
                { type: 'ruleSnapshot', createdId: created.id, expectedRevision: created.revision }
              ],
              undoLabel: 'Delete created rule'
            })
          }
          const id = String(f.id)
          const current = getAutomationRule(id)
          if (!current) throw new Error('Rule no longer exists')
          if (
            !current.accountIds.every(
              (accountId) =>
                scope.accountIds.includes(accountId) &&
                isFolderInScopeSafe(scope, accountId, 'inbox')
            )
          ) {
            throw new Error('Rule account scope is outside your current grant')
          }
          if (isUpdate) {
            const patchRaw = f.patch as {
              name?: string
              conditions?: RuleCondition[]
              actions?: RuleAction[]
              accountIds?: string[]
            }
            const cleanPatch: Record<string, unknown> = {}
            for (const [k, v] of Object.entries(patchRaw)) if (v !== undefined) cleanPatch[k] = v
            if (patchRaw.accountIds) {
              for (const accountId of patchRaw.accountIds) {
                await accountForScope(scope, accountId)
                if (!isFolderInScopeSafe(scope, accountId, 'inbox')) {
                  throw new Error('Rule actions require inbox folder access for every account')
                }
              }
            }
            await assertRuleBoardActionsInScope(patchRaw.actions ?? current.actions, scope)
            const updated = updateAutomationRule(id, Number(f.expectedRevision), cleanPatch)
            return okResult({ rule: updated }, `Updated rule "${updated.name}"`, {
              undoEntries: [
                { type: 'ruleSnapshot', previous: current, expectedRevision: updated.revision }
              ],
              undoLabel: 'Undo rule edit'
            })
          }
          if (isEnabled) {
            const updated = setAutomationRuleEnabled(
              id,
              Boolean(f.enabled),
              Number(f.expectedRevision)
            )
            return okResult(
              { rule: updated },
              `${updated.enabled ? 'Enabled' : 'Disabled'} rule "${updated.name}"`,
              {
                undoEntries: [
                  { type: 'ruleSnapshot', previous: current, expectedRevision: updated.revision }
                ],
                undoLabel: 'Undo rule enable/disable'
              }
            )
          }
          if (isRollback) {
            const previousActions = getPreviousAutomationRuleActions(id)
            if (!previousActions) throw new Error('No previous rule version to roll back to')
            await assertRuleBoardActionsInScope(previousActions, scope)
            const allowedInboxAccountIds = scope.accountIds.filter((accountId) =>
              isFolderInScopeSafe(scope, accountId, 'inbox')
            )
            const updated = rollbackAutomationRule(
              id,
              Number(f.expectedRevision),
              allowedInboxAccountIds
            )
            return okResult({ rule: updated }, `Rolled back rule "${updated.name}"`, {
              undoEntries: [
                { type: 'ruleSnapshot', previous: current, expectedRevision: updated.revision }
              ],
              undoLabel: 'Undo rule rollback'
            })
          }
          deleteAutomationRule(id, Number(f.expectedRevision))
          return okResult({ deleted: id }, 'Deleted automation rule', {
            undoEntries: [
              { type: 'ruleSnapshot', deleted: current, expectedRevision: current.revision }
            ],
            undoLabel: 'Restore deleted rule'
          })
        }
      })
    }),
    makeEntry({
      name: 'openmail_rules_hits',
      title: 'List recent hits of a persistent rule',
      description:
        'Returns message references (account, uidValidity, uid) and folders of cached INBOX hits for a granted-scope rule. Never returns message bodies.',
      capability: 'manage.rules',
      kind: 'read',
      annotations: { readOnlyHint: true },
      schema: { id: z.string().min(1) },
      prepare: async (args, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        const rule = getAutomationRule(String(args.id))
        if (
          !rule?.accountIds.every(
            (id) => scope.accountIds.includes(id) && isFolderInScopeSafe(scope, id, 'inbox')
          )
        ) {
          throw new Error('Rule not found in granted scope')
        }
        return {
          frozenInput: { id: rule.id },
          uiPreview: {},
          agentSummary: 'Read rule hit references'
        }
      },
      run: async (prepared, _selected, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        const rule = getAutomationRule(String(prepared.frozenInput.id))
        if (
          !rule?.accountIds.every(
            (id) => scope.accountIds.includes(id) && isFolderInScopeSafe(scope, id, 'inbox')
          )
        ) {
          throw new Error('Rule not found in granted scope')
        }
        return okResult({ hits: ruleHitReferences(rule.id) }, 'Read rule hit references')
      }
    }),
    makeEntry({
      name: 'openmail_tasks_control',
      title: 'Pause, resume, or cancel one of my tasks',
      description:
        'Controls a background task owned by this client (pause at next checkpoint, resume, or cancel immediately). Revoking the client grant or pausing the MCP service also stops active tasks.',
      capability: null,
      kind: 'action',
      annotations: { idempotentHint: true },
      schema: {
        taskId: z.string().min(1),
        action: z.enum(['pause', 'resume', 'cancel']),
        message: z.string().max(200).optional()
      },
      prepare: async (args, ctx) => {
        const { getTaskView } = await import('./mcp-store')
        const task = getTaskView(String(args.taskId), ctx.clientId)
        if (!task) throw new Error('Task not found for this client')
        return {
          frozenInput: { taskId: task.id, action: String(args.action), message: str(args.message) },
          uiPreview: { task, action: args.action },
          agentSummary: `${String(args.action)} task ${task.tool}`
        }
      },
      run: async (prepared, _s, ctx) => {
        ctx.checkAccess()
        const f = prepared.frozenInput as {
          taskId: string
          action: 'pause' | 'resume' | 'cancel'
          message?: string
        }
        const task = controlTrackedTask(f.taskId, ctx.clientId, f.action, f.message)
        return okResult({ task }, `Task ${task.status}`)
      }
    }),
    makeEntry({
      name: 'openmail_ai_usage_get',
      title: 'Get OpenMail built-in AI usage statistics',
      description:
        'Returns lifetime built-in AI token and call counters (persisted in OpenMail settings) so external Agents and users can see the cost of model calls made via openmail_ai_run or built-in features.',
      capability: 'read.analysis',
      kind: 'read',
      annotations: { readOnlyHint: true },
      schema: {},
      prepare: async () => ({
        frozenInput: {},
        uiPreview: {},
        agentSummary: 'Read AI usage statistics'
      }),
      run: async (_p, _s, ctx) => {
        ctx.checkAccess()
        const { getAiUsage } = await import('./settings-store')
        const usage = await getAiUsage()
        return okResult(
          {
            usage,
            note: 'OpenMail does not compute currency pricing because provider rates vary; multiply token counts by your configured model rates.'
          },
          'Read AI token usage'
        )
      }
    }),
    makeEntry({
      name: 'openmail_mail_export',
      title: 'Prepare a bounded batch export (confirmation required)',
      description:
        'Freezes an explicit set of granted message refs (1-500) into an in-memory snapshot (held for 10 minutes, never written to arbitrary file paths) and returns exportId plus item count. Protected sensitive messages stay redacted unless separately approved via read.sensitive. Fetch the JSON in chunks with openmail_export_read.',
      capability: 'export.mail',
      kind: 'action',
      annotations: { destructiveHint: true, openWorldHint: false },
      schema: {
        refs: z.array(refSchema).min(1).max(500),
        approvalId: approvalIdField,
        requestId: requestIdField
      },
      prepare: async (args, ctx) => {
        const { scope } = await scopedAccounts(ctx)
        const rawRefs = (args.refs as unknown[]).map(toRef)
        const refs = rawRefs.map((r) => {
          assertFolderInScope(scope, r.accountId, r.folder)
          return { ...r, expectedRevision: r.expectedRevision ?? findCachedExact(r)?.revision }
        })
        const ui = await describeRefsForUi(refs, scope)
        const items = refs.map((r, i) => ({
          id: refKey(r),
          label: ui.items[i]?.label ?? refKey(r),
          detail: `${r.folder} uid=${r.uid}`,
          payload: r
        }))
        return {
          frozenInput: { refs, scopeAccountIds: scope.accountIds },
          items,
          uiPreview: {
            warning:
              'Bulk export delivers message metadata and bodies to this external MCP client (and potentially its cloud model provider). Exported data cannot be recalled by OpenMail.',
            effect:
              'In-memory export snapshot (10 min TTL); messages are not modified and server flags are not changed.',
            destination: `External MCP client "${ctx.clientName}"`,
            count: refs.length,
            accounts: [...new Set(refs.map((r) => r.accountId))],
            messages: ui.previewMessages.slice(0, 30)
          },
          agentSummary: `Export ${refs.length} message(s) to external client`,
          forceConfirm: true,
          confirmReason: 'Batch export always requires explicit human confirmation'
        }
      },
      run: async (prepared, selectedPayloads, ctx) => {
        ctx.checkAccess()
        const f = prepared.frozenInput as { refs: MessageRefInput[]; scopeAccountIds: string[] }
        const refs = (selectedPayloads as MessageRefInput[] | null) ?? f.refs
        const { scope } = await scopedAccounts(ctx)
        const exportRows: import('./mcp-exports').ExportRow[] = []
        let redactedCount = 0
        for (const ref of refs) {
          ctx.checkAccess()
          const account = await accountForScope(scope, ref.accountId)
          const res = await readMailMessage({
            account,
            scope,
            ref,
            source: undefined,
            revealSensitive: false,
            maxChars: 100_000,
            signal: ctx.signal
          })
          if (res.redacted) {
            redactedCount += 1
            exportRows.push({
              ref: {
                accountId: ref.accountId,
                folder: ref.folder,
                uidValidity: ref.uidValidity,
                uid: ref.uid
              },
              subject: '[Protected sensitive message - redacted]',
              from: null,
              to: [],
              cc: [],
              date: 0,
              messageId: null,
              bodyText: null
            })
          } else {
            exportRows.push({
              ref: {
                accountId: ref.accountId,
                folder: ref.folder,
                uidValidity: ref.uidValidity,
                uid: ref.uid
              },
              subject: res.message.subject,
              from: res.message.from ?? null,
              to: res.message.to ?? [],
              cc: res.message.cc ?? [],
              date: res.message.date,
              messageId: res.message.messageId,
              bodyText: res.bodyText
            })
          }
        }
        const saved = saveExportSnapshot({
          clientId: ctx.clientId,
          scopeAccountIds: f.scopeAccountIds.filter((id) => scope.accountIds.includes(id)),
          rows: exportRows,
          redactedCount
        })
        return okResult(
          {
            ...saved,
            status: 'ready',
            howToRead:
              'Call openmail_export_read with exportId, offset=0, and optional maxChars (default 20000); follow nextOffset until null. Concatenate text fields to get valid JSON.',
            format: 'json'
          },
          `Export snapshot ready (${saved.itemCount} items, ${saved.byteLength} bytes${redactedCount ? `, ${redactedCount} protected message(s) redacted` : ''})`
        )
      }
    }),
    makeEntry({
      name: 'openmail_export_read',
      title: 'Read a chunk of an approved export snapshot',
      description:
        'Reads a character slice of an export snapshot already confirmed by the user via openmail_mail_export. Re-checks client status, account scope, and that export.mail is not denied on every chunk (no per-chunk approval prompts).',
      capability: 'read.metadata',
      kind: 'read',
      annotations: { readOnlyHint: true },
      schema: {
        exportId: z.string().min(1),
        offset: z.number().int().min(0).default(0),
        maxChars: z.number().int().min(1000).max(200_000).default(20_000)
      },
      prepare: async (args) => ({
        frozenInput: {
          exportId: String(args.exportId),
          offset: num(args.offset) ?? 0,
          maxChars: num(args.maxChars) ?? 20_000
        },
        uiPreview: {},
        agentSummary: 'Read export chunk'
      }),
      run: async (prepared, _s, ctx) => {
        const { scope, client } = await scopedAccounts(ctx)
        if (client.permissions['export.mail'] === 'deny') {
          throw new Error('Capability "export.mail" is denied for this client grant')
        }
        const f = prepared.frozenInput as { exportId: string; offset: number; maxChars: number }
        return okResult(
          readExportChunk({
            exportId: f.exportId,
            clientId: ctx.clientId,
            offset: f.offset,
            maxChars: f.maxChars,
            currentScopeAccountIds: scope.accountIds,
            exportAllowed: true
          }),
          'Read export chunk'
        )
      }
    }),
    makeEntry({
      name: 'openmail_panels_propose',
      title: 'Propose an AI panel using synthetic data only',
      description:
        'Creates a panel proposal using ONLY synthetic sample data (dataSource.kind = none, realMailAccess = false). Requires propose.panel and works with zero mail permissions. Never reads real mail. Stored proposals are listed and approved/rejected in OpenMail MCP settings; OpenMail links proposals to its smart-board or panel-authoring workflow.',
      capability: 'propose.panel',
      kind: 'action',
      annotations: { idempotentHint: true },
      schema: {
        title: z.string().min(1).max(80),
        description: z.string().max(1200).default(''),
        fields: z
          .array(
            z.object({
              name: z.string().min(1).max(64),
              type: z.enum(['text', 'number', 'date', 'status', 'currency']),
              label: z.string().max(80).optional()
            })
          )
          .min(1)
          .max(16),
        groups: z.array(z.string().max(40)).max(8).optional(),
        actions: z
          .array(
            z.object({
              id: z.string().min(1).max(40),
              label: z.string().min(1).max(60),
              kind: z.enum(['panelState', 'openSource'])
            })
          )
          .max(8)
          .optional(),
        sampleItems: z.array(z.record(z.string(), z.unknown())).max(6).optional(),
        requestId: requestIdField
      },
      prepare: async (args) => {
        // Explicitly sanitize sampleItems so model-generated sample rows never carry extra unvalidated keys.
        const fields = (args.fields as { name: string }[]).map((f) => f.name)
        const rawSamples = (args.sampleItems as Record<string, unknown>[] | undefined) ?? []
        const sanitized = rawSamples.slice(0, 6).map((row) => {
          const clean: Record<string, unknown> = {}
          for (const key of fields) if (row && Object.hasOwn(row, key)) clean[key] = row[key]
          return clean
        })
        const input = {
          title: String(args.title),
          description: String(args.description ?? ''),
          fields: args.fields as {
            name: string
            type: 'text' | 'number' | 'date' | 'status' | 'currency'
            label?: string
          }[],
          groups: strArray(args.groups),
          actions: args.actions as
            | { id: string; label: string; kind: 'panelState' | 'openSource' }[]
            | undefined,
          sampleItems: sanitized
        }
        return {
          frozenInput: { input },
          uiPreview: { input, syntheticOnly: true },
          agentSummary: `Propose panel "${input.title}" (synthetic data only)`
        }
      },
      run: async (prepared, _s, ctx) => {
        const input = prepared.frozenInput.input as Parameters<typeof createPanelProposal>[0]
        const created = createPanelProposal({ ...input, clientId: ctx.clientId })
        return okResult(
          {
            proposal: created,
            note: 'Proposal saved with synthetic data only. A user can review it in OpenMail Settings -> MCP Service.'
          },
          `Saved panel proposal "${created.title}" (synthetic data)`
        )
      }
    }),
    makeEntry({
      name: 'openmail_panels_list',
      title: 'List my panel proposals',
      description: 'Lists panel proposals created by this MCP client (synthetic data only).',
      capability: 'propose.panel',
      kind: 'read',
      annotations: { readOnlyHint: true },
      schema: {},
      prepare: async () => ({
        frozenInput: {},
        uiPreview: {},
        agentSummary: 'Listed own panel proposals'
      }),
      run: async (_p, _s, ctx) =>
        okResult({ proposals: listPanelProposals(ctx.clientId) }, 'Listed own panel proposals')
    }),
    makeEntry({
      name: 'openmail_panels_get',
      title: 'Get one of my panel proposals',
      description: 'Reads one panel proposal owned by this MCP client.',
      capability: 'propose.panel',
      kind: 'read',
      annotations: { readOnlyHint: true },
      schema: { id: z.string().min(1) },
      prepare: async (args) => ({
        frozenInput: { id: String(args.id) },
        uiPreview: {},
        agentSummary: 'Read panel proposal'
      }),
      run: async (prepared, _s, ctx) => {
        const proposal = getPanelProposal(String(prepared.frozenInput.id), ctx.clientId)
        if (!proposal) throw new Error('Panel proposal not found')
        return okResult({ proposal }, `Loaded proposal "${proposal.title}"`)
      }
    })
  ]
  return new Map(entries.map((entry) => [entry.name, entry]))
}

function localSubject(ref: MessageRefInput): string | null {
  try {
    return findCachedExact(ref)?.message.subject ?? null
  } catch {
    return null
  }
}

let toolMap: Map<string, ToolRegistration> = new Map()
function ensureControlFields(entry: ToolRegistration): ToolRegistration {
  // Zod strips undeclared keys in McpServer.registerTool. Every tool that can return
  // awaiting_approval must declare approvalId, otherwise the agent's retry loses approvalId.
  const schema: SchemaShape = { ...entry.schema }
  if (!('approvalId' in schema)) schema.approvalId = approvalIdField
  if (!('requestId' in schema)) schema.requestId = requestIdField
  return { ...entry, schema }
}

export function getToolCatalog(): Map<string, ToolRegistration> {
  if (toolMap.size === 0) {
    const raw = buildToolCatalog()
    toolMap = new Map([...raw.entries()].map(([name, entry]) => [name, ensureControlFields(entry)]))
  }
  return toolMap
}

function cleanEmailAddr(value: { address: string; name?: string | null }): EmailAddress {
  const address = value.address.trim().replace(/[\r\n<>]/g, '')
  if (!address || /\s/.test(address) || !address.includes('@')) {
    throw new Error(`Invalid email address: ${value.address}`)
  }
  return { name: value.name?.replace(/[\r\n]/g, ' ').trim() || null, address }
}

function deliveryMessageIdForPreview(draftId: string, signatureHash: string): string {
  const digest = createHash('sha256')
    .update(`${draftId}\0${signatureHash}`)
    .digest('hex')
    .slice(0, 32)
  return `openmail-mcp-${digest}@openmail.local`
}
