import { randomUUID } from 'node:crypto'
import type { McpMailScope } from '../shared/mcp'
import type { Account, Message } from '../shared/settings'
import { getDb } from './db'
import { getMailChanges } from './mail-changes'
import { ruleBoardWithinGrant } from './mcp-boards-service'
import { applyExactLocalMailPatch, contentVersion, type MessageRefInput } from './mcp-mail-service'
import { isFolderInScope } from './mcp-scope'
import {
  clientStatus,
  getClientRow,
  getMetaValue,
  getServiceState,
  setMetaValue,
  toClientView
} from './mcp-store'
import { getMessage } from './messages-store'
import { suppress as suppressBoardItem } from './smart-boards'

export const RULE_CONDITION_FIELDS = [
  'from',
  'to',
  'subject',
  'text',
  'categoryId',
  'hasAttachments',
  'isUnread'
] as const

export type RuleCondition = {
  field: (typeof RULE_CONDITION_FIELDS)[number]
  operator: 'contains' | 'equals' | 'notContains'
  value: string
}

export type RuleAction =
  | { type: 'markRead' }
  | { type: 'setCategory'; categoryId: string }
  | { type: 'setPriority'; priority: 'high' | 'normal' | 'low' }
  | { type: 'setNeedsReply'; value: boolean }
  | { type: 'completeLocal' }
  | { type: 'suppressFromBoard'; boardId: string }

const SAFE_ACTION_TYPES = new Set<RuleAction['type']>([
  'markRead',
  'setCategory',
  'setPriority',
  'setNeedsReply',
  'completeLocal',
  'suppressFromBoard'
])

export type AutomationRule = {
  id: string
  name: string
  enabled: boolean
  conditions: RuleCondition[]
  actions: RuleAction[]
  accountIds: string[]
  createdAt: number
  updatedAt: number
  revision: number
  hasPreviousVersion: boolean
  createdByClient: string | null
  hitCount: number
}

type RuleRow = {
  id: string
  name: string
  enabled: number
  conditions_json: string
  actions_json: string
  account_ids_json: string
  created_at_ms: number
  updated_at_ms: number
  revision: number
  previous_json: string | null
  created_by_client: string | null
}

export function validateRuleDefinition(input: {
  name: string
  conditions: RuleCondition[]
  actions: RuleAction[]
  accountIds: string[]
}): void {
  if (!input.name.trim() || input.name.length > 120)
    throw new Error('Rule name must be 1-120 characters')
  if (
    !Array.isArray(input.accountIds) ||
    input.accountIds.length === 0 ||
    input.accountIds.length > 50
  ) {
    throw new Error('Rule must target at least one explicit account')
  }
  if (
    !Array.isArray(input.conditions) ||
    input.conditions.length === 0 ||
    input.conditions.length > 12
  ) {
    throw new Error('Rule must have 1-12 conditions')
  }
  for (const condition of input.conditions) {
    if (!RULE_CONDITION_FIELDS.includes(condition.field)) {
      throw new Error(`Unsupported rule condition field: ${String(condition.field)}`)
    }
    if (!['contains', 'equals', 'notContains'].includes(condition.operator)) {
      throw new Error(`Unsupported condition operator: ${String(condition.operator)}`)
    }
    if (
      typeof condition.value !== 'string' ||
      condition.value.length === 0 ||
      condition.value.length > 300
    ) {
      throw new Error('Condition value must be 1-300 characters')
    }
  }
  if (!Array.isArray(input.actions) || input.actions.length === 0 || input.actions.length > 6) {
    throw new Error('Rule must have 1-6 actions')
  }
  for (const action of input.actions) {
    if (!action || !SAFE_ACTION_TYPES.has(action.type)) {
      throw new Error(
        `Unsupported or unsafe rule action: ${String((action as { type?: unknown } | null)?.type)}`
      )
    }
    if (action.type === 'setCategory' && !/^[a-zA-Z0-9_-]{1,80}$/.test(action.categoryId)) {
      throw new Error('Invalid categoryId in rule')
    }
    if (action.type === 'setPriority' && !['high', 'normal', 'low'].includes(action.priority)) {
      throw new Error('Invalid priority in rule')
    }
    if (action.type === 'suppressFromBoard' && !/^[a-zA-Z0-9_-]{1,100}$/.test(action.boardId)) {
      throw new Error('Invalid boardId in rule')
    }
  }
  // Only local-side actions run from the background rule evaluator. Server mail moves/deletes and shell commands are never automated.
  const forbidden = input.actions.find(
    (action) =>
      (action as { kind?: string }).kind === 'archive' ||
      (action as { kind?: string }).kind === 'delete' ||
      (action as { type?: string }).type === 'runCommand' ||
      (action as { type?: string }).type === 'send' ||
      (action as { type?: string }).type === 'serverArchive'
  )
  if (forbidden)
    throw new Error(
      'Server moves, deletes, sending, and commands are not allowed in persistent rules'
    )
}

