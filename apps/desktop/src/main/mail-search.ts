import { randomUUID } from 'node:crypto'
import type { McpMailScope } from '../shared/mcp'
import type { Account, EmailAddress } from '../shared/settings'
import { getPassword } from './accounts-store'
import { getDb } from './db'
import { listRemoteMailboxes, type RemoteMailbox } from './imap-extra'
import { connectImapClient, makeClient, parseFetchedMessage } from './imap-sync'
import { isFolderInScope } from './mcp-scope'
import { hashInput } from './mcp-store'
import { isLikelySensitive } from './verification'

const MAX_RESULTS = 50_000
const SESSION_TTL_MS = 15 * 60_000
const MAX_SESSIONS = 12

export type MailSearchInput = {
  accountIds?: string[]
  folderIds?: string[]
  query?: string
  from?: string
  to?: string
  since?: number
  before?: number
  unread?: boolean
  flagged?: boolean
  hasAttachments?: boolean
  scope?: 'cached' | 'all'
  order?: 'newest' | 'oldest'
  limit?: number
  cursor?: string
  /** Explicitly segment-fetch remote bodies to filter text locally in addition to IMAP SEARCH. */
  scanServerBodies?: boolean
  scanLimitPerFolder?: number
}

export type MailSearchHit = {
  accountId: string
  folder: string
  uidValidity: number
  uid: number
  messageId: string | null
  inReplyTo: string | null
  threadKey: string | null
  subject: string | null
  from: EmailAddress | null
  to: EmailAddress[]
  cc: EmailAddress[]
  date: number
  flags: string[]
  seen: boolean
  flagged: boolean
  snippet: string | null
  sensitive: boolean
  redacted?: boolean
  source: 'cache' | 'server'
  cached: boolean
  categoryId: string | null
  aiPriority: string | null
  aiNeedsReply: boolean | null
  attachmentCount: number | null
  readOnlyReason?: string
}

export type FolderCoverage = {
  folder: string
  searched: boolean
  matched: number
  error: string | null
  source: 'cache' | 'server'
}

export type AccountCoverage = {
  accountId: string
  complete: boolean
  folders: FolderCoverage[]
  error: string | null
}

export type SearchCoverage = {
  scope: 'cached' | 'all'
  complete: boolean
  truncated: boolean
  accounts: AccountCoverage[]
  notes: string[]
}

type Session = {
  id: string
  clientId: string
  signature: string
  items: MailSearchHit[]
  coverage: SearchCoverage
  offset: number
  createdAt: number
  accountIds: string[]
}

const sessions = new Map<string, Session>()

export function clearSearchSessionsForClient(clientId?: string): void {
  for (const [id, session] of sessions) {
    if (!clientId || session.clientId === clientId) sessions.delete(id)
  }
}

function cleanSessions(now = Date.now()): void {
  for (const [id, session] of sessions) {
    if (session.createdAt + SESSION_TTL_MS <= now) sessions.delete(id)
  }
  while (sessions.size > MAX_SESSIONS) {
    const oldest = [...sessions.values()].sort((a, b) => a.createdAt - b.createdAt)[0]
    if (!oldest) break
    sessions.delete(oldest.id)
  }
}

export function folderAllowed(scope: McpMailScope, accountId: string, folder: string): boolean {
  return isFolderInScope(scope, accountId, folder)
}

function folderMatchesScopeAlias(
  scope: McpMailScope,
  accountId: string,
  folder: string,
  alias?: string | null
): boolean {
  if (folderAllowed(scope, accountId, folder)) return true
  return Boolean(alias && folderAllowed(scope, accountId, alias))
}

function selectedFolder(
  folderIds: string[] | undefined,
  folder: string,
  alias?: string | null
): boolean {
  if (!folderIds || folderIds.length === 0) return true
  return folderIds.includes(folder) || Boolean(alias && folderIds.includes(alias))
}

function parseJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

