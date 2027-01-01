import { setImmediate as yieldToMain } from 'node:timers/promises'
import { ImapFlow } from 'imapflow'
import { simpleParser } from 'mailparser'
import { i18nError } from '../shared/i18n'
import { isNewMailUid } from '../shared/mail-arrivals'
import type { PermissionCopyKey } from '../shared/permissions'
import {
  type Account,
  ARCHIVE_RETENTION_MS,
  type EmailAddress,
  type MessageFolder
} from '../shared/settings'
import { getPassword } from './accounts-store'
import { normalizeAttachments, type StoredAttachmentInput } from './attachment-store'
import { recordMessageAddresses } from './contacts-store'
import {
  type CachedFolder,
  deleteFolderMessages,
  getFolderSyncState,
  listFolderLocalUids,
  reconcileFolder,
  setFolderSyncState,
  type UpsertFolderMessage,
  updateFolderFlags,
  upsertFolderMessages
} from './folder-store'
import { imapTransport } from './mail-server'
import {
  completedAtForMessageId,
  deleteAllForAccount,
  deriveThreadKey,
  getSyncState,
  linkThread,
  listCompletedUids,
  listLocalUids,
  parseReferencesHeader,
  reconcileInbox,
  recordCompletedMapping,
  setSyncState,
  type UpsertInlineAttachment,
  type UpsertMessage,
  updateFlags,
  upsertMessages
} from './messages-store'
import {
  deleteNativeMailboxMessages,
  getMailbox,
  getNativeMailboxSyncState,
  listNativeMailboxLocalUids,
  mailboxStatusCounts,
  reconcileNativeMailbox,
  replaceMailboxes,
  setMailboxCounts,
  setNativeMailboxSyncState,
  type UpsertNativeMailboxMessage,
  updateNativeMailboxFlags,
  upsertNativeMailboxMessages
} from './native-mailbox-store'
import { withLocalNetworkPermission } from './permission-gate'
import { noteBoardArrivals } from './smart-board-arrivals'
import { extractVerificationCode } from './verification'

export type SyncResult = {
  accountId: string
  added: number
  updated: number
  /** Newly archived rows (messages removed from INBOX this pass). */
  archived: number
  /** Rows deleted (archived too long ago or older than `syncFromMs`). */
  deleted: number
}

export type ImapSyncProgress = { folder: MessageFolder } & (
  | { type: 'receiving' | 'changed' | 'unavailable' }
  | { type: 'stored'; uidValidity: number; uids: number[]; newMailUids: number[] }
  | { type: 'succeeded'; at: number }
  | { type: 'failed'; error: unknown }
)

type ReportSync = (event: ImapSyncProgress) => void

const IMAP_SYNC_TIMEOUT_MS = 90_000
/** Upper bound for a large backfill's extended timeout. */
const IMAP_SYNC_TIMEOUT_MAX_MS = 30 * 60 * 1000
/**
 * New messages are fetched in chunks so an all-mail backfill never holds
 * thousands of parsed bodies in memory before writing them to SQLite.
 */
const FETCH_CHUNK_SIZE = 200
const CACHE_BATCH_SIZE = 24

function attachImapErrorHandler(client: ImapFlow, accountEmail: string): ImapFlow {
  client.on('error', (err) => {
    const code = (err as { code?: string } | null)?.code
    const method =
      code === 'EPIPE' || code === 'ECONNRESET' || code === 'ETIMEDOUT' ? 'warn' : 'error'
    console[method](`[imap] ${accountEmail} connection error${code ? ` (${code})` : ''}:`, err)
  })
  return client
}

export function makeClient(account: Account, password: string): ImapFlow {
  return attachImapErrorHandler(
    new ImapFlow({
      ...imapTransport(account.imap),
      auth: { user: account.username || account.email, pass: password },
      logger: false,
      connectionTimeout: 15_000,
      greetingTimeout: 10_000,
      socketTimeout: 60_000
    }),
    account.email
  )
}

export function connectImapClient(
  client: ImapFlow,
  account: Account,
  copy: PermissionCopyKey,
  signal?: AbortSignal
): Promise<void> {
  signal?.throwIfAborted()
  return withLocalNetworkPermission(copy, account.imap.host, () => {
    signal?.throwIfAborted()
    return client.connect()
  })
}

/** Lets a long backfill grow its timeout once the number of new messages is known. */
type SyncTimeout = { extend: (ms: number) => void; check: () => void }

