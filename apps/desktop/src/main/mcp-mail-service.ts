import { createHash } from 'node:crypto'
import type { McpMailScope } from '../shared/mcp'
import {
  type Account,
  type MessageFolder,
  type MessageWithBody,
  nativeMailboxPath
} from '../shared/settings'
import { getPassword } from './accounts-store'
import {
  getAttachmentContent,
  listMessageAttachments,
  type MessageAttachmentInfo
} from './attachment-store'
import { getDb } from './db'
import { upsertFolderMessages } from './folder-store'
import {
  changeRemoteFlags,
  fetchRemoteMessage,
  findRemoteMessageByHeader,
  getRemoteMailboxStatuses,
  listRemoteMailboxes,
  mailboxFolderId,
  moveRemoteMessage,
  remoteMailboxForFolder,
  resolveRemotePath,
  serverMessageExists
} from './imap-extra'
import { isFolderInScope } from './mcp-scope'
import { type getMessage, getSyncState, upsertMessages } from './messages-store'
import { upsertNativeMailboxMessages } from './native-mailbox-store'
import { isLikelySensitive } from './verification'

export type MessageRefInput = {
  accountId: string
  folder: string
  uidValidity: number
  uid: number
  expectedMessageId?: string | null
  expectedRevision?: string
}

export function contentVersion(value: {
  messageId: string | null
  subject: string | null
  bodyText?: string | null
  flags: string[]
  categoryId?: string | null
  aiSummary?: string | null
  aiPriority?: string | null
  aiNeedsReply?: boolean | null
  completedAt?: number | null
}): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        messageId: value.messageId,
        subject: value.subject,
        flags: [...value.flags].sort(),
        categoryId: value.categoryId ?? null,
        aiSummary: value.aiSummary ?? null,
        aiPriority: value.aiPriority ?? null,
        aiNeedsReply: value.aiNeedsReply ?? null,
        completedAt: value.completedAt ?? null
      })
    )
    .digest('hex')
    .slice(0, 16)
}

export function assertFolderInScope(
  scope: McpMailScope,
  accountId: string,
  folder: string,
  alias?: string | null
): void {
  if (!scope.accountIds.includes(accountId)) {
    throw new Error('Account is outside this client grant')
  }
  if (!isFolderInScope(scope, accountId, folder, alias)) {
    throw new Error('Folder is outside this client grant')
  }
}

export function findCachedExact(ref: MessageRefInput): {
  message: NonNullable<ReturnType<typeof getMessage>>
  revision: string
} | null {
  if (!Number.isInteger(ref.uid) || ref.uid <= 0) throw new Error('uid must be a positive integer')
  if (!Number.isInteger(ref.uidValidity) || ref.uidValidity < 0) {
    throw new Error('uidValidity must be a non-negative integer')
  }
  // Always query exact (account_id, uid_validity, uid) and folder identity.
  // messages-store's getMessage() resolves by highest uid_validity, so do not trust it here.
  const db = getDb()
  let row: Record<string, unknown> | undefined
  if (ref.folder === 'inbox') {
    row = db
      .prepare(
        'SELECT * FROM messages_effective WHERE account_id = ? AND uid_validity = ? AND uid = ?'
      )
      .get(ref.accountId, ref.uidValidity, ref.uid) as Record<string, unknown> | undefined
  } else if (ref.folder === 'sent' || ref.folder === 'drafts') {
    row = db
      .prepare(
        'SELECT * FROM folder_messages WHERE account_id = ? AND folder = ? AND uid_validity = ? AND uid = ?'
      )
      .get(ref.accountId, ref.folder, ref.uidValidity, ref.uid) as
      | Record<string, unknown>
      | undefined
  } else {
    const mailboxPath = nativeMailboxPath(ref.folder as MessageFolder)
    if (!mailboxPath) return null
    row = db
      .prepare(
        'SELECT * FROM native_mailbox_messages WHERE account_id = ? AND mailbox_path = ? AND uid_validity = ? AND uid = ?'
      )
      .get(ref.accountId, mailboxPath, ref.uidValidity, ref.uid) as
      | Record<string, unknown>
      | undefined
  }
  if (!row) return null
  const message = rowToExactMessage(db, row, ref.folder)
  if (
    ref.expectedMessageId &&
    (message.messageId?.replace(/^<|>$/g, '') ?? null) !==
      ref.expectedMessageId.replace(/^<|>$/g, '').trim()
  ) {
    return null
  }
  return { message, revision: contentVersion(message) }
}

function parseJsonArray<T>(raw: unknown, fallback: T): T {
  try {
    const parsed = JSON.parse(String(raw ?? ''))
    return Array.isArray(parsed) ? (parsed as T) : fallback
  } catch {
    return fallback
  }
}

function rowToExactMessage(
  db: ReturnType<typeof getDb>,
  row: Record<string, unknown>,
  folder: string
): NonNullable<ReturnType<typeof getMessage>> {
  const priorityRaw = row.effective_ai_priority ?? row.ai_priority ?? null
  const priority =
    priorityRaw === 'high' || priorityRaw === 'normal' || priorityRaw === 'low' ? priorityRaw : null
  const needsReply = row.ai_needs_reply === 1 ? true : row.ai_needs_reply === 0 ? false : null
  const inlineTable =
    folder === 'inbox'
      ? 'inline_attachments'
      : folder === 'sent' || folder === 'drafts'
        ? 'folder_inline_attachments'
        : 'native_mailbox_inline_attachments'
  const inlineScope =
    folder === 'inbox'
      ? db
          .prepare(
            `SELECT content_id, mime, bytes FROM ${inlineTable} WHERE account_id = ? AND uid_validity = ? AND uid = ?`
          )
          .all(row.account_id, row.uid_validity, row.uid)
      : folder === 'sent' || folder === 'drafts'
        ? db
            .prepare(
              `SELECT content_id, mime, bytes FROM ${inlineTable} WHERE account_id = ? AND folder = ? AND uid_validity = ? AND uid = ?`
            )
            .all(row.account_id, folder, row.uid_validity, row.uid)
        : db
            .prepare(
              `SELECT content_id, mime, bytes FROM ${inlineTable} WHERE account_id = ? AND mailbox_path = ? AND uid_validity = ? AND uid = ?`
            )
            .all(row.account_id, folder.slice('mailbox:'.length), row.uid_validity, row.uid)
  return {
    accountId: String(row.account_id),
    folder: folder as MessageFolder,
    uidValidity: Number(row.uid_validity),
    uid: Number(row.uid),
    messageId: (row.message_id as string | null) ?? null,
    subject: (row.subject as string | null) ?? null,
    from: row.from_address
      ? { name: (row.from_name as string | null) ?? null, address: String(row.from_address) }
      : null,
    to: parseJsonArray(row.to_json, []),
    cc: parseJsonArray(row.cc_json, []),
    date: Number(row.date_ms ?? 0),
    flags: parseJsonArray(row.flags_json, []),
    seen: Number(row.seen ?? 0) === 1,
    flagged: Number(row.flagged ?? 0) === 1,
    isVerification: Number(row.is_verification ?? 0) === 1,
    verificationCode: null,
    snippet: (row.snippet as string | null) ?? null,
    categoryId: (row.category_id as string | null) ?? null,
    aiSummary: (row.ai_summary as string | null) ?? null,
    aiPriority: priority,
    aiNeedsReply: needsReply,
    categorizedAt: (row.categorized_at as number | null) ?? null,
    archivedAt: (row.archived_at_ms as number | null) ?? null,
    completedAt:
      (row.completed_at_ms as number | null) ??
      (row.effective_completed_at as number | null) ??
      null,
    inReplyTo: (row.in_reply_to as string | null) ?? null,
    threadKey: (row.thread_key as string | null) ?? null,
    bodyText: (row.body_text as string | null) ?? null,
    bodyHtml: (row.body_html as string | null) ?? null,
    inlineAttachments: (inlineScope as { content_id: string; mime: string; bytes: Buffer }[]).map(
      (attachment) => ({
        contentId: attachment.content_id,
        mime: attachment.mime,
        dataBase64: attachment.bytes.toString('base64')
      })
    )
  } as NonNullable<ReturnType<typeof getMessage>>
}