function matchesText(hit: MailSearchHit, input: MailSearchInput): boolean {
  if (input.from) {
    const haystack = `${hit.from?.name ?? ''} ${hit.from?.address ?? ''}`.toLowerCase()
    if (!haystack.includes(input.from.toLowerCase())) return false
  }
  if (input.to) {
    const haystack = [...hit.to, ...hit.cc]
      .map((item) => `${item.name ?? ''} ${item.address}`)
      .join(' ')
      .toLowerCase()
    if (!haystack.includes(input.to.toLowerCase())) return false
  }
  if (input.unread !== undefined && hit.seen === input.unread) return false
  if (input.flagged !== undefined && hit.flagged !== input.flagged) return false
  if (input.hasAttachments !== undefined) {
    if (hit.attachmentCount === null) {
      // Legacy cache rows without attachment metadata are only excluded when server metadata proved zero.
      if (input.hasAttachments) return false
    } else if (hit.attachmentCount > 0 !== input.hasAttachments) {
      return false
    }
  }
  // Body-scanned server hits were already verified against decoded text; cached SQL applied full filters.
  return true
}

function textFilterSql(column: string): string {
  return `instr(lower(COALESCE(${column}, '')), lower(?)) > 0`
}

function attachmentCountSql(folderExpr: string, alias: string): string {
  return `(SELECT COUNT(*) FROM message_attachments ma
          WHERE ma.account_id = ${alias}.account_id
            AND ma.folder = ${folderExpr}
            AND ma.uid_validity = ${alias}.uid_validity
            AND ma.uid = ${alias}.uid)`
}

function buildCachedFilters(
  input: MailSearchInput,
  upperBound: number,
  alias: string
): { where: string[]; params: (string | number)[] } {
  const where: string[] = []
  const params: (string | number)[] = []
  const dateColumn = `${alias}.date_ms`
  where.push(`${dateColumn} <= ?`)
  params.push(upperBound)
  if (input.since !== undefined) {
    where.push(`${dateColumn} >= ?`)
    params.push(input.since)
  }
  if (input.before !== undefined) {
    where.push(`${dateColumn} < ?`)
    params.push(input.before)
  }
  if (input.from) {
    where.push(
      `(instr(lower(COALESCE(${alias}.from_address, '')), ?) > 0 OR instr(lower(COALESCE(${alias}.from_name, '')), ?) > 0)`
    )
    params.push(input.from.toLowerCase(), input.from.toLowerCase())
  }
  if (input.to) {
    where.push(`(instr(lower(${alias}.to_json), ?) > 0 OR instr(lower(${alias}.cc_json), ?) > 0)`)
    params.push(input.to.toLowerCase(), input.to.toLowerCase())
  }
  if (input.unread !== undefined) {
    where.push(`${alias}.seen = ?`)
    params.push(input.unread ? 0 : 1)
  }
  if (input.flagged !== undefined) {
    where.push(`${alias}.flagged = ?`)
    params.push(input.flagged ? 1 : 0)
  }
  if (input.query) {
    const q = input.query.toLowerCase()
    where.push(
      `(${textFilterSql(`${alias}.subject`)} OR ${textFilterSql(`${alias}.from_address`)} OR ${textFilterSql(`${alias}.from_name`)} OR ${textFilterSql(`${alias}.snippet`)} OR ${textFilterSql(`${alias}.body_text`)} OR instr(lower(${alias}.to_json), ?) > 0)`
    )
    params.push(q, q, q, q, q, q)
  }
  return { where, params }
}