function rowToRule(row: RuleRow): AutomationRule {
  const hitCount = Number(
    (
      getDb().prepare('SELECT COUNT(*) AS n FROM mcp_rule_hits WHERE rule_id = ?').get(row.id) as {
        n: number
      }
    ).n
  )
  return {
    id: row.id,
    name: row.name,
    enabled: row.enabled === 1,
    conditions: JSON.parse(row.conditions_json) as RuleCondition[],
    actions: JSON.parse(row.actions_json) as RuleAction[],
    accountIds: JSON.parse(row.account_ids_json) as string[],
    createdAt: row.created_at_ms,
    updatedAt: row.updated_at_ms,
    revision: row.revision,
    hasPreviousVersion: row.previous_json !== null,
    createdByClient: row.created_by_client,
    hitCount
  }
}

export function listAutomationRules(): AutomationRule[] {
  return (
    getDb().prepare('SELECT * FROM mcp_rules ORDER BY created_at_ms DESC').all() as RuleRow[]
  ).map(rowToRule)
}

export function getAutomationRule(id: string): AutomationRule | null {
  const row = getDb().prepare('SELECT * FROM mcp_rules WHERE id = ?').get(id) as RuleRow | undefined
  return row ? rowToRule(row) : null
}

export function getPreviousAutomationRuleActions(id: string): RuleAction[] | null {
  const row = getDb().prepare('SELECT previous_json FROM mcp_rules WHERE id = ?').get(id) as
    | { previous_json: string | null }
    | undefined
  if (!row?.previous_json) return null
  try {
    const previous = JSON.parse(row.previous_json) as { actions?: unknown }
    return Array.isArray(previous.actions) ? (previous.actions as RuleAction[]) : null
  } catch {
    return null
  }
}

export function createAutomationRule(
  input: {
    name: string
    conditions: RuleCondition[]
    actions: RuleAction[]
    accountIds: string[]
  },
  clientId: string | null
): AutomationRule {
  validateRuleDefinition(input)
  const id = randomUUID()
  const now = Date.now()
  getDb()
    .prepare(
      `INSERT INTO mcp_rules
        (id, name, enabled, conditions_json, actions_json, account_ids_json, created_at_ms, updated_at_ms, revision, previous_json, created_by_client)
       VALUES (?, ?, 1, ?, ?, ?, ?, ?, 1, NULL, ?)`
    )
    .run(
      id,
      input.name.trim(),
      JSON.stringify(input.conditions),
      JSON.stringify(input.actions),
      JSON.stringify([...new Set(input.accountIds)]),
      now,
      now,
      clientId
    )
  return getAutomationRule(id) as AutomationRule
}