function publicMessageShape(
  message: MessageWithBody,
  options: { includeBody: boolean; includeHtml: boolean; bodyOverride?: string | null }
): MessageWithBody {
  return {
    ...message,
    verificationCode: null,
    bodyText: options.includeBody ? (options.bodyOverride ?? null) : null,
    bodyHtml: options.includeBody && options.includeHtml ? (message.bodyHtml ?? null) : null,
    inlineAttachments:
      options.includeBody && options.includeHtml ? (message.inlineAttachments ?? []) : []
  } as NonNullable<ReturnType<typeof getMessage>>
}

export async function readMailMessage(params: {
  account: Account
  scope: McpMailScope
  ref: MessageRefInput
  source?: 'cached' | 'server'
  includeHtml?: boolean
  offset?: number
  maxChars?: number
  revealSensitive?: boolean
  signal?: AbortSignal
}): Promise<{
  source: 'cache' | 'server'
  message: NonNullable<ReturnType<typeof getMessage>>
  bodyText: string | null
  bodyHtml: string | null
  totalChars: number
  offset: number
  nextOffset: number | null
  truncated: boolean
  revision: string
  sensitive: boolean
  redacted: boolean
  attachments: MessageAttachmentInfo[]
  openTarget: {
    kind: 'message'
    accountId: string
    folder: string
    uid: number
    uidValidity: number
  }
}> {
  assertFolderInScope(params.scope, params.ref.accountId, params.ref.folder)
  let local =
    params.source === undefined || params.source === 'cached' ? findCachedExact(params.ref) : null
  let source: 'cache' | 'server' = 'cache'
  const canUseLocal =
    local &&
    params.source !== 'server' &&
    Boolean(local.message.bodyText || params.source === 'cached') &&
    (!params.ref.expectedRevision || local.revision === params.ref.expectedRevision)
  if (!canUseLocal) {
    if (params.source === 'cached') {
      throw new Error(
        'Message body is not in local cache; use source="auto" or "server" to fetch read-only'
      )
    }
    const fetched = await fetchRemoteMessage(
      {
        account: params.account,
        folder: params.ref.folder,
        uidValidity: params.ref.uidValidity,
        uid: params.ref.uid,
        expectedMessageId: params.ref.expectedMessageId
      },
      params.signal
    )
    if (!fetched) {
      throw new Error(
        'Message was not found at this folder, UID, and UIDVALIDITY (it may have moved)'
      )
    }
    cacheFetchedMessage(params.account, params.ref.folder, params.ref.uidValidity, fetched.parsed)
    local = findCachedExact(params.ref)
    source = 'server'
    if (!local) throw new Error('Fetched message could not be cached under its original folder')
  }
  if (!local) throw new Error('Message is unavailable')
  const { message, revision } = local
  const sensitive =
    message.isVerification ||
    isLikelySensitive(message.subject, `${message.snippet ?? ''} ${message.bodyText ?? ''}`)
  if (sensitive && params.revealSensitive !== true) {
    return {
      source,
      message: publicMessageShape(
        {
          ...message,
          subject: '[Protected sensitive message]',
          from: null,
          to: [],
          cc: [],
          snippet: null,
          aiSummary: null,
          inReplyTo: null,
          threadKey: null
        },
        { includeBody: false, includeHtml: false }
      ),
      bodyText: null,
      bodyHtml: null,
      totalChars: 0,
      offset: 0,
      nextOffset: null,
      truncated: false,
      revision,
      sensitive: true,
      redacted: true,
      attachments: [],
      openTarget: {
        kind: 'message',
        accountId: message.accountId,
        folder: message.folder,
        uid: message.uid,
        uidValidity: message.uidValidity
      }
    }
  }
  const rawText = message.bodyText ?? stripHtmlToText(message.bodyHtml) ?? message.snippet ?? ''
  const offset = Math.max(0, Math.min(params.offset ?? 0, rawText.length))
  const maxChars = Math.max(1000, Math.min(params.maxChars ?? 24_000, 100_000))
  const end = Math.min(rawText.length, offset + maxChars)
  const nextOffset = end < rawText.length ? end : null
  const attachments = listMessageAttachments(
    message.accountId,
    message.folder,
    message.uidValidity,
    message.uid
  )
  const slicedText = rawText.slice(offset, end)
  return {
    source,
    message: publicMessageShape(message, {
      includeBody: true,
      includeHtml: params.includeHtml === true,
      bodyOverride: slicedText
    }),
    bodyText: slicedText,
    bodyHtml: params.includeHtml ? message.bodyHtml : null,
    totalChars: rawText.length,
    offset,
    nextOffset,
    truncated: nextOffset !== null,
    revision,
    sensitive,
    redacted: false,
    attachments,
    openTarget: {
      kind: 'message',
      accountId: message.accountId,
      folder: message.folder,
      uid: message.uid,
      uidValidity: message.uidValidity
    }
  }
}

