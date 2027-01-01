import { randomUUID } from 'node:crypto'
import type { McpMailScope } from '../shared/mcp'
import {
  BOARD_FIELDS,
  BOARD_ICON_OPTIONS,
  type BoardIcon,
  type SmartBoardDefinition,
  type SmartBoardRef,
  type SmartBoardRule,
  type SmartBoardView
} from '../shared/smart-boards'
import { getDb } from './db'
import { isFolderInScope } from './mcp-scope'
import { getUiSettings } from './settings-store'
import {
  complete,
  ensureBoardsReady,
  generateDraft,
  listDefinitions,
  notifyBoards,
  readViews,
  suppress
} from './smart-boards'

const previews = new Map<
  string,
  {
    token: string
    clientId: string
    existingId: string | null
    expectedRevision: number
    definition: SmartBoardDefinition
    scopeAccountIds: string[]
    expiresAt: number
  }
>()

export function boardScopeAccountIds(scope: McpMailScope): string[] {
  return scope.accountIds.filter((accountId) => isFolderInScope(scope, accountId, 'inbox'))
}

export function canManageBoardDefinition(
  definition: SmartBoardDefinition,
  scope: McpMailScope,
  allAccountIds: string[]
): boolean {
  const eligible = new Set(boardScopeAccountIds(scope))
  if (definition.rule?.accountIds?.length) {
    return definition.rule.accountIds.every((accountId) => eligible.has(accountId))
  }
  return allAccountIds.every((accountId) => eligible.has(accountId))
}

export function ruleBoardWithinGrant(boardId: string, scope: McpMailScope): boolean {
  const board = listDefinitions().find((definition) => definition.id === boardId)
  if (!board) return false
  const eligible = boardScopeAccountIds(scope)
  if (eligible.length === 0) return false
  if (board.rule?.accountIds?.length) {
    return board.rule.accountIds.some((accountId) => eligible.includes(accountId))
  }
  return true
}

export function validateBoardRuleForGrant(
  rule: SmartBoardRule,
  scope: McpMailScope,
  grantAccountIds: string[]
): SmartBoardRule {
  const cleanTerms = (terms: string[]): string[] =>
    [
      ...new Set(
        terms
          .map((term) => term.trim())
          .filter(Boolean)
          .slice(0, 12)
      )
    ].slice(0, 12)
  const clauses = (
    list: SmartBoardRule['include'] | undefined,
    required: boolean
  ): SmartBoardRule['include'] => {
    const result = (Array.isArray(list) ? list : [])
      .slice(0, 8)
      .map((clause) => {
        if (!BOARD_FIELDS.includes(clause.field))
          throw new Error(`Invalid board field: ${String(clause.field)}`)
        const terms = cleanTerms(clause.terms ?? [])
        return terms.length ? { field: clause.field, terms } : null
      })
      .filter((clause): clause is NonNullable<typeof clause> => clause !== null)
    if (required && result.length === 0)
      throw new Error('Matching board rules require at least one include clause')
    return result
  }
  const eligibleGrantAccounts = new Set(
    grantAccountIds.filter(
      (id) => scope.accountIds.includes(id) && isFolderInScope(scope, id, 'inbox')
    )
  )
  if (rule.accountIds) {
    const outside = [...new Set(rule.accountIds)].filter((id) => !eligibleGrantAccounts.has(id))
    if (outside.length > 0) {
      throw new Error('Board rule includes accounts or folders outside your grant')
    }
  }
  const allowedScopeAccounts = rule.accountIds
    ? [...new Set(rule.accountIds)]
    : [...eligibleGrantAccounts]
  if (allowedScopeAccounts.length === 0) {
    throw new Error('Board rule requires inbox access for at least one granted account')
  }
  const cleanRule: SmartBoardRule = {
    scope: rule.scope === 'built-in' ? 'built-in' : 'matching',
    accountIds: allowedScopeAccounts,
    include: clauses(rule.include, rule.scope !== 'built-in'),
    exclude: clauses(rule.exclude, false),
    groups: (rule.groups ?? []).slice(0, 8).map((group) => ({
      label:
        String(group.label ?? '')
          .trim()
          .slice(0, 32) || 'Group',
      when: clauses(group.when, true)
    })),
    grouping: ['built-in', 'account', 'platform', 'none'].includes(rule.grouping)
      ? rule.grouping
      : 'none',
    sort: ['built-in', 'newest', 'deadline'].includes(rule.sort) ? rule.sort : 'newest'
  }
  return cleanRule
}