export function updateAutomationRule(
  id: string,
  expectedRevision: number,
  patch: {
    name?: string
    conditions?: RuleCondition[]
    actions?: RuleAction[]
    accountIds?: string[]
    enabled?: boolean
  }
): AutomationRule {
  const current = getAutomationRule(id)
  if (!current) throw new Error('Rule not found')
  if (current.revision !== expectedRevision) throw new Error('Rule changed; refresh and retry')
  const next = {
    name: patch.name ?? current.name,
    conditions: patch.conditions ?? current.conditions,
    actions: patch.actions ?? current.actions,
    accountIds: patch.accountIds ?? current.accountIds
  }
  validateRuleDefinition(next)
  getDb()
    .prepare(
      `UPDATE mcp_rules SET name = ?, conditions_json = ?, actions_json = ?, account_ids_json = ?,
         enabled = ?, previous_json = ?, updated_at_ms = ?, revision = revision + 1 WHERE id = ?`
    )
    .run(
      next.name.trim(),
      JSON.stringify(next.conditions),
      JSON.stringify(next.actions),
      JSON.stringify([...new Set(next.accountIds)]),
      (patch.enabled ?? current.enabled) ? 1 : 0,
      JSON.stringify({
        name: current.name,
        conditions: current.conditions,
        actions: current.actions,
        accountIds: current.accountIds,
        enabled: current.enabled
      }),
      Date.now(),
      id
    )
  return getAutomationRule(id) as AutomationRule
}

export function setAutomationRuleEnabled(
  id: string,
  enabled: boolean,
  expectedRevision?: number
): AutomationRule {
  const current = getAutomationRule(id)
  if (!current) throw new Error('Rule not found')
  if (expectedRevision !== undefined && current.revision !== expectedRevision) {
    throw new Error('Rule changed; refresh and retry')
  }
  return updateAutomationRule(id, current.revision, { enabled })
}

export function rollbackAutomationRule(
  id: string,
  expectedRevision: number,
  allowedAccountIds?: string[]
): AutomationRule {
  const row = getDb().prepare('SELECT * FROM mcp_rules WHERE id = ?').get(id) as RuleRow | undefined
  if (!row) throw new Error('Rule not found')
  if (row.revision !== expectedRevision) throw new Error('Rule changed; refresh and retry')
  if (!row.previous_json) throw new Error('No previous rule version to roll back to')
  const previous = JSON.parse(row.previous_json) as {
    name: string
    conditions: RuleCondition[]
    actions: RuleAction[]
    accountIds: string[]
    enabled: boolean
  }
  validateRuleDefinition(previous)
  if (
    allowedAccountIds &&
    previous.accountIds.some((accountId) => !allowedAccountIds.includes(accountId))
  ) {
    throw new Error('Previous rule version includes accounts outside your grant')
  }
  getDb()
    .prepare(
      `UPDATE mcp_rules SET name = ?, conditions_json = ?, actions_json = ?, account_ids_json = ?,
         enabled = ?, previous_json = NULL, updated_at_ms = ?, revision = revision + 1 WHERE id = ?`
    )
    .run(
      previous.name,
      JSON.stringify(previous.conditions),
      JSON.stringify(previous.actions),
      JSON.stringify(previous.accountIds),
      previous.enabled ? 1 : 0,
      Date.now(),
      id
    )
  return getAutomationRule(id) as AutomationRule
}

export function deleteAutomationRule(id: string, expectedRevision?: number): void {
  if (expectedRevision !== undefined) {
    const current = getAutomationRule(id)
    if (!current) throw new Error('Rule not found')
    if (current.revision !== expectedRevision) throw new Error('Rule changed; refresh and retry')
  }
  getDb().transaction(() => {
    getDb().prepare('DELETE FROM mcp_rule_hits WHERE rule_id = ?').run(id)
    getDb().prepare('DELETE FROM mcp_rules WHERE id = ?').run(id)
  })()
}

export function restoreDeletedAutomationRule(rule: AutomationRule): AutomationRule {
  if (getAutomationRule(rule.id)) throw new Error('Rule already exists')
  validateRuleDefinition(rule)
  const now = Date.now()
  getDb()
    .prepare(
      `INSERT INTO mcp_rules
        (id, name, enabled, conditions_json, actions_json, account_ids_json, created_at_ms, updated_at_ms, revision, previous_json, created_by_client)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`
    )
    .run(
      rule.id,
      rule.name.trim(),
      rule.enabled ? 1 : 0,
      JSON.stringify(rule.conditions),
      JSON.stringify(rule.actions),
      JSON.stringify([...new Set(rule.accountIds)]),
      rule.createdAt,
      now,
      Math.max(1, rule.revision),
      rule.createdByClient
    )
  return getAutomationRule(rule.id) as AutomationRule
}