export function stripHtmlToText(html: string | null | undefined): string | null {
  if (!html) return null
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n\n')
    .trim()
}

export function cacheFetchedMessage(
  account: Account,
  folder: string,
  uidValidity: number,
  parsed: NonNullable<Awaited<ReturnType<typeof fetchRemoteMessage>>>['parsed']
): void {
  const code = extractVerificationCode(parsed.subject, parsed.bodyText || parsed.bodyHtml)
  if (folder === 'inbox') {
    upsertMessages([
      {
        accountId: account.id,
        uidValidity,
        ...parsed,
        isVerification: code !== null,
        verificationCode: code
      }
    ])
    return
  }
  if (folder === 'sent' || folder === 'drafts') {
    upsertFolderMessages([{ accountId: account.id, folder, uidValidity, ...parsed }])
    return
  }
  upsertNativeMailboxMessages([
    {
      accountId: account.id,
      mailboxPath: folder.slice('mailbox:'.length),
      uidValidity,
      ...parsed
    }
  ])
}

import { extractVerificationCode } from './verification'

export async function fetchAndCacheExact(params: {
  account: Account
  scope: McpMailScope
  ref: MessageRefInput
  signal?: AbortSignal
}): Promise<MessageRefInput & { messageId: string | null; folder: string }> {
  assertFolderInScope(params.scope, params.ref.accountId, params.ref.folder)
  const fetched = await fetchRemoteMessage(
    {
      account: params.account,
      folder: params.ref.folder,
      uidValidity: params.ref.uidValidity,
      uid: params.ref.uid,
      expectedMessageId: params.ref.expectedMessageId
    },
    params.signal
  )
  if (!fetched) throw new Error('Message was not found at this location on the server')
  cacheFetchedMessage(params.account, params.ref.folder, params.ref.uidValidity, fetched.parsed)
  return {
    ...params.ref,
    messageId: fetched.parsed.messageId?.replace(/^<|>$/g, '') ?? null,
    folder: params.ref.folder
  }
}

export async function getMailAttachment(params: {
  account: Account
  scope: McpMailScope
  ref: MessageRefInput
  attachmentId: string
  offset?: number
  length?: number
  signal?: AbortSignal
}): Promise<{
  attachment: MessageAttachmentInfo
  offset: number
  nextOffset: number | null
  totalBytes: number
  contentBase64: string
}> {
  assertFolderInScope(params.scope, params.ref.accountId, params.ref.folder)
  let found = getAttachmentContent(
    params.ref.accountId,
    params.ref.folder,
    params.ref.uidValidity,
    params.ref.uid,
    params.attachmentId
  )
  if (!found?.bytes) {
    // Lazy-fetch full MIME once to populate attachment bytes, without changing any flag or state.
    const fetched = await fetchRemoteMessage(
      {
        account: params.account,
        folder: params.ref.folder,
        uidValidity: params.ref.uidValidity,
        uid: params.ref.uid,
        expectedMessageId: params.ref.expectedMessageId
      },
      params.signal
    )
    if (!fetched) throw new Error('Message is no longer available on the server')
    cacheFetchedMessage(params.account, params.ref.folder, params.ref.uidValidity, fetched.parsed)
    found = getAttachmentContent(
      params.ref.accountId,
      params.ref.folder,
      params.ref.uidValidity,
      params.ref.uid,
      params.attachmentId
    )
  }
  if (!found?.bytes) {
    throw new Error('Attachment is not available on this server or its metadata was not stored')
  }
  const totalBytes = found.bytes.length
  const offset = Math.max(0, Math.min(params.offset ?? 0, totalBytes))
  const length = Math.max(1, Math.min(params.length ?? 512 * 1024, 4 * 1024 * 1024))
  const slice = found.bytes.subarray(offset, Math.min(totalBytes, offset + length))
  const nextOffset = offset + slice.length < totalBytes ? offset + slice.length : null
  return {
    attachment: { ...found.info, size: totalBytes, available: true },
    offset,
    nextOffset,
    totalBytes,
    contentBase64: slice.toString('base64')
  }
}

export type ThreadParticipant = {
  message: NonNullable<ReturnType<typeof getMessage>>
  position: MessageRefInput & { revision: string }
  redacted: boolean
}