async function withImapTimeout<T>(
  client: ImapFlow,
  accountEmail: string,
  signal: AbortSignal | undefined,
  work: (timeout: SyncTimeout) => Promise<T>
): Promise<T> {
  const startedAt = Date.now()
  let limitMs = IMAP_SYNC_TIMEOUT_MS
  let timeout: NodeJS.Timeout | null = null
  let timeoutError: Error | null = null
  const close = (): void => {
    try {
      client.close()
    } catch {
      // ignore forced-close failures
    }
  }
  const arm = (): void => {
    if (timeout) clearTimeout(timeout)
    timeout = setTimeout(
      () => {
        console.error(`[imap] ${accountEmail} sync timed out after ${limitMs}ms`)
        timeoutError = Object.assign(new Error('IMAP sync timed out'), { code: 'ETIMEDOUT' })
        close()
      },
      Math.max(0, limitMs - (Date.now() - startedAt))
    )
  }
  const check = (): void => {
    signal?.throwIfAborted()
    if (timeoutError) throw timeoutError
  }
  check()
  signal?.addEventListener('abort', close, { once: true })
  arm()
  try {
    const result = await work({
      check,
      extend: (ms) => {
        const next = Math.min(Math.max(limitMs, ms), IMAP_SYNC_TIMEOUT_MAX_MS)
        if (next === limitMs) return
        limitMs = next
        arm()
      }
    })
    check()
    return result
  } catch (error) {
    check()
    throw error
  } finally {
    if (timeout) clearTimeout(timeout)
    signal?.removeEventListener('abort', close)
  }
}

function toAddress(
  input: { name?: string; address?: string } | undefined | null
): EmailAddress | null {
  if (!input?.address) return null
  return { name: input.name?.trim() || null, address: input.address }
}

function toAddressList(
  input: { value?: { name?: string; address?: string }[] } | undefined | null
): EmailAddress[] {
  const list = input?.value ?? []
  return list.map((v) => toAddress(v)).filter((v): v is EmailAddress => v !== null)
}

function makeSnippet(text: string | undefined | null): string | null {
  if (!text) return null
  const collapsed = text.replace(/\s+/g, ' ').trim()
  if (!collapsed) return null
  return collapsed.length > 200 ? `${collapsed.slice(0, 200)}…` : collapsed
}

type ParsedAttachment = {
  filename?: string | null
  contentId?: string | null
  cid?: string | null
  contentType?: string | null
  content?: Buffer | Uint8Array | null
  contentDisposition?: string | null
  size?: number | null
}

/**
 * Keep only attachments referenced by a Content-ID — these are the ones the
 * HTML body can embed via `cid:`. Everything else is out of scope for inline
 * rendering and is ignored here.
 */
function extractInlineAttachments(parsed: {
  attachments?: ParsedAttachment[]
}): UpsertInlineAttachment[] {
  const list = parsed.attachments ?? []
  const out: UpsertInlineAttachment[] = []
  for (const a of list) {
    // mailparser surfaces Content-ID under both `contentId` (with angle
    // brackets) and `cid` (cleaned). Prefer `cid`, fall back to stripping.
    const rawId = a.cid ?? a.contentId
    if (!rawId) continue
    const contentId = rawId.replace(/^<|>$/g, '').trim()
    if (!contentId) continue
    if (!a.content) continue
    const bytes = Buffer.isBuffer(a.content) ? a.content : Buffer.from(a.content)
    out.push({
      contentId,
      mime: (a.contentType || 'application/octet-stream').toLowerCase(),
      bytes
    })
  }
  return out
}

function extractAllAttachments(parsed: {
  attachments?: ParsedAttachment[]
}): StoredAttachmentInput[] {
  return normalizeAttachments(
    (parsed.attachments ?? []).map((attachment) => ({
      filename: attachment.filename,
      mime: attachment.contentType,
      size: attachment.size,
      disposition: attachment.contentDisposition,
      contentId: attachment.contentId ?? attachment.cid,
      bytes: attachment.content
    }))
  )
}

export type FetchableMessage = {
  uid?: number | bigint
  source?: Buffer
  flags?: Set<string>
  internalDate?: Date
  envelope?: {
    date?: Date
    subject?: string
    messageId?: string
    from?: { name?: string; address?: string }[]
    to?: { name?: string; address?: string }[]
    cc?: { name?: string; address?: string }[]
  }
}

export type ParsedFetchedMessage = {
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
  inlineAttachments: UpsertInlineAttachment[]
  attachments: StoredAttachmentInput[]
  inReplyTo: string | null
  threadKey: string | null
}

/**
 * Parse one fetched IMAP message into the fields both the INBOX and the
 * Sent/Drafts caches need. Returns null when the server omitted the UID.
 */