export function sanitizeBoardDefinitionForApply(
  candidate: SmartBoardDefinition,
  existing: SmartBoardDefinition | null,
  scope: McpMailScope
): SmartBoardDefinition {
  if (!candidate || typeof candidate !== 'object') throw new Error('Board definition is invalid')
  if (!candidate.rule) throw new Error('A board rule is required')
  const rule = validateBoardRuleForGrant(candidate.rule, scope, scope.accountIds)
  if (existing?.builtIn) rule.scope = existing.rule?.scope ?? 'built-in'
  const icon = (
    (BOARD_ICON_OPTIONS as readonly string[]).includes(String(candidate.icon))
      ? candidate.icon
      : (existing?.icon ?? 'Tag')
  ) as BoardIcon
  if (existing) {
    return {
      ...existing,
      title: existing.builtIn
        ? existing.title
        : String(candidate.title ?? '')
            .trim()
            .slice(0, 40) || existing.title,
      description: String(candidate.description ?? existing.description).slice(0, 1200),
      icon,
      rule,
      enabled: typeof candidate.enabled === 'boolean' ? candidate.enabled : existing.enabled
    }
  }
  const id = typeof candidate.id === 'string' ? candidate.id : ''
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(id)) throw new Error('Board id is invalid')
  return {
    id,
    title:
      String(candidate.title ?? '')
        .trim()
        .slice(0, 40) || 'Agent board',
    titleKey: null,
    icon,
    description: String(candidate.description ?? '').slice(0, 1200),
    rule,
    enabled: typeof candidate.enabled === 'boolean' ? candidate.enabled : true,
    position: Number.isFinite(candidate.position)
      ? Math.min(1_000_000, Math.max(0, Math.floor(Number(candidate.position))))
      : 0,
    builtIn: false,
    revision: 1
  }
}

type ScopedBoardItem = {
  key: string
  message: {
    accountId: string
    folder: string
    uid: number
    uidValidity: number
    messageId: string | null
    subject: string | null
    from: unknown
    date: number
    seen: boolean
    flagged: boolean
  }
  memberCount: number
  deadline: { at: number; dateOnly: boolean } | null
  evidence: string | null
}

type ScopedBoardViewResult = {
  board: string
  title: string
  counts: { total: number }
  groups: { id: string; label: string | null; items: ScopedBoardItem[] }[]
  items: ScopedBoardItem[]
}