export async function readScopedThread(params: {
  accounts: Account[]
  scope: McpMailScope
  anchor: MessageRefInput
  includeBodies?: boolean
  revealSensitive?: boolean
  signal?: AbortSignal
}): Promise<{
  threadKey: string | null
  items: ThreadParticipant[]
  missingEvidence: string[]
  positionsCount: number
}> {
  const first = await readMailMessage({
    account: params.accounts.find((account) => account.id === params.anchor.accountId) as Account,
    scope: params.scope,
    ref: params.anchor,
    source: 'cached',
    revealSensitive: params.revealSensitive === true,
    includeHtml: false,
    signal: params.signal
  })
  if (first.redacted) {
    return {
      threadKey: null,
      items: [
        {
          message: first.message,
          position: { ...params.anchor, revision: first.revision },
          redacted: true
        }
      ],
      missingEvidence: [
        'Anchor message is protected sensitive content; thread context withheld until read.sensitive is approved.'
      ],
      positionsCount: 1
    }
  }
  const keys = [first.message.threadKey, first.message.messageId, first.message.inReplyTo]
    .filter((value): value is string => Boolean(value))
    .map((value) => value.replace(/^<|>$/g, ''))
  const missingEvidence: string[] = []
  const byRef = new Map<string, ThreadParticipant>()
  const db = getDb()
  for (const account of params.accounts) {
    params.signal?.throwIfAborted()
    const rows = keys.length
      ? (db
          .prepare(
            `SELECT account_id, uid_validity, uid FROM (
               SELECT account_id, uid_validity, uid FROM messages WHERE account_id = ? AND (thread_key IN (${keys.map(() => '?').join(',')}) OR message_id IN (${keys.map(() => '?').join(',')}))
               UNION
               SELECT account_id, uid_validity, uid FROM folder_messages WHERE account_id = ? AND (thread_key IN (${keys.map(() => '?').join(',')}) OR message_id IN (${keys.map(() => '?').join(',')}))
               UNION
               SELECT account_id, uid_validity, uid FROM native_mailbox_messages WHERE account_id = ? AND (thread_key IN (${keys.map(() => '?').join(',')}) OR message_id IN (${keys.map(() => '?').join(',')}))
             )`
          )
          .all(
            account.id,
            ...keys,
            ...keys,
            account.id,
            ...keys,
            ...keys,
            account.id,
            ...keys,
            ...keys
          ) as { account_id: string; uid_validity: number; uid: number }[])
      : []
    for (const row of rows) {
      for (const folder of ['inbox', 'sent', 'drafts']) {
        const found = findCachedExact({
          accountId: row.account_id,
          folder,
          uid: row.uid,
          uidValidity: row.uid_validity
        })
        const message = found?.message
        if (!message) continue
        if (!assertScopedFolderSafe(params.scope, message.accountId, message.folder)) continue
        addThreadItem(
          byRef,
          message,
          params.revealSensitive === true,
          params.includeBodies === true
        )
      }
      const nativeRows = db
        .prepare(
          'SELECT mailbox_path FROM native_mailbox_messages WHERE account_id = ? AND uid = ? AND uid_validity = ?'
        )
        .all(row.account_id, row.uid, row.uid_validity) as { mailbox_path: string }[]
      for (const nativeRow of nativeRows) {
        const folder = `mailbox:${nativeRow.mailbox_path}`
        if (!assertScopedFolderSafe(params.scope, row.account_id, folder)) continue
        const message = findCachedExact({
          accountId: row.account_id,
          folder,
          uid: row.uid,
          uidValidity: row.uid_validity
        })?.message
        if (message)
          addThreadItem(
            byRef,
            message,
            params.revealSensitive === true,
            params.includeBodies === true
          )
      }
    }

    // Cross-check Sent and Drafts on the server for replies to the anchor Message-Id.
    const bareAnchorId = first.message.messageId?.replace(/^<|>$/g, '')
    if (bareAnchorId) {
      try {
        const remoteFolders = await listRemoteMailboxes(account)
        const targets = remoteFolders
          .map((entry) => ({ path: entry.path, folder: mailboxFolderId(entry) }))
          .filter((entry) => assertScopedFolderSafe(params.scope, account.id, entry.folder))
        for (const target of targets.slice(0, 25)) {
          const refs = await findThreadRefsRemote(account, target.path, target.folder, bareAnchorId)
          for (const ref of refs) {
            const key = `${ref.accountId}|${ref.folder}|${ref.uidValidity}|${ref.uid}`
            if (byRef.has(key)) continue
            const local = findCachedExact(ref)
            if (local) {
              addThreadItem(
                byRef,
                local.message,
                params.revealSensitive === true,
                params.includeBodies === true
              )
            } else if (params.includeBodies) {
              const body = await readMailMessage({
                account,
                scope: params.scope,
                ref,
                source: 'server',
                revealSensitive: params.revealSensitive === true,
                signal: params.signal
              })
              if (body.redacted) {
                byRef.set(key, {
                  message: body.message,
                  position: { ...ref, revision: body.revision },
                  redacted: true
                })
              } else {
                addThreadItem(byRef, body.message, params.revealSensitive === true, true)
              }
            } else {
              missingEvidence.push(
                `Found related message in ${target.folder} (uid ${ref.uid}); fetch with includeBodies=true to read`
              )
              byRef.set(key, {
                message: {
                  accountId: ref.accountId,
                  folder: ref.folder as MessageFolder,
                  uid: ref.uid,
                  uidValidity: ref.uidValidity,
                  messageId: null,
                  subject: '[Related message on server; body not fetched yet]',
                  from: null,
                  to: [],
                  cc: [],
                  date: 0,
                  flags: [],
                  seen: true,
                  flagged: false,
                  snippet: null,
                  isVerification: false,
                  verificationCode: null,
                  categoryId: null,
                  aiSummary: null,
                  aiPriority: null,
                  aiNeedsReply: null,
                  categorizedAt: null,
                  archivedAt: null,
                  completedAt: null,
                  inReplyTo: null,
                  threadKey: first.message.threadKey,
                  bodyText: null,
                  bodyHtml: null,
                  inlineAttachments: []
                },
                position: { ...ref, revision: 'remote-unfetched' },
                redacted: false
              })
            }
          }
        }
      } catch (error) {
        missingEvidence.push(`Server reply cross-check incomplete for one folder: ${String(error)}`)
      }
    }
  }
  const items = [...byRef.values()].sort((a, b) => a.message.date - b.message.date)
  return {
    threadKey: first.message.threadKey,
    items,
    missingEvidence,
    positionsCount: items.length
  }
}

import { connectImapClient, makeClient } from './imap-sync'

async function findThreadRefsRemote(
  account: Account,
  mailboxPath: string,
  folder: string,
  bareId: string
): Promise<MessageRefInput[]> {
  const password =
    (await getPassword(account.id, 'mail')) ?? (await getPassword(account.id, 'mailUpdate'))
  if (!password) return []
  const client = makeClient(account, password)
  try {
    await connectImapClient(client, account, 'mailNetwork')
    const opened = await client.mailboxOpen(mailboxPath, { readOnly: true })
    const uids = await client.search(
      {
        or: [
          { header: { 'message-id': bareId } },
          { header: { 'in-reply-to': bareId } },
          { header: { references: bareId } }
        ]
      },
      { uid: true }
    )
    if (!Array.isArray(uids)) return []
    const refs: MessageRefInput[] = []
    for (let start = 0; start < uids.length; start += 100) {
      for await (const raw of client.fetch(
        uids.slice(start, start + 100),
        { uid: true, envelope: true },
        { uid: true }
      )) {
        if (!raw) continue
        refs.push({
          accountId: account.id,
          folder,
          uidValidity: Number(opened.uidValidity),
          uid: Number(raw.uid),
          expectedMessageId: raw.envelope?.messageId ?? null
        })
      }
    }
    return refs
  } finally {
    try {
      await client.logout()
    } catch {
      client.close()
    }
  }
}

function assertScopedFolderSafe(scope: McpMailScope, accountId: string, folder: string): boolean {
  try {
    assertFolderInScope(scope, accountId, folder)
    return true
  } catch {
    return false
  }
}

function addThreadItem(
  map: Map<string, ThreadParticipant>,
  message: NonNullable<ReturnType<typeof getMessage>>,
  revealSensitive: boolean,
  includeBody: boolean
): void {
  const sensitive =
    message.isVerification ||
    isLikelySensitive(message.subject, `${message.snippet ?? ''} ${message.bodyText ?? ''}`)
  const redacted = sensitive && !revealSensitive
  const key = `${message.accountId}|${message.folder}|${message.uidValidity}|${message.uid}`
  map.set(key, {
    message: redacted
      ? publicMessageShape(
          {
            ...message,
            subject: '[Protected sensitive message]',
            from: null,
            to: [],
            cc: [],
            snippet: null,
            aiSummary: null,
            inReplyTo: null,
            threadKey: null
          },
          { includeBody: false, includeHtml: false }
        )
      : includeBody
        ? publicMessageShape(message, { includeBody: true, includeHtml: false })
        : publicMessageShape(message, { includeBody: false, includeHtml: false }),
    position: {
      accountId: message.accountId,
      folder: message.folder,
      uid: message.uid,
      uidValidity: message.uidValidity,
      expectedMessageId: message.messageId,
      revision: contentVersion(message)
    },
    redacted
  })
}