export async function parseFetchedMessage(
  msg: FetchableMessage
): Promise<ParsedFetchedMessage | null> {
  const uid = Number(msg.uid)
  if (!Number.isFinite(uid)) return null

  const source = msg.source as Buffer | undefined
  const flags = Array.from(msg.flags ?? [])
  const internalDate = msg.internalDate as Date | undefined
  const envelope = msg.envelope
  const parsed = source ? await simpleParser(source) : null

  const dateMs =
    internalDate?.getTime() ?? envelope?.date?.getTime() ?? parsed?.date?.getTime() ?? Date.now()

  const fromAddress = toAddress(parsed?.from?.value?.[0]) ?? toAddress(envelope?.from?.[0])
  const toAddresses = parsed?.to
    ? toAddressList(parsed.to as never)
    : (envelope?.to ?? []).map((a) => toAddress(a)).filter((a): a is EmailAddress => a !== null)
  const ccAddresses = parsed?.cc
    ? toAddressList(parsed.cc as never)
    : (envelope?.cc ?? []).map((a) => toAddress(a)).filter((a): a is EmailAddress => a !== null)

  const messageId = parsed?.messageId ?? envelope?.messageId ?? null
  // Thread graph: mailparser exposes the raw In-Reply-To and the parsed
  // References array. The root-most reference is the conversation key.
  const inReplyTo = parsed?.inReplyTo ?? null
  const references = parseReferencesHeader(parsed?.references as string | string[] | undefined)
  const threadKey = deriveThreadKey({ messageId, inReplyTo, references })

  return {
    uid,
    messageId,
    subject: parsed?.subject ?? envelope?.subject ?? null,
    from: fromAddress,
    to: toAddresses,
    cc: ccAddresses,
    dateMs,
    flags,
    snippet: makeSnippet(parsed?.text ?? null),
    bodyText: parsed?.text ?? null,
    bodyHtml: typeof parsed?.html === 'string' ? parsed.html : null,
    inlineAttachments: parsed
      ? extractInlineAttachments(parsed as { attachments?: ParsedAttachment[] })
      : [],
    attachments: parsed
      ? extractAllAttachments(parsed as { attachments?: ParsedAttachment[] })
      : [],
    inReplyTo: typeof inReplyTo === 'string' ? inReplyTo.replace(/[<>]/g, '') : null,
    threadKey
  }
}

/** A failed SEARCH cannot be used to reconcile cached mail. */
async function searchServerUids(
  client: ImapFlow,
  syncFromMs: number | null,
  timeout: SyncTimeout
): Promise<number[]> {
  const uids = await client.search(syncFromMs === null ? {} : { since: new Date(syncFromMs) }, {
    uid: true
  })
  timeout.check()
  if (!Array.isArray(uids)) {
    throw Object.assign(new Error('IMAP SEARCH did not return a UID list'), {
      code: client.usable ? 'IMAP_SEARCH_FAILED' : 'EConnectionClosed'
    })
  }
  return Array.from(new Set(uids.map(Number)))
}

/** Write the first available message promptly, then bound the size of cache writes. */
async function fetchBodies(
  client: ImapFlow,
  uids: number[],
  timeout: SyncTimeout,
  save: (batch: ParsedFetchedMessage[]) => void
): Promise<void> {
  if (uids.length === 0) return
  timeout.extend(IMAP_SYNC_TIMEOUT_MS + uids.length * 500)
  uids.sort((a, b) => b - a)
  let first = true
  for (let start = 0; start < uids.length; start += FETCH_CHUNK_SIZE) {
    let batch: ParsedFetchedMessage[] = []
    const flush = (): void => {
      if (batch.length === 0) return
      timeout.check()
      const pending = batch
      batch = []
      save(pending)
      first = false
    }
    try {
      for await (const message of client.fetch(
        uids.slice(start, start + FETCH_CHUNK_SIZE),
        { uid: true, envelope: true, flags: true, internalDate: true, source: true },
        { uid: true }
      )) {
        timeout.check()
        try {
          const parsed = await parseFetchedMessage(message as FetchableMessage)
          if (parsed) batch.push(parsed)
        } catch (error) {
          console.error(`[sync] failed to parse uid=${message.uid}:`, error)
        }
        if (batch.length > 0 && (first || batch.length >= CACHE_BATCH_SIZE)) {
          flush()
          await yieldToMain()
        }
      }
    } finally {
      flush()
    }
  }
}