export function ruleHitReferences(
  ruleId: string
): { accountId: string; uidValidity: number; uid: number }[] {
  return getDb()
    .prepare(
      'SELECT account_id AS accountId, uid_validity AS uidValidity, uid FROM mcp_rule_hits WHERE rule_id = ? ORDER BY at_ms DESC LIMIT 200'
    )
    .all(ruleId) as { accountId: string; uidValidity: number; uid: number }[]
}

export function matchRuleConditions(
  conditions: RuleCondition[],
  message: Pick<Message, 'subject' | 'from' | 'to' | 'categoryId' | 'seen' | 'snippet'> & {
    bodyText?: string | null
  }
): boolean {
  const text = (value: string | null | undefined): string => (value ?? '').toLowerCase()
  const test = (haystack: string, condition: RuleCondition): boolean => {
    const target = condition.value.toLowerCase()
    if (condition.operator === 'contains') return haystack.includes(target)
    if (condition.operator === 'equals') return haystack === target
    return !haystack.includes(target)
  }
  return conditions.every((condition) => {
    switch (condition.field) {
      case 'from':
        return test(`${text(message.from?.address)} ${text(message.from?.name)}`, condition)
      case 'to':
        return test(
          message.to.map((item) => `${text(item.address)} ${text(item.name)}`).join(' '),
          condition
        )
      case 'subject':
        return test(text(message.subject), condition)
      case 'text':
        return test(
          `${text(message.subject)} ${text(message.snippet)} ${text(message.bodyText)}`,
          condition
        )
      case 'categoryId':
        return test(text(message.categoryId), condition)
      case 'hasAttachments': {
        const want = /^(true|yes|1)$/i.test(condition.value)
        if (condition.operator === 'equals') return want // caller without attachment info treats want as fallback
        return true // evaluated by matchRuleWithAttachments when attachment metadata is known
      }
      case 'isUnread':
        return condition.operator === 'equals'
          ? !message.seen === /^(true|yes|1)$/i.test(condition.value)
          : !message.seen !== /^(true|yes|1)$/i.test(condition.value)
      default:
        return false
    }
  })
}

export function matchRuleWithAttachments(
  conditions: RuleCondition[],
  message: Pick<Message, 'subject' | 'from' | 'to' | 'categoryId' | 'seen' | 'snippet'> & {
    bodyText?: string | null
  },
  hasAttachments: boolean
): boolean {
  return conditions.every((condition) => {
    if (condition.field !== 'hasAttachments') return matchRuleConditions([condition], message)
    if (condition.operator === 'notContains') return !hasAttachments
    return hasAttachments === /^(true|yes|1)$/i.test(condition.value)
  })
}

let ruleTimer: NodeJS.Timeout | null = null
let ruleCursor: string | undefined
let runningRules = false

export function startMcpRuleEngine(): void {
  if (ruleTimer) return
  ruleCursor = getMetaValue('rule_cursor') ?? getMailChanges({ accountIds: [], limit: 1 }).cursor
  ruleTimer = setInterval(() => {
    const service = getServiceState()
    if (!service.enabled || service.paused) return
    void evaluateAutomationRulesOnce()
      .then(() => {
        if (ruleCursor) setMetaValue('rule_cursor', ruleCursor)
      })
      .catch((error) => {
        console.warn('[mcp-rules] evaluation failed:', error)
      })
  }, 15_000)
  ruleTimer.unref?.()
}

export function advanceRuleCursor(cursor: string | undefined): void {
  ruleCursor = cursor
}

export function stopMcpRuleEngine(): void {
  if (ruleTimer) clearInterval(ruleTimer)
  ruleTimer = null
}