export type LocalMailPatch = {
  seen?: boolean
  flagged?: boolean
  categoryId?: string | null
  priority?: 'high' | 'normal' | 'low' | null
  needsReply?: boolean | null
  summary?: string | null
  completed?: boolean
  archiveLocal?: boolean
}

export function applyExactLocalMailPatch(
  _account: Account,
  scope: McpMailScope,
  ref: MessageRefInput,
  patch: LocalMailPatch,
  options?: { skipIfChanged?: boolean }
): {
  ok: boolean
  status: 'applied' | 'skipped_conflict' | 'not_found'
  reason?: string
  before?: Record<string, unknown> | null
  after?: Record<string, unknown> | null
  ref: MessageRefInput
} {
  assertFolderInScope(scope, ref.accountId, ref.folder)
  const isInbox = ref.folder === 'inbox'
  if (
    !isInbox &&
    (patch.categoryId !== undefined ||
      patch.priority !== undefined ||
      patch.needsReply !== undefined ||
      patch.completed !== undefined ||
      patch.archiveLocal !== undefined ||
      patch.summary !== undefined)
  ) {
    throw new Error(
      'Categories, priority, completion and inbox archive flags apply only to canonical INBOX items'
    )
  }
  const local = findCachedExact(ref)
  if (!local)
    return {
      ok: false,
      status: 'not_found',
      reason: 'Message location or UIDVALIDITY is not in cache',
      ref
    }
  const { revision } = local
  if (ref.expectedRevision && ref.expectedRevision !== revision) {
    if (options?.skipIfChanged !== false) {
      return { ok: false, status: 'skipped_conflict', reason: 'Message changed since preview', ref }
    }
    throw new Error('Message changed since preview')
  }

  const db = getDb()
  const snapshotBefore = snapshotLocalMail(db, ref.accountId, ref.uidValidity, ref.uid, ref.folder)
  db.transaction(() => {
    if (patch.seen !== undefined) {
      updateExactSeen(db, ref, patch.seen)
    }
    if (patch.flagged !== undefined) {
      updateExactFlagged(db, ref, patch.flagged)
    }
    if (isInbox) {
      if (patch.categoryId !== undefined) {
        db.prepare(
          'UPDATE messages SET category_id = ?, categorized_at = ? WHERE account_id = ? AND uid_validity = ? AND uid = ?'
        ).run(patch.categoryId, Date.now(), ref.accountId, ref.uidValidity, ref.uid)
      }
      if (patch.priority !== undefined || patch.needsReply !== undefined) {
        if (patch.needsReply !== undefined && patch.priority === undefined) {
          db.prepare(
            'UPDATE messages SET ai_needs_reply = ?, categorized_at = ? WHERE account_id = ? AND uid_validity = ? AND uid = ?'
          ).run(
            patch.needsReply === null ? null : patch.needsReply ? 1 : 0,
            Date.now(),
            ref.accountId,
            ref.uidValidity,
            ref.uid
          )
        }
        if (patch.priority !== undefined) {
          db.prepare(
            "UPDATE messages SET ai_priority = CASE WHEN is_verification = 1 AND ? = 'high' THEN NULL ELSE ? END WHERE account_id = ? AND uid_validity = ? AND uid = ?"
          ).run(patch.priority, patch.priority, ref.accountId, ref.uidValidity, ref.uid)
        }
      }
      if (patch.summary !== undefined) {
        db.prepare(
          'UPDATE messages SET ai_summary = ? WHERE account_id = ? AND uid_validity = ? AND uid = ?'
        ).run(patch.summary?.trim() || null, ref.accountId, ref.uidValidity, ref.uid)
      }
      if (patch.completed !== undefined) {
        if (patch.completed) setCompletedLocalExact(db, ref)
        else uncompleteExact(db, ref)
      }
      if (patch.archiveLocal !== undefined) {
        db.prepare(
          'UPDATE messages SET archived_at_ms = ? WHERE account_id = ? AND uid_validity = ? AND uid = ?'
        ).run(patch.archiveLocal ? Date.now() : null, ref.accountId, ref.uidValidity, ref.uid)
      }
    }
  })()
  const afterLocal = findCachedExact(ref)
  const snapshotAfter = snapshotLocalMail(db, ref.accountId, ref.uidValidity, ref.uid, ref.folder)
  return {
    ok: true,
    status: 'applied',
    before: snapshotBefore,
    after: snapshotAfter,
    ref,
    reason: afterLocal ? undefined : 'Applied locally'
  }
}

export function snapshotLocalMail(
  db: ReturnType<typeof getDb>,
  accountId: string,
  uidValidity: number,
  uid: number,
  folder: string
): Record<string, unknown> | null {
  if (folder === 'inbox') {
    const row = db
      .prepare(
        `SELECT m.*, e.completed_at_ms AS effective_completed_at
         FROM messages m LEFT JOIN messages_effective e
           ON e.account_id = m.account_id AND e.uid_validity = m.uid_validity AND e.uid = m.uid
         WHERE m.account_id = ? AND m.uid_validity = ? AND m.uid = ?`
      )
      .get(accountId, uidValidity, uid) as Record<string, unknown> | undefined
    return row ? { ...row, folder } : null
  }
  const table =
    folder === 'sent' || folder === 'drafts' ? 'folder_messages' : 'native_mailbox_messages'
  const condition = folder === 'sent' || folder === 'drafts' ? 'folder = ?' : 'mailbox_path = ?'
  const param = folder.startsWith('mailbox:') ? folder.slice('mailbox:'.length) : folder
  const row = db
    .prepare(
      `SELECT * FROM ${table} WHERE account_id = ? AND ${condition} AND uid_validity = ? AND uid = ?`
    )
    .get(accountId, param, uidValidity, uid) as Record<string, unknown> | undefined
  return row ? { ...row, folder } : null
}