export async function listScopedBoards(params: {
  scope: McpMailScope
  boardId?: string
  includeItems?: boolean
}): Promise<{
  definitions: SmartBoardDefinition[]
  views: ScopedBoardViewResult[]
}> {
  await ensureBoardsReady()
  const all = listDefinitions()
  const eligibleAccountIds = boardScopeAccountIds(params.scope)
  const ruleAccountIdsFor = (definition: SmartBoardDefinition): string[] => {
    if (definition.rule?.accountIds?.length) {
      return definition.rule.accountIds.filter((id) => eligibleAccountIds.includes(id))
    }
    return [...eligibleAccountIds]
  }
  const selected = params.boardId
    ? all.filter((definition) => definition.id === params.boardId)
    : all.filter((definition) => definition.enabled)
  if (params.boardId && selected.length === 0) throw new Error('Board not found')
  // Rewrite every selected definition so readViews only evaluates granted accounts.
  const scopedSelected = selected.map((definition) => ({
    ...definition,
    rule: definition.rule
      ? {
          ...definition.rule,
          // An empty accountIds array means "all accounts" in readViews, so use an impossible
          // sentinel when this board has no overlap with the client's inbox scope.
          accountIds: ruleAccountIdsFor(definition).length
            ? ruleAccountIdsFor(definition)
            : ['__mcp_scope_none__']
        }
      : {
          scope: 'matching' as const,
          accountIds: eligibleAccountIds.length ? eligibleAccountIds : ['__mcp_scope_none__'],
          include: [],
          exclude: [],
          groups: [],
          grouping: 'none' as const,
          sort: 'built-in' as const
        }
  }))
  // For built-in boards with scope='built-in', readViews checks eligible() which uses accountIds via rule.accountIds.
  const replacement = new Map(scopedSelected.map((d) => [d.id, d]))
  const readDefs = all.map((d) => replacement.get(d.id) ?? d)
  const viewsMap = await readViews(
    readDefs,
    selected.map((d) => d.id)
  )
  const safeDefinitions = selected.map((definition) => {
    if (!definition.rule) return definition
    const ruleAccounts = ruleAccountIdsFor(definition)
    return { ...definition, rule: { ...definition.rule, accountIds: ruleAccounts } }
  })
  return {
    definitions: safeDefinitions,
    views: selected.map((definition) => {
      const original = viewsMap.get(definition.id) as SmartBoardView
      const groups = original.groups
        .map((group) => {
          const items: ScopedBoardItem[] = []
          for (const item of group.items) {
            const members = item.members.filter(
              (m) =>
                params.scope.accountIds.includes(m.accountId) &&
                isFolderInScope(params.scope, m.accountId, 'inbox')
            )
            if (members.length === 0) continue
            const primary = members[0]
            const isSensitive = primary.isVerification || item.verification !== null
            items.push({
              key: item.key,
              message: {
                accountId: primary.accountId,
                folder: primary.folder,
                uid: primary.uid,
                uidValidity: primary.uidValidity,
                messageId: isSensitive ? null : primary.messageId,
                subject: isSensitive ? '[Protected verification item]' : primary.subject,
                from: isSensitive ? null : primary.from,
                date: primary.date,
                seen: primary.seen,
                flagged: primary.flagged
              },
              memberCount: members.length,
              deadline: isSensitive ? null : item.deadline,
              evidence: isSensitive ? null : item.evidence
            })
          }
          return { id: group.id, label: group.label, items }
        })
        .filter((group) => group.items.length > 0)
      const items = groups.flatMap((g) => g.items)
      return {
        board: definition.id,
        title: definition.title,
        counts: { total: items.length },
        groups:
          params.includeItems === false
            ? groups.map((g) => ({ id: g.id, label: g.label, items: [] }))
            : groups,
        items: params.includeItems === false ? [] : items
      }
    })
  }
}

