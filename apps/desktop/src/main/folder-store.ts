import type {
  EmailAddress,
  InlineAttachment,
  Message,
  MessagesQuery,
  MessageWithBody
} from '../shared/settings'
import {
  deleteMessageAttachments,
  deleteOrphanedAttachments,
  replaceMessageAttachments,
  type StoredAttachmentInput
} from './attachment-store'
import { getDb } from './db'

/**
 * Sent and drafts are cached separately from INBOX: their UIDs are only
 * unique inside their own mailbox, and AI categories / archive / completion
 * are inbox-only state. Keeping them in their own table avoids rebuilding the
 * long-lived messages table and its primary key.
 */
export type CachedFolder = 'sent' | 'drafts'

type FolderMessageRow = {
  account_id: string
  folder: CachedFolder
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
  snippet: string | null
  body_text: string | null
  body_html: string | null
  in_reply_to: string | null
  thread_key: string | null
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

function rowToMessage(row: FolderMessageRow): Message {
  return {
    accountId: row.account_id,
    folder: row.folder,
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
    isVerification: false,
    verificationCode: null,
    categoryId: null,
    aiSummary: null,
    aiPriority: null,
    aiNeedsReply: null,
    categorizedAt: null,
    archivedAt: null,
    completedAt: null,
    inReplyTo: row.in_reply_to,
    threadKey: row.thread_key
  }
}

export function listFolderMessages(query: MessagesQuery): Message[] {
  const folder = query.folder
  if (folder !== 'sent' && folder !== 'drafts') return []
  const db = getDb()
  const limit = Math.min(query.limit ?? 200, 1000)
  const where = ['folder = ?']
  const params: (string | number)[] = [folder]
  if (query.accountId) {
    where.push('account_id = ?')
    params.push(query.accountId)
  }
  const rows = db
    .prepare(
      `SELECT account_id, folder, uid_validity, uid, message_id, subject, from_name,
              from_address, to_json, cc_json, date_ms, flags_json, seen, flagged, snippet,
              in_reply_to, thread_key FROM folder_messages
       WHERE ${where.join(' AND ')}
       ORDER BY date_ms DESC, account_id, uid_validity, uid DESC LIMIT ?`
    )
    .all(...params, limit) as FolderMessageRow[]
  return rows.map(rowToMessage)
}

export function getFolderMessage(
  accountId: string,
  uid: number,
  folder: CachedFolder
): MessageWithBody | null {
  const db = getDb()
  const row = db
    .prepare(
      `SELECT * FROM folder_messages
       WHERE account_id = ? AND folder = ? AND uid = ?
       ORDER BY uid_validity DESC LIMIT 1`
    )
    .get(accountId, folder, uid) as FolderMessageRow | undefined
  if (!row) return null
  const attachmentRows = db
    .prepare(
      `SELECT content_id, mime, bytes FROM folder_inline_attachments
       WHERE account_id = ? AND folder = ? AND uid_validity = ? AND uid = ?`
    )
    .all(accountId, folder, row.uid_validity, uid) as {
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

export type UpsertFolderMessage = {
  accountId: string
  folder: CachedFolder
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
  bodyText: string | null
  bodyHtml: string | null
  inlineAttachments: { contentId: string; mime: string; bytes: Buffer }[]
  attachments?: StoredAttachmentInput[]
  inReplyTo?: string | null
  threadKey?: string | null
}

const INSERT_SQL = `
INSERT INTO folder_messages (
  account_id, folder, uid_validity, uid, message_id, subject,
  from_name, from_address, to_json, cc_json,
  date_ms, flags_json, seen, flagged, snippet,
  body_text, body_html, fetched_at_ms, in_reply_to, thread_key
) VALUES (
  @accountId, @folder, @uidValidity, @uid, @messageId, @subject,
  @fromName, @fromAddress, @toJson, @ccJson,
  @dateMs, @flagsJson, @seen, @flagged, @snippet,
  @bodyText, @bodyHtml, @fetchedAtMs, @inReplyTo, @threadKey
)
ON CONFLICT (account_id, folder, uid_validity, uid) DO UPDATE SET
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
  snippet = excluded.snippet,
  body_text = excluded.body_text,
  body_html = excluded.body_html,
  fetched_at_ms = excluded.fetched_at_ms
`

export function upsertFolderMessages(messages: UpsertFolderMessage[]): void {
  if (messages.length === 0) return
  const db = getDb()
  const stmt = db.prepare(INSERT_SQL)
  const deleteAttachments = db.prepare(
    `DELETE FROM folder_inline_attachments
     WHERE account_id = ? AND folder = ? AND uid_validity = ? AND uid = ?`
  )
  const insertAttachment = db.prepare(
    `INSERT OR REPLACE INTO folder_inline_attachments
       (account_id, folder, uid_validity, uid, content_id, mime, bytes)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  )
  const now = Date.now()
  const tx = db.transaction((items: UpsertFolderMessage[]) => {
    for (const m of items) {
      stmt.run({
        accountId: m.accountId,
        folder: m.folder,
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
        snippet: m.snippet,
        bodyText: m.bodyText,
        bodyHtml: m.bodyHtml,
        fetchedAtMs: now,
        inReplyTo: m.inReplyTo ?? null,
        threadKey: m.threadKey ?? m.messageId ?? null
      })
      deleteAttachments.run(m.accountId, m.folder, m.uidValidity, m.uid)
      for (const a of m.inlineAttachments) {
        insertAttachment.run(
          m.accountId,
          m.folder,
          m.uidValidity,
          m.uid,
          a.contentId,
          a.mime,
          a.bytes
        )
      }
      if (m.attachments) {
        replaceMessageAttachments(m.accountId, m.folder, m.uidValidity, m.uid, m.attachments)
      }
    }
  })
  tx(messages)
}

export function updateFolderFlags(
  accountId: string,
  folder: CachedFolder,
  uidValidity: number,
  updates: { uid: number; flags: string[] }[]
): number {
  if (updates.length === 0) return 0
  const db = getDb()
  const stmt = db.prepare(
    `UPDATE folder_messages SET flags_json = @flags, seen = @seen, flagged = @flagged
     WHERE account_id = @accountId AND folder = @folder AND uid_validity = @uidValidity
       AND uid = @uid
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
        folder,
        uidValidity,
        uid
      }).changes
    }
    return changed
  })
  return tx(updates)
}