export function restoreLocalMailSnapshots(snapshots: (Record<string, unknown> | null)[]): {
  restored: number
  skipped: number
} {
  let restored = 0
  let skipped = 0
  const db = getDb()
  db.transaction(() => {
    for (const snapshot of snapshots) {
      if (!snapshot) continue
      const accountId = String(snapshot.account_id)
      const uidValidity = Number(snapshot.uid_validity)
      const uid = Number(snapshot.uid)
      const folder = String(snapshot.folder)
      const current = snapshotLocalMail(db, accountId, uidValidity, uid, folder)
      const appliedState =
        snapshot.afterState && typeof snapshot.afterState === 'object'
          ? (snapshot.afterState as Record<string, unknown>)
          : null
      if (!current) {
        skipped += 1
        continue
      }
      if (appliedState) {
        if (contentVersionFromRow(current) !== contentVersionFromRow(appliedState)) {
          skipped += 1
          continue
        }
      } else if (contentVersionFromRow(current) === contentVersionFromRow(snapshot)) {
        restored += 1
        continue
      }
      const before =
        snapshot.beforeState && typeof snapshot.beforeState === 'object'
          ? (snapshot.beforeState as Record<string, unknown>)
          : snapshot
      if (folder === 'inbox') {
        db.prepare(
          `UPDATE messages SET
             category_id = ?, ai_summary = ?, ai_priority = ?, ai_needs_reply = ?, categorized_at = ?,
             archived_at_ms = ?, flags_json = ?, seen = ?, flagged = ?, snippet = ?
           WHERE account_id = ? AND uid_validity = ? AND uid = ?`
        ).run(
          before.category_id ?? null,
          before.ai_summary ?? null,
          before.ai_priority ?? null,
          before.ai_needs_reply ?? null,
          before.categorized_at ?? null,
          before.archived_at_ms ?? null,
          String(before.flags_json ?? '[]'),
          Number(before.seen ?? 0),
          Number(before.flagged ?? 0),
          before.snippet ?? null,
          accountId,
          uidValidity,
          uid
        )
        db.prepare(
          'DELETE FROM completed_messages WHERE account_id = ? AND uid_validity = ? AND uid = ?'
        ).run(accountId, uidValidity, uid)
        if (before.effective_completed_at) {
          setCompletedLocalExact(
            db,
            { accountId, folder, uidValidity, uid },
            Number(before.effective_completed_at)
          )
        }
      } else {
        const table =
          folder === 'sent' || folder === 'drafts' ? 'folder_messages' : 'native_mailbox_messages'
        const cond = folder === 'sent' || folder === 'drafts' ? 'folder = ?' : 'mailbox_path = ?'
        const param = folder.startsWith('mailbox:') ? folder.slice('mailbox:'.length) : folder
        const setClause =
          folder === 'sent' || folder === 'drafts'
            ? 'flags_json = ?, seen = ?, flagged = ?'
            : 'flags_json = ?, seen = ?, flagged = ?'
        db.prepare(
          `UPDATE ${table} SET ${setClause}
           WHERE account_id = ? AND ${cond} AND uid_validity = ? AND uid = ?`
        ).run(
          String(before.flags_json ?? '[]'),
          Number(before.seen ?? 0),
          Number(before.flagged ?? 0),
          accountId,
          param,
          uidValidity,
          uid
        )
      }
      restored += 1
    }
  })()
  return { restored, skipped }
}

function contentVersionFromRow(row: Record<string, unknown>): string {
  return JSON.stringify([
    row.category_id ?? null,
    row.ai_summary ?? null,
    row.ai_priority ?? null,
    row.ai_needs_reply ?? null,
    row.archived_at_ms ?? null,
    row.flags_json ?? null,
    row.effective_completed_at ?? null
  ])
}

function setCompletedLocalExact(
  db: ReturnType<typeof getDb>,
  ref: MessageRefInput,
  at = Date.now()
): void {
  const row = db
    .prepare(
      'SELECT message_id, date_ms FROM messages WHERE account_id = ? AND uid_validity = ? AND uid = ?'
    )
    .get(ref.accountId, ref.uidValidity, ref.uid) as
    | { message_id: string | null; date_ms: number }
    | undefined
  if (!row) return
  db.prepare(
    `INSERT INTO completed_messages (account_id, uid_validity, uid, message_id, message_date_ms, completed_at_ms, last_seen_ms)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(account_id, uid_validity, uid) DO UPDATE SET completed_at_ms = excluded.completed_at_ms, last_seen_ms = excluded.last_seen_ms`
  ).run(ref.accountId, ref.uidValidity, ref.uid, row.message_id, row.date_ms, at, Date.now())
}

function uncompleteExact(db: ReturnType<typeof getDb>, ref: MessageRefInput): void {
  db.prepare(
    'DELETE FROM completed_messages WHERE account_id = ? AND uid_validity = ? AND uid = ?'
  ).run(ref.accountId, ref.uidValidity, ref.uid)
}

function updateExactSeen(db: ReturnType<typeof getDb>, ref: MessageRefInput, seen: boolean): void {
  const snapshot = snapshotLocalMail(db, ref.accountId, ref.uidValidity, ref.uid, ref.folder)
  if (!snapshot) return
  const flags = parseFlagsValue(snapshot.flags_json)
  const next = setFlagArray(flags, '\\Seen', seen)
  if (ref.folder === 'inbox') {
    db.prepare(
      'UPDATE messages SET flags_json = ?, seen = ? WHERE account_id = ? AND uid_validity = ? AND uid = ?'
    ).run(JSON.stringify(next), seen ? 1 : 0, ref.accountId, ref.uidValidity, ref.uid)
  } else if (ref.folder === 'sent' || ref.folder === 'drafts') {
    db.prepare(
      'UPDATE folder_messages SET flags_json = ?, seen = ? WHERE account_id = ? AND folder = ? AND uid_validity = ? AND uid = ?'
    ).run(JSON.stringify(next), seen ? 1 : 0, ref.accountId, ref.folder, ref.uidValidity, ref.uid)
  } else {
    db.prepare(
      'UPDATE native_mailbox_messages SET flags_json = ?, seen = ? WHERE account_id = ? AND mailbox_path = ? AND uid_validity = ? AND uid = ?'
    ).run(
      JSON.stringify(next),
      seen ? 1 : 0,
      ref.accountId,
      ref.folder.slice('mailbox:'.length),
      ref.uidValidity,
      ref.uid
    )
  }
}