function rowToHit(row: Record<string, unknown>, folder: string, isInbox: boolean): MailSearchHit {
  const subject = (row.subject as string | null) ?? null
  const snippet = (row.snippet as string | null) ?? null
  const sensitive =
    Boolean(row.mcp_is_verification ?? row.is_verification) ||
    isLikelySensitive(subject, `${snippet ?? ''}\n${String(row.body_text ?? '').slice(0, 8000)}`)
  return {
    accountId: String(row.account_id),
    folder,
    uidValidity: Number(row.uid_validity),
    uid: Number(row.uid),
    messageId: (row.message_id as string | null) ?? null,
    inReplyTo: (row.in_reply_to as string | null) ?? null,
    threadKey: (row.thread_key as string | null) ?? null,
    subject,
    from: row.from_address
      ? { name: (row.from_name as string | null) ?? null, address: String(row.from_address) }
      : null,
    to: parseJson(row.to_json as string, [] as EmailAddress[]),
    cc: parseJson(row.cc_json as string, [] as EmailAddress[]),
    date: Number(row.date_ms),
    flags: parseJson(row.flags_json as string, [] as string[]),
    seen: Number(row.seen) === 1,
    flagged: Number(row.flagged) === 1,
    snippet,
    sensitive,
    source: 'cache',
    cached: true,
    categoryId: isInbox ? ((row.category_id as string | null) ?? null) : null,
    aiPriority: isInbox ? ((row.effective_ai_priority as string | null) ?? null) : null,
    aiNeedsReply:
      isInbox && row.ai_needs_reply !== null && row.ai_needs_reply !== undefined
        ? Number(row.ai_needs_reply) === 1
        : null,
    attachmentCount: Number(row.attachment_count ?? 0)
  }
}

function specialRefFromPath(path: string, specialUse: string | null, flags: string[] = []): string {
  const allFlags = new Set(flags)
  const has = (flag: string): boolean => specialUse === flag || allFlags.has(flag)
  if (path.toUpperCase() === 'INBOX' || has('\\Inbox')) return 'inbox'
  if (has('\\Sent')) return 'sent'
  if (has('\\Drafts')) return 'drafts'
  return `mailbox:${path}`
}

function searchCachedAccount(
  accountId: string,
  scope: McpMailScope,
  input: MailSearchInput,
  upperBound: number
): { hits: MailSearchHit[]; truncated: boolean } {
  const db = getDb()
  const hits: MailSearchHit[] = []
  let truncated = false
  const appendRows = (
    table: 'messages_effective' | 'folder_messages' | 'native_mailbox_messages',
    folderExpr: string,
    ref: string,
    aliasRef: string | null,
    extraWhere: string[],
    extraParams: (string | number)[]
  ): void => {
    if (
      !folderMatchesScopeAlias(scope, accountId, ref, aliasRef) ||
      !selectedFolder(input.folderIds, ref, aliasRef)
    ) {
      return
    }
    const filter = buildCachedFilters(input, upperBound, 'm')
    if (input.hasAttachments !== undefined) {
      filter.where.push(
        `${attachmentCountSql(folderExpr, 'm')} ${input.hasAttachments ? '>' : '='} 0`
      )
    }
    const isInbox = table === 'messages_effective'
    const rows = db
      .prepare(
        `SELECT m.*, ${isInbox ? '' : '0 AS mcp_is_verification,'}
                ${attachmentCountSql(folderExpr, 'm')} AS attachment_count
         FROM ${table} m
         WHERE m.account_id = ? AND ${[...extraWhere, ...filter.where].join(' AND ')}
         ORDER BY m.date_ms DESC LIMIT ?`
      )
      .all(accountId, ...extraParams, ...filter.params, MAX_RESULTS + 1) as Record<
      string,
      unknown
    >[]
    if (rows.length > MAX_RESULTS) truncated = true
    for (const row of rows.slice(0, MAX_RESULTS)) {
      hits.push(rowToHit(row, ref, isInbox))
    }
  }

  appendRows('messages_effective', "'inbox'", 'inbox', null, [], [])
  for (const folder of ['sent', 'drafts'] as const) {
    appendRows(
      'folder_messages',
      'm.folder',
      folder,
      `mailbox:__${folder}__`,
      ['m.folder = ?'],
      [folder]
    )
  }

  const mailboxes = db
    .prepare('SELECT path, special_use FROM mailboxes WHERE account_id = ? ORDER BY position')
    .all(accountId) as { path: string; special_use: string | null }[]
  const nativePaths = new Set<string>([
    ...mailboxes.map((entry) => entry.path),
    ...(
      db
        .prepare(
          'SELECT DISTINCT mailbox_path AS path FROM native_mailbox_messages WHERE account_id = ?'
        )
        .all(accountId) as { path: string }[]
    ).map((row) => row.path)
  ])
  for (const path of nativePaths) {
    const mailbox = mailboxes.find((entry) => entry.path === path)
    const ref = specialRefFromPath(path, mailbox?.special_use ?? null)
    if (ref === 'inbox' || ref === 'sent' || ref === 'drafts') {
      // Canonical cached tables already represent INBOX/Sent/Drafts; only query native table if it holds unique rows for custom-special folders.
      const count = Number(
        (
          db
            .prepare(
              'SELECT COUNT(*) AS n FROM native_mailbox_messages WHERE account_id = ? AND mailbox_path = ?'
            )
            .get(accountId, path) as { n: number }
        ).n
      )
      if (count === 0 || ref === 'inbox') continue
    }
    appendRows(
      'native_mailbox_messages',
      "'mailbox:' || m.mailbox_path",
      ref === 'inbox' || ref === 'sent' || ref === 'drafts' ? `mailbox:${path}` : ref,
      `mailbox:${path}`,
      ['m.mailbox_path = ?'],
      [path]
    )
  }

  return { hits: hits.filter((hit) => matchesText(hit, input)), truncated }
}

