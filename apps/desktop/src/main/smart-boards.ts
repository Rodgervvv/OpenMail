import { randomUUID } from 'node:crypto'
import { BrowserWindow, ipcMain, type WebContents } from 'electron'
import { z } from 'zod'
import { i18nError } from '../shared/i18n'
import { accountDisplayName, type Message } from '../shared/settings'
import {
  BOARD_DESCRIPTION_LIMIT,
  BOARD_FIELDS,
  SMART_BOARD_IDS,
  type SmartBoardClause,
  type SmartBoardGroup,
  type SmartBoardId,
  type SmartBoardItem,
  type SmartBoardOverview,
  type SmartBoardPreview,
  type SmartBoardRef,
  type SmartBoardRule,
  type SmartBoardSettings,
  type SmartBoardView
} from '../shared/smart-boards'
import { list as listAccounts } from './accounts-store'
import { getConfiguredAiClient } from './ai-client'
import { generateJsonObject } from './ai-json'
import { getDb } from './db'
import { activeBoardMessages } from './messages-store'
import { assertAiEnabled, getUiSettings, recordAiUsage } from './settings-store'
import { acknowledgeBoardArrivals, isNewForBoard } from './smart-board-arrivals'
import { actionDetails, pendingGroup, verificationDetails } from './smart-board-content'

const boardSchema = z.enum(SMART_BOARD_IDS)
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
    include: clausesSchema,
    exclude: clausesSchema,
    groups: z
      .array(z.object({ label: z.string().trim().min(1).max(32), when: clausesSchema.min(1) }))
      .max(8),
    grouping: z.enum(['built-in', 'account', 'platform', 'none']),
    sort: z.enum(['built-in', 'newest', 'deadline'])
  })
  .refine((rule) => rule.scope === 'built-in' || rule.include.length > 0)