export function setFolderSeenLocal(
  accountId: string,
  uid: number,
  folder: CachedFolder,
  seen: boolean
): boolean {
  const db = getDb()
  const row = db
    .prepare(
      `SELECT uid_validity, flags_json, seen FROM folder_messages
       WHERE account_id = ? AND folder = ? AND uid = ?
       ORDER BY uid_validity DESC LIMIT 1`
    )
    .get(accountId, folder, uid) as
    | { uid_validity: number; flags_json: string; seen: number }
    | undefined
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
    `UPDATE folder_messages SET flags_json = ?, seen = ?
     WHERE account_id = ? AND folder = ? AND uid_validity = ? AND uid = ?`
  ).run(JSON.stringify(nextFlags), seen ? 1 : 0, accountId, folder, row.uid_validity, uid)
  return true
}

export function listFolderLocalUids(
  accountId: string,
  folder: CachedFolder,
  uidValidity: number
): number[] {
  const db = getDb()
  const rows = db
    .prepare(
      `SELECT uid FROM folder_messages
       WHERE account_id = ? AND folder = ? AND uid_validity = ?`
    )
    .all(accountId, folder, uidValidity) as { uid: number }[]
  return rows.map((r) => r.uid)
}

/**
 * Drop local rows that the server no longer has in this folder, plus rows
 * that fell outside the sync window. Unlike INBOX there is no archive state:
 * a message that left Sent or Drafts is simply gone from the cache.
 */
export function reconcileFolder(params: {
  accountId: string
  folder: CachedFolder
  uidValidity: number
  serverUids: number[]
  syncFromMs: number
}): number {
  const { accountId, folder, uidValidity, serverUids, syncFromMs } = params
  const db = getDb()
  const tx = db.transaction(() => {
    db.exec('CREATE TEMP TABLE IF NOT EXISTS _folder_server_uids (uid INTEGER PRIMARY KEY)')
    db.exec('DELETE FROM _folder_server_uids')
    if (serverUids.length > 0) {
      const ins = db.prepare('INSERT OR IGNORE INTO _folder_server_uids (uid) VALUES (?)')
      for (const uid of serverUids) ins.run(uid)
    }
    db.prepare(
      `DELETE FROM folder_inline_attachments
       WHERE account_id = ? AND folder = ? AND uid_validity = ?
         AND uid IN (
           SELECT uid FROM folder_messages
           WHERE account_id = ? AND folder = ? AND uid_validity = ?
             AND (date_ms < ? OR uid NOT IN (SELECT uid FROM _folder_server_uids))
         )`
    ).run(accountId, folder, uidValidity, accountId, folder, uidValidity, syncFromMs)
    const deleted = db
      .prepare(
        `DELETE FROM folder_messages
         WHERE account_id = ? AND folder = ? AND uid_validity = ?
           AND (date_ms < ? OR uid NOT IN (SELECT uid FROM _folder_server_uids))`
      )
      .run(accountId, folder, uidValidity, syncFromMs).changes
    deleteOrphanedAttachments(accountId, folder, uidValidity)
    db.exec('DELETE FROM _folder_server_uids')
    return deleted
  })
  return tx()
}