export async function evaluateAutomationRulesOnce(options?: {
  knownAccounts?: Account[]
  checkAccess?: () => void
  maxMessages?: number
}): Promise<{ evaluated: number; matched: number; ruleHits: Record<string, number> }> {
  if (runningRules) return { evaluated: 0, matched: 0, ruleHits: {} }
  const service = getServiceState()
  if (!service.enabled || service.paused) return { evaluated: 0, matched: 0, ruleHits: {} }
  runningRules = true
  try {
    const rules = listAutomationRules().filter(
      (rule) => rule.enabled && (!rule.createdByClient || isRuleOwnerStillAuthorized(rule))
    )
    if (rules.length === 0) {
      ruleCursor = getMailChanges({ accountIds: [], limit: 1 }).cursor
      return { evaluated: 0, matched: 0, ruleHits: {} }
    }
    const allRuleAccounts = [...new Set(rules.flatMap((rule) => rule.accountIds))]
    const page = getMailChanges({
      cursor: ruleCursor,
      accountIds: allRuleAccounts,
      limit: Math.min(options?.maxMessages ?? 200, 500)
    })
    ruleCursor = page.cursor
    const hits: Record<string, number> = {}
    let evaluated = 0
    let matched = 0
    const knownAccounts = options?.knownAccounts
    const seen = new Set<string>()
    for (const change of page.changes) {
      options?.checkAccess?.()
      if (change.kind === 'deleted') continue
      const key = `${change.accountId}|${change.folder}|${change.uidValidity}|${change.uid}`
      if (seen.has(key) || change.folder !== 'inbox') continue
      seen.add(key)
      const message = getMessage(change.accountId, change.uid, 'inbox')
      if (!message || message.uidValidity !== change.uidValidity) continue
      const full = getDb()
        .prepare(
          'SELECT body_text, subject, snippet, from_address, from_name FROM messages WHERE account_id = ? AND uid_validity = ? AND uid = ?'
        )
        .get(change.accountId, change.uidValidity, change.uid) as
        | {
            body_text: string | null
            subject: string | null
            snippet: string | null
            from_address: string | null
            from_name: string | null
          }
        | undefined
      for (const rule of rules) {
        const latestRule = getAutomationRule(rule.id)
        if (!latestRule?.enabled) continue
        if (latestRule.createdByClient && !isRuleOwnerStillAuthorized(latestRule)) continue
        if (!latestRule.accountIds.includes(change.accountId)) continue
        const already = getDb()
          .prepare(
            'SELECT 1 AS ok FROM mcp_rule_hits WHERE rule_id = ? AND account_id = ? AND uid_validity = ? AND uid = ?'
          )
          .get(latestRule.id, change.accountId, change.uidValidity, change.uid)
        if (already) continue
        evaluated += 1
        const fullMessage = {
          ...message,
          bodyText: full?.body_text ?? null,
          from:
            message.from ??
            (full?.from_address ? { name: full.from_name, address: full.from_address } : null)
        }
        const hasAttachments =
          getDb()
            .prepare(
              'SELECT 1 AS ok FROM message_attachments WHERE account_id = ? AND folder = ? AND uid_validity = ? AND uid = ? LIMIT 1'
            )
            .get(change.accountId, 'inbox', change.uidValidity, change.uid) !== undefined
        if (!matchRuleWithAttachments(latestRule.conditions, fullMessage, hasAttachments)) continue
        options?.checkAccess?.()
        if (knownAccounts && !knownAccounts.some((account) => account.id === change.accountId))
          continue
        if (latestRule.createdByClient && !isRuleOwnerStillAuthorized(latestRule)) continue
        matched += 1
        hits[latestRule.id] = (hits[latestRule.id] ?? 0) + 1
        const ref: MessageRefInput = {
          accountId: change.accountId,
          folder: 'inbox',
          uidValidity: change.uidValidity,
          uid: change.uid,
          expectedMessageId: message.messageId,
          expectedRevision: contentVersion(message)
        }
        applyRuleActions(latestRule, ref)
        getDb()
          .prepare(
            `INSERT OR IGNORE INTO mcp_rule_hits (rule_id, account_id, uid_validity, uid, at_ms, batch_id)
             VALUES (?, ?, ?, ?, ?, ?)`
          )
          .run(
            latestRule.id,
            change.accountId,
            change.uidValidity,
            change.uid,
            Date.now(),
            String(latestRule.revision)
          )
      }
    }
    return { evaluated, matched, ruleHits: hits }
  } finally {
    runningRules = false
  }
}

