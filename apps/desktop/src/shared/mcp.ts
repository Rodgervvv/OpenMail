import type { EmailAddress } from './settings'

export const MCP_CAPABILITIES = [
  'read.metadata',
  'read.body',
  'read.sensitive',
  'read.attachments',
  'read.history',
  'read.contacts',
  'read.systemContacts',
  'read.analysis',
  'write.analysis',
  'write.completion',
  'write.boardItems',
  'manage.boards',
  'write.drafts',
  'send.email',
  'write.mailFlags',
  'move.mail',
  'manage.folders',
  'manage.accounts',
  'manage.settings',
  'manage.rules',
  'use.ai',
  'propose.panel',
  'export.mail'
] as const

export type McpCapability = (typeof MCP_CAPABILITIES)[number]
export type McpPermissionMode = 'deny' | 'ask' | 'allow'
export type McpPermissions = Record<McpCapability, McpPermissionMode>
export type McpPreset = 'readonly' | 'organize' | 'communicate' | 'custom'
export type McpProtocol = 'streamable-http' | 'stdio'

/** Folder ids are canonical (`inbox`, `sent`, `drafts`) or `mailbox:<server path>`. */
export type McpFolderScope = '*' | string[]

export type McpMailScope = {
  /** Explicit account ids only. Accounts added later stay outside this grant. */
  accountIds: string[]
  /** Per-account folder access. A missing account defaults to every readable folder. */
  folders: Record<string, McpFolderScope>
}

export const MCP_READONLY_PERMISSIONS: McpPermissions = {
  'read.metadata': 'allow',
  'read.body': 'allow',
  'read.sensitive': 'ask',
  'read.attachments': 'ask',
  'read.history': 'allow',
  'read.contacts': 'allow',
  'read.systemContacts': 'deny',
  'read.analysis': 'allow',
  'write.analysis': 'deny',
  'write.completion': 'deny',
  'write.boardItems': 'deny',
  'manage.boards': 'deny',
  'write.drafts': 'deny',
  'send.email': 'deny',
  'write.mailFlags': 'deny',
  'move.mail': 'deny',
  'manage.folders': 'deny',
  'manage.accounts': 'deny',
  'manage.settings': 'deny',
  'manage.rules': 'deny',
  'use.ai': 'deny',
  'propose.panel': 'deny',
  'export.mail': 'ask'
}

export function permissionsForPreset(preset: McpPreset): McpPermissions {
  const permissions = { ...MCP_READONLY_PERMISSIONS }
  if (preset === 'organize') {
    Object.assign(permissions, {
      'read.attachments': 'ask',
      'write.analysis': 'allow',
      'write.completion': 'allow',
      'write.boardItems': 'allow',
      'manage.boards': 'ask',
      'write.mailFlags': 'ask',
      'move.mail': 'ask',
      'manage.folders': 'ask'
    } satisfies Partial<McpPermissions>)
  } else if (preset === 'communicate') {
    Object.assign(permissions, {
      'read.attachments': 'ask',
      'write.drafts': 'allow',
      'send.email': 'ask',
      'use.ai': 'ask'
    } satisfies Partial<McpPermissions>)
  } else if (preset === 'custom') {
    // Custom presets start from readonly; callers explicitly select additions.
  }
  return permissions
}

/**
 * These actions cannot be persistently auto-approved in the first release.
 * Callers still see `ask` even when an older/custom grant says `allow`.
 */
export const MCP_CONFIRM_REQUIRED: readonly McpCapability[] = [
  'read.sensitive',
  'send.email',
  'manage.rules'
]

/** Per-tool confirmations that apply even when the capability is set to `allow`. */
export const MCP_TOOL_CONFIRM_REQUIRED = new Set([
  'openmail_mail_trash',
  'openmail_folders_delete',
  'openmail_rules_create',
  'openmail_rules_update',
  'openmail_rules_set_enabled',
  'openmail_rules_rollback',
  'openmail_rules_delete',
  'openmail_mail_export'
])

/** Batch exports are explicit reads and require approval even when `read.body` is allow. */

