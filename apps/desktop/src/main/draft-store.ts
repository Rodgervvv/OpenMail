import { createHash, randomUUID } from 'node:crypto'
import type { StoredDraft, StoredDraftStatus } from '../shared/mcp'
import type { EmailAddress, EmailDraft } from '../shared/settings'
import { getDb } from './db'

const MAX_ATTACHMENTS = 20
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024

type DraftRow = {
  id: string
  account_id: string
  kind: StoredDraft['kind']
  in_reply_to_message_id: string | null
  to_json: string
  cc_json: string
  bcc_json: string
  subject: string
  body_text: string
  body_html: string | null
  status: StoredDraftStatus
  revision: number
  created_at_ms: number
  updated_at_ms: number
  server_draft_path: string | null
  server_draft_uid: number | null
  server_draft_uidvalidity: number | null
  delivery_message_id: string | null
  sent_message_id: string | null
  status_detail: string | null
}

type StoredAttachmentRow = {
  attachment_id: string
  filename: string
  mime: string
  size_bytes: number
  bytes: Buffer
}

function parseAddresses(raw: string): EmailAddress[] {
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (item): item is EmailAddress =>
        typeof item === 'object' &&
        item !== null &&
        typeof (item as EmailAddress).address === 'string'
    )
  } catch {
    return []
  }
}

function rowToDraft(row: DraftRow): StoredDraft {
  const attachments = getDb()
    .prepare(
      `SELECT attachment_id, filename, mime, size_bytes, bytes
       FROM local_draft_attachments WHERE draft_id = ? ORDER BY attachment_id`
    )
    .all(row.id) as StoredAttachmentRow[]
  return {
    id: row.id,
    accountId: row.account_id,
    kind: row.kind,
    inReplyToMessageId: row.in_reply_to_message_id,
    to: parseAddresses(row.to_json),
    cc: parseAddresses(row.cc_json),
    bcc: parseAddresses(row.bcc_json),
    subject: row.subject,
    bodyText: row.body_text,
    bodyHtml: row.body_html,
    attachments: attachments.map((item) => ({
      id: item.attachment_id,
      filename: item.filename,
      mime: item.mime,
      size: item.size_bytes
    })),
    status: row.status,
    revision: row.revision,
    createdAt: row.created_at_ms,
    updatedAt: row.updated_at_ms,
    serverDraftUid: row.server_draft_uid,
    serverDraftPath: row.server_draft_path,
    serverDraftUidValidity: row.server_draft_uidvalidity,
    deliveryMessageId: row.delivery_message_id,
    sentMessageId: row.sent_message_id,
    statusDetail: row.status_detail
  }
}

export type DraftAttachmentRecord = {
  id: string
  filename: string
  mime: string
  size: number
  bytes: Buffer
}

export function getDraftAttachmentRecords(draftId: string): DraftAttachmentRecord[] {
  return (
    getDb()
      .prepare(
        `SELECT attachment_id, filename, mime, size_bytes, bytes
         FROM local_draft_attachments WHERE draft_id = ? ORDER BY attachment_id`
      )
      .all(draftId) as StoredAttachmentRow[]
  ).map((row) => ({
    id: row.attachment_id,
    filename: row.filename,
    mime: row.mime,
    size: row.size_bytes,
    bytes: row.bytes
  }))
}