function isRuleOwnerStillAuthorized(rule: AutomationRule): boolean {
  if (!rule.createdByClient) return true
  const service = getServiceState()
  if (!service.enabled || service.paused) return false
  const row = getClientRow(rule.createdByClient)
  if (!row || clientStatus(row) !== 'active') return false
  const client = toClientView(row)
  if ((client.permissions['manage.rules'] ?? 'deny') === 'deny') return false
  if (
    !rule.accountIds.every(
      (accountId) =>
        client.scope.accountIds.includes(accountId) &&
        isFolderInScope(client.scope, accountId, 'inbox')
    )
  ) {
    return false
  }
  return rule.actions.every(
    (action) =>
      action.type !== 'suppressFromBoard' || ruleBoardWithinGrant(action.boardId, client.scope)
  )
}

function applyRuleActions(rule: AutomationRule, ref: MessageRefInput): void {
  const scope: McpMailScope = {
    accountIds: [ref.accountId],
    folders: { [ref.accountId]: '*' }
  }
  const patch: Parameters<typeof applyExactLocalMailPatch>[3] = {}
  for (const action of rule.actions) {
    if (action.type === 'markRead') patch.seen = true
    else if (action.type === 'setCategory') patch.categoryId = action.categoryId
    else if (action.type === 'setPriority') patch.priority = action.priority
    else if (action.type === 'setNeedsReply') patch.needsReply = action.value
    else if (action.type === 'completeLocal') patch.completed = true
  }
  const accountStub = { id: ref.accountId } as Account
  applyExactLocalMailPatch(accountStub, scope, ref, patch)
  for (const action of rule.actions) {
    if (action.type === 'suppressFromBoard') {
      suppressBoardItem(action.boardId, [
        { accountId: ref.accountId, uidValidity: ref.uidValidity, uid: ref.uid }
      ])
    }
  }
}

export function clearRuleHits(ruleId: string): number {
  return getDb().prepare('DELETE FROM mcp_rule_hits WHERE rule_id = ?').run(ruleId).changes
}

// ---------- Panel proposals (authoring only, synthetic data) ----------

export type PanelProposal = {
  id: string
  clientId: string
  title: string
  status: 'pending' | 'approved' | 'rejected'
  createdAt: number
  proposal: Record<string, unknown>
  sampleItems: unknown[]
}

export function createPanelProposal(params: {
  clientId: string
  title: string
  description: string
  fields: {
    name: string
    type: 'text' | 'number' | 'date' | 'status' | 'currency'
    label?: string
  }[]
  groups?: string[]
  actions?: { id: string; label: string; kind: 'panelState' | 'openSource' }[]
  sampleItems?: Record<string, unknown>[]
}): PanelProposal {
  if (!params.title.trim() || params.title.length > 80)
    throw new Error('Title must be 1-80 characters')
  if (!Array.isArray(params.fields) || params.fields.length === 0 || params.fields.length > 16) {
    throw new Error('Panel proposal needs 1-16 fields')
  }
  for (const field of params.fields) {
    if (!/^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/.test(field.name)) {
      throw new Error(`Invalid panel field name: ${field.name}`)
    }
    if (!['text', 'number', 'date', 'status', 'currency'].includes(field.type)) {
      throw new Error(`Unsupported panel field type: ${String(field.type)}`)
    }
  }
  const actions = (
    params.actions ?? [{ id: 'open', label: 'Open source', kind: 'openSource' as const }]
  ).slice(0, 8)
  for (const action of actions) {
    if (action.kind !== 'panelState' && action.kind !== 'openSource') {
      throw new Error('Panel actions are restricted to panel-local state or openSource')
    }
  }
  const sampleItems = generateSyntheticPanelSamples(
    params.fields,
    params.groups ?? [],
    params.sampleItems ?? []
  )
  const proposal = {
    schemaVersion: 1,
    title: params.title.trim(),
    description: params.description.slice(0, 1200),
    dataSource: { kind: 'none', realMailAccess: false },
    fields: params.fields,
    groups: params.groups ?? [],
    actions,
    writeBoundary: 'panel-records-only',
    status: 'proposal'
  }
  const id = randomUUID()
  getDb()
    .prepare(
      `INSERT INTO mcp_panel_proposals (id, client_id, title, proposal_json, status, created_at_ms)
       VALUES (?, ?, ?, ?, 'pending', ?)`
    )
    .run(
      id,
      params.clientId,
      params.title.trim(),
      JSON.stringify({ proposal, sampleItems }),
      Date.now()
    )
  return getPanelProposal(id) as PanelProposal
}

