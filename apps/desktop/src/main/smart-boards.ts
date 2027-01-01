import { randomUUID } from 'node:crypto'
import { BrowserWindow, ipcMain } from 'electron'
import { z } from 'zod'
import { i18nError, type MessageKey } from '../shared/i18n'
import { accountDisplayName, type Message } from '../shared/settings'
import {
  BOARD_DESCRIPTION_LIMIT,
  BOARD_FIELDS,
  BOARD_ICON_OPTIONS,
  type BoardIcon,
  BUILT_IN_BOARD_IDS,
  type BuiltInBoardId,
  categoryBoardId,
  type SmartBoardClause,
  type SmartBoardDefinition,
  type SmartBoardGenerateRequest,
  type SmartBoardGroup,
  type SmartBoardItem,
  type SmartBoardOverview,
  type SmartBoardPreview,
  type SmartBoardRef,
  type SmartBoardRule,
  type SmartBoardView
} from '../shared/smart-boards'
import { list as listAccounts } from './accounts-store'
import { getConfiguredAiClient } from './ai-client'
import { generateJsonObject } from './ai-json'
import { getDb } from './db'
import { activeBoardMessages, countActiveBoardMessages } from './messages-store'
import { assertAiEnabled, getUiSettings, recordAiUsage } from './settings-store'
import { acknowledgeBoardArrivals, isNewForBoard } from './smart-board-arrivals'
import { actionDetails, pendingGroup, verificationDetails } from './smart-board-content'

const boardIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[a-zA-Z0-9_-]+$/)
const refSchema = z.object({
  accountId: z.string().min(1),
  uidValidity: z.number().int().nonnegative(),
  uid: z.number().int().positive()
})
const clauseSchema = z.object({
  field: z.enum(BOARD_FIELDS),
  terms: z.array(z.string().trim().min(1).max(100)).min(1).max(12)
})
const clausesSchema = z.array(clauseSchema).max(8)
const ruleSchema: z.ZodType<SmartBoardRule> = z
  .object({
    scope: z.enum(['built-in', 'matching']),
    accountIds: z.array(z.string().min(1)).max(100).optional(),
    include: clausesSchema,
    exclude: clausesSchema,
    groups: z
      .array(z.object({ label: z.string().trim().min(1).max(32), when: clausesSchema.min(1) }))
      .max(8),
    grouping: z.enum(['built-in', 'account', 'platform', 'none']),
    sort: z.enum(['built-in', 'newest', 'deadline'])
  })
  .refine((rule) => rule.scope === 'built-in' || rule.include.length > 0)
const generatedSchema = z.object({
  title: z.string().trim().min(1).max(40),
  icon: z.enum(BOARD_ICON_OPTIONS),
  rule: ruleSchema
})

type GeneratedBoard = z.infer<typeof generatedSchema>

type SavedBoardRow = {
  id: string
  title: string
  title_key: string | null
  icon: string
  description: string
  rule_json: string | null
  enabled: number
  position: number
  built_in: number
  revision: number
  created_at: number
  updated_at: number
}

type Draft = {
  token: string
  existing: boolean
  expectedRevision: number
  definition: SmartBoardDefinition
  expires: number
}

type Candidate = {
  message: Message
  text: string
  account: string
  category: string
  action: Pick<SmartBoardItem, 'deadline' | 'evidence'>
  verification: SmartBoardItem['verification']
}

const DRAFT_LIFETIME = 15 * 60_000
const DAY = 24 * 60 * 60_000
const drafts = new Map<string, Draft>()

const BUILT_IN_META: Record<
  BuiltInBoardId,
  { title: string; titleKey: MessageKey; icon: BoardIcon; position: number }
> = {
  important: {
    title: 'Important',
    titleKey: 'inbox.important',
    icon: 'Flame',
    position: 0
  },
  pending: {
    title: 'To do',
    titleKey: 'boards.pending',
    icon: 'ListChecks',
    position: 1
  },
  verification: {
    title: 'Verification codes',
    titleKey: 'inbox.verification',
    icon: 'KeyRound',
    position: 2
  }
}

const DEFAULT_RULES: Record<BuiltInBoardId, SmartBoardRule> = {
  important: {
    scope: 'built-in',
    include: [],
    exclude: [],
    groups: [],
    grouping: 'built-in',
    sort: 'built-in'
  },
  pending: {
    scope: 'built-in',
    include: [],
    exclude: [],
    groups: [],
    grouping: 'built-in',
    sort: 'deadline'
  },
  verification: {
    scope: 'built-in',
    include: [],
    exclude: [],
    groups: [],
    grouping: 'built-in',
    sort: 'built-in'
  }
}

let readyPromise: Promise<void> | null = null

function parseSavedRule(raw: string | null): SmartBoardRule | null {
  if (!raw) return null
  try {
    return ruleSchema.safeParse(JSON.parse(raw)).data ?? null
  } catch {
    return null
  }
}