export function createDraft(data: {
  accountId: string
  kind?: StoredDraft['kind']
  inReplyToMessageId?: string | null
  to: EmailAddress[]
  cc?: EmailAddress[]
  bcc?: EmailAddress[]
  subject: string
  bodyText: string
  bodyHtml?: string | null
  attachments?: { filename: string; mime: string; bytes: Buffer }[]
}): StoredDraft {
  const id = randomUUID()
  const now = Date.now()
  const attachments = data.attachments ?? []
  if (attachments.length > MAX_ATTACHMENTS) throw new Error('Too many draft attachments')
  const total = attachments.reduce((sum, item) => sum + item.bytes.length, 0)
  if (total > MAX_ATTACHMENT_BYTES) throw new Error('Draft attachments exceed the 10 MB limit')
  const db = getDb()
  db.transaction(() => {
    db.prepare(
      `INSERT INTO local_drafts
        (id, account_id, kind, in_reply_to_message_id, to_json, cc_json, bcc_json,
         subject, body_text, body_html, status, revision, created_at_ms, updated_at_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', 1, ?, ?)`
    ).run(
      id,
      data.accountId,
      data.kind ?? 'new',
      data.inReplyToMessageId ?? null,
      JSON.stringify(data.to),
      JSON.stringify(data.cc ?? []),
      JSON.stringify(data.bcc ?? []),
      data.subject,
      data.bodyText,
      data.bodyHtml ?? null,
      now,
      now
    )
    const insert = db.prepare(
      `INSERT INTO local_draft_attachments
        (draft_id, attachment_id, filename, mime, size_bytes, bytes)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    for (const [index, item] of attachments.entries()) {
      if (item.bytes.length > MAX_ATTACHMENT_BYTES) {
        throw new Error('A draft attachment exceeds the 10 MB limit')
      }
      insert.run(
        id,
        `draft-att-${index + 1}-${randomUUID().slice(0, 8)}`,
        item.filename || `attachment-${index + 1}`,
        item.mime || 'application/octet-stream',
        item.bytes.length,
        item.bytes
      )
    }
  })()
  return getDraft(id) as StoredDraft
}

export function getDraft(id: string): StoredDraft | null {
  const row = getDb().prepare('SELECT * FROM local_drafts WHERE id = ?').get(id) as
    | DraftRow
    | undefined
  return row ? rowToDraft(row) : null
}

export function listDrafts(accountIds?: string[]): StoredDraft[] {
  const db = getDb()
  const allowed = accountIds ? new Set(accountIds) : null
  const rows = db
    .prepare(
      `SELECT * FROM local_drafts WHERE status != 'discarded'
       ORDER BY updated_at_ms DESC LIMIT 500`
    )
    .all() as DraftRow[]
  return rows.filter((row) => !allowed || allowed.has(row.account_id)).map(rowToDraft)
}

export function updateDraft(
  id: string,
  expectedRevision: number,
  patch: {
    to?: EmailAddress[]
    cc?: EmailAddress[]
    bcc?: EmailAddress[]
    subject?: string
    bodyText?: string
    bodyHtml?: string | null
    inReplyToMessageId?: string | null
    attachments?: { filename: string; mime: string; bytes: Buffer }[]
  }
): StoredDraft {
  const current = getDraft(id)
  if (!current) throw new Error('Draft not found')
  if (current.status !== 'draft') throw new Error('Only an unsent draft can be edited')
  if (current.revision !== expectedRevision) {
    throw new Error('Draft changed; read the current revision and retry')
  }
  const db = getDb()
  db.transaction(() => {
    db.prepare(
      `UPDATE local_drafts SET to_json = ?, cc_json = ?, bcc_json = ?, subject = ?,
         body_text = ?, body_html = ?, in_reply_to_message_id = ?, revision = revision + 1,
         updated_at_ms = ? WHERE id = ?`
    ).run(
      JSON.stringify(patch.to ?? current.to),
      JSON.stringify(patch.cc ?? current.cc),
      JSON.stringify(patch.bcc ?? current.bcc),
      patch.subject ?? current.subject,
      patch.bodyText ?? current.bodyText,
      patch.bodyHtml !== undefined ? patch.bodyHtml : current.bodyHtml,
      patch.inReplyToMessageId !== undefined
        ? patch.inReplyToMessageId
        : current.inReplyToMessageId,
      Date.now(),
      id
    )
    if (patch.attachments) {
      const total = patch.attachments.reduce((sum, item) => sum + item.bytes.length, 0)
      if (patch.attachments.length > MAX_ATTACHMENTS || total > MAX_ATTACHMENT_BYTES) {
        throw new Error('Draft attachments exceed the 10 MB limit')
      }
      db.prepare('DELETE FROM local_draft_attachments WHERE draft_id = ?').run(id)
      const insert = db.prepare(
        `INSERT INTO local_draft_attachments
          (draft_id, attachment_id, filename, mime, size_bytes, bytes)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      for (const [index, item] of patch.attachments.entries()) {
        insert.run(
          id,
          `draft-att-${index + 1}-${randomUUID().slice(0, 8)}`,
          item.filename || `attachment-${index + 1}`,
          item.mime || 'application/octet-stream',
          item.bytes.length,
          item.bytes
        )
      }
    }
  })()
  return getDraft(id) as StoredDraft
}

export function setDraftStatus(
  id: string,
  status: StoredDraftStatus,
  detail?: string | null,
  sentMessageId?: string | null
): StoredDraft | null {
  getDb()
    .prepare(
      `UPDATE local_drafts
       SET status = ?, updated_at_ms = ?, status_detail = COALESCE(?, status_detail),
           sent_message_id = COALESCE(?, sent_message_id)
       WHERE id = ?`
    )
    .run(status, Date.now(), detail ?? null, sentMessageId ?? null, id)
  return getDraft(id)
}