function buildImapQuery(input: MailSearchInput): Record<string, unknown> {
  const query: Record<string, unknown> = {}
  let hasPositive = false
  if (input.since !== undefined) {
    query.since = new Date(input.since)
    hasPositive = true
  }
  if (input.before !== undefined) {
    query.before = new Date(input.before)
    hasPositive = true
  }
  if (input.unread !== undefined) {
    query.seen = !input.unread
    hasPositive = true
  }
  if (input.flagged !== undefined) {
    query.flagged = input.flagged
    hasPositive = true
  }
  if (input.from) {
    query.from = input.from
    hasPositive = true
  }
  if (input.to) {
    query.to = input.to
    hasPositive = true
  }
  if (input.query && !input.scanServerBodies) {
    query.or = [
      { subject: input.query },
      { from: input.query },
      { to: input.query },
      { body: input.query }
    ]
    hasPositive = true
  } else if (input.query && input.scanServerBodies) {
    query.or = [{ subject: input.query }, { from: input.query }, { to: input.query }]
    hasPositive = true
  }
  if (!hasPositive) query.all = true
  return query
}

type BodyPart = {
  disposition?: string
  dispositionParameters?: { filename?: string }
  parameters?: { name?: string; filename?: string }
  childNodes?: BodyPart[]
  part?: string
  type?: string
}

function countBodyAttachments(part: BodyPart | undefined): number {
  if (!part) return 0
  if (part.childNodes?.length) {
    return part.childNodes.reduce((sum, child) => sum + countBodyAttachments(child), 0)
  }
  const disposition = part.disposition?.toLowerCase() ?? ''
  const filename =
    part.dispositionParameters?.filename ?? part.parameters?.name ?? part.parameters?.filename
  const isAttachment = disposition === 'attachment' || Boolean(filename)
  return isAttachment ? 1 : 0
}

function asAddressList(list: { name?: string; address?: string }[] | undefined): EmailAddress[] {
  return (list ?? [])
    .filter((item) => Boolean(item.address))
    .map((item) => ({ name: item.name?.trim() || null, address: String(item.address) }))
}