function updateExactFlagged(
  db: ReturnType<typeof getDb>,
  ref: MessageRefInput,
  flagged: boolean
): void {
  const snapshot = snapshotLocalMail(db, ref.accountId, ref.uidValidity, ref.uid, ref.folder)
  if (!snapshot) return
  const flags = parseFlagsValue(snapshot.flags_json)
  const next = setFlagArray(flags, '\\Flagged', flagged)
  if (ref.folder === 'inbox') {
    db.prepare(
      'UPDATE messages SET flags_json = ?, flagged = ? WHERE account_id = ? AND uid_validity = ? AND uid = ?'
    ).run(JSON.stringify(next), flagged ? 1 : 0, ref.accountId, ref.uidValidity, ref.uid)
  } else if (ref.folder === 'sent' || ref.folder === 'drafts') {
    db.prepare(
      'UPDATE folder_messages SET flags_json = ?, flagged = ? WHERE account_id = ? AND folder = ? AND uid_validity = ? AND uid = ?'
    ).run(
      JSON.stringify(next),
      flagged ? 1 : 0,
      ref.accountId,
      ref.folder,
      ref.uidValidity,
      ref.uid
    )
  } else {
    db.prepare(
      'UPDATE native_mailbox_messages SET flags_json = ?, flagged = ? WHERE account_id = ? AND mailbox_path = ? AND uid_validity = ? AND uid = ?'
    ).run(
      JSON.stringify(next),
      flagged ? 1 : 0,
      ref.accountId,
      ref.folder.slice('mailbox:'.length),
      ref.uidValidity,
      ref.uid
    )
  }
}

function setFlagArray(flags: string[], flag: string, present: boolean): string[] {
  const has = flags.includes(flag)
  if (present && !has) return [...flags, flag]
  if (!present && has) return flags.filter((value) => value !== flag)
  return flags
}

function parseFlagsValue(raw: unknown): string[] {
  try {
    const parsed = JSON.parse(String(raw ?? '[]'))
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string')
      : []
  } catch {
    return []
  }
}

export type ServerActionItemResult = {
  ref: MessageRefInput
  status:
    | 'server_confirmed'
    | 'local_applied_server_pending'
    | 'failed'
    | 'unknown'
    | 'skipped_conflict'
  detail: string
  serverLocation?: { folder: string; uid: number | null; uidValidity: number | null; path: string }
}

export async function applyServerMailAction(params: {
  account: Account
  scope: McpMailScope
  action:
    | { kind: 'seen'; seen: boolean }
    | { kind: 'flagged'; flagged: boolean }
    | {
        kind: 'move'
        destination: string
        createDestination?: boolean
        removeSourceCache?: boolean
      }
    | { kind: 'archive' }
    | { kind: 'unarchive'; destination?: string }
    | { kind: 'trash' }
  refs: MessageRefInput[]
  signal?: AbortSignal
  checkAccess: () => void
}): Promise<ServerActionItemResult[]> {
  const results: ServerActionItemResult[] = []
  for (const ref of params.refs) {
    params.checkAccess()
    params.signal?.throwIfAborted()
    try {
      assertFolderInScope(params.scope, ref.accountId, ref.folder)
      const destinationFolder = resolveActionDestination(ref, params.action)
      if (params.action.kind !== 'seen' && params.action.kind !== 'flagged') {
        assertFolderInScope(params.scope, ref.accountId, destinationFolder)
      }
      const local = findCachedExact(ref)
      if (ref.expectedRevision && (!local || local.revision !== ref.expectedRevision)) {
        results.push({
          ref,
          status: 'skipped_conflict',
          detail: 'Local cached state changed after preview; nothing was written'
        })
        continue
      }
      if (params.action.kind === 'seen' || params.action.kind === 'flagged') {
        const flag = params.action.kind === 'seen' ? '\\Seen' : '\\Flagged'
        const desired = params.action.kind === 'seen' ? params.action.seen : params.action.flagged
        const response = await changeRemoteFlags(
          {
            account: params.account,
            folder: ref.folder,
            uidValidity: ref.uidValidity,
            uid: ref.uid,
            expectedMessageId: ref.expectedMessageId ?? local?.message.messageId ?? undefined,
            add: desired ? [flag] : undefined,
            remove: desired ? undefined : [flag]
          },
          params.signal
        )
        applyExactLocalMailPatch(
          params.account,
          params.scope,
          { ...ref, expectedRevision: local?.revision },
          params.action.kind === 'seen' ? { seen: desired } : { flagged: desired },
          { skipIfChanged: false }
        )
        results.push({
          ref,
          status: 'server_confirmed',
          detail: `Server flags confirmed: ${response.flags.join(' ') || '(none)'}`
        })
        continue
      }

      if (params.action.kind === 'unarchive') {
        const messageId = ref.expectedMessageId ?? local?.message.messageId
        if (!messageId) {
          results.push({
            ref,
            status: 'failed',
            detail: 'Message has no Message-Id for unarchive lookup'
          })
          continue
        }
        const move = await moveRemoteMessage(
          {
            account: params.account,
            folder: ref.folder,
            uidValidity: ref.uidValidity,
            uid: ref.uid,
            expectedMessageId: messageId,
            destination: destinationFolder,
            createDestination: false
          },
          params.signal
        )
        getDb()
          .prepare(
            'UPDATE messages SET archived_at_ms = NULL WHERE account_id = ? AND uid_validity = ? AND uid = ?'
          )
          .run(ref.accountId, ref.uidValidity, ref.uid)
        results.push({
          ref,
          status: 'server_confirmed',
          detail: 'Server MOVE confirmed',
          serverLocation: {
            folder: move.destinationFolder,
            uid: move.destinationUid,
            uidValidity: move.destinationUidValidity,
            path: move.destinationPath
          }
        })
        continue
      }

      let response: Awaited<ReturnType<typeof moveRemoteMessage>>
      try {
        response = await moveRemoteMessage(
          {
            account: params.account,
            folder: ref.folder,
            uidValidity: ref.uidValidity,
            uid: ref.uid,
            expectedMessageId: ref.expectedMessageId ?? local?.message.messageId ?? undefined,
            destination: destinationFolder,
            createDestination:
              params.action.kind === 'move' ? params.action.createDestination : false
          },
          params.signal
        )
      } catch (error) {
        const code = (error as { code?: string; command?: string } | null)?.code ?? ''
        const command = (error as { command?: string } | null)?.command ?? ''
        if (
          ['ETIMEDOUT', 'ECONNRESET', 'EPIPE', 'ESOCKET', 'ECONNECTION'].includes(code) ||
          command === 'MOVE'
        ) {
          let verified: {
            folder: string
            uid: number | null
            uidValidity: number | null
            path: string
          } | null = null
          const messageId = ref.expectedMessageId ?? local?.message.messageId
          if (messageId) {
            try {
              const hits = await findRemoteMessageByHeader({
                account: params.account,
                folder: destinationFolder,
                header: 'message-id',
                value: messageId
              })
              if (hits.length === 1) {
                verified = {
                  folder: destinationFolder,
                  uid: hits[0].uid,
                  uidValidity: hits[0].uidValidity,
                  path: hits[0].path
                }
              }
            } catch {
              // Leave status unknown when verification fails.
            }
          }
          results.push({
            ref,
            status: verified ? 'server_confirmed' : 'unknown',
            detail: verified
              ? 'Connection dropped during MOVE; verified exactly one copy in destination'
              : 'Connection dropped during MOVE; verify destination manually before retrying',
            serverLocation: verified ?? undefined
          })
          continue
        }
        results.push({
          ref,
          status: 'failed',
          detail: error instanceof Error ? error.message : String(error)
        })
        continue
      }

      // Server confirmed MOVE: keep source cache row but stamp archived where relevant, so undo can locate by Message-Id.
      if (
        ref.folder === 'inbox' &&
        (params.action.kind === 'archive' ||
          params.action.kind === 'move' ||
          params.action.kind === 'trash')
      ) {
        getDb()
          .prepare(
            'UPDATE messages SET archived_at_ms = ? WHERE account_id = ? AND uid_validity = ? AND uid = ?'
          )
          .run(Date.now(), ref.accountId, ref.uidValidity, ref.uid)
      }
      results.push({
        ref,
        status: 'server_confirmed',
        detail: 'Server MOVE confirmed',
        serverLocation: {
          folder: response.destinationFolder,
          uid: response.destinationUid,
          uidValidity: response.destinationUidValidity,
          path: response.destinationPath
        }
      })
    } catch (error) {
      params.checkAccess()
      results.push({
        ref,
        status: 'failed',
        detail: error instanceof Error ? error.message : String(error)
      })
    }
  }
  return results
}