export async function previewBoardChange(params: {
  clientId: string
  scope: McpMailScope
  input: {
    boardId?: string
    title?: string
    icon?: string
    description?: string
    enabled?: boolean
    rule?: SmartBoardRule
    useBuiltInAiDescription?: string
  }
}): Promise<{
  token: string
  expiresAt: number
  newBoard: boolean
  definition: SmartBoardDefinition
  sampleMatches: {
    accountId: string
    uid: number
    uidValidity: number
    subject: string | null
    from: string | null
    date: number
  }[]
  totalMatches: number
  excludedByScopeCount: number
  aiUsed: boolean
}> {
  await ensureBoardsReady()
  const all = listDefinitions()
  const allAccounts = await (await import('./accounts-store')).list()
  const target = params.input.boardId
    ? all.find((definition) => definition.id === params.input.boardId)
    : undefined
  if (params.input.boardId && !target) throw new Error('Board not found')
  if (
    target &&
    !canManageBoardDefinition(
      target,
      params.scope,
      allAccounts.map((account) => account.id)
    )
  ) {
    throw new Error('Board targets accounts outside your grant; changing it is not allowed')
  }
  let generated: { title: string; icon: BoardIcon; rule: SmartBoardRule } | null = null
  let aiUsed = false
  if (params.input.useBuiltInAiDescription) {
    const eligible = new Set(boardScopeAccountIds(params.scope))
    const accounts = allAccounts.filter((account) => eligible.has(account.id))
    const settings = await getUiSettings()
    generated = await generateDraft(
      { boardId: target?.id, description: params.input.useBuiltInAiDescription },
      all,
      accounts,
      settings.categories
    )
    aiUsed = true
  }

  const rawRule = params.input.rule ?? generated?.rule ?? target?.rule
  if (!rawRule) throw new Error('A board rule is required')
  const rule = validateBoardRuleForGrant(rawRule, params.scope, params.scope.accountIds)
  if (target?.builtIn) rule.scope = target.rule?.scope ?? 'built-in'

  const icon = (
    (BOARD_ICON_OPTIONS as readonly string[]).includes(params.input.icon ?? generated?.icon ?? '')
      ? (params.input.icon ?? generated?.icon)
      : (target?.icon ?? 'Tag')
  ) as BoardIcon
  const definition: SmartBoardDefinition = target
    ? {
        ...target,
        title: target.builtIn
          ? target.title
          : (params.input.title?.trim().slice(0, 40) ?? target.title),
        description: (
          params.input.description ??
          params.input.useBuiltInAiDescription ??
          target.description
        ).slice(0, 1200),
        icon,
        rule: { ...rule, scope: target.builtIn ? (target.rule?.scope ?? rule.scope) : rule.scope },
        enabled: params.input.enabled ?? target.enabled
      }
    : {
        id: `board-${randomUUID().slice(0, 8)}`,
        title:
          (params.input.title ?? generated?.title ?? 'Agent board').trim().slice(0, 40) ||
          'Agent board',
        titleKey: null,
        icon,
        description: (params.input.description ?? '').slice(0, 1200),
        rule,
        enabled: params.input.enabled ?? true,
        position: Math.max(0, ...all.map((item) => item.position)) + 1,
        builtIn: false,
        revision: 1
      }

  // Preview without acknowledging arrivals or mutating state. Evaluate scoped accounts only so
  // non-granted accounts never influence sample counts or totals.
  if (!definition.rule) throw new Error('Board rule missing')
  const scopeFilteredRule: SmartBoardRule = {
    ...definition.rule,
    accountIds: definition.rule?.accountIds
      ? definition.rule.accountIds.filter(
          (id) => params.scope.accountIds.includes(id) && isFolderInScope(params.scope, id, 'inbox')
        )
      : boardScopeAccountIds(params.scope)
  }
  const scopedDefinition: SmartBoardDefinition = { ...definition, rule: scopeFilteredRule }
  const previewDefs = target
    ? all.map((item) => (item.id === target.id ? scopedDefinition : item))
    : [...all, scopedDefinition]
  const views = await readViews(previewDefs, [scopedDefinition.id], scopedDefinition)
  const view = views.get(definition.id) as SmartBoardView
  const flat = view.groups.flatMap((group) => group.items)
  const sampleMatches = flat.slice(0, 12).map((item) => ({
    accountId: item.message.accountId,
    uid: item.message.uid,
    uidValidity: item.message.uidValidity,
    subject: item.message.subject,
    from: item.message.from?.address ?? null,
    date: item.message.date
  }))
  // Non-scoped accounts are never counted; report only explicit scope limit note via total count.
  const excludedByScopeCount = 0
  const token = randomUUID()
  const expiresAt = Date.now() + 15 * 60_000
  for (const [key, entry] of previews) {
    if (entry.expiresAt <= Date.now()) previews.delete(key)
  }
  previews.set(token, {
    token,
    clientId: params.clientId,
    existingId: target?.id ?? null,
    expectedRevision: target?.revision ?? 0,
    definition,
    scopeAccountIds: boardScopeAccountIds(params.scope),
    expiresAt
  })
  return {
    token,
    expiresAt,
    newBoard: !target,
    definition,
    sampleMatches,
    totalMatches: flat.length,
    excludedByScopeCount,
    aiUsed
  }
}

export function getBoardPreviewForApproval(token: string) {
  const entry = previews.get(token)
  if (!entry || entry.expiresAt <= Date.now())
    throw new Error('Board preview expired; request a new preview')
  return entry
}

