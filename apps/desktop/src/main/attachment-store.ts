import { createHash } from 'node:crypto'
import { getDb } from './db'

export type AttachmentInput = {
  filename?: string | null
  mime?: string | null
  size?: number | null
  disposition?: string | null
  contentId?: string | null
  bytes?: Buffer | Uint8Array | null
}

export type StoredAttachmentInput = {
  attachmentId: string
  filename: string
  mime: string
  sizeBytes: number
  disposition: 'attachment' | 'inline'
  contentId: string | null
  bytes: Buffer | null
}

export type MessageAttachmentInfo = {
  attachmentId: string
  filename: string
  mime: string
  size: number
  disposition: 'attachment' | 'inline'
  contentId: string | null
  /** False for legacy rows or servers that returned only a BODYSTRUCTURE. */
  available: boolean
}

export function normalizeAttachments(input: AttachmentInput[]): StoredAttachmentInput[] {
  return input.map((item, index) => {
    const disposition = item.disposition?.toLowerCase().includes('inline') ? 'inline' : 'attachment'
    const contentId = item.contentId?.replace(/^<|>$/g, '').trim() || null
    const mime = (item.mime || 'application/octet-stream').toLowerCase()
    const bytes = item.bytes
      ? Buffer.isBuffer(item.bytes)
        ? item.bytes
        : Buffer.from(item.bytes)
      : null
    const filename = item.filename?.trim() || `attachment-${index + 1}`
    const digest = createHash('sha256')
      .update(`${index}\0${filename}\0${mime}\0${contentId ?? ''}\0`)
      .digest('hex')
      .slice(0, 24)
    return {
      attachmentId: `att-${digest}`,
      filename,
      mime,
      sizeBytes: item.size ?? bytes?.length ?? 0,
      disposition,
      contentId,
      bytes
    }
  })
}