function normalizeIcon(value: string): BoardIcon {
  return (BOARD_ICON_OPTIONS as readonly string[]).includes(value) ? (value as BoardIcon) : 'Tag'
}

function rowToDefinition(row: SavedBoardRow): SmartBoardDefinition {
  return {
    id: row.id,
    title: row.title,
    titleKey: row.title_key ? (row.title_key as MessageKey) : null,
    icon: normalizeIcon(row.icon),
    description: row.description,
    rule: parseSavedRule(row.rule_json),
    enabled: row.enabled !== 0,
    position: row.position,
    builtIn: row.built_in !== 0,
    revision: row.revision
  }
}

function metaGet(key: string): string | null {
  const row = getDb().prepare('SELECT value FROM board_meta WHERE key = ?').get(key) as
    | { value: string }
    | undefined
  return row?.value ?? null
}

function metaSet(key: string, value: string): void {
  getDb()
    .prepare(
      'INSERT INTO board_meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    )
    .run(key, value)
}

function nextPosition(): number {
  const row = getDb()
    .prepare('SELECT COALESCE(MAX(position), -1) + 1 AS next FROM board_definitions')
    .get() as {
    next: number
  }
  return row.next
}

function seedBuiltIns(): void {
  const now = Date.now()
  const insert = getDb().prepare(
    `INSERT OR IGNORE INTO board_definitions
      (id, title, title_key, icon, description, rule_json, enabled, position, built_in, revision, created_at, updated_at)
     VALUES (?, ?, ?, ?, '', ?, 1, ?, 1, 1, ?, ?)`
  )
  for (const id of BUILT_IN_BOARD_IDS) {
    const meta = BUILT_IN_META[id]
    insert.run(
      id,
      meta.title,
      meta.titleKey,
      meta.icon,
      JSON.stringify(DEFAULT_RULES[id]),
      meta.position,
      now,
      now
    )
  }
}

async function migrateLegacyState(): Promise<void> {
  const db = getDb()
  if (metaGet('legacy-smart-boards-v1') !== '1') {
    const rows = db.prepare('SELECT * FROM smart_board_settings').all() as {
      board: string
      enabled: number
      description: string | null
      rule_json: string | null
      revision: number
    }[]
    const now = Date.now()
    for (const row of rows) {
      if (!(BUILT_IN_BOARD_IDS as readonly string[]).includes(row.board)) continue
      if (row.description === null && row.rule_json === null && row.revision === 0) continue
      db.prepare(
        `UPDATE board_definitions
         SET description = ?, rule_json = COALESCE(?, rule_json), enabled = ?, revision = ?,
             updated_at = ?
         WHERE id = ?`
      ).run(
        row.description ?? '',
        parseSavedRule(row.rule_json) ? row.rule_json : null,
        row.enabled,
        Math.max(1, row.revision),
        now,
        row.board
      )
    }
    metaSet('legacy-smart-boards-v1', '1')
  }
}

function restoreImportantBoard(): void {
  const db = getDb()
  const award = db
    .prepare("SELECT * FROM board_definitions WHERE id = 'award' AND built_in = 1")
    .get() as SavedBoardRow | undefined
  const current = db.prepare("SELECT * FROM board_definitions WHERE id = 'important'").get() as
    | SavedBoardRow
    | undefined
  if (!award && (!current || current.built_in !== 0)) return
  const meta = BUILT_IN_META.important
  const now = Date.now()
  db.transaction(() => {
    const position = award?.position ?? current?.position ?? meta.position
    if (current) {
      db.prepare(
        `UPDATE board_definitions
         SET title = ?, title_key = ?, icon = ?, built_in = 1, position = ?, updated_at = ?
         WHERE id = 'important'`
      ).run(meta.title, meta.titleKey, meta.icon, position, now)
    } else {
      db.prepare(
        `INSERT INTO board_definitions
          (id, title, title_key, icon, description, rule_json, enabled, position, built_in, revision, created_at, updated_at)
         VALUES (?, ?, ?, ?, '', ?, 1, ?, 1, 1, ?, ?)`
      ).run(
        'important',
        meta.title,
        meta.titleKey,
        meta.icon,
        JSON.stringify(DEFAULT_RULES.important),
        position,
        now,
        now
      )
    }
    if (award) {
      db.prepare("DELETE FROM smart_board_completions WHERE board = 'award'").run()
      db.prepare("DELETE FROM smart_board_suppressions WHERE board = 'award'").run()
      db.prepare("DELETE FROM board_definitions WHERE id = 'award' AND built_in = 1").run()
    }
    const rows = db
      .prepare('SELECT id FROM board_definitions ORDER BY position ASC, created_at ASC, id ASC')
      .all() as { id: string }[]
    const update = db.prepare(
      'UPDATE board_definitions SET position = ?, updated_at = ? WHERE id = ?'
    )
    for (const [index, row] of rows.entries()) update.run(index, now, row.id)
  })()
}

async function syncCategoriesToBoards(): Promise<void> {
  const db = getDb()
  const settings = await getUiSettings()
  const now = Date.now()
  for (const category of settings.categories) {
    const marker = `category-migrated:${category.id}`
    if (metaGet(marker) === '1') continue
    const id = categoryBoardId(category.id)
    const icon = (BOARD_ICON_OPTIONS as readonly string[]).includes(category.icon)
      ? (category.icon as BoardIcon)
      : 'Tag'
    const rule: SmartBoardRule = {
      scope: 'matching',
      include: [{ field: 'category', terms: [category.name] }],
      exclude: [],
      groups: [],
      grouping: 'none',
      sort: 'newest'
    }
    db.prepare(
      `INSERT OR IGNORE INTO board_definitions
        (id, title, title_key, icon, description, rule_json, enabled, position, built_in, revision, created_at, updated_at)
       VALUES (?, ?, NULL, ?, ?, ?, 1, ?, 0, 1, ?, ?)`
    ).run(
      id,
      category.name,
      icon,
      category.instructions || category.name,
      JSON.stringify(rule),
      nextPosition(),
      now,
      now
    )
    metaSet(marker, '1')
  }
}

export async function ensureBoardsReady(): Promise<void> {
  if (!readyPromise) {
    readyPromise = (async () => {
      seedBuiltIns()
      await migrateLegacyState()
      restoreImportantBoard()
    })().catch((error) => {
      readyPromise = null
      throw error
    })
  }
  await readyPromise
  await syncCategoriesToBoards()
}

export function listDefinitions(): SmartBoardDefinition[] {
  seedBuiltIns()
  const rows = getDb()
    .prepare('SELECT * FROM board_definitions ORDER BY position ASC, created_at ASC, id ASC')
    .all() as SavedBoardRow[]
  return rows.map(rowToDefinition)
}

export function notifyBoards(): void {
  for (const win of BrowserWindow.getAllWindows()) win.webContents.send('smartBoards:changed')
}

function completionKey(message: Pick<Message, 'messageId' | 'uidValidity' | 'uid'>): string {
  return message.messageId ? `id:${message.messageId}` : `uid:${message.uidValidity}:${message.uid}`
}

function clean(value: string): string {
  return value.normalize('NFKC').toLowerCase()
}

function expiry(candidate: Candidate, now: number): 'valid' | 'expired' | 'unknown' {
  const until = candidate.verification?.expiresAt
  return until == null ? 'unknown' : until <= now ? 'expired' : 'valid'
}

function matches(clause: SmartBoardClause, candidate: Candidate, now: number): boolean {
  const { message } = candidate
  let value: string
  switch (clause.field) {
    case 'subject':
      value = message.subject ?? ''
      break
    case 'sender':
      value = [message.from?.name, message.from?.address, candidate.verification?.platform].join(
        ' '
      )
      break
    case 'account':
      value = candidate.account
      break
    case 'category':
      value = candidate.category
      break
    case 'text':
      value = [message.subject, message.aiSummary, message.snippet, candidate.text].join(' ')
      break
    case 'deadline':
      return clause.terms.some(
        (term) => clean(term) === (candidate.action.deadline ? 'present' : 'absent')
      )
    case 'validity':
      return clause.terms.some((term) => clean(term) === expiry(candidate, now))
  }
  const normalized = clean(value)
  return clause.terms.some((term) => normalized.includes(clean(term)))
}

function eligible(definition: SmartBoardDefinition, message: Message): boolean {
  const rule = definition.rule
  if (definition.id === 'important') {
    if (message.isVerification) return false
    if (!rule) return message.aiPriority === 'high'
    if (rule.scope === 'built-in') return message.aiPriority === 'high'
    return rule.include.length > 0
  }
  if (!rule) return false
  if (rule.scope === 'matching') return rule.include.length > 0
  if (definition.id === 'verification') return message.isVerification
  if (message.isVerification) return false
  if (definition.id === 'pending') return message.aiNeedsReply === true
  return false
}

type GroupLabel = Omit<SmartBoardGroup, 'items'>

function describeGroup(
  definition: SmartBoardDefinition,
  candidate: Candidate,
  rule: SmartBoardRule | null,
  now: number
): GroupLabel {
  const specific =
    rule?.groups.findIndex((group) =>
      group.when.every((clause) => matches(clause, candidate, now))
    ) ?? -1
  if (rule && specific >= 0) {
    return { id: `custom:${specific}`, label: rule.groups[specific].label, labelKey: null }
  }
  if (rule?.grouping === 'account') {
    return {
      id: `account:${candidate.message.accountId}`,
      label: candidate.account,
      labelKey: null
    }
  }
  if (rule?.grouping === 'none') return { id: 'all', label: null, labelKey: null }
  if (definition.id === 'verification') {
    const platform = candidate.verification?.platform
    if (rule?.grouping === 'platform' && platform) {
      return { id: `platform:${platform}`, label: platform, labelKey: null }
    }
    return expiry(candidate, now) === 'expired'
      ? { id: 'expired', label: null, labelKey: 'boards.expired' }
      : { id: 'current', label: null, labelKey: 'boards.currentCodes' }
  }
  if (definition.id === 'important') {
    return candidate.action.deadline && candidate.action.deadline.at <= now + DAY
      ? { id: 'priority', label: null, labelKey: 'boards.priority' }
      : { id: 'important', label: null, labelKey: 'boards.otherImportant' }
  }
  if (definition.id === 'pending') {
    return {
      id: pendingGroup(candidate.message, candidate.category, candidate.account),
      label: null,
      labelKey: null
    }
  }
  return { id: 'all', label: null, labelKey: null }
}

const PENDING_LABELS = {
  work: 'boards.work',
  personal: 'boards.personal',
  other: 'nav.other'
} as const
const GROUP_ORDER = ['priority', 'important', 'work', 'personal', 'other', 'current', 'expired']

function groupOrder(group: GroupLabel): number {
  if (group.id.startsWith('custom:')) return Number(group.id.slice(7))
  const index = GROUP_ORDER.indexOf(group.id)
  return 10 + (index < 0 ? GROUP_ORDER.length : index)
}

function itemOrder(definition: SmartBoardDefinition, now: number) {
  return (left: SmartBoardItem, right: SmartBoardItem): number => {
    if (definition.id === 'verification') {
      const expired = (item: SmartBoardItem): boolean =>
        (item.verification?.expiresAt ?? Infinity) <= now
      const byExpiry = Number(expired(left)) - Number(expired(right))
      if (byExpiry !== 0) return byExpiry
    } else if (
      definition.rule?.sort === 'deadline' ||
      (definition.rule?.sort !== 'newest' && definition.id === 'pending')
    ) {
      const a = left.deadline?.at ?? Number.MAX_SAFE_INTEGER
      const b = right.deadline?.at ?? Number.MAX_SAFE_INTEGER
      if (a !== b) return a - b
    }
    return right.message.date - left.message.date
  }
}

function recount(board: string, groups: SmartBoardGroup[]): SmartBoardView['counts'] {
  let total = 0
  let newCount = 0
  for (const { items } of groups) {
    total += items.length
    for (const item of items) {
      if (item.members.some((message) => isNewForBoard(board, message))) newCount++
    }
  }
  return { total, newCount }
}

export async function readViews(
  definitions: SmartBoardDefinition[],
  wanted: readonly string[],
  preview?: SmartBoardDefinition
): Promise<Map<string, SmartBoardView>> {
  const [accounts, settings] = await Promise.all([listAccounts(), getUiSettings()])
  const accountLabels = new Map(
    accounts.map((account) => [account.id, accountDisplayName(account)])
  )
  const categoryNames = new Map(settings.categories.map((category) => [category.id, category.name]))
  const definitionById = new Map(definitions.map((definition) => [definition.id, definition]))
  if (preview) definitionById.set(preview.id, preview)
  const activeDefinitions = wanted
    .map((id) => definitionById.get(id))
    .filter((definition): definition is SmartBoardDefinition =>
      Boolean(definition?.enabled || definition?.id === preview?.id)
    )
  const activeIds = new Set(activeDefinitions.map((definition) => definition.id))
  const completed = getDb()
    .prepare('SELECT board, account_id, message_key FROM smart_board_completions')
    .all() as { board: string; account_id: string; message_key: string }[]
  const suppressed = getDb()
    .prepare('SELECT board, account_id, message_key FROM smart_board_suppressions')
    .all() as { board: string; account_id: string; message_key: string }[]
  const hidden = new Set(
    [...completed, ...suppressed]
      .filter((row) => activeIds.has(row.board))
      .map((row) => JSON.stringify([row.board, row.account_id, row.message_key]))
  )
  const items = new Map(
    activeDefinitions.map((definition) => [
      definition.id,
      new Map<string, { item: SmartBoardItem; group: GroupLabel }>()
    ])
  )
  const now = Date.now()
  const scanned = activeDefinitions.length > 0 ? countActiveBoardMessages() : 0
  if (activeDefinitions.length > 0) {
    for (const { message, text } of activeBoardMessages()) {
      const candidate: Candidate = {
        message,
        text,
        account: accountLabels.get(message.accountId) ?? '',
        category: categoryNames.get(message.categoryId ?? '') ?? '',
        action: message.isVerification
          ? { deadline: null, evidence: null }
          : actionDetails(message, text),
        verification: message.isVerification ? verificationDetails(message, text) : null
      }
      for (const definition of activeDefinitions) {
        if (!eligible(definition, message)) continue
        const rule = definition.rule
        if (rule?.accountIds?.length && !rule.accountIds.includes(message.accountId)) continue
        if (
          rule &&
          (!rule.include.every((clause) => matches(clause, candidate, now)) ||
            rule.exclude.some((clause) => matches(clause, candidate, now)))
        ) {
          continue
        }
        if (
          hidden.has(JSON.stringify([definition.id, message.accountId, completionKey(message)]))
        ) {
          continue
        }
        const key = JSON.stringify([
          message.accountId,
          definition.id === 'pending' && message.threadKey
            ? `thread:${message.threadKey}`
            : completionKey(message)
        ])
        const boardItems = items.get(definition.id)
        if (!boardItems) continue
        const existing = boardItems.get(key)
        if (existing) {
          existing.item.members.push(message)
          const deadline = candidate.action.deadline
          if (deadline && (!existing.item.deadline || deadline.at < existing.item.deadline.at)) {
            Object.assign(existing.item, candidate.action, { message })
          }
          continue
        }
        const group = describeGroup(definition, candidate, rule, now)
        if (group.id in PENDING_LABELS) {
          group.labelKey = PENDING_LABELS[group.id as keyof typeof PENDING_LABELS]
        }
        boardItems.set(key, {
          group,
          item: {
            key,
            message,
            members: [message],
            ...candidate.action,
            verification: candidate.verification
          }
        })
      }
    }
  }

  return new Map(
    wanted.map((boardId) => {
      const definition = definitionById.get(boardId)
      const byGroup = new Map<string, SmartBoardGroup>()
      for (const { group, item } of items.get(boardId)?.values() ?? []) {
        const existing = byGroup.get(group.id)
        if (existing) existing.items.push(item)
        else byGroup.set(group.id, { ...group, items: [item] })
      }
      const groups = [...byGroup.values()].sort((a, b) => groupOrder(a) - groupOrder(b))
      if (definition) {
        const compare = itemOrder(definition, now)
        for (const group of groups) group.items.sort(compare)
      }
      return [
        boardId,
        {
          board: boardId,
          title: definition?.title ?? boardId,
          titleKey: definition?.titleKey ?? null,
          icon: definition?.icon ?? 'Tag',
          builtIn: definition?.builtIn ?? false,
          enabled: definition?.enabled ?? false,
          groups,
          scanned,
          counts: recount(boardId, groups)
        }
      ]
    })
  )
}

export function overviewFromViews(
  definitions: SmartBoardDefinition[],
  views: Map<string, SmartBoardView>
): SmartBoardOverview {
  return definitions.map((definition) => {
    const view = views.get(definition.id)
    return {
      id: definition.id,
      title: definition.title,
      titleKey: definition.titleKey,
      icon: definition.icon,
      enabled: definition.enabled,
      position: definition.position,
      total: view?.counts.total ?? 0,
      newCount: view?.counts.newCount ?? 0
    }
  })
}

export async function generateDraft(
  request: SmartBoardGenerateRequest,
  definitions: SmartBoardDefinition[],
  accounts: Awaited<ReturnType<typeof listAccounts>>,
  categories: Awaited<ReturnType<typeof getUiSettings>>['categories']
): Promise<GeneratedBoard> {
  await assertAiEnabled()
  const target = request.boardId
    ? (definitions.find((definition) => definition.id === request.boardId) ?? null)
    : null
  if (request.boardId && !target) throw i18nError('errors.boards.notAvailable')
  const { model } = await getConfiguredAiClient()
  const accountLabels = [...new Set(accounts.map(accountDisplayName))]
  const categoryLabels = categories.map((category) => category.name)
  const isNew = !target
  const isBuiltInRuleBoard =
    target?.id === 'important' || target?.id === 'pending' || target?.id === 'verification'
  const system = `Translate the user's description of an email board into a read-only board definition for OpenMail.
${isNew ? 'This is a NEW board. Use rule.scope "matching" and provide at least one positive include clause. Propose a concise title in the user language and choose one icon from: Flame, Award, ListChecks, KeyRound, ReceiptText, Plane, Briefcase, Bell, Tag, Mail, CalendarDays, FileText.' : `You are editing the existing board "${target.title}". Keep its identity.`}
${isBuiltInRuleBoard ? 'These built-in boards may keep rule.scope "built-in" for their base meaning: important means high-priority mail excluding one-time codes; pending means mail that needs a reply/action; verification means one-time-code mail. Include/exclude clauses refine that meaning.' : 'Custom boards use rule.scope "matching"; scope "built-in" is not allowed for them.'}
For matching rules, all include clauses must match and any exclude clause removes the mail. Within one clause, terms are alternatives matched as case-insensitive literal substrings. Fields are subject, sender, account, category, text (subject, summary, snippet and body), deadline ("present"/"absent"), and validity ("valid"/"expired"/"unknown").
Only use concrete words supported by the user's description. Do not invent sender addresses or hidden data. Available account labels: ${JSON.stringify(accountLabels)}. Available category names: ${JSON.stringify(categoryLabels)}. Use exact account/category names when referencing them.
Custom groups are optional; the first matching group wins. Other mail follows grouping: built-in, account, platform (verification only), or none. Sort is built-in, newest, or deadline. All rules are read-only and may not archive, delete, send, run commands or call external services.
Write title and custom group labels in the same language as the user's description.`
  const { object, usage } = await generateJsonObject({
    model,
    schema: generatedSchema,
    system,
    prompt: request.description,
    responseShape:
      '{"title":"Life bills","icon":"ReceiptText","rule":{"scope":"matching","include":[{"field":"text","terms":["bill","invoice"]}],"exclude":[],"groups":[],"grouping":"none","sort":"newest"}}',
    maxOutputTokens: 2300,
    abortSignal: AbortSignal.timeout(45_000)
  })
  void recordAiUsage('categorize', usage).catch(() => {})
  await assertAiEnabled()
  if (!isBuiltInRuleBoard && object.rule.scope !== 'matching') {
    throw new Error('A custom board must use a matching rule.')
  }
  return object
}

export function complete(board: string, refs: SmartBoardRef[]): string | null {
  const db = getDb()
  const find = db.prepare(
    'SELECT message_id FROM messages WHERE account_id = ? AND uid_validity = ? AND uid = ?'
  )
  const mark = db.prepare(
    'INSERT OR IGNORE INTO smart_board_completions(board, account_id, message_key, batch) VALUES (?, ?, ?, ?)'
  )
  const token = randomUUID()
  const changed = db.transaction(() => {
    let count = 0
    for (const ref of refs) {
      const row = find.get(ref.accountId, ref.uidValidity, ref.uid) as
        | { message_id: string | null }
        | undefined
      if (!row) continue
      count += mark.run(
        board,
        ref.accountId,
        completionKey({ ...ref, messageId: row.message_id }),
        token
      ).changes
    }
    return count
  })()
  if (changed === 0) return null
  notifyBoards()
  return token
}

export function suppress(board: string, refs: SmartBoardRef[]): string | null {
  const db = getDb()
  const find = db.prepare(
    'SELECT message_id FROM messages WHERE account_id = ? AND uid_validity = ? AND uid = ?'
  )
  const mark = db.prepare(
    `INSERT OR IGNORE INTO smart_board_suppressions
      (board, account_id, message_key, batch, created_at) VALUES (?, ?, ?, ?, ?)`
  )
  const token = randomUUID()
  const now = Date.now()
  const changed = db.transaction(() => {
    let count = 0
    for (const ref of refs) {
      const row = find.get(ref.accountId, ref.uidValidity, ref.uid) as
        | { message_id: string | null }
        | undefined
      if (!row) continue
      count += mark.run(
        board,
        ref.accountId,
        completionKey({ ...ref, messageId: row.message_id }),
        token,
        now
      ).changes
    }
    return count
  })()
  if (changed === 0) return null
  notifyBoards()
  return token
}

function boardById(id: string): SmartBoardDefinition | null {
  return listDefinitions().find((definition) => definition.id === id) ?? null
}

function defaultDefinitionFor(id: BuiltInBoardId): SmartBoardDefinition {
  const meta = BUILT_IN_META[id]
  return {
    id,
    title: meta.title,
    titleKey: meta.titleKey,
    icon: meta.icon,
    description: '',
    rule: DEFAULT_RULES[id],
    enabled: true,
    position: meta.position,
    builtIn: true,
    revision: 1
  }
}

function acknowledgeView(board: string, view: SmartBoardView): boolean {
  const refs = view.groups.flatMap(({ items }) => items.flatMap(({ members }) => members))
  if (!acknowledgeBoardArrivals(board, refs)) return false
  view.counts.newCount = 0
  notifyBoards()
  return true
}

export function registerSmartBoardIpc(): void {
  ipcMain.handle('smartBoards:settings', async () => {
    await ensureBoardsReady()
    return listDefinitions()
  })

  ipcMain.handle('smartBoards:overview', async (): Promise<SmartBoardOverview> => {
    await ensureBoardsReady()
    const definitions = listDefinitions()
    return overviewFromViews(
      definitions,
      await readViews(
        definitions,
        definitions.map((item) => item.id)
      )
    )
  })

  ipcMain.handle('smartBoards:setEnabled', async (_event, rawId: unknown, enabled: unknown) => {
    await ensureBoardsReady()
    const id = boardIdSchema.parse(rawId)
    const result = getDb()
      .prepare('UPDATE board_definitions SET enabled = ?, updated_at = ? WHERE id = ?')
      .run(z.boolean().parse(enabled) ? 1 : 0, Date.now(), id)
    if (result.changes === 0) throw i18nError('errors.boards.notAvailable')
    notifyBoards()
    return listDefinitions()
  })

  ipcMain.handle('smartBoards:view', async (_event, rawId: unknown, acknowledge: boolean) => {
    await ensureBoardsReady()
    const id = boardIdSchema.parse(rawId)
    const definition = boardById(id)
    if (!definition) throw i18nError('errors.boards.notAvailable')
    const views = await readViews(listDefinitions(), [id])
    const view = views.get(id)
    if (!view) throw i18nError('errors.boards.notAvailable')
    if (acknowledge === true) acknowledgeView(id, view)
    return view
  })

  ipcMain.handle('smartBoards:acknowledgeNewArrivals', async (_event, rawId: unknown) => {
    await ensureBoardsReady()
    const id = boardIdSchema.parse(rawId)
    if (!boardById(id)) throw i18nError('errors.boards.notAvailable')
    const views = await readViews(listDefinitions(), [id])
    const view = views.get(id)
    if (!view) throw i18nError('errors.boards.notAvailable')
    return acknowledgeView(id, view)
  })

  ipcMain.handle(
    'smartBoards:generate',
    async (_event, rawRequest: unknown): Promise<SmartBoardPreview> => {
      await ensureBoardsReady()
      const request = z
        .object({
          boardId: boardIdSchema.optional(),
          description: z.string().trim().min(1).max(BOARD_DESCRIPTION_LIMIT)
        })
        .parse(rawRequest)
      const definitions = listDefinitions()
      const target = request.boardId
        ? (definitions.find((definition) => definition.id === request.boardId) ?? null)
        : null
      const [accounts, settings] = await Promise.all([listAccounts(), getUiSettings()])
      let generated: GeneratedBoard
      try {
        generated = await generateDraft(request, definitions, accounts, settings.categories)
      } catch {
        throw i18nError('errors.boards.generateFailed')
      }
      const definition: SmartBoardDefinition = target
        ? {
            ...target,
            title: target.builtIn ? target.title : generated.title,
            icon: target.builtIn ? target.icon : generated.icon,
            description: request.description,
            rule: generated.rule
          }
        : {
            id: `board-${randomUUID().slice(0, 8)}`,
            title: generated.title,
            titleKey: null,
            icon: generated.icon,
            description: request.description,
            rule: generated.rule,
            enabled: true,
            position: nextPosition(),
            builtIn: false,
            revision: 1
          }
      const previewDefinitions = target
        ? definitions.map((item) => (item.id === target.id ? definition : item))
        : [...definitions, definition]
      const wanted = previewDefinitions
        .filter((item) => item.enabled || item.id === definition.id)
        .map((item) => item.id)
      const views = await readViews(previewDefinitions, wanted, definition)
      const view = views.get(definition.id)
      if (!view) throw i18nError('errors.boards.notAvailable')
      const token = randomUUID()
      for (const [existingToken, existingDraft] of drafts) {
        if (existingDraft.existing && existingDraft.definition.id === definition.id) {
          drafts.delete(existingToken)
        }
      }
      drafts.set(token, {
        token,
        existing: Boolean(target),
        expectedRevision: target?.revision ?? 0,
        definition,
        expires: Date.now() + DRAFT_LIFETIME
      })
      return {
        token,
        definition,
        newBoard: !target,
        view,
        overview: overviewFromViews(previewDefinitions, views)
      }
    }
  )

  ipcMain.handle('smartBoards:apply', async (_event, rawToken: unknown) => {
    await ensureBoardsReady()
    const token = z.string().uuid().parse(rawToken)
    const draft = drafts.get(token)
    if (!draft || draft.expires <= Date.now()) throw i18nError('errors.boards.previewStale')
    const db = getDb()
    const now = Date.now()
    if (draft.existing) {
      const current = boardById(draft.definition.id)
      if (!current || current.revision !== draft.expectedRevision) {
        drafts.delete(token)
        throw i18nError('errors.boards.previewStale')
      }
      const result = db
        .prepare(
          `UPDATE board_definitions
           SET title = ?, icon = ?, description = ?, rule_json = ?, revision = revision + 1, updated_at = ?
           WHERE id = ?`
        )
        .run(
          draft.definition.builtIn ? current.title : draft.definition.title,
          draft.definition.builtIn ? current.icon : draft.definition.icon,
          draft.definition.description,
          JSON.stringify(draft.definition.rule),
          now,
          current.id
        )
      if (result.changes === 0) throw i18nError('errors.boards.notAvailable')
    } else {
      if (boardById(draft.definition.id)) throw i18nError('errors.boards.previewStale')
      db.prepare(
        `INSERT INTO board_definitions
          (id, title, title_key, icon, description, rule_json, enabled, position, built_in, revision, created_at, updated_at)
         VALUES (?, ?, NULL, ?, ?, ?, 1, ?, 0, 1, ?, ?)`
      ).run(
        draft.definition.id,
        draft.definition.title,
        draft.definition.icon,
        draft.definition.description,
        JSON.stringify(draft.definition.rule),
        nextPosition(),
        now,
        now
      )
    }
    drafts.delete(token)
    notifyBoards()
    const saved = boardById(draft.definition.id)
    if (!saved) throw i18nError('errors.boards.notAvailable')
    return saved
  })

  ipcMain.handle('smartBoards:duplicate', async (_event, rawId: unknown) => {
    await ensureBoardsReady()
    const id = boardIdSchema.parse(rawId)
    const source = boardById(id)
    if (!source) throw i18nError('errors.boards.notAvailable')
    const now = Date.now()
    const newId = `board-${randomUUID().slice(0, 8)}`
    getDb()
      .prepare(
        `INSERT INTO board_definitions
          (id, title, title_key, icon, description, rule_json, enabled, position, built_in, revision, created_at, updated_at)
         VALUES (?, ?, NULL, ?, ?, ?, 0, ?, 0, 1, ?, ?)`
      )
      .run(
        newId,
        `${source.title} 2`,
        source.icon,
        source.description,
        source.rule ? JSON.stringify(source.rule) : null,
        nextPosition(),
        now,
        now
      )
    notifyBoards()
    const created = boardById(newId)
    if (!created) throw i18nError('errors.boards.notAvailable')
    return created
  })

  ipcMain.handle('smartBoards:remove', async (_event, rawId: unknown) => {
    await ensureBoardsReady()
    const id = boardIdSchema.parse(rawId)
    const definition = boardById(id)
    if (!definition) throw i18nError('errors.boards.notAvailable')
    if (definition.builtIn) throw i18nError('errors.boards.notAvailable')
    const db = getDb()
    db.transaction(() => {
      db.prepare('DELETE FROM smart_board_completions WHERE board = ?').run(id)
      db.prepare('DELETE FROM smart_board_suppressions WHERE board = ?').run(id)
      db.prepare('DELETE FROM board_definitions WHERE id = ?').run(id)
    })()
    notifyBoards()
    return listDefinitions()
  })

  ipcMain.handle('smartBoards:reorder', async (_event, rawIds: unknown) => {
    await ensureBoardsReady()
    const ordered = z.array(boardIdSchema).max(100).parse(rawIds)
    const current = listDefinitions()
    const known = new Set(current.map((definition) => definition.id))
    const ids = [...new Set(ordered.filter((id) => known.has(id)))]
    for (const definition of current) {
      if (!ids.includes(definition.id)) ids.push(definition.id)
    }
    const db = getDb()
    const update = db.prepare(
      'UPDATE board_definitions SET position = ?, updated_at = ? WHERE id = ?'
    )
    const now = Date.now()
    db.transaction(() => {
      for (const [position, id] of ids.entries()) update.run(position, now, id)
    })()
    notifyBoards()
    return listDefinitions()
  })

  ipcMain.handle('smartBoards:resetDefault', async (_event, rawId: unknown) => {
    await ensureBoardsReady()
    const id = boardIdSchema.parse(rawId)
    if (!(BUILT_IN_BOARD_IDS as readonly string[]).includes(id)) {
      throw i18nError('errors.boards.notAvailable')
    }
    const builtInId = id as BuiltInBoardId
    const defaultDefinition = defaultDefinitionFor(builtInId)
    getDb()
      .prepare(
        `UPDATE board_definitions
         SET description = '', rule_json = ?, revision = revision + 1, updated_at = ?
         WHERE id = ?`
      )
      .run(JSON.stringify(defaultDefinition.rule), Date.now(), id)
    notifyBoards()
    const saved = boardById(id)
    if (!saved) throw i18nError('errors.boards.notAvailable')
    return saved
  })

  ipcMain.handle('smartBoards:complete', async (_event, rawId: unknown, input: unknown) => {
    await ensureBoardsReady()
    const id = boardIdSchema.parse(rawId)
    if (!boardById(id)) throw i18nError('errors.boards.notAvailable')
    return complete(id, z.array(refSchema).parse(input))
  })

  ipcMain.handle('smartBoards:undo', async (_event, rawId: unknown, batch: unknown) => {
    await ensureBoardsReady()
    const id = boardIdSchema.parse(rawId)
    const { changes } = getDb()
      .prepare('DELETE FROM smart_board_completions WHERE board = ? AND batch = ?')
      .run(id, z.uuid().parse(batch))
    if (changes > 0) notifyBoards()
  })

  ipcMain.handle('smartBoards:suppress', async (_event, rawId: unknown, input: unknown) => {
    await ensureBoardsReady()
    const id = boardIdSchema.parse(rawId)
    if (!boardById(id)) throw i18nError('errors.boards.notAvailable')
    return suppress(id, z.array(refSchema).parse(input))
  })

  ipcMain.handle('smartBoards:unsuppress', async (_event, rawId: unknown, batch: unknown) => {
    await ensureBoardsReady()
    const id = boardIdSchema.parse(rawId)
    const { changes } = getDb()
      .prepare('DELETE FROM smart_board_suppressions WHERE board = ? AND batch = ?')
      .run(id, z.uuid().parse(batch))
    if (changes > 0) notifyBoards()
  })
}