/** Sync the INBOX and the available auxiliary folders into their local caches. */
export async function syncAccount(
  account: Account,
  syncFromMs: number | null,
  report: ReportSync,
  signal?: AbortSignal
): Promise<SyncResult> {
  const password = await getPassword(account.id, 'mail')
  if (!password) {
    throw Object.assign(i18nError('errors.account.noPassword', { email: account.email }), {
      code: 'MISSING_CREDENTIALS'
    })
  }

  const client = makeClient(account, password)
  return withImapTimeout(client, account.email, signal, async (timeout) => {
    await connectImapClient(client, account, 'mailNetwork')

    let added = 0
    let updated = 0
    let archivedCount = 0
    let deletedCount = 0

    try {
      const mailboxes = await discoverMailboxes(client, account, timeout, report)
      const mailbox = await client.mailboxOpen('INBOX')
      timeout.check()
      const uidValidity = Number(mailbox.uidValidity)
      const serverUids = await searchServerUids(client, syncFromMs, timeout)

      const state = getSyncState(account.id)
      const previousMaxUid = state.uidValidity === uidValidity ? state.maxUid : null
      if (state.uidValidity !== null && state.uidValidity !== uidValidity) {
        // UIDVALIDITY changed — wipe the INBOX cache for this account. The
        // auxiliary Sent/Drafts caches have their own UIDVALIDITY state and
        // must survive an INBOX reset.
        deleteAllForAccount(account.id, { includeCompleted: false, includeFolders: false })
        report({ folder: 'inbox', type: 'changed' })
      }
      // Remember the new UID epoch even if the first pass in it only partly succeeds.
      if (state.uidValidity !== uidValidity) {
        setSyncState(account.id, uidValidity, state.lastSyncMs ?? 0, null)
      }

      const localUids = new Set(listLocalUids(account.id, uidValidity))
      const completedUids = new Set(listCompletedUids(account.id, uidValidity))

      const newUids = serverUids.filter((uid) => !localUids.has(uid) && !completedUids.has(uid))
      const existingUids = serverUids.filter((uid) => localUids.has(uid) && !completedUids.has(uid))

      // --- Fetch full content for new messages, in chunks --------------------
      if (newUids.length > 0) report({ folder: 'inbox', type: 'receiving' })
      await fetchBodies(client, newUids, timeout, (parsedBatch) => {
        const batch: UpsertMessage[] = []
        for (const parsed of parsedBatch) {
          const completedAt = completedAtForMessageId(account.id, parsed.messageId)
          if (completedAt !== null) {
            recordCompletedMapping({
              accountId: account.id,
              uidValidity,
              uid: parsed.uid,
              messageId: parsed.messageId,
              dateMs: parsed.dateMs,
              completedAt
            })
            continue
          }
          const verificationCode = extractVerificationCode(
            parsed.subject,
            parsed.bodyText || parsed.bodyHtml
          )
          batch.push({
            accountId: account.id,
            uidValidity,
            ...parsed,
            isVerification: verificationCode !== null,
            verificationCode
          })
        }
        if (batch.length === 0) return
        upsertMessages(batch)
        const arrivals =
          previousMaxUid === null
            ? []
            : batch.filter((message) => isNewMailUid(message.uid, previousMaxUid))
        if (arrivals.length > 0) {
          noteBoardArrivals(account.id, arrivals)
        }
        added += batch.length
        report({
          folder: 'inbox',
          type: 'stored',
          uidValidity,
          uids: batch.map((m) => m.uid),
          newMailUids: arrivals.map((message) => message.uid)
        })
        // Join any older rows already in this thread onto its true root.
        for (const m of batch) {
          if (m.threadKey && m.inReplyTo) {
            linkThread({
              threadKey: m.threadKey,
              references: [m.inReplyTo],
              messageId: m.messageId
            })
          }
        }
        // Fold the new messages into the contacts address book. INBOX fetches
        // always represent received mail from the account owner's perspective
        // — sent messages go to a separate folder we don't sync. If the user
        // happens to be the From (BCC-to-self), `recordMessageAddresses`
        // filters their own address back out.
        for (const m of batch) {
          recordMessageAddresses({
            accountId: account.id,
            ownEmail: account.email,
            from: m.from,
            to: m.to,
            cc: m.cc,
            dateMs: m.dateMs,
            fromOwner: m.from?.address.toLowerCase() === account.email.toLowerCase()
          })
        }
      })

      // --- Refresh flags for messages we already have ------------------------
      for (let start = 0; start < existingUids.length; start += FETCH_CHUNK_SIZE) {
        const chunk = existingUids.slice(start, start + FETCH_CHUNK_SIZE)
        const updates: { uid: number; flags: string[] }[] = []
        for await (const msg of client.fetch(chunk, { uid: true, flags: true }, { uid: true })) {
          const flags = Array.from((msg.flags as Set<string> | undefined) ?? [])
          updates.push({ uid: Number(msg.uid), flags })
        }
        timeout.check()
        const changed = updateFlags(account.id, uidValidity, updates)
        if (changed > 0) report({ folder: 'inbox', type: 'changed' })
        updated += changed
      }

      // --- Reconcile archived / out-of-window rows --------------------------
      // An all-mail window has no floor: keep every row and never prune by date.
      timeout.check()
      const reconciled = reconcileInbox({
        accountId: account.id,
        uidValidity,
        serverUids,
        syncFromMs: syncFromMs ?? 0,
        archiveRetentionMs: ARCHIVE_RETENTION_MS,
        now: Date.now()
      })
      archivedCount = reconciled.archived
      deletedCount = reconciled.deleted

      const inboxFinishedAt = Date.now()
      let nextMaxUid = previousMaxUid ?? 0
      for (const uid of serverUids) nextMaxUid = Math.max(nextMaxUid, uid)
      for (const uid of localUids) nextMaxUid = Math.max(nextMaxUid, uid)
      for (const uid of completedUids) nextMaxUid = Math.max(nextMaxUid, uid)
      setSyncState(account.id, uidValidity, inboxFinishedAt, nextMaxUid)
      if (reconciled.archived || reconciled.unarchived || reconciled.deleted) {
        report({ folder: 'inbox', type: 'changed' })
      }
      report({ folder: 'inbox', type: 'succeeded', at: inboxFinishedAt })

      // Sent and drafts are auxiliary caches. A server that does not expose
      // them, or one flaky folder, must not fail the INBOX sync.
      try {
        for (const folder of ['sent', 'drafts'] as const) {
          const path = pickSpecialFolder(mailboxes, folder)
          if (!path || path === 'INBOX') {
            report({ folder, type: 'unavailable' })
            continue
          }
          try {
            const extra = await syncExtraFolder(
              client,
              account,
              folder,
              path,
              syncFromMs,
              timeout,
              report
            )
            added += extra.added
            updated += extra.updated
            deletedCount += extra.deleted
          } catch (err) {
            timeout.check()
            report({ folder, type: 'failed', error: err })
            console.error(`[sync] ${folder} folder failed for ${account.email}:`, err)
          }
        }
      } catch (err) {
        timeout.check()
        for (const folder of ['sent', 'drafts'] as const)
          report({ folder, type: 'failed', error: err })
        console.error(`[sync] could not list folders for ${account.email}:`, err)
      }
    } finally {
      try {
        await client.logout()
      } catch {
        // ignore
      }
    }

    return {
      accountId: account.id,
      added,
      updated,
      archived: archivedCount,
      deleted: deletedCount
    }
  })
}