type BoardRecord = SmartBoardSettings[SmartBoardId] & {
  rule: SmartBoardRule | null
  revision: number
}
type SavedRow = {
  board: SmartBoardId
  enabled: number
  description: string | null
  rule_json: string | null
  revision: number
}
type Draft = {
  token: string
  revision: number
  expires: number
  description: string
  rule: SmartBoardRule | null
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
const draftsByWindow = new WeakMap<WebContents, Map<SmartBoardId, Draft>>()

function parseSavedRule(raw: string | null): SmartBoardRule | null {
  if (!raw) return null
  try {
    return ruleSchema.safeParse(JSON.parse(raw)).data ?? null
  } catch {
    return null
  }
}

function readBoards(): Record<SmartBoardId, BoardRecord> {
  const rows = getDb().prepare('SELECT * FROM smart_board_settings').all() as SavedRow[]
  const result = {} as Record<SmartBoardId, BoardRecord>
  for (const board of SMART_BOARD_IDS) {
    const row = rows.find((entry) => entry.board === board)
    result[board] = {
      enabled: row?.enabled !== 0,
      description: row?.description ?? null,
      rule: parseSavedRule(row?.rule_json ?? null),
      revision: row?.revision ?? 0
    }
  }
  return result
}

function settingsView(config: Record<SmartBoardId, BoardRecord>): SmartBoardSettings {
  const settings = {} as SmartBoardSettings
  for (const board of SMART_BOARD_IDS) {
    const { enabled, description } = config[board]
    settings[board] = { enabled, description }
  }
  return settings
}

function notifyBoards(): void {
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
  const field = clause.field
  let value: string
  switch (field) {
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

function eligible(board: SmartBoardId, message: Message, rule: SmartBoardRule | null): boolean {
  if (board === 'verification') return message.isVerification
  if (message.isVerification) return false
  if (rule?.scope === 'matching') return true
  return board === 'important' ? message.aiPriority === 'high' : message.aiNeedsReply === true
}

type GroupLabel = Omit<SmartBoardGroup, 'items'>

function describeGroup(
  board: SmartBoardId,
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
  if (board === 'verification') {
    const platform = candidate.verification?.platform
    if (rule?.grouping === 'platform' && platform) {
      return { id: `platform:${platform}`, label: platform, labelKey: null }
    }
    return expiry(candidate, now) === 'expired'
      ? { id: 'expired', label: null, labelKey: 'boards.expired' }
      : { id: 'current', label: null, labelKey: 'boards.currentCodes' }
  }
  if (board === 'important') {
    return candidate.action.deadline && candidate.action.deadline.at <= now + DAY
      ? { id: 'priority', label: null, labelKey: 'boards.priority' }
      : { id: 'important', label: null, labelKey: 'boards.otherImportant' }
  }
  return {
    id: pendingGroup(candidate.message, candidate.category, candidate.account),
    label: null,
    labelKey: null
  }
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

function itemOrder(board: SmartBoardId, rule: SmartBoardRule | null, now: number) {
  return (left: SmartBoardItem, right: SmartBoardItem): number => {
    if (board === 'verification') {
      const expired = (item: SmartBoardItem): boolean =>
        (item.verification?.expiresAt ?? Infinity) <= now
      const byExpiry = Number(expired(left)) - Number(expired(right))
      if (byExpiry !== 0) return byExpiry
    } else if (rule?.sort === 'deadline' || (rule?.sort !== 'newest' && board === 'pending')) {
      const a = left.deadline?.at ?? Number.MAX_SAFE_INTEGER
      const b = right.deadline?.at ?? Number.MAX_SAFE_INTEGER
      if (a !== b) return a - b
    }
    return right.message.date - left.message.date
  }
}

function recount(board: SmartBoardId, groups: SmartBoardGroup[]): SmartBoardView['counts'] {
  let total = 0
  let newCount = 0
  for (const { items } of groups) {
    total += items.length
    for (const item of items)
      if (item.members.some((message) => isNewForBoard(board, message))) newCount++
  }
  return { total, newCount }
}

async function readViews(
  config: Record<SmartBoardId, BoardRecord>,
  wanted: readonly SmartBoardId[],
  preview?: SmartBoardId
): Promise<Map<SmartBoardId, SmartBoardView>> {
  const [accounts, settings] = await Promise.all([listAccounts(), getUiSettings()])
  const accountLabels = new Map(
    accounts.map((account) => [account.id, accountDisplayName(account)])
  )
  const categoryNames = new Map(settings.categories.map((category) => [category.id, category.name]))
  const completed = getDb()
    .prepare('SELECT board, account_id, message_key FROM smart_board_completions')
    .all() as {
    board: SmartBoardId
    account_id: string
    message_key: string
  }[]
  const hidden = new Set(
    completed.map((row) => JSON.stringify([row.board, row.account_id, row.message_key]))
  )
  const active = wanted.filter((board) => config[board].enabled || board === preview)
  const items = new Map(
    active.map((board) => [board, new Map<string, { item: SmartBoardItem; group: GroupLabel }>()])
  )
  const now = Date.now()
  let scanned = 0
  if (active.length > 0) {
    for (const { message, text } of activeBoardMessages()) {
      scanned++
      const matchingIds = active.filter(
        (board) =>
          eligible(board, message, config[board].rule) &&
          !hidden.has(JSON.stringify([board, message.accountId, completionKey(message)]))
      )
      if (matchingIds.length === 0) continue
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
      for (const board of matchingIds) {
        const rule = config[board].rule
        if (
          rule &&
          (!rule.include.every((clause) => matches(clause, candidate, now)) ||
            rule.exclude.some((clause) => matches(clause, candidate, now)))
        )
          continue
        const key = JSON.stringify([
          message.accountId,
          board === 'pending' && message.threadKey
            ? `thread:${message.threadKey}`
            : completionKey(message)
        ])
        const boardItems = items.get(board)
        if (!boardItems) continue
        const existing = boardItems.get(key)
        if (existing) {
          existing.item.members.push(message)
          // Prefer the source of the earliest explicit deadline when picking the first email to open.
          const deadline = candidate.action.deadline
          if (deadline && (!existing.item.deadline || deadline.at < existing.item.deadline.at)) {
            Object.assign(existing.item, candidate.action, { message })
          }
          continue
        }
        const group = describeGroup(board, candidate, rule, now)
        if (group.id in PENDING_LABELS)
          group.labelKey = PENDING_LABELS[group.id as keyof typeof PENDING_LABELS]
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
    wanted.map((board) => {
      const byGroup = new Map<string, SmartBoardGroup>()
      for (const { group, item } of items.get(board)?.values() ?? []) {
        const existing = byGroup.get(group.id)
        if (existing) existing.items.push(item)
        else byGroup.set(group.id, { ...group, items: [item] })
      }
      const groups = [...byGroup.values()].sort((a, b) => groupOrder(a) - groupOrder(b))
      const compare = itemOrder(board, config[board].rule, now)
      for (const group of groups) group.items.sort(compare)
      return [
        board,
        { groups, scanned, enabled: config[board].enabled, counts: recount(board, groups) }
      ]
    })
  )
}

function overview(views: Map<SmartBoardId, SmartBoardView>): SmartBoardOverview {
  const result = {} as SmartBoardOverview
  for (const board of SMART_BOARD_IDS) {
    const view = views.get(board)
    result[board] = {
      enabled: view?.enabled ?? false,
      total: view?.counts.total ?? 0,
      newCount: view?.counts.newCount ?? 0
    }
  }
  return result
}

async function generateRule(
  board: SmartBoardId,
  description: string,
  accounts: Awaited<ReturnType<typeof listAccounts>>,
  categories: Awaited<ReturnType<typeof getUiSettings>>['categories']
): Promise<SmartBoardRule> {
  const { model } = await getConfiguredAiClient()
  const accountLabels = [...new Set(accounts.map(accountDisplayName))]
  const categoryLabels = categories.map((category) => category.name)
  const { object, usage } = await generateJsonObject({
    model,
    schema: ruleSchema,
    system: `Translate the user's description of one email view into a read-only filter, grouping and sort configuration.
The selected board is ${board}. Built-in membership is high priority for important, needs an action/reply for pending, and detected one-time codes for verification. Verification mail never belongs to the other boards. Keep scope "built-in" unless the user supplies a positive condition for including emails outside that built-in membership; "matching" requires at least one include clause. A general description of the built-in behavior needs no text clauses.
All include clauses must match. Any exclude clause excludes the email. Within a clause, terms are alternative literal substrings, case-insensitive. Fields are subject, sender (name/address/platform), account (display name), category (user category name), text (subject, stored summary and plain body), deadline ("present"/"absent"), and validity ("valid"/"expired"/"unknown"). Use concise concrete synonyms, including the user's language, for textual conditions. Do not guess senders or invent source data. Available account labels: ${JSON.stringify(accountLabels)}. Available category names: ${JSON.stringify(categoryLabels)}. Use the exact names for account and category clauses.
Only emit custom groups if requested; each needs a display label in the user's language and matching clauses. First matching group wins; other mail follows the grouping mode. Use platform grouping only for verification. All choices affect presentation only.`,
    prompt: description,
    responseShape:
      '{"scope":"built-in","include":[],"exclude":[],"groups":[],"grouping":"built-in","sort":"built-in"}',
    maxOutputTokens: 1900,
    abortSignal: AbortSignal.timeout(45_000)
  })
  void recordAiUsage('categorize', usage).catch(() => {})
  await assertAiEnabled()
  return object
}

function complete(board: SmartBoardId, refs: SmartBoardRef[]): string | null {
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

export function registerSmartBoardIpc(): void {
  ipcMain.handle('smartBoards:settings', () => settingsView(readBoards()))
  ipcMain.handle('smartBoards:overview', async () =>
    overview(await readViews(readBoards(), SMART_BOARD_IDS))
  )
  ipcMain.handle('smartBoards:setEnabled', (_event, id: unknown, enabled: unknown) => {
    const board = boardSchema.parse(id)
    getDb()
      .prepare(
        'INSERT INTO smart_board_settings(board, enabled) VALUES (?, ?) ON CONFLICT(board) DO UPDATE SET enabled = excluded.enabled'
      )
      .run(board, z.boolean().parse(enabled) ? 1 : 0)
    notifyBoards()
    return settingsView(readBoards())
  })
  ipcMain.handle('smartBoards:view', async (_event, id: unknown, acknowledge: boolean) => {
    const board = boardSchema.parse(id)
    const views = await readViews(readBoards(), [board])
    const view = views.get(board) ?? {
      enabled: false,
      scanned: 0,
      counts: { total: 0, newCount: 0 },
      groups: []
    }
    if (acknowledge === true) {
      const refs = view.groups.flatMap(({ items }) => items.flatMap(({ members }) => members))
      if (acknowledgeBoardArrivals(board, refs)) {
        view.counts.newCount = 0
        notifyBoards()
      }
    }
    return view
  })
  ipcMain.handle(
    'smartBoards:generate',
    async ({ sender }, id: unknown, input: unknown): Promise<SmartBoardPreview> => {
      const board = boardSchema.parse(id)
      const description = z.string().trim().min(1).max(BOARD_DESCRIPTION_LIMIT).parse(input)
      const before = readBoards()[board].revision
      const pending = draftsByWindow.get(sender) ?? new Map<SmartBoardId, Draft>()
      draftsByWindow.set(sender, pending)
      const draft: Draft = {
        revision: before,
        description,
        token: randomUUID(),
        expires: 0,
        rule: null
      }
      pending.set(board, draft)
      const [accounts, settings] = await Promise.all([listAccounts(), getUiSettings()])
      await assertAiEnabled()
      try {
        draft.rule = await generateRule(board, description, accounts, settings.categories)
      } catch {
        if (pending.get(board) === draft) pending.delete(board)
        throw i18nError('errors.boards.generateFailed')
      }
      const config = readBoards()
      if (pending.get(board) !== draft || config[board].revision !== before) {
        throw i18nError('errors.boards.previewStale')
      }
      config[board] = { ...config[board], rule: draft.rule, description }
      const views = await readViews(config, SMART_BOARD_IDS, board)
      const view = views.get(board)
      if (!view) throw i18nError('errors.boards.notAvailable')
      draft.expires = Date.now() + DRAFT_LIFETIME
      return { board, view, overview: overview(views), token: draft.token }
    }
  )
  ipcMain.handle('smartBoards:apply', ({ sender }, id: unknown, token: unknown) => {
    const board = boardSchema.parse(id)
    const pending = draftsByWindow.get(sender)
    const draft = pending?.get(board)
    const current = readBoards()[board]
    if (
      !draft?.rule ||
      draft.token !== token ||
      draft.expires <= Date.now() ||
      draft.revision !== current.revision
    ) {
      throw i18nError('errors.boards.previewStale')
    }
    getDb()
      .prepare(
        `INSERT INTO smart_board_settings(board, description, rule_json, revision) VALUES (?, ?, ?, 1)
       ON CONFLICT(board) DO UPDATE SET description = excluded.description,
         rule_json = excluded.rule_json, revision = smart_board_settings.revision + 1`
      )
      .run(board, draft.description, JSON.stringify(draft.rule))
    pending?.delete(board)
    notifyBoards()
  })
  ipcMain.handle('smartBoards:complete', (_event, id: unknown, input: unknown) =>
    complete(boardSchema.parse(id), z.array(refSchema).parse(input))
  )
  ipcMain.handle('smartBoards:undo', (_event, id: unknown, batch: unknown) => {
    const { changes } = getDb()
      .prepare('DELETE FROM smart_board_completions WHERE board = ? AND batch = ?')
      .run(boardSchema.parse(id), z.uuid().parse(batch))
    if (changes > 0) notifyBoards()
  })
}