export function transitionDraftStatus(
  id: string,
  expectedRevision: number,
  fromStatus: StoredDraftStatus,
  toStatus: StoredDraftStatus,
  detail?: string | null
): StoredDraft | null {
  const result = getDb()
    .prepare(
      `UPDATE local_drafts
       SET status = ?, updated_at_ms = ?, status_detail = COALESCE(?, status_detail)
       WHERE id = ? AND revision = ? AND status = ?`
    )
    .run(toStatus, Date.now(), detail ?? null, id, expectedRevision, fromStatus)
  return result.changes === 1 ? getDraft(id) : null
}

export function claimDraftForSending(
  id: string,
  expectedRevision: number,
  messageId: string
): StoredDraft | null {
  const result = getDb()
    .prepare(
      `UPDATE local_drafts
       SET status = 'sending', delivery_message_id = ?, status_detail = ?, updated_at_ms = ?
       WHERE id = ? AND revision = ? AND status = 'draft'`
    )
    .run(messageId, 'Sending over SMTP', Date.now(), id, expectedRevision)
  return result.changes === 1 ? getDraft(id) : null
}

export function recordDraftStatusDetail(id: string, detail: string): void {
  getDb()
    .prepare('UPDATE local_drafts SET status_detail = ?, updated_at_ms = ? WHERE id = ?')
    .run(detail.slice(0, 500), Date.now(), id)
}

export type DraftSnapshot = {
  draft: StoredDraft
  attachments: { filename: string; mime: string; bytesBase64: string }[]
}

export function snapshotDraft(id: string): DraftSnapshot | null {
  const draft = getDraft(id)
  if (!draft) return null
  return {
    draft,
    attachments: getDraftAttachmentRecords(id).map((item) => ({
      filename: item.filename,
      mime: item.mime,
      bytesBase64: item.bytes.toString('base64')
    }))
  }
}