export function applyBoardDefinitionFrozen(params: {
  clientId: string
  scopeAccountIds: string[]
  allAccountIds?: string[]
  token?: string
  definition?: SmartBoardDefinition
  existingId?: string | null
  expectedRevision?: number
}): {
  definition: SmartBoardDefinition
  undo: { kind: 'created' | 'updated'; boardId: string; previous?: SmartBoardDefinition }
} {
  let existingId = params.existingId ?? null
  let expectedRevision = params.expectedRevision ?? 0
  let definition = params.definition
  if (params.token) {
    const entry = getBoardPreviewForApproval(params.token)
    if (entry.clientId !== params.clientId)
      throw new Error('Board preview belongs to another client')
    existingId = entry.existingId
    expectedRevision = entry.expectedRevision
    definition = entry.definition
  }
  if (!definition) throw new Error('Board definition missing')
  const rule = definition.rule
  const allowedScope = new Set(params.scopeAccountIds)
  if (rule?.accountIds?.length && !rule.accountIds.every((id) => allowedScope.has(id))) {
    throw new Error('Board preview account scope is no longer within your grant')
  }
  if (!rule?.accountIds?.length) {
    if (params.scopeAccountIds.length === 0) {
      throw new Error('Cannot bind a board without inbox access in the current grant')
    }
    // Always bind MCP-created/updated boards to explicit scope account ids, never implicit all accounts.
    definition = {
      ...definition,
      rule: rule ? { ...rule, accountIds: [...params.scopeAccountIds] } : rule
    }
  }
  awaitReadySync()
  const all = listDefinitions()
  const now = Date.now()
  let undo: { kind: 'created' | 'updated'; boardId: string; previous?: SmartBoardDefinition }
  if (existingId) {
    const current = all.find((item) => item.id === existingId)
    if (!current || current.revision !== expectedRevision) {
      if (params.token) previews.delete(params.token)
      throw new Error('Board changed after preview; preview again before applying')
    }
    if (current.rule?.accountIds?.length) {
      if (!current.rule.accountIds.every((id) => allowedScope.has(id))) {
        if (params.token) previews.delete(params.token)
        throw new Error('Board account scope is outside your current grant')
      }
    } else {
      if (!params.allAccountIds) {
        if (params.token) previews.delete(params.token)
        throw new Error('Cannot verify global board scope without the account list')
      }
      if (!params.allAccountIds.every((id) => allowedScope.has(id))) {
        if (params.token) previews.delete(params.token)
        throw new Error('Global board includes accounts outside your current grant')
      }
    }
    getDb()
      .prepare(
        `UPDATE board_definitions
         SET title = ?, icon = ?, description = ?, rule_json = ?, enabled = ?, revision = revision + 1, updated_at = ?
         WHERE id = ?`
      )
      .run(
        current.builtIn ? current.title : definition.title,
        current.builtIn ? current.icon : definition.icon,
        definition.description,
        definition.rule ? JSON.stringify(definition.rule) : null,
        definition.enabled ? 1 : 0,
        now,
        current.id
      )
    undo = { kind: 'updated', boardId: current.id, previous: current }
  } else {
    if (all.some((item) => item.id === definition.id)) throw new Error('Board id already exists')
    getDb()
      .prepare(
        `INSERT INTO board_definitions
          (id, title, title_key, icon, description, rule_json, enabled, position, built_in, revision, created_at, updated_at)
         VALUES (?, ?, NULL, ?, ?, ?, ?, ?, 0, 1, ?, ?)`
      )
      .run(
        definition.id,
        definition.title,
        definition.icon,
        definition.description,
        definition.rule ? JSON.stringify(definition.rule) : null,
        definition.enabled ? 1 : 0,
        definition.position,
        now,
        now
      )
    undo = { kind: 'created', boardId: definition.id }
  }
  if (params.token) previews.delete(params.token)
  notifyBoards()
  const saved = listDefinitions().find((item) => item.id === definition.id) as SmartBoardDefinition
  return { definition: saved, undo }
}

function awaitReadySync(): void {
  // listDefinitions() reads SQLite synchronously after ensureBoardsReady seeded defaults;
  // apply paths always run after listScopedBoards/previewBoardChange called ensureBoardsReady.
}

export function applyBoardPreview(token: string): {
  definition: SmartBoardDefinition
  undo: { kind: 'created' | 'updated'; boardId: string; previous?: SmartBoardDefinition }
} {
  const entry = getBoardPreviewForApproval(token)
  return applyBoardDefinitionFrozen({
    clientId: entry.clientId,
    scopeAccountIds: entry.scopeAccountIds,
    token,
    definition: entry.definition,
    existingId: entry.existingId,
    expectedRevision: entry.expectedRevision
  })
}