async function scanBodiesForQuery(
  client: Awaited<ReturnType<typeof makeClient>>,
  candidates: {
    uid: number
    envelope?: { subject?: string; from?: { name?: string; address?: string }[] }
  }[],
  query: string,
  remainingBudget: number
): Promise<Set<number>> {
  const needle = query.toLowerCase()
  const matched = new Set<number>()
  const list = candidates.slice(0, Math.max(0, remainingBudget))
  for (let start = 0; start < list.length; start += 50) {
    const chunk = list.slice(start, start + 50).map((entry) => entry.uid)
    if (chunk.length === 0) break
    for await (const message of client.fetch(chunk, { uid: true, source: true }, { uid: true })) {
      if (!message.source) continue
      const rawSource = Buffer.from(message.source)
      const envelope = candidates.find((entry) => entry.uid === Number(message.uid))?.envelope
      const parsed = await parseFetchedMessage({
        uid: Number(message.uid),
        source: rawSource,
        envelope
      })
      const body = parsed?.bodyText ?? ''
      const headerText = `${envelope?.subject ?? ''} ${(envelope?.from ?? [])
        .map((item) => `${item.name ?? ''} ${item.address ?? ''}`)
        .join(' ')}`
      if (`${headerText}\n${body}`.toLowerCase().includes(needle)) {
        matched.add(Number(message.uid))
      }
    }
  }
  return matched
}

async function searchRemoteFolder(params: {
  account: Account
  mailbox: RemoteMailbox
  folder: string
  query: Record<string, unknown>
  input: MailSearchInput
  upperBound: number
  remaining: number
  signal?: AbortSignal
  checkAccess: () => void
}): Promise<{ hits: MailSearchHit[]; truncated: boolean; scanIncomplete: boolean }> {
  const password =
    (await getPassword(params.account.id, 'mail')) ??
    (await getPassword(params.account.id, 'mailUpdate'))
  if (!password) throw new Error('The account has no saved credential')
  const client = makeClient(params.account, password)
  const onAbort = (): void => {
    try {
      client.close()
    } catch {
      // Ignore close races.
    }
  }
  params.signal?.addEventListener('abort', onAbort, { once: true })
  try {
    await connectImapClient(client, params.account, 'mailNetwork')
    params.checkAccess()
    const opened = await client.mailboxOpen(params.mailbox.path, { readOnly: true })
    const uidValidity = Number(opened.uidValidity)
    let uids = await client.search(params.query, { uid: true })
    if (!Array.isArray(uids)) throw new Error('The server did not return a search result')
    let scanIncomplete = false
    if (params.input.scanServerBodies && params.input.query) {
      const allQuery = { ...params.query }
      delete allQuery.or
      if (Object.keys(allQuery).length === 0) allQuery.all = true
      const broad = await client.search(allQuery, { uid: true })
      const candidates = Array.isArray(broad) ? broad : []
      const budget = Math.min(params.input.scanLimitPerFolder ?? 2000, 20_000)
      if (candidates.length > budget) scanIncomplete = true
      params.checkAccess()
      const envelopes: {
        uid: number
        envelope?: { subject?: string; from?: { name?: string; address?: string }[] }
      }[] = []
      for (let start = 0; start < Math.min(candidates.length, budget); start += 200) {
        params.checkAccess()
        for await (const message of client.fetch(
          candidates.slice(start, start + 200),
          { uid: true, envelope: true },
          { uid: true }
        )) {
          envelopes.push({
            uid: Number(message.uid),
            envelope: message.envelope
          })
        }
      }
      const matchedIds = await scanBodiesForQuery(client, envelopes, params.input.query, budget)
      uids = [...matchedIds]
    }

    const hits: MailSearchHit[] = []
    let truncated = false
    const ordered = [...new Set(uids)].sort((a, b) => b - a)
    const canonicalId = params.folder
    const aliasId = `mailbox:${params.mailbox.path}`

    for (let start = 0; start < ordered.length; start += 200) {
      params.checkAccess()
      if (hits.length >= params.remaining) {
        truncated = true
        break
      }
      const slice = ordered.slice(start, start + 200)
      for await (const raw of client.fetch(
        slice,
        { uid: true, envelope: true, flags: true, internalDate: true, bodyStructure: true },
        { uid: true }
      )) {
        params.checkAccess()
        const internalDate = raw.internalDate
        const envelopeDate = raw.envelope?.date
        const date =
          (internalDate instanceof Date
            ? internalDate.getTime()
            : internalDate
              ? new Date(String(internalDate)).getTime()
              : NaN) ||
          (envelopeDate instanceof Date
            ? envelopeDate.getTime()
            : envelopeDate
              ? new Date(String(envelopeDate)).getTime()
              : 0)
        if (date > params.upperBound) continue
        if (params.input.since !== undefined && date < params.input.since) continue
        if (params.input.before !== undefined && date >= params.input.before) continue
        const attachmentCount = countBodyAttachments(raw.bodyStructure as BodyPart | undefined)
        if (params.input.hasAttachments !== undefined && attachmentCount !== null) {
          if (attachmentCount > 0 !== params.input.hasAttachments) continue
        }
        const envelope = raw.envelope
        const messageId = envelope?.messageId?.replace(/^<|>$/g, '') || null
        const inReplyTo = envelope?.inReplyTo?.replace(/^<|>$/g, '') || null
        const subject = envelope?.subject ?? null
        const flags = Array.from(raw.flags ?? [])
        const hit: MailSearchHit = {
          accountId: params.account.id,
          folder: canonicalId,
          uidValidity,
          uid: Number(raw.uid),
          messageId,
          inReplyTo,
          threadKey: inReplyTo ?? messageId,
          subject,
          from: asAddressList(envelope?.from)[0] ?? null,
          to: asAddressList(envelope?.to),
          cc: asAddressList(envelope?.cc),
          date,
          flags,
          seen: flags.includes('\\Seen'),
          flagged: flags.includes('\\Flagged'),
          snippet: null,
          sensitive: isLikelySensitive(subject, null),
          source: 'server',
          cached: false,
          categoryId: null,
          aiPriority: null,
          aiNeedsReply: null,
          attachmentCount,
          readOnlyReason: `Found in ${aliasId}; read_message fetches body without marking seen`
        }
        if (!matchesText(hit, params.input)) continue
        hits.push(hit)
        if (hits.length >= params.remaining) {
          truncated = true
          break
        }
      }
    }
    return { hits, truncated, scanIncomplete }
  } finally {
    params.signal?.removeEventListener('abort', onAbort)
    try {
      await client.logout()
    } catch {
      try {
        client.close()
      } catch {
        // Already closed.
      }
    }
  }
}

