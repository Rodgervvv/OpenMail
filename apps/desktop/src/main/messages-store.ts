import {
  type AiPriority,
  type CompletedBatch,
  type EmailAddress,
  type InlineAttachment,
  type Message,
  type MessageCounts,
  type MessageFolder,
  type MessagesQuery,
  type MessageWithBody,
  nativeMailboxPath
} from '../shared/settings'
import {
  deleteMessageAttachments,
  deleteOrphanedAttachments,
  replaceMessageAttachments,
  type StoredAttachmentInput
} from './attachment-store'
import { getDb } from './db'
import {
  deleteFolderMessages,
  getFolderCounts,
  getFolderMessage,
  listFolderMessages,
  pruneFolderMessages,
  setFolderSeenLocal
} from './folder-store'
import {
  deleteNativeMailboxMessages,
  getMailbox,
  getNativeMailboxMessage,
  listNativeMailboxMessages
} from './native-mailbox-store'

type MessageRow = {
  account_id: string
  uid_validity: number
  uid: number
  message_id: string | null
  subject: string | null
  from_name: string | null
  from_address: string | null
  to_json: string
  cc_json: string
  date_ms: number
  flags_json: string
  seen: number
  flagged: number
  is_verification: number
  verification_code: string | null
  snippet: string | null
  category_id: string | null
  ai_summary: string | null
  effective_ai_priority: string | null
  ai_needs_reply: number | null
  categorized_at: number | null
  archived_at_ms: number | null
  completed_at_ms: number | null
  in_reply_to: string | null
  thread_key: string | null
}

function parsePriority(value: string | null): AiPriority | null {
  return value === 'high' || value === 'normal' || value === 'low' ? value : null
}

function parseNeedsReply(value: number | null): boolean | null {
  if (value === 1) return true
  if (value === 0) return false
  return null
}

/** Verification mail is never Important, regardless of where the verdict came from. */
function effectivePriority(isVerification: boolean, priority: string | null): AiPriority | null {
  return isVerification ? null : parsePriority(priority)
}

type MessageRowWithBody = MessageRow & {
  body_text: string | null
  body_html: string | null
}