export function getFolderSyncState(
  accountId: string,
  folder: CachedFolder
): { uidValidity: number | null; lastSyncMs: number | null } {
  const db = getDb()
  const row = db
    .prepare(
      `SELECT uid_validity, last_sync_ms FROM folder_sync_state
       WHERE account_id = ? AND folder = ?`
    )
    .get(accountId, folder) as
    | { uid_validity: number | null; last_sync_ms: number | null }
    | undefined
  if (!row) return { uidValidity: null, lastSyncMs: null }
  return { uidValidity: row.uid_validity, lastSyncMs: row.last_sync_ms }
}

export function setFolderSyncState(
  accountId: string,
  folder: CachedFolder,
  uidValidity: number,
  lastSyncMs: number
): void {
  const db = getDb()
  db.prepare(
    `INSERT INTO folder_sync_state (account_id, folder, uid_validity, last_sync_ms)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(account_id, folder) DO UPDATE SET
       uid_validity = excluded.uid_validity,
       last_sync_ms = excluded.last_sync_ms`
  ).run(accountId, folder, uidValidity, lastSyncMs)
}

export function deleteFolderMessages(accountId: string, folder?: CachedFolder): void {
  const db = getDb()
  if (folder) {
    db.prepare(`DELETE FROM folder_inline_attachments WHERE account_id = ? AND folder = ?`).run(
      accountId,
      folder
    )
    db.prepare(`DELETE FROM folder_messages WHERE account_id = ? AND folder = ?`).run(
      accountId,
      folder
    )
    deleteMessageAttachments(accountId, folder)
    db.prepare(`DELETE FROM folder_sync_state WHERE account_id = ? AND folder = ?`).run(
      accountId,
      folder
    )
    return
  }
  db.prepare(`DELETE FROM folder_inline_attachments WHERE account_id = ?`).run(accountId)
  db.prepare(`DELETE FROM folder_messages WHERE account_id = ?`).run(accountId)
  deleteMessageAttachments(accountId, 'sent')
  deleteMessageAttachments(accountId, 'drafts')
  db.prepare(`DELETE FROM folder_sync_state WHERE account_id = ?`).run(accountId)
}

export function getFolderCounts(): {
  drafts: Record<string, number>
  draftsTotal: number
  sent: Record<string, number>
  sentTotal: number
} {
  const db = getDb()
  const rows = db
    .prepare(
      `SELECT account_id, folder, COUNT(*) AS n FROM folder_messages
       GROUP BY account_id, folder`
    )
    .all() as { account_id: string; folder: CachedFolder; n: number }[]
  const drafts: Record<string, number> = {}
  const sent: Record<string, number> = {}
  let draftsTotal = 0
  let sentTotal = 0
  for (const row of rows) {
    if (row.folder === 'drafts') {
      drafts[row.account_id] = row.n
      draftsTotal += row.n
    } else {
      sent[row.account_id] = row.n
      sentTotal += row.n
    }
  }
  return { drafts, draftsTotal, sent, sentTotal }
}

/** Delete folder-cached messages older than each account's sync floor. */
export function pruneFolderMessages(accountFloors: Map<string, number | null>): number {
  const db = getDb()
  const rows = db.prepare(
    `SELECT folder, uid_validity, uid FROM folder_messages
     WHERE account_id = ? AND date_ms < ?`
  )
  const attachments = db.prepare(
    `DELETE FROM folder_inline_attachments
     WHERE account_id = ? AND folder = ? AND uid_validity = ? AND uid = ?`
  )
  const messages = db.prepare(
    `DELETE FROM folder_messages
     WHERE account_id = ? AND folder = ? AND uid_validity = ? AND uid = ?`
  )
  let changes = 0
  db.transaction(() => {
    for (const [accountId, floor] of accountFloors) {
      if (floor === null) continue
      const doomed = rows.all(accountId, floor) as {
        folder: CachedFolder
        uid_validity: number
        uid: number
      }[]
      for (const row of doomed) {
        attachments.run(accountId, row.folder, row.uid_validity, row.uid)
        changes += messages.run(accountId, row.folder, row.uid_validity, row.uid).changes
      }
      deleteOrphanedAttachments(accountId, 'sent')
      deleteOrphanedAttachments(accountId, 'drafts')
    }
  })()
  return changes
}