/** Read and persist the account's native folder/label names after login. */
async function discoverMailboxes(
  client: ImapFlow,
  account: Account,
  timeout: SyncTimeout,
  report: ReportSync
): Promise<MailboxListEntry[]> {
  try {
    const mailboxes = (await client.list({
      statusQuery: { messages: true, unseen: true }
    })) as MailboxListEntry[]
    timeout.check()
    const discovered = mailboxes
      .filter((entry) => {
        const flags = Array.from(entry.flags ?? [])
        return !flags.includes('\\Noselect') && !flags.includes('\\NonExistent')
      })
      .map((entry) => ({
        path: entry.path,
        name: entry.name || entry.path.split(entry.delimiter || '/').pop() || entry.path,
        delimiter: entry.delimiter ?? '',
        parentPath: entry.parentPath ?? '',
        specialUse: entry.specialUse ?? null
      }))
    if (!discovered.some((entry) => entry.path.toUpperCase() === 'INBOX')) {
      discovered.unshift({
        path: 'INBOX',
        name: 'INBOX',
        delimiter: discovered[0]?.delimiter ?? '/',
        parentPath: '',
        specialUse: '\\Inbox'
      })
    }
    const statusByPath = new Map(mailboxes.map((entry) => [entry.path, entry.status]))
    const counts = mailboxStatusCounts(
      discovered.map((entry) => ({ path: entry.path, status: statusByPath.get(entry.path) }))
    )
    const listChanged = replaceMailboxes(account.id, discovered)
    const countsChanged = setMailboxCounts(account.id, counts)
    if (listChanged || countsChanged) {
      report({ folder: 'inbox', type: 'changed' })
    }
    return mailboxes
  } catch (error) {
    timeout.check()
    console.error(`[sync] could not list folders for ${account.email}:`, error)
    return []
  }
}

/**
 * Sync one non-INBOX folder (Sent or Drafts) into its own cache table.
 * There is no archive/completed state here: rows that left the server folder
 * or fell outside the sync window are deleted.
 */
async function syncExtraFolder(
  client: ImapFlow,
  account: Account,
  folder: CachedFolder,
  path: string,
  syncFromMs: number | null,
  timeout: SyncTimeout,
  report: ReportSync
): Promise<{ added: number; updated: number; deleted: number }> {
  const mailbox = await client.mailboxOpen(path)
  timeout.check()
  const uidValidity = Number(mailbox.uidValidity)
  const serverUids = await searchServerUids(client, syncFromMs, timeout)
  const state = getFolderSyncState(account.id, folder)
  if (state.uidValidity !== null && state.uidValidity !== uidValidity) {
    deleteFolderMessages(account.id, folder)
    report({ folder, type: 'changed' })
  }
  if (state.uidValidity !== uidValidity) {
    setFolderSyncState(account.id, folder, uidValidity, state.lastSyncMs ?? 0)
  }

  const localUids = new Set(listFolderLocalUids(account.id, folder, uidValidity))
  const newUids = serverUids.filter((uid) => !localUids.has(uid))
  const existingUids = serverUids.filter((uid) => localUids.has(uid))

  let added = 0
  let updated = 0
  if (newUids.length > 0) report({ folder, type: 'receiving' })
  await fetchBodies(client, newUids, timeout, (parsedBatch) => {
    const batch: UpsertFolderMessage[] = parsedBatch.map((parsed) => ({
      accountId: account.id,
      folder,
      uidValidity,
      ...parsed
    }))
    upsertFolderMessages(batch)
    added += batch.length
    report({
      folder,
      type: 'stored',
      uidValidity,
      uids: batch.map((message) => message.uid),
      newMailUids: []
    })
    for (const m of batch) {
      recordMessageAddresses({
        accountId: account.id,
        ownEmail: account.email,
        from: m.from,
        to: m.to,
        cc: m.cc,
        dateMs: m.dateMs,
        fromOwner: true
      })
    }
  })

  for (let start = 0; start < existingUids.length; start += FETCH_CHUNK_SIZE) {
    const chunk = existingUids.slice(start, start + FETCH_CHUNK_SIZE)
    const updates: { uid: number; flags: string[] }[] = []
    for await (const msg of client.fetch(chunk, { uid: true, flags: true }, { uid: true })) {
      updates.push({
        uid: Number(msg.uid),
        flags: Array.from((msg.flags as Set<string> | undefined) ?? [])
      })
    }
    timeout.check()
    const changed = updateFolderFlags(account.id, folder, uidValidity, updates)
    if (changed > 0) report({ folder, type: 'changed' })
    updated += changed
  }

  timeout.check()
  const deleted = reconcileFolder({
    accountId: account.id,
    folder,
    uidValidity,
    serverUids,
    syncFromMs: syncFromMs ?? 0
  })
  const finishedAt = Date.now()
  setFolderSyncState(account.id, folder, uidValidity, finishedAt)
  if (deleted > 0) report({ folder, type: 'changed' })
  report({ folder, type: 'succeeded', at: finishedAt })
  return { added, updated, deleted }
}