export function restoreDraftSnapshot(
  snapshot: DraftSnapshot,
  expectedCurrentRevision?: number
): boolean {
  const current = getDraft(snapshot.draft.id)
  const db = getDb()
  if (current && current.status === 'sent') return false
  if (
    expectedCurrentRevision !== undefined &&
    current &&
    current.revision !== expectedCurrentRevision
  )
    return false
  const bytes = snapshot.attachments.map((item) => ({
    filename: item.filename,
    mime: item.mime,
    bytes: Buffer.from(item.bytesBase64, 'base64')
  }))
  db.transaction(() => {
    const expectedRevision = current?.revision ?? snapshot.draft.revision
    const updated = db
      .prepare(
        `UPDATE local_drafts SET
           account_id = ?, kind = ?, in_reply_to_message_id = ?, to_json = ?, cc_json = ?, bcc_json = ?,
           subject = ?, body_text = ?, body_html = ?, status = ?, revision = revision + 1, updated_at_ms = ?,
           delivery_message_id = ?, status_detail = ?, sent_message_id = ?
         WHERE id = ?`
      )
      .run(
        snapshot.draft.accountId,
        snapshot.draft.kind,
        snapshot.draft.inReplyToMessageId,
        JSON.stringify(snapshot.draft.to),
        JSON.stringify(snapshot.draft.cc),
        JSON.stringify(snapshot.draft.bcc),
        snapshot.draft.subject,
        snapshot.draft.bodyText,
        snapshot.draft.bodyHtml,
        snapshot.draft.status,
        Date.now(),
        snapshot.draft.deliveryMessageId,
        snapshot.draft.statusDetail,
        snapshot.draft.sentMessageId,
        snapshot.draft.id
      )
    if (updated.changes === 0) {
      db.prepare(
        `INSERT INTO local_drafts
          (id, account_id, kind, in_reply_to_message_id, to_json, cc_json, bcc_json,
           subject, body_text, body_html, status, revision, created_at_ms, updated_at_ms,
           server_draft_path, server_draft_uid, server_draft_uidvalidity,
           delivery_message_id, sent_message_id, status_detail)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        snapshot.draft.id,
        snapshot.draft.accountId,
        snapshot.draft.kind,
        snapshot.draft.inReplyToMessageId,
        JSON.stringify(snapshot.draft.to),
        JSON.stringify(snapshot.draft.cc),
        JSON.stringify(snapshot.draft.bcc),
        snapshot.draft.subject,
        snapshot.draft.bodyText,
        snapshot.draft.bodyHtml,
        snapshot.draft.status,
        Math.max(1, snapshot.draft.revision),
        snapshot.draft.createdAt,
        Date.now(),
        snapshot.draft.serverDraftPath,
        snapshot.draft.serverDraftUid,
        snapshot.draft.serverDraftUidValidity,
        snapshot.draft.deliveryMessageId,
        snapshot.draft.sentMessageId,
        snapshot.draft.statusDetail
      )
    }
    void expectedRevision
    db.prepare('DELETE FROM local_draft_attachments WHERE draft_id = ?').run(snapshot.draft.id)
    const insert = db.prepare(
      `INSERT INTO local_draft_attachments (draft_id, attachment_id, filename, mime, size_bytes, bytes)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    for (const [index, item] of bytes.entries()) {
      insert.run(
        snapshot.draft.id,
        `restored-${index + 1}-${createHash('sha256').update(item.bytes).digest('hex').slice(0, 8)}`,
        item.filename,
        item.mime,
        item.bytes.length,
        item.bytes
      )
    }
  })()
  setDraftServerLocation(
    snapshot.draft.id,
    current?.serverDraftPath ?? null,
    current?.serverDraftUid ?? null,
    current?.serverDraftUidValidity ?? null
  )
  return true
}

export function setDraftServerLocation(
  id: string,
  path: string | null,
  uid: number | null,
  uidValidity: number | null
): void {
  getDb()
    .prepare(
      `UPDATE local_drafts SET server_draft_path = ?, server_draft_uid = ?,
         server_draft_uidvalidity = ? WHERE id = ?`
    )
    .run(path, uid, uidValidity, id)
}

export function setDraftServerLocationIfRevision(
  id: string,
  expectedRevision: number,
  path: string | null,
  uid: number | null,
  uidValidity: number | null
): boolean {
  const result = getDb()
    .prepare(
      `UPDATE local_drafts SET server_draft_path = ?, server_draft_uid = ?,
         server_draft_uidvalidity = ?
       WHERE id = ? AND revision = ? AND status IN ('draft', 'failed', 'unknown')`
    )
    .run(path, uid, uidValidity, id, expectedRevision)
  return result.changes === 1
}

export function clearDraftServerLocationIfMatches(
  id: string,
  expected: { path: string; uid: number; uidValidity: number | null }
): boolean {
  const result = getDb()
    .prepare(
      `UPDATE local_drafts SET server_draft_path = NULL, server_draft_uid = NULL,
         server_draft_uidvalidity = NULL
       WHERE id = ? AND server_draft_path = ? AND server_draft_uid = ?
         AND server_draft_uidvalidity IS ?`
    )
    .run(id, expected.path, expected.uid, expected.uidValidity)
  return result.changes === 1
}

/**
 * A draft left in `sending` means the process exited before SMTP confirmation
 * (or the Sent-folder lookup) finished. Delivery can no longer be confirmed,
 * so block automatic resend and surface it as `unknown` after restart.
 */
export function recoverInterruptedDraftSends(now = Date.now()): number {
  const result = getDb()
    .prepare(
      `UPDATE local_drafts
       SET status = 'unknown', status_detail = ?, updated_at_ms = ?
       WHERE status = 'sending'`
    )
    .run(
      'OpenMail exited before delivery could be confirmed; automatic retry is blocked. Check Sent before composing a new send.',
      now
    )
  return result.changes
}

export function draftToEmailDraft(draft: StoredDraft): EmailDraft & {
  bcc: EmailAddress[]
} {
  return {
    accountId: draft.accountId,
    to: draft.to,
    cc: draft.cc,
    bcc: draft.bcc,
    subject: draft.subject,
    bodyText: draft.bodyText,
    bodyHtml: draft.bodyHtml,
    inReplyToMessageId: draft.inReplyToMessageId
  }
}

export function draftSignature(draft: StoredDraft): string {
  return JSON.stringify({
    accountId: draft.accountId,
    to: draft.to,
    cc: draft.cc,
    bcc: draft.bcc,
    subject: draft.subject,
    bodyText: draft.bodyText,
    bodyHtml: draft.bodyHtml,
    inReplyToMessageId: draft.inReplyToMessageId,
    attachments: getDraftAttachmentRecords(draft.id).map((item) => ({
      filename: item.filename,
      mime: item.mime,
      size: item.size,
      hash: createHash('sha256').update(item.bytes).digest('hex')
    }))
  })
}