function generateSyntheticPanelSamples(
  fields: { name: string; type: string }[],
  groups: string[],
  supplied: Record<string, unknown>[]
): Record<string, unknown>[] {
  if (supplied.length > 0) {
    return supplied.slice(0, 6).map((row, index) => {
      const clean: Record<string, unknown> = { id: `sample-${index + 1}`, synthetic: true }
      for (const field of fields) {
        const raw = row[field.name]
        if (field.type === 'number' || field.type === 'currency')
          clean[field.name] = typeof raw === 'number' ? raw : (index + 1) * 100
        else if (field.type === 'date')
          clean[field.name] = typeof raw === 'string' ? raw.slice(0, 32) : '2030-01-15'
        else if (field.type === 'status')
          clean[field.name] =
            typeof raw === 'string'
              ? raw.slice(0, 40)
              : (groups[index % Math.max(1, groups.length)] ?? 'Open')
        else
          clean[field.name] =
            typeof raw === 'string' ? raw.slice(0, 120) : `Sample ${field.name} ${index + 1}`
      }
      return clean
    })
  }
  const groupLabels = groups.length ? groups : ['To review', 'In progress', 'Done']
  return groupLabels.slice(0, 4).map((group, index) => {
    const row: Record<string, unknown> = { id: `sample-${index + 1}`, synthetic: true }
    for (const field of fields) {
      if (field.type === 'number' || field.type === 'currency') row[field.name] = (index + 1) * 1280
      else if (field.type === 'date') row[field.name] = `2030-0${index + 2}-15`
      else if (field.type === 'status') row[field.name] = group
      else row[field.name] = `示例${index + 1} · ${field.name}`
    }
    return row
  })
}

function proposalFromRow(row: {
  id: string
  client_id: string
  title: string
  proposal_json: string
  status: string
  created_at_ms: number
}): PanelProposal {
  const parsed = JSON.parse(row.proposal_json) as {
    proposal: Record<string, unknown>
    sampleItems: unknown[]
  }
  return {
    id: row.id,
    clientId: row.client_id,
    title: row.title,
    status: row.status as PanelProposal['status'],
    createdAt: row.created_at_ms,
    proposal: parsed.proposal,
    sampleItems: parsed.sampleItems
  }
}

export function getPanelProposal(id: string, clientId?: string): PanelProposal | null {
  const row = getDb().prepare('SELECT * FROM mcp_panel_proposals WHERE id = ?').get(id) as
    | {
        id: string
        client_id: string
        title: string
        proposal_json: string
        status: string
        created_at_ms: number
      }
    | undefined
  if (!row || (clientId && row.client_id !== clientId)) return null
  return proposalFromRow(row)
}

export function listPanelProposals(clientId?: string): PanelProposal[] {
  const rows = getDb()
    .prepare('SELECT * FROM mcp_panel_proposals ORDER BY created_at_ms DESC LIMIT 100')
    .all() as {
    id: string
    client_id: string
    title: string
    proposal_json: string
    status: string
    created_at_ms: number
  }[]
  return rows.map(proposalFromRow).filter((proposal) => !clientId || proposal.clientId === clientId)
}

export function setPanelProposalStatus(id: string, status: PanelProposal['status']): PanelProposal {
  getDb().prepare('UPDATE mcp_panel_proposals SET status = ? WHERE id = ?').run(status, id)
  return getPanelProposal(id) as PanelProposal
}

export function listPanelProposalInbox(): (PanelProposal & { clientName: string })[] {
  const rows = getDb()
    .prepare(
      `SELECT p.*, COALESCE(c.name, 'Removed client') AS client_name
       FROM mcp_panel_proposals p LEFT JOIN mcp_clients c ON c.id = p.client_id
       ORDER BY p.created_at_ms DESC LIMIT 50`
    )
    .all() as {
    id: string
    client_id: string
    title: string
    proposal_json: string
    status: string
    created_at_ms: number
    client_name: string
  }[]
  return rows.map((row) => ({ ...proposalFromRow(row), clientName: row.client_name }))
}