/**
 * Fetch one native account folder or label on demand. Canonical inbox, sent
 * and drafts folders are already covered by the normal sync and intentionally
 * share those caches instead of being duplicated here.
 */
export async function syncNativeMailbox(
  account: Account,
  mailboxPath: string,
  syncFromMs: number | null
): Promise<void> {
  const mailbox = getMailbox(account.id, mailboxPath)
  if (!mailbox) throw new Error('Mailbox is not available for this account')
  if (
    mailbox.path.toUpperCase() === 'INBOX' ||
    mailbox.specialUse === '\\Inbox' ||
    mailbox.specialUse === '\\Sent' ||
    mailbox.specialUse === '\\Drafts'
  ) {
    return
  }

  const password = await getPassword(account.id, 'mail')
  if (!password) {
    throw Object.assign(i18nError('errors.account.noPassword', { email: account.email }), {
      code: 'MISSING_CREDENTIALS'
    })
  }
  const client = makeClient(account, password)
  await withImapTimeout(client, account.email, undefined, async (timeout) => {
    await connectImapClient(client, account, 'mailNetwork')
    try {
      const opened = await client.mailboxOpen(mailbox.path)
      timeout.check()
      const uidValidity = Number(opened.uidValidity)
      const serverUids = await searchServerUids(client, syncFromMs, timeout)
      const state = getNativeMailboxSyncState(account.id, mailbox.path)
      if (state.uidValidity !== null && state.uidValidity !== uidValidity) {
        deleteNativeMailboxMessages(account.id, mailbox.path)
      }
      if (state.uidValidity !== uidValidity) {
        setNativeMailboxSyncState(account.id, mailbox.path, uidValidity, state.lastSyncMs ?? 0)
      }

      const localUids = new Set(listNativeMailboxLocalUids(account.id, mailbox.path, uidValidity))
      const newUids = serverUids.filter((uid) => !localUids.has(uid))
      const existingUids = serverUids.filter((uid) => localUids.has(uid))
      await fetchBodies(client, newUids, timeout, (parsedBatch) => {
        const batch: UpsertNativeMailboxMessage[] = parsedBatch.map((parsed) => ({
          accountId: account.id,
          mailboxPath: mailbox.path,
          uidValidity,
          ...parsed
        }))
        upsertNativeMailboxMessages(batch)
      })

      for (let start = 0; start < existingUids.length; start += FETCH_CHUNK_SIZE) {
        const chunk = existingUids.slice(start, start + FETCH_CHUNK_SIZE)
        const updates: { uid: number; flags: string[] }[] = []
        for await (const message of client.fetch(
          chunk,
          { uid: true, flags: true },
          { uid: true }
        )) {
          updates.push({
            uid: Number(message.uid),
            flags: Array.from((message.flags as Set<string> | undefined) ?? [])
          })
        }
        timeout.check()
        updateNativeMailboxFlags(account.id, mailbox.path, uidValidity, updates)
      }

      reconcileNativeMailbox({
        accountId: account.id,
        mailboxPath: mailbox.path,
        uidValidity,
        serverUids,
        syncFromMs: syncFromMs ?? 0
      })
      setNativeMailboxSyncState(account.id, mailbox.path, uidValidity, Date.now())
      try {
        const status = await client.status(mailbox.path, { messages: true, unseen: true })
        timeout.check()
        setMailboxCounts(account.id, [
          {
            path: mailbox.path,
            unseenCount:
              typeof status.unseen === 'number' && Number.isFinite(status.unseen)
                ? status.unseen
                : null,
            messageCount:
              typeof status.messages === 'number' && Number.isFinite(status.messages)
                ? status.messages
                : null
          }
        ])
      } catch (error) {
        timeout.check()
        console.error(
          `[sync] could not read mailbox status for ${account.email}/${mailbox.path}:`,
          error
        )
      }
    } finally {
      try {
        await client.logout()
      } catch {
        // ignore
      }
    }
  })
}

/**
 * Toggle the `\Seen` flag for a single message on the IMAP server.
 * Fire-and-forget from the caller's perspective; the local cache is updated
 * optimistically elsewhere so the UI doesn't wait on the network.
 */