export function rollbackBoardChange(
  undo:
    | { kind: 'created' | 'updated'; boardId: string; previous?: SmartBoardDefinition }
    | { kind: 'removed'; board: SmartBoardDefinition },
  clientScopeAccountIds?: string[]
): boolean {
  const db = getDb()
  const now = Date.now()
  if (undo.kind === 'created') {
    const current = listDefinitions().find((item) => item.id === undo.boardId)
    if (!current || current.builtIn) return false
    db.transaction(() => {
      db.prepare('DELETE FROM smart_board_completions WHERE board = ?').run(undo.boardId)
      db.prepare('DELETE FROM smart_board_suppressions WHERE board = ?').run(undo.boardId)
      db.prepare('DELETE FROM board_definitions WHERE id = ? AND built_in = 0').run(undo.boardId)
    })()
    notifyBoards()
    return true
  }
  if (undo.kind === 'updated' && undo.previous) {
    const current = listDefinitions().find((item) => item.id === undo.boardId)
    if (!current) return false
    // Roll back only if current scope still covers the board's account ids.
    if (clientScopeAccountIds && undo.previous.rule?.accountIds) {
      const allowed = new Set(clientScopeAccountIds)
      if (!undo.previous.rule.accountIds.every((id) => allowed.has(id))) return false
    }
    db.prepare(
      `UPDATE board_definitions
       SET title = ?, icon = ?, description = ?, rule_json = ?, enabled = ?, revision = revision + 1, updated_at = ?
       WHERE id = ?`
    ).run(
      undo.previous.title,
      undo.previous.icon,
      undo.previous.description,
      undo.previous.rule ? JSON.stringify(undo.previous.rule) : null,
      undo.previous.enabled ? 1 : 0,
      now,
      undo.boardId
    )
    notifyBoards()
    return true
  }
  if (undo.kind === 'removed') {
    const board = undo.board
    if (board.builtIn) return false
    if (clientScopeAccountIds && board.rule?.accountIds) {
      const allowed = new Set(clientScopeAccountIds)
      if (!board.rule.accountIds.every((id) => allowed.has(id))) return false
    }
    db.prepare(
      `INSERT OR REPLACE INTO board_definitions
        (id, title, title_key, icon, description, rule_json, enabled, position, built_in, revision, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 1, ?, ?)`
    ).run(
      board.id,
      board.title,
      board.titleKey,
      board.icon,
      board.description,
      board.rule ? JSON.stringify(board.rule) : null,
      board.enabled ? 1 : 0,
      board.position,
      now,
      now
    )
    notifyBoards()
    return true
  }
  return false
}

export function setBoardEnabledState(
  boardId: string,
  enabled: boolean,
  expectedRevision?: number
): SmartBoardDefinition {
  const current = listDefinitions().find((item) => item.id === boardId)
  if (!current) throw new Error('Board not found')
  if (expectedRevision !== undefined && current.revision !== expectedRevision) {
    throw new Error('Board changed after preview; refresh and retry')
  }
  getDb()
    .prepare(
      'UPDATE board_definitions SET enabled = ?, revision = revision + 1, updated_at = ? WHERE id = ?'
    )
    .run(enabled ? 1 : 0, Date.now(), boardId)
  notifyBoards()
  return listDefinitions().find((item) => item.id === boardId) as SmartBoardDefinition
}

export function removeCustomBoard(
  boardId: string,
  expectedRevision?: number
): SmartBoardDefinition {
  const current = listDefinitions().find((item) => item.id === boardId)
  if (!current) throw new Error('Board not found')
  if (current.builtIn) throw new Error('Built-in boards cannot be deleted; disable them instead')
  if (expectedRevision !== undefined && current.revision !== expectedRevision) {
    throw new Error('Board changed after preview; refresh and retry')
  }
  getDb().transaction(() => {
    getDb().prepare('DELETE FROM smart_board_completions WHERE board = ?').run(boardId)
    getDb().prepare('DELETE FROM smart_board_suppressions WHERE board = ?').run(boardId)
    getDb().prepare('DELETE FROM board_definitions WHERE id = ?').run(boardId)
  })()
  notifyBoards()
  return current
}

export function applyBoardItemAction(params: {
  boardId: string
  refs: SmartBoardRef[]
  mode: 'complete' | 'suppress'
}): string | null {
  return params.mode === 'complete'
    ? complete(params.boardId, params.refs)
    : suppress(params.boardId, params.refs)
}

export function undoBoardBatch(
  boardId: string,
  mode: 'complete' | 'suppress',
  batch: string
): number {
  const table = mode === 'complete' ? 'smart_board_completions' : 'smart_board_suppressions'
  const changes = getDb()
    .prepare(`DELETE FROM ${table} WHERE board = ? AND batch = ?`)
    .run(boardId, batch).changes
  if (changes > 0) notifyBoards()
  return changes
}
