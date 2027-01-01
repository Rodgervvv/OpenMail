import type {
  EmailAddress,
  InlineAttachment,
  Mailbox,
  Message,
  MessageWithBody
} from '../shared/settings'
import { nativeMailboxFolder } from '../shared/settings'
import {
  deleteMessageAttachments,
  deleteOrphanedAttachments,
  replaceMessageAttachments,
  type StoredAttachmentInput
} from './attachment-store'
import { getDb } from './db'

type NativeMessageRow = {
  account_id: string
  mailbox_path: string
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

type MailboxRow = {
  account_id: string
  path: string
  name: string
  delimiter: string
  parent_path: string
  special_use: string | null
  position: number
  unseen_count: number | null
  message_count: number | null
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

function rowToMailbox(row: MailboxRow): Mailbox {
  return {
    accountId: row.account_id,
    path: row.path,
    name: row.name,
    delimiter: row.delimiter,
    parentPath: row.parent_path,
    specialUse: row.special_use,
    position: row.position,
    unseenCount: row.unseen_count,
    messageCount: row.message_count
  }
}

function rowToMessage(row: NativeMessageRow): Message {
  return {
    accountId: row.account_id,
    folder: nativeMailboxFolder(row.mailbox_path),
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

export type DiscoveredMailbox = {
  path: string
  name: string
  delimiter: string
  parentPath: string
  specialUse: string | null
}

/**
 * Replace one account's discovered folder list while preserving order.
 * Returns true when the visible list changed so the renderer can refresh.
 */
export function replaceMailboxes(accountId: string, entries: DiscoveredMailbox[]): boolean {
  const db = getDb()
  const before = listMailboxes(accountId)
  const now = Date.now()
  db.transaction(() => {
    db.prepare(`DELETE FROM mailboxes WHERE account_id = ?`).run(accountId)
    const insert = db.prepare(
      `INSERT INTO mailboxes
        (account_id, path, name, delimiter, parent_path, special_use, position, updated_at_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    entries.forEach((entry, position) => {
      insert.run(
        accountId,
        entry.path,
        entry.name,
        entry.delimiter,
        entry.parentPath,
        entry.specialUse,
        position,
        now
      )
    })
    db.prepare(
      `DELETE FROM mailbox_counts
       WHERE account_id = ? AND path NOT IN (SELECT path FROM mailboxes WHERE account_id = ?)`
    ).run(accountId, accountId)
  })()
  const after = listMailboxes(accountId)
  return JSON.stringify(before) !== JSON.stringify(after)
}

export type DiscoveredMailboxCounts = {
  path: string
  unseenCount: number | null
  messageCount: number | null
}

export function mailboxStatusCounts(
  entries: {
    path: string
    status?: { messages?: unknown; unseen?: unknown; error?: unknown } | null
  }[]
): DiscoveredMailboxCounts[] {
  const countValue = (value: unknown): number | null =>
    typeof value === 'number' && Number.isFinite(value) ? value : null
  return entries.map((entry) => {
    if (!entry.status || entry.status.error) {
      return { path: entry.path, unseenCount: null, messageCount: null }
    }
    return {
      path: entry.path,
      unseenCount: countValue(entry.status.unseen),
      messageCount: countValue(entry.status.messages)
    }
  })
}

/**
 * Persist server-reported STATUS counts for native folders. Null values leave
 * the previous count intact so a transient STATUS failure does not clear a
 * badge that was just observed.
 */
export function setMailboxCounts(accountId: string, entries: DiscoveredMailboxCounts[]): boolean {
  if (entries.length === 0) return false
  const db = getDb()
  const before = listMailboxes(accountId).map((mailbox) => ({
    path: mailbox.path,
    unseenCount: mailbox.unseenCount,
    messageCount: mailbox.messageCount
  }))
  const upsert = db.prepare(
    `INSERT INTO mailbox_counts
       (account_id, path, unseen_count, message_count, updated_at_ms)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (account_id, path) DO UPDATE SET
       unseen_count = COALESCE(excluded.unseen_count, mailbox_counts.unseen_count),
       message_count = COALESCE(excluded.message_count, mailbox_counts.message_count),
       updated_at_ms = excluded.updated_at_ms`
  )
  const now = Date.now()
  db.transaction(() => {
    for (const entry of entries) {
      if (entry.unseenCount === null && entry.messageCount === null) continue
      upsert.run(accountId, entry.path, entry.unseenCount, entry.messageCount, now)
    }
  })()
  const after = listMailboxes(accountId).map((mailbox) => ({
    path: mailbox.path,
    unseenCount: mailbox.unseenCount,
    messageCount: mailbox.messageCount
  }))
  return JSON.stringify(before) !== JSON.stringify(after)
}

export function listMailboxes(accountId?: string): Mailbox[] {
  const db = getDb()
  const rows = (
    accountId
      ? db
          .prepare(
            `SELECT m.account_id, m.path, m.name, m.delimiter, m.parent_path, m.special_use,
                    m.position,
                    COALESCE(c.unseen_count, (
                      SELECT COUNT(*) FROM native_mailbox_messages n
                      WHERE n.account_id = m.account_id AND n.mailbox_path = m.path
                        AND n.seen = 0
                    )) AS unseen_count,
                    COALESCE(c.message_count, (
                      SELECT COUNT(*) FROM native_mailbox_messages n
                      WHERE n.account_id = m.account_id AND n.mailbox_path = m.path
                    )) AS message_count
             FROM mailboxes m
             LEFT JOIN mailbox_counts c
               ON c.account_id = m.account_id AND c.path = m.path
             WHERE m.account_id = ? ORDER BY m.position`
          )
          .all(accountId)
      : db
          .prepare(
            `SELECT m.account_id, m.path, m.name, m.delimiter, m.parent_path, m.special_use,
                    m.position,
                    COALESCE(c.unseen_count, (
                      SELECT COUNT(*) FROM native_mailbox_messages n
                      WHERE n.account_id = m.account_id AND n.mailbox_path = m.path
                        AND n.seen = 0
                    )) AS unseen_count,
                    COALESCE(c.message_count, (
                      SELECT COUNT(*) FROM native_mailbox_messages n
                      WHERE n.account_id = m.account_id AND n.mailbox_path = m.path
                    )) AS message_count
             FROM mailboxes m
             LEFT JOIN mailbox_counts c
               ON c.account_id = m.account_id AND c.path = m.path
             ORDER BY m.account_id, m.position`
          )
          .all()
  ) as MailboxRow[]
  return rows.map(rowToMailbox)
}

export function getMailbox(accountId: string, path: string): Mailbox | null {
  const db = getDb()
  const row = db
    .prepare(
      `SELECT m.account_id, m.path, m.name, m.delimiter, m.parent_path, m.special_use,
              m.position,
              COALESCE(c.unseen_count, (
                SELECT COUNT(*) FROM native_mailbox_messages n
                WHERE n.account_id = m.account_id AND n.mailbox_path = m.path
                  AND n.seen = 0
              )) AS unseen_count,
              COALESCE(c.message_count, (
                SELECT COUNT(*) FROM native_mailbox_messages n
                WHERE n.account_id = m.account_id AND n.mailbox_path = m.path
              )) AS message_count
       FROM mailboxes m
       LEFT JOIN mailbox_counts c
         ON c.account_id = m.account_id AND c.path = m.path
       WHERE m.account_id = ? AND m.path = ?`
    )
    .get(accountId, path) as MailboxRow | undefined
  return row ? rowToMailbox(row) : null
}

export function listNativeMailboxMessages(params: {
  accountId: string
  mailboxPath: string
  limit?: number
}): Message[] {
  const db = getDb()
  const limit = Math.min(params.limit ?? 1000, 1000)
  const rows = db
    .prepare(
      `SELECT account_id, mailbox_path, uid_validity, uid, message_id, subject, from_name,
              from_address, to_json, cc_json, date_ms, flags_json, seen, flagged, snippet,
              in_reply_to, thread_key
       FROM native_mailbox_messages
       WHERE account_id = ? AND mailbox_path = ?
       ORDER BY date_ms DESC, uid_validity, uid DESC LIMIT ?`
    )
    .all(params.accountId, params.mailboxPath, limit) as NativeMessageRow[]
  return rows.map(rowToMessage)
}

export function getNativeMailboxMessage(
  accountId: string,
  uid: number,
  mailboxPath: string
): MessageWithBody | null {
  const db = getDb()
  const row = db
    .prepare(
      `SELECT * FROM native_mailbox_messages
       WHERE account_id = ? AND mailbox_path = ? AND uid = ?
       ORDER BY uid_validity DESC LIMIT 1`
    )
    .get(accountId, mailboxPath, uid) as NativeMessageRow | undefined
  if (!row) return null
  const attachmentRows = db
    .prepare(
      `SELECT content_id, mime, bytes FROM native_mailbox_inline_attachments
       WHERE account_id = ? AND mailbox_path = ? AND uid_validity = ? AND uid = ?`
    )
    .all(accountId, mailboxPath, row.uid_validity, uid) as {
    content_id: string
    mime: string
    bytes: Buffer
  }[]
  const inlineAttachments: InlineAttachment[] = attachmentRows.map((attachment) => ({
    contentId: attachment.content_id,
    mime: attachment.mime,
    dataBase64: attachment.bytes.toString('base64')
  }))
  return {
    ...rowToMessage(row),
    bodyText: row.body_text,
    bodyHtml: row.body_html,
    inlineAttachments
  }
}

export type UpsertNativeMailboxMessage = {
  accountId: string
  mailboxPath: string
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

export function upsertNativeMailboxMessages(messages: UpsertNativeMailboxMessage[]): void {
  if (messages.length === 0) return
  const db = getDb()
  const upsert = db.prepare(
    `INSERT INTO native_mailbox_messages (
       account_id, mailbox_path, uid_validity, uid, message_id, subject,
       from_name, from_address, to_json, cc_json, date_ms, flags_json, seen, flagged,
       snippet, body_text, body_html, fetched_at_ms, in_reply_to, thread_key
     ) VALUES (
       @accountId, @mailboxPath, @uidValidity, @uid, @messageId, @subject,
       @fromName, @fromAddress, @toJson, @ccJson, @dateMs, @flagsJson, @seen, @flagged,
       @snippet, @bodyText, @bodyHtml, @fetchedAtMs, @inReplyTo, @threadKey
     )
     ON CONFLICT (account_id, mailbox_path, uid_validity, uid) DO UPDATE SET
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
       fetched_at_ms = excluded.fetched_at_ms`
  )
  const deleteAttachments = db.prepare(
    `DELETE FROM native_mailbox_inline_attachments
     WHERE account_id = ? AND mailbox_path = ? AND uid_validity = ? AND uid = ?`
  )
  const insertAttachment = db.prepare(
    `INSERT OR REPLACE INTO native_mailbox_inline_attachments
       (account_id, mailbox_path, uid_validity, uid, content_id, mime, bytes)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  )
  const now = Date.now()
  db.transaction((items: UpsertNativeMailboxMessage[]) => {
    for (const message of items) {
      upsert.run({
        accountId: message.accountId,
        mailboxPath: message.mailboxPath,
        uidValidity: message.uidValidity,
        uid: message.uid,
        messageId: message.messageId,
        subject: message.subject,
        fromName: message.from?.name ?? null,
        fromAddress: message.from?.address ?? null,
        toJson: JSON.stringify(message.to),
        ccJson: JSON.stringify(message.cc),
        dateMs: message.dateMs,
        flagsJson: JSON.stringify(message.flags),
        seen: message.flags.includes('\\Seen') ? 1 : 0,
        flagged: message.flags.includes('\\Flagged') ? 1 : 0,
        snippet: message.snippet,
        bodyText: message.bodyText,
        bodyHtml: message.bodyHtml,
        fetchedAtMs: now,
        inReplyTo: message.inReplyTo ?? null,
        threadKey: message.threadKey ?? message.messageId ?? null
      })
      deleteAttachments.run(
        message.accountId,
        message.mailboxPath,
        message.uidValidity,
        message.uid
      )
      for (const attachment of message.inlineAttachments) {
        insertAttachment.run(
          message.accountId,
          message.mailboxPath,
          message.uidValidity,
          message.uid,
          attachment.contentId,
          attachment.mime,
          attachment.bytes
        )
      }
      if (message.attachments) {
        replaceMessageAttachments(
          message.accountId,
          `mailbox:${message.mailboxPath}`,
          message.uidValidity,
          message.uid,
          message.attachments
        )
      }
    }
  })(messages)
}

export function updateNativeMailboxFlags(
  accountId: string,
  mailboxPath: string,
  uidValidity: number,
  updates: { uid: number; flags: string[] }[]
): number {
  if (updates.length === 0) return 0
  const db = getDb()
  const update = db.prepare(
    `UPDATE native_mailbox_messages SET flags_json = @flags, seen = @seen, flagged = @flagged
     WHERE account_id = @accountId AND mailbox_path = @mailboxPath
       AND uid_validity = @uidValidity AND uid = @uid
       AND (flags_json IS NOT @flags OR seen IS NOT @seen OR flagged IS NOT @flagged)`
  )
  return db.transaction((items: { uid: number; flags: string[] }[]) => {
    let changed = 0
    for (const { uid, flags } of items) {
      changed += update.run({
        accountId,
        mailboxPath,
        uidValidity,
        uid,
        flags: JSON.stringify(flags),
        seen: flags.includes('\\Seen') ? 1 : 0,
        flagged: flags.includes('\\Flagged') ? 1 : 0
      }).changes
    }
    return changed
  })(updates)
}

export function listNativeMailboxLocalUids(
  accountId: string,
  mailboxPath: string,
  uidValidity: number
): number[] {
  const db = getDb()
  const rows = db
    .prepare(
      `SELECT uid FROM native_mailbox_messages
       WHERE account_id = ? AND mailbox_path = ? AND uid_validity = ?`
    )
    .all(accountId, mailboxPath, uidValidity) as { uid: number }[]
  return rows.map((row) => row.uid)
}

export function reconcileNativeMailbox(params: {
  accountId: string
  mailboxPath: string
  uidValidity: number
  serverUids: number[]
  syncFromMs: number
}): number {
  const { accountId, mailboxPath, uidValidity, serverUids, syncFromMs } = params
  const db = getDb()
  return db.transaction(() => {
    db.exec('CREATE TEMP TABLE IF NOT EXISTS _native_mailbox_uids (uid INTEGER PRIMARY KEY)')
    db.exec('DELETE FROM _native_mailbox_uids')
    if (serverUids.length > 0) {
      const insert = db.prepare('INSERT OR IGNORE INTO _native_mailbox_uids (uid) VALUES (?)')
      for (const uid of serverUids) insert.run(uid)
    }
    db.prepare(
      `DELETE FROM native_mailbox_inline_attachments
       WHERE account_id = ? AND mailbox_path = ? AND uid_validity = ?
         AND uid IN (
           SELECT uid FROM native_mailbox_messages
           WHERE account_id = ? AND mailbox_path = ? AND uid_validity = ?
             AND (date_ms < ? OR uid NOT IN (SELECT uid FROM _native_mailbox_uids))
         )`
    ).run(accountId, mailboxPath, uidValidity, accountId, mailboxPath, uidValidity, syncFromMs)
    const deleted = db
      .prepare(
        `DELETE FROM native_mailbox_messages
         WHERE account_id = ? AND mailbox_path = ? AND uid_validity = ?
           AND (date_ms < ? OR uid NOT IN (SELECT uid FROM _native_mailbox_uids))`
      )
      .run(accountId, mailboxPath, uidValidity, syncFromMs).changes
    deleteOrphanedAttachments(accountId, `mailbox:${mailboxPath}`, uidValidity)
    db.exec('DELETE FROM _native_mailbox_uids')
    return deleted
  })()
}

export function getNativeMailboxSyncState(
  accountId: string,
  mailboxPath: string
): { uidValidity: number | null; lastSyncMs: number | null } {
  const db = getDb()
  const row = db
    .prepare(
      `SELECT uid_validity, last_sync_ms FROM native_mailbox_sync_state
       WHERE account_id = ? AND mailbox_path = ?`
    )
    .get(accountId, mailboxPath) as
    | { uid_validity: number | null; last_sync_ms: number | null }
    | undefined
  return row
    ? { uidValidity: row.uid_validity, lastSyncMs: row.last_sync_ms }
    : { uidValidity: null, lastSyncMs: null }
}

export function setNativeMailboxSyncState(
  accountId: string,
  mailboxPath: string,
  uidValidity: number,
  lastSyncMs: number
): void {
  getDb()
    .prepare(
      `INSERT INTO native_mailbox_sync_state
         (account_id, mailbox_path, uid_validity, last_sync_ms)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(account_id, mailbox_path) DO UPDATE SET
         uid_validity = excluded.uid_validity,
         last_sync_ms = excluded.last_sync_ms`
    )
    .run(accountId, mailboxPath, uidValidity, lastSyncMs)
}

export function deleteNativeMailboxMessages(accountId: string, mailboxPath?: string): void {
  const db = getDb()
  if (mailboxPath) {
    db.prepare(
      `DELETE FROM native_mailbox_inline_attachments
       WHERE account_id = ? AND mailbox_path = ?`
    ).run(accountId, mailboxPath)
    db.prepare(`DELETE FROM native_mailbox_messages WHERE account_id = ? AND mailbox_path = ?`).run(
      accountId,
      mailboxPath
    )
    deleteMessageAttachments(accountId, `mailbox:${mailboxPath}`)
    db.prepare(
      `DELETE FROM native_mailbox_sync_state WHERE account_id = ? AND mailbox_path = ?`
    ).run(accountId, mailboxPath)
    return
  }
  db.prepare(`DELETE FROM native_mailbox_inline_attachments WHERE account_id = ?`).run(accountId)
  db.prepare(
    "DELETE FROM message_attachments WHERE account_id = ? AND folder LIKE 'mailbox:%'"
  ).run(accountId)
  db.prepare(`DELETE FROM native_mailbox_messages WHERE account_id = ?`).run(accountId)
  db.prepare(`DELETE FROM native_mailbox_sync_state WHERE account_id = ?`).run(accountId)
  db.prepare(`DELETE FROM mailbox_counts WHERE account_id = ?`).run(accountId)
  db.prepare(`DELETE FROM mailboxes WHERE account_id = ?`).run(accountId)
}