export async function setMessageSeen(account: Account, uid: number, seen: boolean): Promise<void> {
  const password = await getPassword(account.id, 'mailUpdate')
  if (!password) throw i18nError('errors.account.noPassword', { email: account.email })

  const client = makeClient(account, password)
  await connectImapClient(client, account, 'mailUpdate')
  try {
    await client.mailboxOpen('INBOX')
    if (seen) {
      await client.messageFlagsAdd(String(uid), ['\\Seen'], { uid: true })
    } else {
      await client.messageFlagsRemove(String(uid), ['\\Seen'], { uid: true })
    }
  } finally {
    try {
      await client.logout()
    } catch {
      // ignore
    }
  }
}

/** Toggle the IMAP `\Flagged` flag for one INBOX message. */
export async function setMessageFlagged(
  account: Account,
  uid: number,
  flagged: boolean
): Promise<void> {
  const password = await getPassword(account.id, 'mailUpdate')
  if (!password) throw i18nError('errors.account.noPassword', { email: account.email })

  const client = makeClient(account, password)
  await connectImapClient(client, account, 'mailUpdate')
  try {
    await client.mailboxOpen('INBOX')
    if (flagged) {
      await client.messageFlagsAdd(String(uid), ['\\Flagged'], { uid: true })
    } else {
      await client.messageFlagsRemove(String(uid), ['\\Flagged'], { uid: true })
    }
  } finally {
    try {
      await client.logout()
    } catch {
      // ignore
    }
  }
}

type MailboxListEntry = {
  path: string
  name?: string
  delimiter?: string
  parentPath?: string
  specialUse?: string
  flags?: Set<string> | string[]
  status?: { messages?: number; unseen?: number; error?: unknown }
}

function mailboxHasFlag(m: MailboxListEntry, flag: string): boolean {
  if (m.specialUse === flag) return true
  if (!m.flags) return false
  if (Array.isArray(m.flags)) return m.flags.includes(flag)
  return m.flags.has(flag)
}

const SPECIAL_FOLDER_NAMES: Record<CachedFolder, string[]> = {
  sent: [
    'Sent',
    'Sent Items',
    'Sent Messages',
    'Sent Mail',
    '已发送',
    '已发送邮件',
    '已发送箱',
    '[Gmail]/Sent Mail'
  ],
  drafts: ['Drafts', 'Draft', '草稿箱', '草稿', '[Gmail]/Drafts']
}

/** Locate the server's Sent or Drafts mailbox via special-use flags, then names. */
function pickSpecialFolder(list: MailboxListEntry[], folder: CachedFolder): string | null {
  const flag = folder === 'sent' ? '\\Sent' : '\\Drafts'
  const tagged = list.find((m) => mailboxHasFlag(m, flag))
  if (tagged) return tagged.path
  return list.find((m) => SPECIAL_FOLDER_NAMES[folder].includes(m.path))?.path ?? null
}

/**
 * Pick the archive destination for an IMAP account. Prefer a folder tagged
 * with `\Archive` (RFC 6154). Fall back to Gmail's `\All` label and finally
 * to common folder names — then bail if nothing plausible exists.
 */
function pickArchiveMailbox(list: MailboxListEntry[]): string | null {
  const archive = list.find((m) => mailboxHasFlag(m, '\\Archive'))
  if (archive) return archive.path
  const all = list.find((m) => mailboxHasFlag(m, '\\All'))
  if (all) return all.path
  const byName = list.find((m) => ['Archive', 'Archives', '[Gmail]/All Mail'].includes(m.path))
  return byName?.path ?? null
}

/**
 * Move a message out of INBOX into the account's archive folder. The next
 * sync will pick up the absence from INBOX and stamp `archived_at_ms`;
 * callers should update the local cache optimistically for a snappy UI.
 */
export async function archiveMessage(account: Account, uid: number): Promise<void> {
  const password = await getPassword(account.id, 'mailUpdate')
  if (!password) throw i18nError('errors.account.noPassword', { email: account.email })

  const client = makeClient(account, password)
  await connectImapClient(client, account, 'mailUpdate')
  try {
    const mailboxes = (await client.list()) as MailboxListEntry[]
    const destination = pickArchiveMailbox(mailboxes)
    if (!destination) {
      throw i18nError('errors.imap.noArchiveFolder', { email: account.email })
    }
    await client.mailboxOpen('INBOX')
    await client.messageMove(String(uid), destination, { uid: true })
  } finally {
    try {
      await client.logout()
    } catch {
      // ignore
    }
  }
}

/**
 * Pick the trash destination for an IMAP account. Prefer `\Trash` (RFC 6154),
 * then fall back to common folder names. Returns null if nothing plausible is
 * available — caller should surface an error rather than silently swallowing.
 */
function pickTrashMailbox(list: MailboxListEntry[]): string | null {
  const trash = list.find((m) => mailboxHasFlag(m, '\\Trash'))
  if (trash) return trash.path
  const byName = list.find((m) =>
    ['Trash', 'Deleted Messages', 'Deleted Items', '[Gmail]/Trash'].includes(m.path)
  )
  return byName?.path ?? null
}

/**
 * Move a message from INBOX into the account's Trash folder. Mirrors
 * `archiveMessage` but targets `\Trash`. The next sync stamps
 * `archived_at_ms` locally as usual; callers may also drop the local row.
 */