function resolveActionDestination(
  ref: MessageRefInput,
  action: Parameters<typeof applyServerMailAction>[0]['action']
): string {
  if (action.kind === 'move') return action.destination
  if (action.kind === 'archive') return 'archive'
  if (action.kind === 'trash') return 'trash'
  if (action.kind === 'unarchive') return action.destination ?? 'inbox'
  return ref.folder
}

export async function undoServerMoves(params: {
  account: Account
  scope: McpMailScope
  moves: { originalRef: MessageRefInput; location?: ServerActionItemResult['serverLocation'] }[]
  signal?: AbortSignal
  checkAccess: () => void
}): Promise<{ ok: number; failed: string[] }> {
  let ok = 0
  const failed: string[] = []
  for (const entry of params.moves) {
    params.checkAccess()
    const messageId = entry.originalRef.expectedMessageId
    if (!messageId || !entry.location) {
      failed.push('Missing Message-Id or destination location for undo')
      continue
    }
    const destinationUid = entry.location.uid
    const destinationUidValidity = entry.location.uidValidity
    try {
      if (destinationUid === null || destinationUidValidity === null) {
        throw new Error('Destination UID was not resolved; run search to re-locate the message')
      }
      await moveRemoteMessage(
        {
          account: params.account,
          folder: entry.location.folder,
          uidValidity: destinationUidValidity,
          uid: destinationUid,
          expectedMessageId: messageId,
          destination: entry.originalRef.folder,
          createDestination: false
        },
        params.signal
      )
      // Local cache restoration (archived_at_ms, flags, etc.) is handled by restoreLocalMailSnapshots
      // with revision guards. Mutating it here would make that guard think the user edited the row.
      ok += 1
    } catch (error) {
      failed.push(error instanceof Error ? error.message : String(error))
    }
  }
  return { ok, failed }
}

export async function listFolderInventory(params: {
  account: Account
  scope: McpMailScope
  refresh?: boolean
}): Promise<
  {
    folder: string
    path: string
    name: string
    parentPath: string
    delimiter: string
    specialUse: string | null
    unread: number | null
    total: number | null
    cachedCount: number
    lastSyncAt: number | null
    uidValidity: number | null
    error: string | null
    scopeAllowed: boolean
  }[]
> {
  if (!params.scope.accountIds.includes(params.account.id)) return []
  const remote = await listRemoteMailboxes(params.account)
  const statuses = await getRemoteMailboxStatuses(
    params.account,
    remote.map((entry) => entry.path)
  ).catch(() => [])
  const db = getDb()
  const canonicalSync = getSyncState(params.account.id)
  return remote.map((entry) => {
    const folder = mailboxFolderId(entry)
    const status = statuses.find((item) => item.path === entry.path)
    const allowed = isFolderInScope(params.scope, params.account.id, folder, entry.path)
    const countRow = (
      folder === 'inbox'
        ? db
            .prepare('SELECT COUNT(*) AS n FROM messages WHERE account_id = ?')
            .get(params.account.id)
        : folder === 'sent' || folder === 'drafts'
          ? db
              .prepare(
                'SELECT COUNT(*) AS n FROM folder_messages WHERE account_id = ? AND folder = ?'
              )
              .get(params.account.id, folder)
          : db
              .prepare(
                'SELECT COUNT(*) AS n FROM native_mailbox_messages WHERE account_id = ? AND mailbox_path = ?'
              )
              .get(params.account.id, entry.path)
    ) as { n: number }
    const cachedCount = Number(countRow.n)
    const lastSyncAt =
      folder === 'inbox'
        ? canonicalSync.lastSyncMs
        : folder === 'sent' || folder === 'drafts'
          ? ((
              db
                .prepare(
                  'SELECT last_sync_ms FROM folder_sync_state WHERE account_id = ? AND folder = ?'
                )
                .get(params.account.id, folder) as { last_sync_ms: number | null } | undefined
            )?.last_sync_ms ?? null)
          : ((
              db
                .prepare(
                  'SELECT last_sync_ms FROM native_mailbox_sync_state WHERE account_id = ? AND mailbox_path = ?'
                )
                .get(params.account.id, entry.path) as { last_sync_ms: number | null } | undefined
            )?.last_sync_ms ?? null)
    return {
      folder,
      path: entry.path,
      name: entry.name,
      parentPath: entry.parentPath,
      delimiter: entry.delimiter,
      specialUse: entry.specialUse,
      unread: allowed ? (status?.unseen ?? null) : null,
      total: allowed ? (status?.exists ?? null) : null,
      cachedCount: allowed ? cachedCount : 0,
      lastSyncAt: allowed ? lastSyncAt : null,
      uidValidity: status?.uidValidity ?? null,
      error: status?.error ?? null,
      scopeAllowed: allowed
    }
  })
}

export { remoteMailboxForFolder, resolveRemotePath, serverMessageExists }