/** Called inside the owning message upsert transaction. */
export function replaceMessageAttachments(
  accountId: string,
  folder: string,
  uidValidity: number,
  uid: number,
  attachments: StoredAttachmentInput[]
): void {
  const db = getDb()
  db.prepare(
    `DELETE FROM message_attachments
     WHERE account_id = ? AND folder = ? AND uid_validity = ? AND uid = ?`
  ).run(accountId, folder, uidValidity, uid)
  const insert = db.prepare(
    `INSERT OR REPLACE INTO message_attachments
      (account_id, folder, uid_validity, uid, attachment_id, filename, mime, size_bytes,
       disposition, content_id, bytes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
  for (const attachment of attachments) {
    insert.run(
      accountId,
      folder,
      uidValidity,
      uid,
      attachment.attachmentId,
      attachment.filename,
      attachment.mime,
      attachment.sizeBytes,
      attachment.disposition,
      attachment.contentId,
      attachment.bytes ?? null
    )
  }
}

export function deleteMessageAttachments(
  accountId: string,
  folder?: string,
  uidValidity?: number,
  uid?: number
): void {
  const db = getDb()
  if (folder === undefined) {
    db.prepare('DELETE FROM message_attachments WHERE account_id = ?').run(accountId)
    return
  }
  if (uidValidity === undefined || uid === undefined) {
    db.prepare('DELETE FROM message_attachments WHERE account_id = ? AND folder = ?').run(
      accountId,
      folder
    )
    return
  }
  db.prepare(
    `DELETE FROM message_attachments
     WHERE account_id = ? AND folder = ? AND uid_validity = ? AND uid = ?`
  ).run(accountId, folder, uidValidity, uid)
}

/**
 * Remove cached attachment rows whose message row no longer exists.
 * Call this AFTER the matching message DELETE statement inside the same
 * transaction so just-deleted messages are cleaned up as well.
 */
export function deleteOrphanedAttachments(
  accountId: string,
  folder: string,
  uidValidity?: number
): void {
  const db = getDb()
  const validityClause = uidValidity === undefined ? '' : ' AND uid_validity = ?'
  const validityParams: (string | number)[] = uidValidity === undefined ? [] : [uidValidity]
  const folderParams: (string | number)[] = [accountId, folder, ...validityParams]
  if (folder === 'inbox') {
    const inboxParams: (string | number)[] = [accountId, ...validityParams]
    db.prepare(
      `DELETE FROM message_attachments
       WHERE account_id = ? AND folder = 'inbox'${validityClause}
         AND NOT EXISTS (
           SELECT 1 FROM messages m
           WHERE m.account_id = message_attachments.account_id
             AND m.uid_validity = message_attachments.uid_validity
             AND m.uid = message_attachments.uid
         )`
    ).run(...inboxParams)
  } else if (folder === 'sent' || folder === 'drafts') {
    db.prepare(
      `DELETE FROM message_attachments
       WHERE account_id = ? AND folder = ?${validityClause}
         AND NOT EXISTS (
           SELECT 1 FROM folder_messages m
           WHERE m.account_id = message_attachments.account_id
             AND m.folder = message_attachments.folder
             AND m.uid_validity = message_attachments.uid_validity
             AND m.uid = message_attachments.uid
         )`
    ).run(...folderParams)
  } else {
    const path = folder.startsWith('mailbox:') ? folder.slice('mailbox:'.length) : folder
    db.prepare(
      `DELETE FROM message_attachments
       WHERE account_id = ? AND folder = ?${validityClause}
         AND NOT EXISTS (
           SELECT 1 FROM native_mailbox_messages m
           WHERE m.account_id = message_attachments.account_id
             AND m.mailbox_path = ?
             AND m.uid_validity = message_attachments.uid_validity
             AND m.uid = message_attachments.uid
         )`
    ).run(...folderParams, path)
  }
}

export function listMessageAttachments(
  accountId: string,
  folder: string,
  uidValidity: number,
  uid: number
): MessageAttachmentInfo[] {
  const rows = getDb()
    .prepare(
      `SELECT attachment_id, filename, mime, size_bytes, disposition, content_id,
              bytes IS NOT NULL AS available
       FROM message_attachments
       WHERE account_id = ? AND folder = ? AND uid_validity = ? AND uid = ?
       ORDER BY attachment_id`
    )
    .all(accountId, folder, uidValidity, uid) as {
    attachment_id: string
    filename: string
    mime: string
    size_bytes: number
    disposition: 'inline' | 'attachment'
    content_id: string | null
    available: number
  }[]
  return rows.map((row) => ({
    attachmentId: row.attachment_id,
    filename: row.filename,
    mime: row.mime,
    size: row.size_bytes,
    disposition: row.disposition,
    contentId: row.content_id,
    available: row.available === 1
  }))
}

export function getAttachmentContent(
  accountId: string,
  folder: string,
  uidValidity: number,
  uid: number,
  attachmentId: string
): { info: MessageAttachmentInfo; bytes: Buffer | null } | null {
  const row = getDb()
    .prepare(
      `SELECT attachment_id, filename, mime, size_bytes, disposition, content_id, bytes
       FROM message_attachments
       WHERE account_id = ? AND folder = ? AND uid_validity = ? AND uid = ? AND attachment_id = ?`
    )
    .get(accountId, folder, uidValidity, uid, attachmentId) as
    | {
        attachment_id: string
        filename: string
        mime: string
        size_bytes: number
        disposition: 'inline' | 'attachment'
        content_id: string | null
        bytes: Buffer | null
      }
    | undefined
  if (!row) return null
  return {
    info: {
      attachmentId: row.attachment_id,
      filename: row.filename,
      mime: row.mime,
      size: row.size_bytes,
      disposition: row.disposition,
      contentId: row.content_id,
      available: row.bytes !== null
    },
    bytes: row.bytes
  }
}

export function storeFetchedAttachments(
  accountId: string,
  folder: string,
  uidValidity: number,
  uid: number,
  attachments: AttachmentInput[]
): MessageAttachmentInfo[] {
  replaceMessageAttachments(accountId, folder, uidValidity, uid, normalizeAttachments(attachments))
  return listMessageAttachments(accountId, folder, uidValidity, uid)
}
