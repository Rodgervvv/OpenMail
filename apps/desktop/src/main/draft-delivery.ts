import { createHash, randomUUID } from 'node:crypto'
import { createTransport } from 'nodemailer'
import type { StoredDraft } from '../shared/mcp'
import type { Account } from '../shared/settings'
import {
  clearDraftServerLocationIfMatches,
  getDraft,
  getDraftAttachmentRecords,
  recordDraftStatusDetail,
  setDraftServerLocationIfRevision,
  setDraftStatus
} from './draft-store'
import {
  appendRemoteDraft,
  deleteRemoteDraft,
  findRemoteMessageByHeader,
  listRemoteMailboxes
} from './imap-extra'
import { SmtpDeliveryUnconfirmedError, sendDraft } from './smtp-send'

function rawAddress(name: string | null, address: string): string {
  const cleanAddress = address.trim().replace(/[\r\n<>]/g, '')
  const cleanName = name?.replace(/[\r\n]/g, ' ').replace(/"/g, '\\"')
  return cleanName ? `"${cleanName}" <${cleanAddress}>` : cleanAddress
}

function safeParentHeader(value: string | null): string | null {
  const bare = value?.replace(/[\r\n<>]/g, '').trim()
  return bare ? `<${bare}>` : null
}

async function buildRawDraft(
  account: Account,
  draft: StoredDraft
): Promise<{ raw: Buffer; messageId: string }> {
  const messageId = `openmail-draft-${draft.id}-${draft.revision}@local.openmail`
  const transporter = createTransport({
    streamTransport: true,
    buffer: true,
    newline: 'unix'
  })
  const headers: Record<string, string> = {
    'X-OpenMail-Draft': draft.id
  }
  const parent = safeParentHeader(draft.inReplyToMessageId)
  if (parent) {
    headers['In-Reply-To'] = parent
    headers.References = parent
  }
  try {
    const info = await transporter.sendMail({
      from: rawAddress(account.label || null, account.email),
      to: draft.to.map((item) => rawAddress(item.name, item.address)),
      cc: draft.cc.length ? draft.cc.map((item) => rawAddress(item.name, item.address)) : undefined,
      bcc: draft.bcc.length
        ? draft.bcc.map((item) => rawAddress(item.name, item.address))
        : undefined,
      subject: draft.subject.replace(/[\r\n]+/g, ' ').slice(0, 998),
      text: draft.bodyText,
      html: draft.bodyHtml ?? undefined,
      attachments: getDraftAttachmentRecords(draft.id).map((item) => ({
        filename: item.filename,
        contentType: item.mime,
        content: item.bytes
      })),
      headers,
      messageId: `<${messageId}>`
    })
    const raw = info.message
    if (!Buffer.isBuffer(raw)) throw new Error('Could not serialize the draft')
    return { raw: Buffer.from(raw), messageId: `<${messageId}>` }
  } finally {
    transporter.close()
  }
}

export async function saveDraftToServer(
  account: Account,
  draft: StoredDraft,
  expectedRevision = draft.revision
): Promise<StoredDraft> {
  if (draft.accountId !== account.id) throw new Error('Draft belongs to a different account')
  if (draft.status !== 'draft' && draft.status !== 'failed' && draft.status !== 'unknown') {
    throw new Error('Only editable drafts can be saved to mail')
  }
  const { raw, messageId } = await buildRawDraft(account, draft)
  const previous =
    draft.serverDraftPath && draft.serverDraftUid !== null
      ? {
          path: draft.serverDraftPath,
          uid: draft.serverDraftUid,
          uidValidity: draft.serverDraftUidValidity
        }
      : null
  const appended = await appendRemoteDraft({
    account,
    raw,
    messageId,
    replace: previous
  })
  const recorded = setDraftServerLocationIfRevision(
    draft.id,
    expectedRevision,
    appended.path,
    appended.uid,
    appended.uidValidity
  )
  if (!recorded) {
    // The draft was edited, discarded or claimed for sending while the upload
    // was in flight. Remove the orphaned upload instead of attaching its
    // location to the newer revision.
    if (appended.uid !== null) {
      await deleteRemoteDraft({
        account,
        path: appended.path,
        uid: appended.uid,
        uidValidity: appended.uidValidity
      }).catch(() => false)
    }
    if (previous) clearDraftServerLocationIfMatches(draft.id, previous)
    throw new Error(
      'Draft changed while saving to the server; the uploaded copy was not linked. Refresh the draft and retry.'
    )
  }
  return getDraft(draft.id) as StoredDraft
}

/**
 * Deliver a frozen draft snapshot using a caller-assigned idempotent Message-Id.
 * Caller must already have moved the draft into `sending` via claimDraftForSending.
 */
export async function deliverStoredDraft(
  account: Account,
  draft: StoredDraft,
  options?: { signal?: AbortSignal; expectedSignatureHash?: string }
): Promise<{ messageId: string; status: 'sent' | 'unknown' | 'failed'; detail: string }> {
  const current = getDraft(draft.id)
  if (!current) throw new Error('Draft no longer exists')
  if (current.accountId !== account.id || draft.accountId !== account.id) {
    throw new Error('Draft account does not match sender account')
  }
  if (current.status !== 'sending' || current.deliveryMessageId !== draft.deliveryMessageId) {
    throw new Error('Draft send claim is stale or belongs to another attempt')
  }
  const expectedHash = options?.expectedSignatureHash ?? frozenDraftHash(current)
  const actualHash = frozenDraftHash(current)
  if (actualHash !== expectedHash) {
    setDraftStatus(draft.id, 'draft', 'Draft changed before delivery; approval must be refreshed')
    throw new Error('Draft content changed before delivery; request a new approval')
  }

  const messageId = current.deliveryMessageId as string
  const payload = {
    accountId: account.id,
    to: current.to,
    cc: current.cc,
    bcc: current.bcc,
    subject: current.subject,
    bodyText: current.bodyText,
    bodyHtml: current.bodyHtml,
    inReplyToMessageId: current.inReplyToMessageId,
    messageId,
    attachments: getDraftAttachmentRecords(current.id).map((item) => ({
      filename: item.filename,
      contentType: item.mime,
      content: item.bytes
    }))
  }

  try {
    await sendDraft(account, payload, { signal: options?.signal })
  } catch (error) {
    const unconfirmed = error instanceof SmtpDeliveryUnconfirmedError || options?.signal?.aborted
    if (unconfirmed) {
      const found = await verifySentByMessageId(account, messageId).catch(() => 0)
      if (found === 1) {
        await cleanupServerDraft(account, current)
        setDraftStatus(
          current.id,
          'sent',
          'SMTP connection interrupted, but unique sent copy verified',
          messageId
        )
        return {
          messageId,
          status: 'sent',
          detail: 'Verified exactly one sent copy on the server after connection interruption'
        }
      }
      setDraftStatus(
        current.id,
        'unknown',
        'Delivery result could not be confirmed; automatic retry is blocked',
        null
      )
      return {
        messageId,
        status: 'unknown',
        detail:
          'Network interrupted before SMTP confirmation and Sent lookup did not find a unique copy. Check Sent manually before composing a new send.'
      }
    }
    setDraftStatus(current.id, 'failed', error instanceof Error ? error.message : String(error))
    throw error
  }

  await cleanupServerDraft(account, current)
  setDraftStatus(current.id, 'sent', 'SMTP accepted the message', messageId)
  return { messageId, status: 'sent', detail: 'SMTP delivery confirmed by server' }
}

export function frozenDraftHash(draft: StoredDraft): string {
  const canonical = JSON.stringify({
    accountId: draft.accountId,
    to: draft.to,
    cc: draft.cc,
    bcc: draft.bcc,
    subject: draft.subject,
    bodyText: draft.bodyText,
    bodyHtml: draft.bodyHtml,
    inReplyToMessageId: draft.inReplyToMessageId,
    revision: draft.revision,
    attachments: getDraftAttachmentRecords(draft.id).map((item) => ({
      filename: item.filename,
      mime: item.mime,
      sha256: createHash('sha256').update(item.bytes).digest('hex')
    }))
  })
  return createHash('sha256').update(canonical).digest('hex')
}

export function deliveryMessageIdFor(draftId: string, signatureHash: string): string {
  const digest = createHash('sha256')
    .update(`${draftId}\0${signatureHash}`)
    .digest('hex')
    .slice(0, 32)
  return `openmail-mcp-${digest}@openmail.local`
}

async function verifySentByMessageId(account: Account, messageId: string): Promise<number> {
  const bare = messageId.replace(/^<|>$/g, '')
  const hits = await findRemoteMessageByHeader({
    account,
    header: 'message-id',
    value: bare
  }).catch(() => [])
  const sentFolders = new Set<string>()
  try {
    const mailboxes = await listRemoteMailboxes(account)
    for (const entry of mailboxes) {
      if (
        entry.specialUse === '\\Sent' ||
        entry.flags.includes('\\Sent') ||
        /sent|已发送/i.test(entry.path)
      ) {
        sentFolders.add(entry.path)
      }
    }
  } catch {
    // Fall back to non-draft non-trash matches below.
  }
  const relevant = hits.filter(
    (hit) => sentFolders.has(hit.path) || !/draft|草稿|trash|deleted/i.test(hit.path)
  )
  return relevant.reduce((sum, item) => sum + item.matches, 0)
}

async function cleanupServerDraft(account: Account, draft: StoredDraft): Promise<void> {
  if (!draft.serverDraftPath || draft.serverDraftUid === null) return
  try {
    const removed = await deleteRemoteDraft({
      account,
      path: draft.serverDraftPath,
      uid: draft.serverDraftUid,
      uidValidity: draft.serverDraftUidValidity
    })
    if (removed) {
      clearDraftServerLocationIfMatches(draft.id, {
        path: draft.serverDraftPath,
        uid: draft.serverDraftUid,
        uidValidity: draft.serverDraftUidValidity
      })
      return
    }
  } catch {
    // Cleanup failure must never move messages into INBOX or block a confirmed send.
  }
  recordDraftStatusDetail(draft.id, 'Sent; server Drafts copy could not be removed automatically')
}

export function newDeliveryNonce(): string {
  return randomUUID()
}