export async function deleteMessageImap(account: Account, uid: number): Promise<void> {
  const password = await getPassword(account.id, 'mailUpdate')
  if (!password) throw i18nError('errors.account.noPassword', { email: account.email })

  const client = makeClient(account, password)
  await connectImapClient(client, account, 'mailUpdate')
  try {
    const mailboxes = (await client.list()) as MailboxListEntry[]
    const destination = pickTrashMailbox(mailboxes)
    if (!destination) {
      throw i18nError('errors.imap.noTrashFolder', { email: account.email })
    }
    await client.mailboxOpen('INBOX')
    await client.messageMove(String(uid), destination, { uid: true })
  } finally {
    try {
      await client.logout()
    } catch {
      // ignore
    }
  }
}

/**
 * Move a message from INBOX into a user-specified folder. Creates the folder
 * on the fly if it doesn't exist — users type names freehand in Settings and
 * expect the action to "just work" without pre-creating the mailbox.
 */
export async function moveMessageToFolder(
  account: Account,
  uid: number,
  folder: string
): Promise<void> {
  const password = await getPassword(account.id, 'mailUpdate')
  if (!password) throw i18nError('errors.account.noPassword', { email: account.email })

  const client = makeClient(account, password)
  await connectImapClient(client, account, 'mailUpdate')
  try {
    // mailboxCreate throws if the folder already exists; that's fine — we
    // only care that the destination is there before the move.
    try {
      await client.mailboxCreate(folder)
    } catch {
      // assume it already exists
    }
    await client.mailboxOpen('INBOX')
    await client.messageMove(String(uid), folder, { uid: true })
  } finally {
    try {
      await client.logout()
    } catch {
      // ignore
    }
  }
}

/**
 * Move an archived message back to INBOX. The local row's UID is no longer
 * valid (it was the INBOX UID before the archive), so the caller should
 * delete the local row after this resolves and let the next sync refetch
 * the message under its fresh INBOX UID.
 *
 * `messageId` is the RFC 5322 header — we locate the message in the archive
 * folder by searching that header, since UIDs differ per folder.
 */
export async function unarchiveMessage(account: Account, messageId: string): Promise<void> {
  const password = await getPassword(account.id, 'mailUpdate')
  if (!password) throw i18nError('errors.account.noPassword', { email: account.email })

  // IMAP header search is typically a substring match, but servers differ
  // on whether angle brackets are tolerated — strip them to be safe.
  const bareId = messageId.replace(/[<>]/g, '').trim()
  if (!bareId) throw new Error('Empty Message-Id; cannot locate in archive.')

  const client = makeClient(account, password)
  await connectImapClient(client, account, 'mailUpdate')
  try {
    const mailboxes = (await client.list()) as MailboxListEntry[]
    const hasFlag = (m: MailboxListEntry, flag: string): boolean => {
      if (m.specialUse === flag) return true
      if (!m.flags) return false
      if (Array.isArray(m.flags)) return m.flags.includes(flag)
      return m.flags.has(flag)
    }
    // Try the detected archive folder first, then fall back to any other
    // non-system folder. iCloud and some hosts occasionally route moves to
    // folders that don't carry the `\Archive` flag, so search broadly
    // rather than giving up on the first miss.
    const primary = pickArchiveMailbox(mailboxes)
    const skipFlags = ['\\Inbox', '\\Sent', '\\Drafts', '\\Trash', '\\Junk']
    const candidates = [
      ...(primary ? [primary] : []),
      ...mailboxes
        .filter((m) => m.path !== primary && m.path !== 'INBOX')
        .filter((m) => !skipFlags.some((f) => hasFlag(m, f)))
        .map((m) => m.path)
    ]
    // For each candidate folder, try an IMAP HEADER search first; if that
    // returns empty, scan the last ~100 envelopes and match Message-Id
    // ourselves. iCloud's IMAP often returns no HEADER hits even when the
    // message is present, so the fallback is load-bearing.
    for (const folder of candidates) {
      try {
        await client.mailboxOpen(folder)
      } catch {
        continue
      }
      let archiveUid: number | null = null
      const hits = await client.search({ header: { 'message-id': bareId } }, { uid: true })
      if (hits && hits.length > 0) {
        archiveUid = hits[hits.length - 1]
      } else {
        const exists = (client.mailbox && (client.mailbox as { exists?: number }).exists) || 0
        if (exists > 0) {
          const start = Math.max(1, exists - 100)
          for await (const msg of client.fetch(`${start}:${exists}`, {
            uid: true,
            envelope: true
          })) {
            const envId = msg.envelope?.messageId
            if (!envId) continue
            if (envId.replace(/[<>]/g, '').trim() === bareId) {
              archiveUid = msg.uid
              break
            }
          }
        }
      }
      if (archiveUid !== null) {
        await client.messageMove(String(archiveUid), 'INBOX', { uid: true })
        return
      }
    }
    throw i18nError('errors.imap.notInArchive', { email: account.email })
  } finally {
    try {
      await client.logout()
    } catch {
      // ignore
    }
  }
}