function mergeHits(base: MailSearchHit[], extra: MailSearchHit[]): MailSearchHit[] {
  const byKey = new Map<string, MailSearchHit>()
  for (const hit of base) {
    byKey.set(`${hit.accountId}|${hit.folder}|${hit.uidValidity}|${hit.uid}`, hit)
  }
  for (const hit of extra) {
    const key = `${hit.accountId}|${hit.folder}|${hit.uidValidity}|${hit.uid}`
    const previous = byKey.get(key)
    byKey.set(
      key,
      previous
        ? {
            ...hit,
            cached: true,
            snippet: previous.snippet ?? hit.snippet,
            sensitive: previous.sensitive || hit.sensitive,
            categoryId: previous.categoryId,
            aiPriority: previous.aiPriority,
            aiNeedsReply: previous.aiNeedsReply,
            attachmentCount: previous.attachmentCount ?? hit.attachmentCount
          }
        : hit
    )
  }
  return [...byKey.values()]
}

export function maskSensitiveHits(
  items: MailSearchHit[],
  revealSensitive: boolean
): MailSearchHit[] {
  return items.map((hit) =>
    hit.sensitive && !revealSensitive
      ? {
          ...hit,
          subject: '[Protected sensitive message]',
          snippet: null,
          messageId: null,
          inReplyTo: null,
          threadKey: null,
          from: null,
          redacted: true
        }
      : hit
  )
}