/** Actions where accumulated volume in a rolling window forces a fresh confirmation. */
export const MCP_HIGH_VOLUME_WINDOW_MS = 10 * 60_000
export const MCP_HIGH_VOLUME_THRESHOLD = 50

export type McpClientStatus = 'pending' | 'active' | 'revoked' | 'expired'

export type McpClientView = {
  id: string
  name: string
  preset: McpPreset
  permissions: McpPermissions
  scope: McpMailScope
  status: McpClientStatus
  createdAt: number
  approvedAt: number | null
  expiresAt: number | null
  revokedAt: number | null
  lastUsedAt: number | null
  revision: number
}

export type McpCreateClientInput = {
  name: string
  preset: McpPreset
  permissions?: Partial<McpPermissions>
  accountIds: string[]
  folders?: Record<string, McpFolderScope>
  expiresInDays?: number | null
}

export type McpUpdateClientInput = {
  id: string
  expectedRevision: number
  name?: string
  preset?: McpPreset
  permissions?: Partial<McpPermissions>
  accountIds?: string[]
  folders?: Record<string, McpFolderScope>
  expiresAt?: number | null
}

export type McpClientSecret = {
  client: McpClientView
  /** Shown once. Only a hash is persisted. */
  token: string
  connection: McpConnectionInfo
}

export type McpConnectionInfo = {
  endpoint: string | null
  httpConfig: string
  stdioConfig: string
  stdioCommand: string
  bridgePath: string
}

export type McpApprovalItem = {
  id: string
  label: string
  detail?: string
}

export type McpApprovalStatus =
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'expired'
  | 'executing'
  | 'completed'
  | 'failed'
  | 'unknown'

export type McpApprovalView = {
  id: string
  clientId: string
  clientName: string
  tool: string
  capability: McpCapability
  title: string
  summary: string
  preview: unknown
  items: McpApprovalItem[] | null
  createdAt: number
  expiresAt: number
  status: McpApprovalStatus
  resultSummary: string | null
  error: string | null
  undoId: string | null
  /** Read approvals are consumed by retrying the same tool call with this id. */
  kind: 'read' | 'action'
}

export type McpActivityView = {
  id: string
  at: number
  clientId: string | null
  clientName: string
  tool: string
  summary: string
  status: 'ok' | 'denied' | 'awaiting' | 'failed' | 'unknown' | 'undone'
  accountIds: string[]
  undoId: string | null
  undoable: boolean
  undoExpiresAt: number | null
}

export type McpServiceState = {
  enabled: boolean
  paused: boolean
}

export type McpSnapshot = {
  service: McpServiceState
  status: 'stopped' | 'starting' | 'running' | 'error'
  endpoint: string | null
  error: string | null
  bridgePath: string
  activeConnections: number
  activeTasks: McpTaskView[]
  clients: McpClientView[]
  approvals: McpApprovalView[]
  activity: McpActivityView[]
  pendingCount: number
}

export type McpTaskStatus = 'running' | 'paused' | 'cancelled' | 'completed' | 'failed'

export type McpTaskView = {
  id: string
  clientId: string
  tool: string
  status: McpTaskStatus
  progress: number
  total: number | null
  message: string
  result?: unknown
  createdAt: number
  updatedAt: number
}

export type McpApprovalDecision = 'approve' | 'reject'