function parseAddresses(json: string): EmailAddress[] {
  try {
    const parsed = JSON.parse(json) as EmailAddress[]
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function parseFlags(json: string): string[] {
  try {
    const parsed = JSON.parse(json) as string[]
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function rowToMessage(row: MessageRow): Message {
  return {
    accountId: row.account_id,
    folder: 'inbox',
    uid: row.uid,
    uidValidity: row.uid_validity,
    messageId: row.message_id,
    subject: row.subject,
    from: row.from_address !== null ? { name: row.from_name, address: row.from_address } : null,
    to: parseAddresses(row.to_json),
    cc: parseAddresses(row.cc_json),
    date: row.date_ms,
    flags: parseFlags(row.flags_json),
    seen: row.seen === 1,
    flagged: row.flagged === 1,
    snippet: row.snippet,
    isVerification: row.is_verification === 1,
    verificationCode: row.verification_code,
    categoryId: row.category_id,
    aiSummary: row.ai_summary,
    aiPriority: effectivePriority(row.is_verification === 1, row.effective_ai_priority),
    aiNeedsReply: parseNeedsReply(row.ai_needs_reply),
    categorizedAt: row.categorized_at,
    archivedAt: row.archived_at_ms,
    completedAt: row.completed_at_ms,
    inReplyTo: row.in_reply_to,
    threadKey: row.thread_key
  }
}

const UNREAD_INBOX = 'seen = 0 AND effective_archived = 0 AND effective_completed = 0'

export function countUnreadInbox(): number {
  const row = getDb()
    .prepare(`SELECT COUNT(*) AS n FROM messages_effective WHERE ${UNREAD_INBOX}`)
    .get() as { n: number }
  return row.n
}

/**
 * Counts used by the sidebar badges. "Inbox" counts unread active messages
 * (not archived upstream and not completed locally). "Other" counts unread
 * messages the AI reviewed but didn't match any category.
 *
 * Every clause queries the `messages_effective` view so pending
 * archive/unarchive batches render as if they had already been applied —
 * sidebar, list, and reader stay in sync during the undo window.
 */
export function getCounts(): MessageCounts {
  const db = getDb()
  const accountRows = db
    .prepare(
      `SELECT account_id,
       SUM(seen = 0 AND effective_archived = 0 AND effective_completed = 0) AS inbox,
       SUM(seen = 0 AND effective_archived = 1 AND effective_completed = 0) AS archived,
       SUM(effective_completed = 1) AS completed,
       SUM(flagged = 1 AND effective_archived = 0 AND effective_completed = 0) AS flagged
     FROM messages_effective GROUP BY account_id`
    )
    .all() as {
    account_id: string
    inbox: number
    archived: number
    completed: number
    flagged: number
  }[]
  const inboxUnread: Record<string, number> = {}
  const archiveUnread: Record<string, number> = {}
  const completedRecent: Record<string, number> = {}
  const flagged: Record<string, number> = {}
  let inboxUnreadTotal = 0
  let archiveUnreadTotal = 0
  let completedRecentTotal = 0
  let flaggedTotal = 0
  for (const row of accountRows) {
    if (row.inbox) inboxUnread[row.account_id] = row.inbox
    if (row.archived) archiveUnread[row.account_id] = row.archived
    if (row.completed) completedRecent[row.account_id] = row.completed
    if (row.flagged) flagged[row.account_id] = row.flagged
    inboxUnreadTotal += row.inbox
    archiveUnreadTotal += row.archived
    completedRecentTotal += row.completed
    flaggedTotal += row.flagged
  }
  const categoryRows = db
    .prepare(
      `SELECT category_id, COUNT(*) AS total, SUM(seen = 0) AS unread,
      SUM(category_id IS NULL AND categorized_at IS NOT NULL) AS other,
      SUM(category_id IS NULL AND categorized_at IS NOT NULL AND seen = 0) AS other_unread,
      SUM(CASE WHEN effective_ai_priority = 'high' AND seen = 0 THEN 1 ELSE 0 END) AS important,
      SUM(CASE WHEN ai_needs_reply = 1 THEN 1 ELSE 0 END) AS needs_reply,
      SUM(CASE WHEN ai_needs_reply = 1 AND seen = 0 THEN 1 ELSE 0 END) AS needs_reply_unread,
      SUM(is_verification = 1 AND seen = 0) AS verification
     FROM messages_effective WHERE effective_archived = 0 AND effective_completed = 0
     GROUP BY category_id`
    )
    .all() as {
    category_id: string | null
    total: number
    unread: number
    other: number
    other_unread: number
    important: number
    needs_reply: number
    needs_reply_unread: number
    verification: number
  }[]
  const categoryUnread: Record<string, number> = {}
  const categoryTotal: Record<string, number> = {}
  let otherUnread = 0
  let otherTotal = 0
  let importantUnread = 0
  let needsReplyTotal = 0
  let needsReplyUnread = 0
  let verificationUnread = 0
  for (const row of categoryRows) {
    if (row.category_id !== null) {
      categoryTotal[row.category_id] = row.total
      if (row.unread) categoryUnread[row.category_id] = row.unread
    }
    otherUnread += row.other_unread
    otherTotal += row.other
    importantUnread += row.important
    needsReplyTotal += row.needs_reply
    needsReplyUnread += row.needs_reply_unread
    verificationUnread += row.verification
  }
  const folderCounts = getFolderCounts()
  return {
    inboxUnread,
    inboxUnreadTotal,
    categoryUnread,
    categoryTotal,
    otherUnread,
    otherTotal,
    archiveUnread,
    archiveUnreadTotal,
    completedRecent,
    completedRecentTotal,
    importantUnread,
    needsReplyTotal,
    needsReplyUnread,
    verificationUnread,
    flagged,
    flaggedTotal,
    drafts: folderCounts.drafts,
    draftsTotal: folderCounts.draftsTotal,
    sent: folderCounts.sent,
    sentTotal: folderCounts.sentTotal
  }
}

const MESSAGE_COLUMNS = `account_id, uid_validity, uid, message_id, subject, from_name, from_address,
  to_json, cc_json, date_ms, flags_json, seen, flagged, is_verification, verification_code,
  snippet, category_id, ai_summary, effective_ai_priority, ai_needs_reply, categorized_at,
  archived_at_ms, completed_at_ms, in_reply_to, thread_key`

export function listMessages(query: MessagesQuery): Message[] {
  if (query.mailboxPath) {
    if (!query.accountId) return []
    const mailbox = getMailbox(query.accountId, query.mailboxPath)
    if (!mailbox) return []
    if (mailbox.path.toUpperCase() === 'INBOX' || mailbox.specialUse === '\\Inbox') {
      return listMessages({ ...query, mailboxPath: undefined, folder: undefined, inbox: true })
    }
    if (mailbox.specialUse === '\\Sent') {
      return listMessages({ ...query, mailboxPath: undefined, folder: 'sent' })
    }
    if (mailbox.specialUse === '\\Drafts') {
      return listMessages({ ...query, mailboxPath: undefined, folder: 'drafts' })
    }
    return listNativeMailboxMessages({
      accountId: query.accountId,
      mailboxPath: mailbox.path,
      limit: query.limit
    })
  }
  if (query.folder === 'sent' || query.folder === 'drafts') {
    return listFolderMessages(query)
  }
  const db = getDb()
  const limit = Math.min(query.limit ?? 200, 1000)
  const where: string[] = []
  const params: (string | number)[] = []
  if (query.accountId) {
    where.push('account_id = ?')
    params.push(query.accountId)
  }
  if (query.unread) {
    where.push('seen = 0')
  }
  if (query.flagged) {
    where.push('flagged = 1')
  }
  if (query.unread || query.flagged) {
    where.push('effective_archived = 0')
    where.push('effective_completed = 0')
  }
  if (query.categoryId) {
    where.push('category_id = ?')
    where.push('effective_archived = 0')
    where.push('effective_completed = 0')
    params.push(query.categoryId)
  } else if (query.inbox) {
    where.push('effective_archived = 0')
    where.push('effective_completed = 0')
  } else if (query.other) {
    where.push(
      'category_id IS NULL AND categorized_at IS NOT NULL AND effective_archived = 0 AND effective_completed = 0'
    )
  } else if (query.archived) {
    where.push('effective_archived = 1')
    where.push('effective_completed = 0')
  } else if (query.completed) {
    where.push('effective_completed = 1')
  }
  if (query.important) {
    where.push("effective_ai_priority = 'high'")
    where.push('effective_archived = 0')
    where.push('effective_completed = 0')
  }
  if (query.needsReply) {
    where.push('ai_needs_reply = 1')
    where.push('effective_archived = 0')
    where.push('effective_completed = 0')
  }
  if (query.verification) {
    where.push('is_verification = 1')
    where.push('effective_archived = 0')
    where.push('effective_completed = 0')
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''
  const orderSql = query.completed ? 'completed_at_ms DESC, date_ms DESC' : 'date_ms DESC'
  const rows = db
    .prepare(
      `SELECT ${MESSAGE_COLUMNS}
       FROM messages_effective ${whereSql}
       ORDER BY ${orderSql}, account_id, uid_validity, uid DESC LIMIT ?`
    )
    .all(...params, limit) as MessageRow[]
  return rows.map(rowToMessage)
}

/** Scan the active Inbox without the ordinary list's display limit. */
export function countActiveBoardMessages(): number {
  return (
    getDb()
      .prepare(
        'SELECT COUNT(*) AS n FROM messages_effective WHERE effective_archived = 0 AND effective_completed = 0'
      )
      .get() as { n: number }
  ).n
}

/** Every active cached mail, with the body needed by dynamic board rules. */
export function* activeBoardMessages(): Iterable<{ message: Message; text: string }> {
  const rows = getDb()
    .prepare(
      `SELECT ${MESSAGE_COLUMNS}, substr(body_text, 1, 12000) AS board_text
       FROM messages_effective
       WHERE effective_archived = 0 AND effective_completed = 0
       ORDER BY date_ms DESC, account_id, uid_validity, uid DESC`
    )
    .iterate() as Iterable<MessageRow & { board_text: string | null }>
  for (const row of rows) {
    yield { message: rowToMessage(row), text: row.board_text || row.snippet || '' }
  }
}

/**
 * Assign (or clear, when `categoryId` is null) the category for a message.
 * Also stamps `categorized_at` so the UI can distinguish "never categorized"
 * from an explicit "no matching category" (`category_id = NULL`) decision.
 */
export function setCategory(accountId: string, uid: number, categoryId: string | null): boolean {
  const db = getDb()
  const result = db
    .prepare(
      `UPDATE messages SET category_id = ?, categorized_at = ? WHERE account_id = ? AND uid = ?`
    )
    .run(categoryId, Date.now(), accountId, uid)
  return result.changes > 0
}

/**
 * Persist the AI-generated summary for a message. Empty strings are stored
 * as NULL so the renderer can fall back to the built-in snippet.
 */
export function setAiSummary(accountId: string, uid: number, summary: string | null): boolean {
  const db = getDb()
  const value = summary?.trim() ? summary : null
  const result = db
    .prepare(`UPDATE messages SET ai_summary = ? WHERE account_id = ? AND uid = ?`)
    .run(value, accountId, uid)
  return result.changes > 0
}

/**
 * Persist the AI verdict's extra signals: priority + needs-reply. Passing
 * `null` clears them — used when the user re-tags a message by hand, so a
 * stale "urgent / needs reply" verdict doesn't outlive the AI decision.
 */
export function setAiMeta(
  accountId: string,
  uid: number,
  meta: { priority: AiPriority | null; needsReply: boolean | null }
): boolean {
  const db = getDb()
  const result = db
    .prepare(
      `UPDATE messages SET
         ai_priority = CASE WHEN is_verification = 1 THEN NULL ELSE ? END,
         ai_needs_reply = ?
       WHERE account_id = ? AND uid = ?`
    )
    .run(meta.priority, meta.needsReply === null ? null : meta.needsReply ? 1 : 0, accountId, uid)
  return result.changes > 0
}

/** Direct write of one verdict field — backs the manual overrides. */
export function setNeedsReplyLocal(accountId: string, uid: number, needsReply: boolean): boolean {
  const db = getDb()
  const result = db
    .prepare(
      `UPDATE messages SET ai_needs_reply = ?, categorized_at = ? WHERE account_id = ? AND uid = ?`
    )
    .run(needsReply ? 1 : 0, Date.now(), accountId, uid)
  return result.changes > 0
}

/** Clear one cached AI priority for a single message. */
export function clearAiPriority(accountId: string, uid: number): boolean {
  const db = getDb()
  const result = db
    .prepare(`UPDATE messages SET ai_priority = NULL WHERE account_id = ? AND uid = ?`)
    .run(accountId, uid)
  return result.changes > 0
}

/**
 * Refs for the bulk "analyze again" action: every cached, not-completed
 * message matching the list view's current bucket. Capped so a huge inbox
 * doesn't queue thousands of model calls from one click.
 */
export function listRefsForReanalysis(query: MessagesQuery): { accountId: string; uid: number }[] {
  if (query.mailboxPath) return []
  if (query.folder === 'sent' || query.folder === 'drafts') return []
  return listMessages({ ...query, limit: 1000 })
    .filter((m) => m.completedAt === null)
    .map((m) => ({ accountId: m.accountId, uid: m.uid }))
}

export function getMessage(
  accountId: string,
  uid: number,
  folder: MessageFolder = 'inbox'
): MessageWithBody | null {
  const mailboxPath = nativeMailboxPath(folder)
  if (mailboxPath) {
    return getNativeMailboxMessage(accountId, uid, mailboxPath)
  }
  if (folder === 'sent' || folder === 'drafts') {
    return getFolderMessage(accountId, uid, folder)
  }
  const db = getDb()
  const row = db
    .prepare(
      `SELECT * FROM messages_effective
       WHERE account_id = ? AND uid = ? ORDER BY uid_validity DESC LIMIT 1`
    )
    .get(accountId, uid) as MessageRowWithBody | undefined
  if (!row) return null
  const attachmentRows = db
    .prepare(
      `SELECT content_id, mime, bytes FROM inline_attachments
       WHERE account_id = ? AND uid_validity = ? AND uid = ?`
    )
    .all(accountId, row.uid_validity, uid) as {
    content_id: string
    mime: string
    bytes: Buffer
  }[]
  const inlineAttachments: InlineAttachment[] = attachmentRows.map((r) => ({
    contentId: r.content_id,
    mime: r.mime,
    dataBase64: r.bytes.toString('base64')
  }))
  return {
    ...rowToMessage(row),
    bodyText: row.body_text,
    bodyHtml: row.body_html,
    inlineAttachments
  }
}

/**
 * Refs for active messages that haven't been reviewed by the AI yet
 * (`categorized_at IS NULL`), newest first. Archived messages are included —
 * we want AI data for them too, and archiving preserves row fields other than
 * `archived_at_ms`. Completed messages are local user intent, so we skip
 * spending AI work on them. Capped by `limit` to bound per-pass API usage.
 */
export function listUncategorizedRefs(
  limit: number,
  accountId?: string
): { accountId: string; uid: number }[] {
  const db = getDb()
  const rows = db
    .prepare(
      `SELECT account_id, uid FROM messages_effective
       WHERE categorized_at IS NULL AND effective_completed = 0
         ${accountId ? 'AND account_id = ?' : ''}
       ORDER BY date_ms DESC LIMIT ?`
    )
    .all(...(accountId ? [accountId, limit] : [limit])) as {
    account_id: string
    uid: number
  }[]
  return rows.map((r) => ({ accountId: r.account_id, uid: r.uid }))
}

export function listLocalUids(accountId: string, uidValidity: number): number[] {
  const db = getDb()
  const rows = db
    .prepare(`SELECT uid FROM messages WHERE account_id = ? AND uid_validity = ?`)
    .all(accountId, uidValidity) as { uid: number }[]
  return rows.map((r) => r.uid)
}

export type UpsertInlineAttachment = {
  contentId: string
  mime: string
  bytes: Buffer
}

export type UpsertMessage = {
  accountId: string
  uidValidity: number
  uid: number
  messageId: string | null
  subject: string | null
  from: EmailAddress | null
  to: EmailAddress[]
  cc: EmailAddress[]
  dateMs: number
  flags: string[]
  snippet: string | null
  /** Locally detected OTP / verification mail. */
  isVerification?: boolean
  /** The code to display/copy for verification mail. */
  verificationCode?: string | null
  bodyText: string | null
  bodyHtml: string | null
  inlineAttachments: UpsertInlineAttachment[]
  attachments?: StoredAttachmentInput[]
  /** Bare Message-Id this message replies to (no angle brackets). */
  inReplyTo?: string | null
  /** Bare Message-Id of the thread root, shared by every message in it. */
  threadKey?: string | null
}

const INSERT_SQL = `
INSERT INTO messages (
  account_id, uid_validity, uid, message_id, subject,
  from_name, from_address, to_json, cc_json,
  date_ms, flags_json, seen, flagged, is_verification, verification_code, snippet,
  body_text, body_html, fetched_at_ms, in_reply_to, thread_key
) VALUES (
  @accountId, @uidValidity, @uid, @messageId, @subject,
  @fromName, @fromAddress, @toJson, @ccJson,
  @dateMs, @flagsJson, @seen, @flagged, @isVerification, @verificationCode, @snippet,
  @bodyText, @bodyHtml, @fetchedAtMs, @inReplyTo, @threadKey
)
ON CONFLICT (account_id, uid_validity, uid) DO UPDATE SET
  message_id = excluded.message_id,
  subject = excluded.subject,
  from_name = excluded.from_name,
  from_address = excluded.from_address,
  to_json = excluded.to_json,
  cc_json = excluded.cc_json,
  date_ms = excluded.date_ms,
  flags_json = excluded.flags_json,
  seen = excluded.seen,
  flagged = excluded.flagged,
  is_verification = excluded.is_verification,
  verification_code = excluded.verification_code,
  snippet = excluded.snippet,
  body_text = excluded.body_text,
  body_html = excluded.body_html,
  fetched_at_ms = excluded.fetched_at_ms
`

export function upsertMessages(messages: UpsertMessage[]): void {
  if (messages.length === 0) return
  const db = getDb()
  const stmt = db.prepare(INSERT_SQL)
  const deleteAttachments = db.prepare(
    `DELETE FROM inline_attachments WHERE account_id = ? AND uid_validity = ? AND uid = ?`
  )
  const insertAttachment = db.prepare(
    `INSERT OR REPLACE INTO inline_attachments
       (account_id, uid_validity, uid, content_id, mime, bytes)
     VALUES (?, ?, ?, ?, ?, ?)`
  )
  const now = Date.now()
  const tx = db.transaction((items: UpsertMessage[]) => {
    for (const m of items) {
      stmt.run({
        accountId: m.accountId,
        uidValidity: m.uidValidity,
        uid: m.uid,
        messageId: m.messageId,
        subject: m.subject,
        fromName: m.from?.name ?? null,
        fromAddress: m.from?.address ?? null,
        toJson: JSON.stringify(m.to),
        ccJson: JSON.stringify(m.cc),
        dateMs: m.dateMs,
        flagsJson: JSON.stringify(m.flags),
        seen: m.flags.includes('\\Seen') ? 1 : 0,
        flagged: m.flags.includes('\\Flagged') ? 1 : 0,
        isVerification: m.isVerification ? 1 : 0,
        verificationCode: m.verificationCode ?? null,
        snippet: m.snippet,
        bodyText: m.bodyText,
        bodyHtml: m.bodyHtml,
        fetchedAtMs: now,
        inReplyTo: m.inReplyTo ?? null,
        threadKey: m.threadKey ?? m.messageId ?? null
      })
      // Replace inline attachments for this message.
      deleteAttachments.run(m.accountId, m.uidValidity, m.uid)
      for (const a of m.inlineAttachments) {
        insertAttachment.run(m.accountId, m.uidValidity, m.uid, a.contentId, a.mime, a.bytes)
      }
      if (m.attachments) {
        replaceMessageAttachments(m.accountId, 'inbox', m.uidValidity, m.uid, m.attachments)
      }
    }
  })
  tx(messages)

  // Apply any cloud overlays that were waiting for messages we just fetched.
  // Skipped inside the transaction on purpose — the drain runs its own
  // short transaction and the work here is idempotent either way.
  drainCloudOverlayBuffer()
}

export function updateFlags(
  accountId: string,
  uidValidity: number,
  updates: { uid: number; flags: string[] }[]
): number {
  if (updates.length === 0) return 0
  const db = getDb()
  const stmt = db.prepare(
    `UPDATE messages SET flags_json = @flags, seen = @seen, flagged = @flagged
     WHERE account_id = @accountId AND uid_validity = @uidValidity AND uid = @uid
       AND (flags_json IS NOT @flags OR seen IS NOT @seen OR flagged IS NOT @flagged)`
  )
  const tx = db.transaction((items: { uid: number; flags: string[] }[]) => {
    let changed = 0
    for (const { uid, flags } of items) {
      changed += stmt.run({
        flags: JSON.stringify(flags),
        seen: flags.includes('\\Seen') ? 1 : 0,
        flagged: flags.includes('\\Flagged') ? 1 : 0,
        accountId,
        uidValidity,
        uid
      }).changes
    }
    return changed
  })
  return tx(updates)
}

/**
 * Flip the `\Seen` flag locally for a single message, returning true if the
 * row existed and the value actually changed. Used for optimistic UI updates
 * — the IMAP round-trip happens in parallel and is reconciled on next sync.
 */
export function setSeenLocal(
  accountId: string,
  uid: number,
  seen: boolean,
  folder: MessageFolder = 'inbox'
): boolean {
  if (folder === 'sent' || folder === 'drafts') {
    return setFolderSeenLocal(accountId, uid, folder, seen)
  }
  const db = getDb()
  const row = db
    .prepare(
      `SELECT uid_validity, flags_json, seen FROM messages
       WHERE account_id = ? AND uid = ? ORDER BY uid_validity DESC LIMIT 1`
    )
    .get(accountId, uid) as { uid_validity: number; flags_json: string; seen: number } | undefined
  if (!row) return false
  if ((row.seen === 1) === seen) return false

  const flags = parseFlags(row.flags_json)
  const hasSeen = flags.includes('\\Seen')
  const nextFlags = seen
    ? hasSeen
      ? flags
      : [...flags, '\\Seen']
    : flags.filter((f) => f !== '\\Seen')

  db.prepare(
    `UPDATE messages SET flags_json = ?, seen = ?
     WHERE account_id = ? AND uid_validity = ? AND uid = ?`
  ).run(JSON.stringify(nextFlags), seen ? 1 : 0, accountId, row.uid_validity, uid)
  return true
}

/**
 * Flip the `\Flagged` flag locally for a single message. Mirrors
 * `setSeenLocal`; the IMAP round-trip runs in parallel.
 */
export function setFlaggedLocal(accountId: string, uid: number, flagged: boolean): boolean {
  const db = getDb()
  const row = db
    .prepare(
      `SELECT uid_validity, flags_json, flagged FROM messages
       WHERE account_id = ? AND uid = ? ORDER BY uid_validity DESC LIMIT 1`
    )
    .get(accountId, uid) as
    | { uid_validity: number; flags_json: string; flagged: number }
    | undefined
  if (!row) return false
  if ((row.flagged === 1) === flagged) return false

  const flags = parseFlags(row.flags_json)
  const hasFlag = flags.includes('\\Flagged')
  const nextFlags = flagged
    ? hasFlag
      ? flags
      : [...flags, '\\Flagged']
    : flags.filter((f) => f !== '\\Flagged')

  db.prepare(
    `UPDATE messages SET flags_json = ?, flagged = ?
     WHERE account_id = ? AND uid_validity = ? AND uid = ?`
  ).run(JSON.stringify(nextFlags), flagged ? 1 : 0, accountId, row.uid_validity, uid)
  return true
}

/** Persist the verification verdict, the code, and clear any conflicting priority. */
export function setVerification(
  accountId: string,
  uid: number,
  isVerification: boolean,
  verificationCode: string | null
): boolean {
  const db = getDb()
  const result = db
    .prepare(
      `UPDATE messages SET
         is_verification = ?,
         verification_code = ?,
         ai_priority = CASE
           WHEN ? = 1 THEN NULL
           ELSE ai_priority
         END
       WHERE account_id = ? AND uid = ?`
    )
    .run(
      isVerification ? 1 : 0,
      isVerification ? verificationCode : null,
      isVerification ? 1 : 0,
      accountId,
      uid
    )
  return result.changes > 0
}

/**
 * Stamp `archived_at_ms` locally so the UI can move the message to the
 * Archived view before the IMAP move completes. Returns true if the row
 * existed and wasn't already archived.
 */
export function setArchivedLocal(accountId: string, uid: number, archivedAt: number): boolean {
  const db = getDb()
  const result = db
    .prepare(
      `UPDATE messages SET archived_at_ms = ?
       WHERE account_id = ? AND uid = ? AND archived_at_ms IS NULL`
    )
    .run(archivedAt, accountId, uid)
  return result.changes > 0
}

/**
 * Clear `archived_at_ms` locally. Used by the unarchive optimistic path so
 * the list views move the message back to its inbox bucket before the IMAP
 * round-trip completes.
 */
export function clearArchivedLocal(accountId: string, uid: number): boolean {
  const db = getDb()
  const result = db
    .prepare(
      `UPDATE messages SET archived_at_ms = NULL
       WHERE account_id = ? AND uid = ? AND archived_at_ms IS NOT NULL`
    )
    .run(accountId, uid)
  return result.changes > 0
}

type CompletionTargetRow = {
  account_id: string
  uid_validity: number
  uid: number
  message_id: string | null
  subject: string | null
  date_ms: number
}

function readCompletionTarget(accountId: string, uid: number): CompletionTargetRow | null {
  const db = getDb()
  const row = db
    .prepare(
      `SELECT account_id, uid_validity, uid, message_id, subject, date_ms
       FROM messages
       WHERE account_id = ? AND uid = ?
       ORDER BY uid_validity DESC LIMIT 1`
    )
    .get(accountId, uid) as CompletionTargetRow | undefined
  return row ?? null
}

function upsertCompletedTarget(row: CompletionTargetRow, completedAt: number, now: number): void {
  const db = getDb()
  db.prepare(
    `INSERT INTO completed_messages (
       account_id, uid_validity, uid, message_id, message_date_ms, completed_at_ms, last_seen_ms
     ) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(account_id, uid_validity, uid) DO UPDATE SET
       message_id = excluded.message_id,
       message_date_ms = excluded.message_date_ms,
       completed_at_ms = excluded.completed_at_ms,
       last_seen_ms = excluded.last_seen_ms`
  ).run(row.account_id, row.uid_validity, row.uid, row.message_id, row.date_ms, completedAt, now)
}

/** Mark one cached message completed locally without touching IMAP. */
export function setCompletedLocal(accountId: string, uid: number, completedAt: number): boolean {
  const row = readCompletionTarget(accountId, uid)
  if (!row) return false
  upsertCompletedTarget(row, completedAt, Date.now())
  return true
}

export function completeMessages(entries: { accountId: string; uid: number }[]): CompletedBatch {
  if (entries.length === 0) {
    throw new Error('completeMessages requires at least one entry')
  }
  const db = getDb()
  const now = Date.now()
  const batchEntries: CompletedBatch['entries'] = []
  db.transaction(() => {
    for (const entry of entries) {
      const row = readCompletionTarget(entry.accountId, entry.uid)
      if (!row) continue
      upsertCompletedTarget(row, now, now)
      batchEntries.push({
        accountId: row.account_id,
        uid: row.uid,
        subject: row.subject
      })
    }
  })()
  return { id: now, mode: 'complete', createdAt: now, entries: batchEntries }
}

export function uncompleteMessages(entries: { accountId: string; uid: number }[]): CompletedBatch {
  if (entries.length === 0) {
    throw new Error('uncompleteMessages requires at least one entry')
  }
  const db = getDb()
  const now = Date.now()
  const batchEntries: CompletedBatch['entries'] = []
  db.transaction(() => {
    for (const entry of entries) {
      const row = readCompletionTarget(entry.accountId, entry.uid)
      const subject = row?.subject ?? null
      const uid = row?.uid ?? entry.uid
      if (row?.message_id) {
        db.prepare(
          `DELETE FROM completed_messages WHERE account_id = ? AND (uid = ? OR message_id = ?)`
        ).run(entry.accountId, entry.uid, row.message_id)
      } else {
        db.prepare(`DELETE FROM completed_messages WHERE account_id = ? AND uid = ?`).run(
          entry.accountId,
          entry.uid
        )
      }
      batchEntries.push({ accountId: entry.accountId, uid, subject })
    }
  })()
  return { id: now, mode: 'uncomplete', createdAt: now, entries: batchEntries }
}

export function listCompletedUids(accountId: string, uidValidity: number): number[] {
  const db = getDb()
  const rows = db
    .prepare(`SELECT uid FROM completed_messages WHERE account_id = ? AND uid_validity = ?`)
    .all(accountId, uidValidity) as { uid: number }[]
  return rows.map((r) => r.uid)
}

export function completedAtForMessageId(
  accountId: string,
  messageId: string | null
): number | null {
  if (!messageId) return null
  const db = getDb()
  const row = db
    .prepare(
      `SELECT MAX(completed_at_ms) AS completed_at_ms
       FROM completed_messages
       WHERE account_id = ? AND message_id = ?`
    )
    .get(accountId, messageId) as { completed_at_ms: number | null } | undefined
  return row?.completed_at_ms ?? null
}

export function recordCompletedMapping(params: {
  accountId: string
  uidValidity: number
  uid: number
  messageId: string | null
  dateMs: number
  completedAt: number
}): void {
  const row: CompletionTargetRow = {
    account_id: params.accountId,
    uid_validity: params.uidValidity,
    uid: params.uid,
    message_id: params.messageId,
    subject: null,
    date_ms: params.dateMs
  }
  upsertCompletedTarget(row, params.completedAt, Date.now())
}

/** The full per-message AI state that travels between devices. */
export type AiOverlayState = {
  categoryId: string | null
  aiSummary: string | null
  aiPriority: AiPriority | null
  aiNeedsReply: boolean | null
  categorizedAt: number
}

/** Return the RFC 5322 Message-Id of a cached message, if we have it. */
export function getMessageId(accountId: string, uid: number): string | null {
  const db = getDb()
  const row = db
    .prepare(
      `SELECT message_id FROM messages
       WHERE account_id = ? AND uid = ? ORDER BY uid_validity DESC LIMIT 1`
    )
    .get(accountId, uid) as { message_id: string | null } | undefined
  return row?.message_id ?? null
}

/** One per-message AI verdict, keyed by RFC 5322 Message-Id. */
export type StoredOverlayRecord = {
  messageId: string
  categoryId: string | null
  aiSummary: string | null
  aiPriority: AiPriority | null
  aiNeedsReply: boolean | null
  /** Timestamp used for last-write-wins (the record's `categorized_at`). */
  updatedAt: number
}

/**
 * Every overlay this device knows about: the latest verdict per Message-Id
 * from the message cache, plus buffered verdicts for mail that hasn't been
 * fetched yet. This is what the cross-device snapshot builder uploads.
 */
export function listOverlayRecords(): StoredOverlayRecord[] {
  const db = getDb()
  const rows = db
    .prepare(
      `SELECT message_id, category_id, ai_summary, ai_priority, ai_needs_reply,
         MAX(categorized_at) AS categorized_at
       FROM messages
       WHERE message_id IS NOT NULL AND categorized_at IS NOT NULL
       GROUP BY message_id`
    )
    .all() as {
    message_id: string
    category_id: string | null
    ai_summary: string | null
    ai_priority: string | null
    ai_needs_reply: number | null
    categorized_at: number
  }[]
  const byId = new Map<string, StoredOverlayRecord>()
  for (const row of rows) {
    byId.set(row.message_id, {
      messageId: row.message_id,
      categoryId: row.category_id,
      aiSummary: row.ai_summary,
      aiPriority: parsePriority(row.ai_priority),
      aiNeedsReply: parseNeedsReply(row.ai_needs_reply),
      updatedAt: row.categorized_at
    })
  }
  // Buffered verdicts for messages that are not cached locally yet (or whose
  // buffer entry is newer than the cached row).
  const buffered = db
    .prepare(
      `SELECT message_id, category_id, ai_summary, ai_priority, ai_needs_reply,
         categorized_at, event_id
       FROM cloud_event_buffer`
    )
    .all() as {
    message_id: string
    category_id: string | null
    ai_summary: string | null
    ai_priority: string | null
    ai_needs_reply: number | null
    categorized_at: number
    event_id: number
  }[]
  for (const row of buffered) {
    const existing = byId.get(row.message_id)
    if (existing && existing.updatedAt >= row.event_id) continue
    byId.set(row.message_id, {
      messageId: row.message_id,
      categoryId: row.category_id,
      aiSummary: row.ai_summary,
      aiPriority: parsePriority(row.ai_priority),
      aiNeedsReply: parseNeedsReply(row.ai_needs_reply),
      updatedAt: row.event_id
    })
  }
  return [...byId.values()]
}

/**
 * Apply a remote overlay when it is newer than every cached copy. Verdicts
 * for messages that are not cached yet are parked in the buffer so the next
 * IMAP fetch can pick them up. Returns whether any cached row changed.
 */
export function applyOverlayIfNewer(
  messageId: string,
  overlay: Omit<AiOverlayState, 'categorizedAt'>,
  updatedAt: number
): boolean {
  if (!messageId || updatedAt <= 0) return false
  const db = getDb()
  const result = db
    .prepare(
      `UPDATE messages SET category_id = ?, ai_summary = ?,
         ai_priority = CASE WHEN is_verification = 1 THEN NULL ELSE ? END,
         ai_needs_reply = ?, categorized_at = ?
       WHERE message_id = ? AND (categorized_at IS NULL OR categorized_at < ?)`
    )
    .run(
      overlay.categoryId,
      overlay.aiSummary,
      overlay.aiPriority,
      overlay.aiNeedsReply === null ? null : overlay.aiNeedsReply ? 1 : 0,
      updatedAt,
      messageId,
      updatedAt
    )

  const cached = db
    .prepare(`SELECT 1 AS one FROM messages WHERE message_id = ? LIMIT 1`)
    .get(messageId) as { one: number } | undefined
  if (cached) {
    db.prepare(`DELETE FROM cloud_event_buffer WHERE message_id = ?`).run(messageId)
  } else {
    bufferCloudOverlay({
      messageId,
      categoryId: overlay.categoryId,
      aiSummary: overlay.aiSummary,
      aiPriority: overlay.aiPriority,
      aiNeedsReply: overlay.aiNeedsReply,
      categorizedAt: updatedAt,
      eventId: updatedAt
    })
  }
  return result.changes > 0
}

/**
 * Park a cloud event whose target message we don't have locally yet. The next
 * IMAP sync that brings the message in will look up the buffer by
 * `message_id` and apply it. Newer events (higher `event_id`) overwrite
 * older ones so the buffer is always "the latest pending overlay" per msg.
 */
export function bufferCloudOverlay(
  event: AiOverlayState & { messageId: string; eventId: number }
): void {
  const db = getDb()
  db.prepare(
    `INSERT INTO cloud_event_buffer
       (message_id, category_id, ai_summary, ai_priority, ai_needs_reply, categorized_at, event_id)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(message_id) DO UPDATE SET
       category_id = excluded.category_id,
       ai_summary = excluded.ai_summary,
       ai_priority = excluded.ai_priority,
       ai_needs_reply = excluded.ai_needs_reply,
       categorized_at = excluded.categorized_at,
       event_id = excluded.event_id
     WHERE excluded.event_id > cloud_event_buffer.event_id`
  ).run(
    event.messageId,
    event.categoryId,
    event.aiSummary,
    event.aiPriority,
    event.aiNeedsReply === null ? null : event.aiNeedsReply ? 1 : 0,
    event.categorizedAt,
    event.eventId
  )
}

/**
 * Apply (and drop) any buffered overlays whose `message_id` now has at least
 * one locally-cached row. Returns the number of buffer rows consumed — used
 * by the IMAP sync to log "N overlays drained after fetch".
 */
export function drainCloudOverlayBuffer(): number {
  const db = getDb()
  type BufferRow = {
    message_id: string
    category_id: string | null
    ai_summary: string | null
    ai_priority: string | null
    ai_needs_reply: number | null
    categorized_at: number
    event_id: number
  }
  // Only consider buffered events whose target message now exists locally.
  const applicable = db
    .prepare(
      `SELECT b.message_id, b.category_id, b.ai_summary, b.ai_priority, b.ai_needs_reply,
         b.categorized_at, b.event_id
       FROM cloud_event_buffer b
       WHERE EXISTS (SELECT 1 FROM messages m WHERE m.message_id = b.message_id)`
    )
    .all() as BufferRow[]
  if (applicable.length === 0) return 0
  // Apply only when the buffered verdict is newer than what's cached; a cached
  // row deliberately re-categorized here must not be overwritten by an old
  // snapshot. Either way the buffer entry is done with once the mail exists.
  const updateStmt = db.prepare(
    `UPDATE messages SET category_id = ?, ai_summary = ?,
       ai_priority = CASE WHEN is_verification = 1 THEN NULL ELSE ? END,
       ai_needs_reply = ?,
       categorized_at = ?
     WHERE message_id = ? AND (categorized_at IS NULL OR categorized_at < ?)`
  )
  const dropStmt = db.prepare(`DELETE FROM cloud_event_buffer WHERE message_id = ?`)
  let applied = 0
  db.transaction(() => {
    for (const row of applicable) {
      const result = updateStmt.run(
        row.category_id,
        row.ai_summary,
        row.ai_priority,
        row.ai_needs_reply,
        row.categorized_at,
        row.message_id,
        row.event_id
      )
      applied += result.changes
      dropStmt.run(row.message_id)
    }
  })()
  return applied
}

/**
 * Remove a single message row plus its inline attachments. Used after the
 * IMAP move on unarchive — the row still holds the pre-move INBOX UID, which
 * would otherwise get re-archived by `reconcileInbox` on the next pass.
 */
export function deleteMessage(accountId: string, uid: number): void {
  const db = getDb()
  db.transaction(() => {
    db.prepare(`DELETE FROM inline_attachments WHERE account_id = ? AND uid = ?`).run(
      accountId,
      uid
    )
    db.prepare(`DELETE FROM messages WHERE account_id = ? AND uid = ?`).run(accountId, uid)
    deleteOrphanedAttachments(accountId, 'inbox')
  })()
}

export type ReconcileResult = {
  /** Rows newly marked as archived on this pass. */
  archived: number
  /** Rows whose archived flag was cleared (reappeared in INBOX). */
  unarchived: number
  /** Rows deleted (archived too long ago, or older than `syncFromMs`). */
  deleted: number
}

/**
 * Reconcile local cache against the server's current INBOX listing.
 *
 * - Messages present in INBOX get `archived_at_ms` cleared (if set).
 * - Messages no longer in INBOX (but still newer than `syncFromMs`) are
 *   marked as archived with the current timestamp. Already-archived rows
 *   keep their original stamp so we don't restart the countdown.
 * - Rows whose `archived_at_ms < now - archiveRetentionMs` are deleted.
 * - Rows whose `date_ms < syncFromMs` are always deleted (out of scope).
 *   `syncFromMs === 0` means "all mail": nothing is out of scope.
 */
export function reconcileInbox(params: {
  accountId: string
  uidValidity: number
  serverUids: number[]
  syncFromMs: number
  archiveRetentionMs: number
  now: number
}): ReconcileResult {
  const { accountId, uidValidity, serverUids, syncFromMs, archiveRetentionMs, now } = params
  const db = getDb()
  const archiveCutoff = now - archiveRetentionMs
  const tx = db.transaction(() => {
    db.exec('CREATE TEMP TABLE IF NOT EXISTS _server_uids (uid INTEGER PRIMARY KEY)')
    db.exec('DELETE FROM _server_uids')
    if (serverUids.length > 0) {
      const ins = db.prepare('INSERT OR IGNORE INTO _server_uids (uid) VALUES (?)')
      for (const uid of serverUids) ins.run(uid)
    }

    const unarchived = db
      .prepare(
        `UPDATE messages
         SET archived_at_ms = NULL
         WHERE account_id = ? AND uid_validity = ?
           AND archived_at_ms IS NOT NULL
           AND uid IN (SELECT uid FROM _server_uids)`
      )
      .run(accountId, uidValidity).changes

    const archived = db
      .prepare(
        `UPDATE messages
         SET archived_at_ms = ?
         WHERE account_id = ? AND uid_validity = ?
           AND archived_at_ms IS NULL
           AND date_ms >= ?
           AND uid NOT IN (SELECT uid FROM _server_uids)`
      )
      .run(now, accountId, uidValidity, syncFromMs).changes

    db.prepare(
      `DELETE FROM inline_attachments
       WHERE account_id = ? AND uid_validity = ?
         AND uid IN (
           SELECT uid FROM messages
           WHERE account_id = ? AND uid_validity = ?
             AND ((archived_at_ms IS NOT NULL AND archived_at_ms < ?) OR date_ms < ?)
         )`
    ).run(accountId, uidValidity, accountId, uidValidity, archiveCutoff, syncFromMs)
    const deleted = db
      .prepare(
        `DELETE FROM messages
         WHERE account_id = ? AND uid_validity = ?
           AND ((archived_at_ms IS NOT NULL AND archived_at_ms < ?) OR date_ms < ?)`
      )
      .run(accountId, uidValidity, archiveCutoff, syncFromMs).changes

    deleteOrphanedAttachments(accountId, 'inbox', uidValidity)

    db.exec('DELETE FROM _server_uids')
    return { archived, unarchived, deleted }
  })
  return tx()
}

export function deleteAllForAccount(
  accountId: string,
  options: { includeCompleted?: boolean; includeFolders?: boolean } = {}
): void {
  const includeCompleted = options.includeCompleted ?? true
  const includeFolders = options.includeFolders ?? true
  const db = getDb()
  db.prepare(`DELETE FROM inline_attachments WHERE account_id = ?`).run(accountId)
  db.prepare(`DELETE FROM messages WHERE account_id = ?`).run(accountId)
  deleteMessageAttachments(accountId)
  if (includeFolders) {
    deleteFolderMessages(accountId)
    deleteNativeMailboxMessages(accountId)
  }
  if (includeCompleted) {
    db.prepare(`DELETE FROM completed_messages WHERE account_id = ?`).run(accountId)
    db.prepare(`DELETE FROM smart_board_completions WHERE account_id = ?`).run(accountId)
    db.prepare(`DELETE FROM smart_board_suppressions WHERE account_id = ?`).run(accountId)
  }
  db.prepare(`DELETE FROM account_sync_state WHERE account_id = ?`).run(accountId)
}

/**
 * Pre-sync cleanup, applied per account. Removes messages that fell out of
 * that account's sync window, archived copies whose retention has expired,
 * and heavy cached rows for completed messages whose recent-undo window has
 * passed. Completed tombstones remain until the message date falls outside
 * the account's floor so IMAP won't rehydrate them into the inbox.
 *
 * `accountFloors` maps account id → earliest synced date (null = all mail,
 * nothing is ever pruned by date). Accounts missing from the map are left
 * untouched; they have no messages that still matter.
 */
export function prunePermanent(
  accountFloors: Map<string, number | null>,
  archiveRetentionMs: number,
  completedRetentionMs: number
): number {
  const db = getDb()
  const now = Date.now()
  const archiveCutoff = now - archiveRetentionMs
  const completedCutoff = now - completedRetentionMs
  let changes = 0
  // Resolve the candidate rows per account first. A tuple `IN (subquery on
  // messages_effective)` delete trips SQLite's parser on some databases, so
  // the deletes below address each candidate group explicitly instead.
  const candidates = db.prepare(
    `SELECT account_id, uid_validity, uid FROM messages_effective
     WHERE account_id = ?
       AND ((? IS NOT NULL AND date_ms < ?)
        OR (archived_at_ms IS NOT NULL AND archived_at_ms < ?)
        OR (completed_at_ms IS NOT NULL AND completed_at_ms < ?))`
  )
  const attachments = db.prepare(
    `DELETE FROM inline_attachments
     WHERE account_id = ? AND uid_validity = ? AND uid = ?`
  )
  const rows = db.prepare(
    `DELETE FROM messages WHERE account_id = ? AND uid_validity = ? AND uid = ?`
  )
  const tombstones = db.prepare(
    `DELETE FROM completed_messages
     WHERE account_id = ? AND (? IS NOT NULL AND message_date_ms < ?)`
  )
  db.transaction(() => {
    for (const [accountId, floor] of accountFloors) {
      const doomed = candidates.all(accountId, floor, floor, archiveCutoff, completedCutoff) as {
        account_id: string
        uid_validity: number
        uid: number
      }[]
      for (const row of doomed) {
        attachments.run(row.account_id, row.uid_validity, row.uid)
        changes += rows.run(row.account_id, row.uid_validity, row.uid).changes
      }
      changes += tombstones.run(accountId, floor, floor).changes
    }
  })()
  for (const accountId of accountFloors.keys()) {
    deleteOrphanedAttachments(accountId, 'inbox')
  }
  changes += pruneFolderMessages(accountFloors)
  return changes
}

export function getSyncState(accountId: string): {
  uidValidity: number | null
  lastSyncMs: number | null
  maxUid: number | null
} {
  const db = getDb()
  const row = db
    .prepare(
      `SELECT uid_validity, last_sync_ms, max_uid
       FROM account_sync_state WHERE account_id = ?`
    )
    .get(accountId) as
    | { uid_validity: number | null; last_sync_ms: number | null; max_uid: number | null }
    | undefined
  if (!row) return { uidValidity: null, lastSyncMs: null, maxUid: null }
  return {
    uidValidity: row.uid_validity,
    lastSyncMs: row.last_sync_ms,
    maxUid: row.max_uid
  }
}

export function setSyncState(
  accountId: string,
  uidValidity: number,
  lastSyncMs: number,
  maxUid: number | null
): void {
  const db = getDb()
  db.prepare(
    `INSERT INTO account_sync_state (account_id, uid_validity, last_sync_ms, max_uid)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(account_id) DO UPDATE SET uid_validity = excluded.uid_validity,
                                            last_sync_ms = excluded.last_sync_ms,
                                            max_uid = excluded.max_uid`
  ).run(accountId, uidValidity, lastSyncMs, maxUid)
}

/** Parse a References header into bare Message-Ids, in order. */
export function parseReferencesHeader(raw: string | string[] | undefined): string[] {
  if (!raw) return []
  const list = Array.isArray(raw) ? raw : [raw]
  const out: string[] = []
  for (const entry of list) {
    for (const part of entry.split(/\s+/)) {
      const bare = part.replace(/[<>]/g, '').trim()
      if (bare?.includes('@')) out.push(bare)
    }
  }
  return out
}

/**
 * Derive the thread key for a message: the first (root-most) Message-Id in
 * its References chain, else its In-Reply-To parent. Same thread across
 * accounts resolves to the same key because it comes from headers, not our
 * local ids. Falls back to the message's own Message-Id.
 */
export function deriveThreadKey(params: {
  messageId: string | null
  inReplyTo: string | null
  references: string[]
}): string | null {
  const refs = params.references.filter((r) => r.includes('@'))
  if (refs.length > 0) return refs[0]
  if (params.inReplyTo?.includes('@')) return params.inReplyTo
  return params.messageId
}

// ---------------------------------------------------------------------------
// AI summaries (bucket digests + thread summaries) — cached in `ai_summaries`
// ---------------------------------------------------------------------------

function writeCachedSummary(kind: 'digest' | 'thread', scopeKey: string, value: unknown): void {
  const db = getDb()
  db.prepare(
    `INSERT INTO ai_summaries (kind, scope_key, content_json, generated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(kind, scope_key) DO UPDATE SET
       content_json = excluded.content_json,
       generated_at = excluded.generated_at`
  ).run(kind, scopeKey, JSON.stringify(value), Date.now())
}

export function writeCachedDigest(scopeKey: string, value: unknown): void {
  writeCachedSummary('digest', scopeKey, value)
}

export function writeCachedThreadSummary(threadKey: string, value: unknown): void {
  writeCachedSummary('thread', threadKey, value)
}

/**
 * Lightweight message list for prompt-building: the newest N messages' From,
 * Subject, summary/snippet and body preview for a bucket. Full bodies are
 * fetched separately only for the few messages the digest actually cites.
 */
export function listMessagePreviewsForAi(
  query: MessagesQuery,
  limit = 25
): {
  subject: string | null
  from: string
  date: number
  preview: string
  seen: boolean
}[] {
  return listMessages({ ...query, limit }).map((m) => ({
    subject: m.subject,
    from: m.from?.name ?? m.from?.address ?? '',
    date: m.date,
    preview: (m.aiSummary ?? m.snippet ?? '').replace(/\s+/g, ' ').trim().slice(0, 240),
    seen: m.seen
  }))
}

/**
 * Human-readable label for the bucket a query describes, used in digest
 * prompts. Kept out of the IPC layer so the prompt wording lives with the
 * data model.
 */
export function describeBucket(
  query: MessagesQuery,
  labels: {
    category: string | null
    other: string
    inbox: string
    account: string | null
    verification: string
  }
): string {
  if (query.categoryId) return labels.category ?? 'Category'
  if (query.other) return labels.other
  if (query.archived) return 'Archived'
  if (query.completed) return 'Completed'
  if (query.important) return 'Important'
  if (query.needsReply) return 'Needs reply'
  if (query.verification) return labels.verification
  return labels.account ?? labels.inbox
}

/**
 * Every message in the thread, oldest first — full bodies for the thread
 * summarizer.
 */
export function listThreadBodies(
  threadKey: string,
  limit = 20
): { from: string; date: number; body: string }[] {
  const db = getDb()
  const rows = db
    .prepare(
      `SELECT date_ms, from_name, from_address, body_text, snippet, ai_summary
       FROM messages_effective WHERE thread_key = ? ORDER BY date_ms ASC LIMIT ?`
    )
    .all(threadKey, limit) as {
    date_ms: number
    from_name: string | null
    from_address: string | null
    body_text: string | null
    snippet: string | null
    ai_summary: string | null
  }[]
  return rows.map((r) => ({
    from: r.from_name ?? r.from_address ?? '',
    date: r.date_ms,
    body: (r.body_text ?? r.snippet ?? '').trim()
  }))
}

/**
 * Heal thread grouping as new replies arrive. Any local row whose
 * Message-Id (or old self-rooted thread_key) appears in this message's
 * References chain gets re-keyed onto the thread root. Old rows synced before
 * thread tracking were backfilled with `thread_key = message_id`, so this is
 * how they get joined to the real conversation.
 */
export function linkThread(params: {
  threadKey: string
  references: string[]
  messageId: string | null
}): number {
  const refs = params.references.filter((r) => r.includes('@')).slice(0, 50)
  if (refs.length === 0) return 0
  const db = getDb()
  const placeholders = refs.map(() => '?').join(', ')
  const stmt = db.prepare(
    `UPDATE messages SET thread_key = ?
     WHERE thread_key != ?
       AND (message_id IN (${placeholders}) OR thread_key IN (${placeholders}))`
  )
  return stmt.run(params.threadKey, params.threadKey, ...refs, ...refs).changes
}

/** Stable cache key for a bucket digest — one per list view. */
export function digestBucketKey(query: MessagesQuery): string {
  if (query.categoryId) return `cat:${query.categoryId}`
  if (query.other) return 'other'
  if (query.archived) return query.accountId ? `archived:${query.accountId}` : 'archived'
  if (query.completed) return 'completed'
  if (query.important) return 'important'
  if (query.needsReply) return 'needs-reply'
  if (query.verification) return 'verification'
  return query.accountId ? `inbox:${query.accountId}` : 'inbox'
}