export async function runMailSearch(params: {
  clientId: string
  allowedAccounts: Account[]
  scope: McpMailScope
  input: MailSearchInput
  revealSensitive?: boolean
  signal?: AbortSignal
  checkAccess: () => void
  noSession?: boolean
  onProgress?: (done: number, total: number, message: string) => void
}): Promise<{
  items: MailSearchHit[]
  coverage: SearchCoverage
  nextCursor: string | null
  total: number
}> {
  const { input, clientId } = params
  const limit = Math.max(1, Math.min(input.limit ?? 25, 100))
  const signature = hashInput({
    input: { ...input, limit: undefined, cursor: undefined },
    scope: params.scope,
    revealSensitive: params.revealSensitive === true
  })
  const now = Date.now()
  cleanSessions(now)
  if (input.cursor) {
    const session = sessions.get(input.cursor)
    if (
      !session ||
      session.clientId !== clientId ||
      session.signature !== signature ||
      session.createdAt + SESSION_TTL_MS <= now
    ) {
      throw new Error('Search cursor expired or does not match this query; start a new search')
    }
    params.checkAccess()
    const items = session.items.slice(session.offset, session.offset + limit)
    session.offset += items.length
    const nextCursor = session.offset < session.items.length ? session.id : null
    if (!nextCursor) sessions.delete(session.id)
    return {
      items: maskSensitiveHits(items, params.revealSensitive === true),
      coverage: session.coverage,
      nextCursor,
      total: session.items.length
    }
  }
  if (input.since !== undefined && input.before !== undefined && input.before <= input.since) {
    throw new Error('before must be later than since')
  }
  const upperBound = now
  const scope = input.scope ?? 'cached'
  const requestedAccountIds = input.accountIds
    ? [...new Set(input.accountIds)]
    : params.allowedAccounts.map((account) => account.id)
  const unauthorized = requestedAccountIds.filter(
    (id) => !params.allowedAccounts.some((account) => account.id === id)
  )
  if (unauthorized.length > 0) {
    throw new Error('Search requested account(s) outside this client grant')
  }
  const accountIds = requestedAccountIds
  let hits: MailSearchHit[] = []
  const accountsCoverage: AccountCoverage[] = []
  let truncated = false
  const notes: string[] = []
  const totalSteps = Math.max(1, accountIds.length)
  let completedSteps = 0

  for (const accountId of accountIds) {
    params.checkAccess()
    const account = params.allowedAccounts.find((item) => item.id === accountId)
    if (!account) continue
    params.onProgress?.(completedSteps, totalSteps, `Searching account ${account.email}`)
    if (scope === 'cached') {
      const cached = searchCachedAccount(accountId, params.scope, input, upperBound)
      const found = cached.hits
      if (cached.truncated) truncated = true
      hits = mergeHits(hits, found)
      accountsCoverage.push({
        accountId,
        complete: false,
        error: null,
        folders: [
          { folder: 'cached', searched: true, matched: found.length, error: null, source: 'cache' }
        ]
      })
      completedSteps += 1
      continue
    }

    const coverage: AccountCoverage = {
      accountId,
      complete: true,
      error: null,
      folders: []
    }
    let mailboxes: RemoteMailbox[]
    try {
      mailboxes = await listRemoteMailboxes(account)
      params.checkAccess()
    } catch (error) {
      coverage.complete = false
      coverage.error = error instanceof Error ? error.message : String(error)
      const cachedResult = searchCachedAccount(accountId, params.scope, input, upperBound)
      const cached = cachedResult.hits
      if (cachedResult.truncated) truncated = true
      hits = mergeHits(hits, cached)
      coverage.folders.push({
        folder: '*',
        searched: false,
        matched: cached.length,
        error: coverage.error,
        source: 'cache'
      })
      accountsCoverage.push(coverage)
      completedSteps += 1
      continue
    }

    const query = buildImapQuery(input)
    const allowed = mailboxes
      .map((mailbox) => ({
        mailbox,
        ref: specialRefFromPath(mailbox.path, mailbox.specialUse, mailbox.flags)
      }))
      .filter(({ mailbox, ref }) => {
        const folderOk =
          ref === 'inbox' || ref === 'sent' || ref === 'drafts'
            ? folderMatchesScopeAlias(params.scope, accountId, ref, `mailbox:${mailbox.path}`)
            : folderMatchesScopeAlias(params.scope, accountId, ref, `mailbox:${mailbox.path}`) ||
              folderAllowed(params.scope, accountId, `mailbox:${mailbox.path}`)
        const selected = selectedFolder(input.folderIds, ref, `mailbox:${mailbox.path}`)
        return folderOk && selected
      })

    const seenCanonical = new Set<string>()
    for (const { mailbox, ref } of allowed) {
      params.checkAccess()
      if (hits.length >= MAX_RESULTS) {
        truncated = true
        coverage.complete = false
        break
      }
      // Avoid double-scanning Sent/INBOX under two special-use names on odd servers.
      const dedupeKey = mailbox.path.toUpperCase()
      if (seenCanonical.has(dedupeKey)) continue
      seenCanonical.add(dedupeKey)
      const folderRef = ref
      try {
        const remote = await searchRemoteFolder({
          account,
          mailbox,
          folder: folderRef,
          query,
          input,
          upperBound,
          remaining: MAX_RESULTS - hits.length,
          signal: params.signal,
          checkAccess: params.checkAccess
        })
        if (remote.truncated) {
          truncated = true
          coverage.complete = false
        }
        if (input.scanServerBodies && input.query && remote.truncated) {
          notes.push(`Body scan in ${folderRef} reached its scan limit.`)
        }
        hits = mergeHits(hits, remote.hits)
        // Also include cached body-text matches for rows remote SEARCH might rank differently.
        const cachedForFolderResult = searchCachedAccount(
          accountId,
          params.scope,
          input,
          upperBound
        )
        if (cachedForFolderResult.truncated) truncated = true
        const cachedForFolder = cachedForFolderResult.hits.filter((hit) => hit.folder === folderRef)
        hits = mergeHits(hits, cachedForFolder)
        coverage.folders.push({
          folder: folderRef,
          searched: true,
          matched: remote.hits.length,
          error: null,
          source: 'server'
        })
      } catch (error) {
        params.checkAccess()
        coverage.complete = false
        const message = error instanceof Error ? error.message : String(error)
        const cachedResult = searchCachedAccount(accountId, params.scope, input, upperBound)
        if (cachedResult.truncated) truncated = true
        const cached = cachedResult.hits.filter((hit) => hit.folder === folderRef)
        hits = mergeHits(hits, cached)
        coverage.folders.push({
          folder: folderRef,
          searched: false,
          matched: cached.length,
          error: message,
          source: 'cache'
        })
      }
    }
    if (allowed.length === 0) {
      coverage.complete = false
      coverage.error = 'No permitted readable folders were found for this account.'
    }
    accountsCoverage.push(coverage)
    completedSteps += 1
  }

  params.checkAccess()
  hits.sort((a, b) => (input.order === 'oldest' ? a.date - b.date : b.date - a.date))
  if (hits.length > MAX_RESULTS) {
    hits = hits.slice(0, MAX_RESULTS)
    truncated = true
  }
  if (scope === 'cached') {
    notes.push(
      'Results come only from OpenMail caches and may be incomplete outside the sync window. Use scope "all" for full server history.'
    )
  } else {
    notes.push(
      'Server search uses provider IMAP SEARCH matching rules; messages with unknown MIME structure are labeled explicitly.'
    )
  }
  if (input.scanServerBodies) {
    notes.push('Explicit body scanning was enabled and may increase IMAP traffic.')
  }
  if (truncated) {
    notes.push('The result limit was reached; narrow the query to cover every match.')
  }
  const complete =
    scope === 'all' && !truncated && accountsCoverage.every((entry) => entry.complete)
  const coverage: SearchCoverage = {
    scope,
    complete,
    truncated,
    accounts: accountsCoverage,
    notes
  }
  const first = hits.slice(0, limit)
  if (hits.length <= limit || params.noSession) {
    return {
      items: maskSensitiveHits(first, params.revealSensitive === true),
      coverage,
      nextCursor: null,
      total: hits.length
    }
  }
  const session: Session = {
    id: randomUUID(),
    clientId,
    signature,
    items: hits,
    coverage,
    offset: limit,
    createdAt: now,
    accountIds
  }
  sessions.set(session.id, session)
  return {
    items: maskSensitiveHits(first, params.revealSensitive === true),
    coverage,
    nextCursor: session.id,
    total: hits.length
  }
}