export type McpApi = {
  getSnapshot: () => Promise<McpSnapshot>
  setEnabled: (enabled: boolean) => Promise<McpSnapshot>
  setPaused: (paused: boolean) => Promise<McpSnapshot>
  testConnection: () => Promise<{ ok: boolean; detail: string }>
  createClient: (input: McpCreateClientInput) => Promise<McpClientSecret>
  updateClient: (input: McpUpdateClientInput) => Promise<McpClientView>
  approveClient: (id: string) => Promise<McpClientView>
  revokeClient: (id: string) => Promise<McpClientView>
  rotateClient: (id: string) => Promise<McpClientSecret>
  deleteClient: (id: string) => Promise<void>
  respondApproval: (
    id: string,
    decision: McpApprovalDecision,
    selectedItemIds?: string[]
  ) => Promise<McpApprovalView>
  undo: (undoId: string) => Promise<{ ok: boolean; message: string }>
  controlTask: (id: string, action: 'pause' | 'resume' | 'cancel') => Promise<McpTaskView>
  clearActivity: () => Promise<McpSnapshot>
  openTarget: (target: {
    kind: 'message' | 'board' | 'draft' | 'settings'
    id?: string
    accountId?: string
    folder?: string
    uid?: number
    uidValidity?: number
  }) => Promise<void>
  listAccounts: () => Promise<
    { id: string; email: string; label: string | null; provider: string }[]
  >
  listFolderOptions: (
    accountId: string
  ) => Promise<{ folder: string; name: string; path: string }[]>
  listDrafts: () => Promise<StoredDraft[]>
  updateDraftFromUi: (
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
  ) => Promise<StoredDraft>
  sendDraftFromUi: (
    id: string,
    expectedRevision: number
  ) => Promise<{ status: 'sent' | 'unknown' | 'failed'; detail: string; messageId?: string }>
  listRules: () => Promise<McpRuleView[]>
  manageRuleFromUi: (input: {
    action: 'setEnabled' | 'rollback' | 'delete'
    id: string
    expectedRevision?: number
    enabled?: boolean
  }) => Promise<{ ok: boolean; rule?: McpRuleView; undoId?: string | null; message: string }>
  listPanelProposals: () => Promise<(McpPanelProposalView & { clientName: string })[]>
  respondPanelProposal: (
    id: string,
    decision: 'approve' | 'reject'
  ) => Promise<McpPanelProposalView>
  refresh: () => Promise<McpSnapshot>
  onChanged: (handler: (snapshot: McpSnapshot) => void) => () => void
}

export type StoredDraftStatus = 'draft' | 'sending' | 'sent' | 'discarded' | 'unknown' | 'failed'

export type StoredDraftAttachment = {
  id: string
  filename: string
  mime: string
  size: number
}

export type StoredDraft = {
  id: string
  accountId: string
  kind: 'new' | 'reply' | 'replyAll' | 'forward'
  inReplyToMessageId: string | null
  to: EmailAddress[]
  cc: EmailAddress[]
  bcc: EmailAddress[]
  subject: string
  bodyText: string
  bodyHtml: string | null
  attachments: StoredDraftAttachment[]
  status: StoredDraftStatus
  revision: number
  createdAt: number
  updatedAt: number
  serverDraftUid: number | null
  serverDraftPath: string | null
  serverDraftUidValidity: number | null
  deliveryMessageId: string | null
  sentMessageId: string | null
  statusDetail: string | null
}

export type McpDraftInput = {
  accountId: string
  kind?: StoredDraft['kind']
  sourceRef?: {
    accountId: string
    folder: string
    uidValidity: number
    uid: number
    messageId?: string | null
    inReplyTo?: string | null
    subject?: string | null
  }
  to?: EmailAddress[]
  cc?: EmailAddress[]
  bcc?: EmailAddress[]
  subject?: string
  bodyText?: string
  bodyHtml?: string | null
  inReplyToMessageId?: string | null
  attachments?: { filename: string; mime?: string; contentBase64: string }[]
}

export type McpRuleConditionView = {
  field: 'from' | 'to' | 'subject' | 'text' | 'categoryId' | 'hasAttachments' | 'isUnread'
  operator: 'contains' | 'equals' | 'notContains'
  value: string
}

export type McpRuleActionView =
  | { type: 'markRead' }
  | { type: 'setCategory'; categoryId: string }
  | { type: 'setPriority'; priority: 'high' | 'normal' | 'low' }
  | { type: 'setNeedsReply'; value: boolean }
  | { type: 'completeLocal' }
  | { type: 'suppressFromBoard'; boardId: string }

export type McpRuleView = {
  id: string
  name: string
  enabled: boolean
  conditions: McpRuleConditionView[]
  actions: McpRuleActionView[]
  accountIds: string[]
  createdAt: number
  updatedAt: number
  revision: number
  hasPreviousVersion: boolean
  createdByClient: string | null
  hitCount: number
}

export type McpPanelProposalView = {
  id: string
  clientId: string
  title: string
  status: 'pending' | 'approved' | 'rejected'
  createdAt: number
  proposal: Record<string, unknown>
  sampleItems: unknown[]
}
