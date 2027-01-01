import type { ImapFlow } from 'imapflow'
import type { Account, MessageFolder } from '../shared/settings'
import { getPassword } from './accounts-store'
import { connectImapClient, makeClient, parseFetchedMessage } from './imap-sync'
import { mailboxStatusCounts, replaceMailboxes, setMailboxCounts } from './native-mailbox-store'

/**
 * Abort an ImapFlow connection, including its underlying TCP/TLS socket.
 * During greeting/connect the library's own close() can leave a socket behind
 * because its socket reference is only assigned after the connector callback.
 */
function abortImapClient(client: ImapFlow | null): void {
  if (!client) return
  const internals = client as unknown as {
    socket?: { destroy?: () => void; destroyed?: boolean }
    writeSocket?: { destroy?: () => void; destroyed?: boolean }
  }
  try {
    client.close()
  } catch {
    // Already closed.
  }
  for (const socket of [internals.socket, internals.writeSocket]) {
    if (socket && typeof socket.destroy === 'function' && !socket.destroyed) {
      try {
        socket.destroy()
      } catch {
        // Already destroyed.
      }
    }
  }
}

export type RemoteMailbox = {
  path: string
  name: string
  delimiter: string
  parentPath: string
  specialUse: string | null
  flags: string[]
  status?: { messages?: unknown; unseen?: unknown; error?: unknown }
}

export function mailboxFolderId(
  entry: Pick<RemoteMailbox, 'path' | 'specialUse' | 'flags'>
): string {
  const flags = new Set(entry.flags)
  const has = (flag: string): boolean => entry.specialUse === flag || flags.has(flag)
  if (entry.path.toUpperCase() === 'INBOX' || has('\\Inbox')) return 'inbox'
  if (has('\\Sent')) return 'sent'
  if (has('\\Drafts')) return 'drafts'
  return `mailbox:${entry.path}`
}

function listFromClient(list: Awaited<ReturnType<ImapFlow['list']>>): RemoteMailbox[] {
  return list
    .filter((entry) => {
      const flags = Array.from(entry.flags ?? [])
      return !flags.includes('\\Noselect') && !flags.includes('\\NonExistent')
    })
    .map((entry) => ({
      path: entry.path,
      name: entry.name || entry.path.split(entry.delimiter || '/').pop() || entry.path,
      delimiter: entry.delimiter ?? '',
      parentPath: entry.parentPath ?? '',
      specialUse: entry.specialUse ?? null,
      flags: Array.from(entry.flags ?? []),
      status: entry.status
    }))
}

function specialPath(
  mailboxes: RemoteMailbox[],
  kind: 'sent' | 'drafts' | 'archive' | 'trash' | 'junk'
): string | null {
  const flag = `\\${kind[0].toUpperCase()}${kind.slice(1)}`
  const tagged = mailboxes.find((entry) => entry.specialUse === flag || entry.flags.includes(flag))
  if (tagged) return tagged.path
  const names: Record<typeof kind, string[]> = {
    sent: [
      'Sent',
      'Sent Items',
      'Sent Messages',
      'Sent Mail',
      '已发送',
      '已发送邮件',
      '[Gmail]/Sent Mail'
    ],
    drafts: ['Drafts', 'Draft', '草稿箱', '草稿', '[Gmail]/Drafts'],
    archive: ['Archive', 'Archives', '已归档', '[Gmail]/All Mail', 'All Mail'],
    trash: ['Trash', 'Deleted Messages', 'Deleted Items', '已删除', '废纸篓', '[Gmail]/Trash'],
    junk: ['Junk', 'Spam', 'Junk E-mail', '垃圾邮件', '[Gmail]/Spam']
  }
  return mailboxes.find((entry) => names[kind].includes(entry.path))?.path ?? null
}

export function canonicalMailboxAliases(mailbox: RemoteMailbox): string[] {
  const ids = new Set<string>([mailboxFolderId(mailbox), `mailbox:${mailbox.path}`])
  if (mailbox.path.toUpperCase() === 'INBOX') ids.add('inbox')
  return [...ids]
}

export function resolveRemotePath(
  mailboxes: RemoteMailbox[],
  folder: string,
  accountEmail: string
): string | null {
  const normalized = folder.startsWith('mailbox:') ? folder.slice('mailbox:'.length) : folder
  if (folder === 'inbox') {
    return mailboxes.find((entry) => entry.path.toUpperCase() === 'INBOX')?.path ?? 'INBOX'
  }
  if (
    folder === 'sent' ||
    folder === 'drafts' ||
    folder === 'archive' ||
    folder === 'trash' ||
    folder === 'junk'
  ) {
    const found = specialPath(mailboxes, folder)
    if (found) return found
    throw new Error(`This account does not expose a ${folder} mailbox (${accountEmail})`)
  }
  const direct = mailboxes.find(
    (entry) => entry.path === normalized || mailboxFolderId(entry) === folder
  )
  if (direct) return direct.path
  if (normalized.toUpperCase() === 'INBOX') return 'INBOX'
  throw new Error(`Folder "${folder}" is not available for ${accountEmail}`)
}

export function remoteMailboxForFolder(
  mailboxes: RemoteMailbox[],
  folder: string,
  accountEmail: string
): RemoteMailbox | null {
  const path = resolveRemotePath(mailboxes, folder, accountEmail)
  return path ? (mailboxes.find((entry) => entry.path === path) ?? null) : null
}

async function withImap<T>(
  account: Account,
  kind: 'read' | 'write',
  work: (client: ImapFlow) => Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  signal?.throwIfAborted()
  const clientRef: { client: ImapFlow | null } = { client: null }
  const onEarlyAbort = (): void => {
    abortImapClient(clientRef.client)
  }
  signal?.addEventListener('abort', onEarlyAbort, { once: true })
  const password =
    (await getPassword(account.id, kind === 'read' ? 'mail' : 'mailUpdate')) ??
    (await getPassword(account.id, 'mail'))
  if (!password) {
    signal?.removeEventListener('abort', onEarlyAbort)
    throw new Error(`No saved mail credential for ${account.email}`)
  }
  signal?.throwIfAborted()
  const client = makeClient(account, password)
  clientRef.client = client
  try {
    await connectImapClient(client, account, kind === 'read' ? 'mailNetwork' : 'mailUpdate', signal)
    signal?.throwIfAborted()
    return await work(client)
  } finally {
    signal?.removeEventListener('abort', onEarlyAbort)
    if (!signal?.aborted) {
      try {
        await client.logout()
      } catch {
        // The server may already have closed the connection.
      }
    }
  }
}

export function asDate(value: unknown): Date | undefined {
  return value instanceof Date && Number.isFinite(value.getTime()) ? value : undefined
}

export async function listRemoteMailboxes(
  account: Account,
  signal?: AbortSignal
): Promise<RemoteMailbox[]> {
  return withImap(account, 'read', async (client) => listFromClient(await client.list()), signal)
}

export async function refreshStoredMailboxes(account: Account): Promise<RemoteMailbox[]> {
  const remote = await withImap(account, 'read', async (client) =>
    listFromClient(await client.list({ statusQuery: { messages: true, unseen: true } }))
  )
  const discovered = remote.map((entry) => ({
    path: entry.path,
    name: entry.name,
    delimiter: entry.delimiter,
    parentPath: entry.parentPath,
    specialUse: entry.specialUse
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
  replaceMailboxes(account.id, discovered)
  setMailboxCounts(account.id, mailboxStatusCounts(remote))
  return remote
}

export async function fetchRemoteMessage(
  params: {
    account: Account
    folder: string
    uidValidity: number
    uid: number
    expectedMessageId?: string | null
  },
  signal?: AbortSignal
): Promise<{
  path: string
  folder: string
  uidValidity: number
  parsed: NonNullable<Awaited<ReturnType<typeof parseFetchedMessage>>>
} | null> {
  return withImap(
    params.account,
    'read',
    async (client) => {
      const mailboxes = listFromClient(await client.list())
      const path = resolveRemotePath(mailboxes, params.folder, params.account.email)
      if (!path) return null
      const opened = await client.mailboxOpen(path, { readOnly: true })
      if (Number(opened.uidValidity) !== params.uidValidity) return null
      const raw = await client.fetchOne(
        String(params.uid),
        { uid: true, source: true, flags: true, internalDate: true, envelope: true },
        { uid: true }
      )
      if (!raw) return null
      const parsed = await parseFetchedMessage({
        uid: raw.uid,
        source: raw.source ? Buffer.from(raw.source) : undefined,
        flags: raw.flags,
        internalDate: asDate(raw.internalDate),
        envelope: raw.envelope
      })
      if (!parsed) return null
      if (
        params.expectedMessageId &&
        parsed.messageId?.replace(/^<|>$/g, '') !== params.expectedMessageId.replace(/^<|>$/g, '')
      ) {
        return null
      }
      return { path, folder: params.folder, uidValidity: params.uidValidity, parsed }
    },
    signal
  )
}

export async function serverMessageExists(params: {
  account: Account
  folder: string
  uidValidity: number
  uid: number
  expectedMessageId?: string | null
}): Promise<{ exists: boolean; path: string | null; flags: string[]; reason?: string }> {
  return withImap(params.account, 'read', async (client) => {
    const mailboxes = listFromClient(await client.list())
    let path: string | null = null
    try {
      path = resolveRemotePath(mailboxes, params.folder, params.account.email)
    } catch (error) {
      return { exists: false, path: null, flags: [], reason: String(error) }
    }
    if (!path) return { exists: false, path: null, flags: [], reason: 'Folder not found' }
    const opened = await client.mailboxOpen(path, { readOnly: true })
    if (Number(opened.uidValidity) !== params.uidValidity) {
      return { exists: false, path, flags: [], reason: 'UIDVALIDITY changed' }
    }
    const raw = await client.fetchOne(
      String(params.uid),
      { uid: true, flags: true, envelope: true },
      { uid: true }
    )
    if (!raw) return { exists: false, path, flags: [], reason: 'UID is no longer in this folder' }
    const actualId = raw.envelope?.messageId?.replace(/^<|>$/g, '').trim() ?? null
    const expectedId = params.expectedMessageId?.replace(/^<|>$/g, '').trim() ?? null
    if (expectedId && actualId && actualId !== expectedId) {
      return {
        exists: false,
        path,
        flags: [],
        reason: 'Message-Id does not match the approved message'
      }
    }
    return { exists: true, path, flags: Array.from(raw.flags ?? []) }
  })
}

export async function changeRemoteFlags(
  params: {
    account: Account
    folder: string
    uidValidity: number
    uid: number
    expectedMessageId?: string | null
    add?: string[]
    remove?: string[]
  },
  signal?: AbortSignal
): Promise<{ path: string; flags: string[] }> {
  return withImap(
    params.account,
    'write',
    async (client) => {
      const mailboxes = listFromClient(await client.list())
      const path = resolveRemotePath(mailboxes, params.folder, params.account.email)
      if (!path) throw new Error('The source folder is not available on the server')
      const opened = await client.mailboxOpen(path)
      if (Number(opened.uidValidity) !== params.uidValidity) {
        throw new Error('The message location changed; search again before writing')
      }
      const target = String(params.uid)
      if (params.expectedMessageId) {
        const before = await client.fetchOne(target, { uid: true, envelope: true }, { uid: true })
        const actual =
          (before ? before.envelope?.messageId?.replace(/^<|>$/g, '').trim() : null) ?? null
        if (!before || actual !== params.expectedMessageId.replace(/^<|>$/g, '').trim()) {
          throw new Error('Message identity changed before flag update')
        }
      }
      signal?.throwIfAborted()
      if (params.add?.length) await client.messageFlagsAdd(target, params.add, { uid: true })
      if (params.remove?.length)
        await client.messageFlagsRemove(target, params.remove, { uid: true })
      const raw = await client.fetchOne(target, { uid: true, flags: true }, { uid: true })
      if (!raw) throw new Error('The message no longer exists after the flag update')
      return { path, flags: Array.from(raw.flags ?? []) }
    },
    signal
  )
}

export async function findRemoteMessageByHeader(params: {
  account: Account
  folder?: string
  header: 'message-id' | 'x-openmail-draft'
  value: string
}): Promise<{ path: string; uid: number; uidValidity: number; matches: number }[]> {
  const clean = params.value.replace(/[\r\n<>]/g, '').trim()
  if (!clean) return []
  return withImap(params.account, 'read', async (client) => {
    const mailboxes = listFromClient(await client.list())
    const paths: string[] = []
    if (params.folder) {
      const resolved = resolveRemotePath(mailboxes, params.folder, params.account.email)
      if (resolved) paths.push(resolved)
    } else {
      for (const entry of mailboxes) {
        if (!paths.includes(entry.path)) paths.push(entry.path)
      }
    }
    const results: { path: string; uid: number; uidValidity: number; matches: number }[] = []
    for (const path of paths) {
      try {
        const opened = await client.mailboxOpen(path, { readOnly: true })
        const hits = await client.search({ header: { [params.header]: clean } }, { uid: true })
        if (hits && hits.length > 0) {
          results.push({
            path,
            uid: hits[hits.length - 1],
            uidValidity: Number(opened.uidValidity),
            matches: hits.length
          })
        }
      } catch {
        // Unreadable folders are skipped during read-only verification.
      }
    }
    return results
  })
}

export async function locateRemoteMessage(params: {
  account: Account
  folder: string
  messageId: string
}): Promise<{ path: string; uid: number; uidValidity: number } | null> {
  const found = await findRemoteMessageByHeader({
    account: params.account,
    folder: params.folder,
    header: 'message-id',
    value: params.messageId
  })
  return found[0]
    ? { path: found[0].path, uid: found[0].uid, uidValidity: found[0].uidValidity }
    : null
}

export async function moveRemoteMessage(
  params: {
    account: Account
    folder: string
    uidValidity: number
    uid: number
    expectedMessageId?: string | null
    destination: string
    createDestination?: boolean
  },
  signal?: AbortSignal
): Promise<{
  sourcePath: string
  destinationPath: string
  destinationUid: number | null
  destinationUidValidity: number | null
  destinationFolder: string
}> {
  return withImap(
    params.account,
    'write',
    async (client) => {
      const mailboxes = listFromClient(await client.list())
      const sourcePath = resolveRemotePath(mailboxes, params.folder, params.account.email)
      let destinationPath: string | null = null
      try {
        destinationPath = resolveRemotePath(mailboxes, params.destination, params.account.email)
      } catch {
        destinationPath = null
      }
      if (!destinationPath && params.createDestination) {
        const rawName = params.destination.startsWith('mailbox:')
          ? params.destination.slice('mailbox:'.length)
          : params.destination
        if (!rawName.trim() || /[\r\n\0]/.test(rawName)) {
          throw new Error('Invalid destination folder name')
        }
        await client.mailboxCreate(rawName)
        destinationPath = rawName
      }
      if (!sourcePath || !destinationPath) {
        throw new Error('Source or destination folder is not available on the server')
      }
      if (sourcePath === destinationPath) {
        throw new Error('Source and destination folders are the same')
      }
      const opened = await client.mailboxOpen(sourcePath)
      if (Number(opened.uidValidity) !== params.uidValidity) {
        throw new Error('The message location changed; search again before moving')
      }
      if (params.expectedMessageId) {
        const before = await client.fetchOne(
          String(params.uid),
          { uid: true, envelope: true },
          { uid: true }
        )
        const actual =
          (before ? before.envelope?.messageId?.replace(/^<|>$/g, '').trim() : null) ?? null
        if (!before || actual !== params.expectedMessageId.replace(/^<|>$/g, '').trim()) {
          throw new Error('Message identity changed before move; nothing was moved')
        }
      }
      signal?.throwIfAborted()
      const moved = await client.messageMove(String(params.uid), destinationPath, { uid: true })
      if (!moved) throw new Error('The server did not confirm the move')
      let destinationUid = moved.uidMap?.get(params.uid) ?? null
      let destinationUidValidity: number | null = null
      if (destinationUid !== null) {
        try {
          const openedDest = await client.mailboxOpen(destinationPath, { readOnly: true })
          destinationUidValidity = Number(openedDest.uidValidity)
        } catch {
          // Destination UID came from COPYUID; mailbox open can fail independently.
        }
      } else if (params.expectedMessageId) {
        try {
          const openedDest = await client.mailboxOpen(destinationPath, { readOnly: true })
          destinationUidValidity = Number(openedDest.uidValidity)
          const bare = params.expectedMessageId.replace(/^<|>$/g, '').trim()
          const hits = await client.search({ header: { 'message-id': bare } }, { uid: true })
          destinationUid = hits && hits.length > 0 ? hits[hits.length - 1] : null
        } catch {
          // Server confirmed MOVE; UID lookup remains pending for refresh.
        }
      }
      let refreshedList = mailboxes
      try {
        refreshedList = listFromClient(await client.list())
      } catch {
        // Keep prior mailbox listing.
      }
      const destEntry = refreshedList.find((entry) => entry.path === destinationPath)
      const destinationFolder = destEntry
        ? mailboxFolderId(destEntry)
        : destinationPath.toUpperCase() === 'INBOX'
          ? 'inbox'
          : (`mailbox:${destinationPath}` as const)
      return {
        sourcePath,
        destinationPath,
        destinationUid,
        destinationUidValidity,
        destinationFolder
      }
    },
    signal
  )
}

export async function createRemoteMailbox(account: Account, path: string): Promise<void> {
  if (!path.trim() || path.length > 500 || /[\r\n\0]/.test(path)) {
    throw new Error('Invalid mailbox path')
  }
  await withImap(account, 'write', async (client) => {
    await client.mailboxCreate(path)
  })
  await refreshStoredMailboxes(account)
}

export async function renameRemoteMailbox(
  account: Account,
  path: string,
  nextPath: string
): Promise<void> {
  if (!nextPath.trim() || nextPath.length > 500 || /[\r\n\0]/.test(nextPath)) {
    throw new Error('Invalid target mailbox path')
  }
  await withImap(account, 'write', async (client) => {
    await client.mailboxRename(path, nextPath)
  })
  await refreshStoredMailboxes(account)
}

export async function deleteRemoteMailbox(account: Account, path: string): Promise<void> {
  if (path.toUpperCase() === 'INBOX') throw new Error('INBOX cannot be deleted')
  await withImap(account, 'write', async (client) => {
    await client.mailboxDelete(path)
  })
  await refreshStoredMailboxes(account)
}

export async function appendRemoteDraft(params: {
  account: Account
  raw: Buffer
  messageId: string
  replace?: { path: string; uid: number; uidValidity: number | null } | null
}): Promise<{ path: string; uid: number | null; uidValidity: number | null }> {
  return withImap(params.account, 'write', async (client) => {
    const mailboxes = listFromClient(await client.list())
    const path = specialPath(mailboxes, 'drafts')
    if (!path) throw new Error('The account has no Drafts mailbox')
    const opened = await client.mailboxOpen(path, { readOnly: true })
    const uidValidity = Number(opened.uidValidity)
    const appended = await client.append(path, params.raw, ['\\Draft', '\\Seen'])
    if (!appended) throw new Error('The server did not confirm saving the draft')
    let uid = appended.uid !== undefined ? Number(appended.uid) : null
    if (uid === null) {
      await client.mailboxOpen(path)
      const bare = params.messageId.replace(/^<|>$/g, '')
      const hits = await client.search({ header: { 'message-id': bare } }, { uid: true })
      uid = hits && hits.length > 0 ? hits[hits.length - 1] : null
    }
    if (
      params.replace &&
      params.replace.path === path &&
      params.replace.uidValidity === uidValidity
    ) {
      try {
        await client.mailboxOpen(path)
        await client.messageDelete(String(params.replace.uid), { uid: true })
      } catch {
        // A new draft is safely stored; stale cleanup can be retried later.
      }
    }
    return {
      path,
      uid,
      uidValidity: appended.uidValidity !== undefined ? Number(appended.uidValidity) : uidValidity
    }
  })
}

export async function deleteRemoteDraft(params: {
  account: Account
  path: string
  uid: number
  uidValidity?: number | null
}): Promise<boolean> {
  return withImap(params.account, 'write', async (client) => {
    const opened = await client.mailboxOpen(params.path)
    if (params.uidValidity !== undefined && params.uidValidity !== null) {
      if (Number(opened.uidValidity) !== params.uidValidity) return false
    }
    return client.messageDelete(String(params.uid), { uid: true })
  })
}

export type { MessageFolder }

export type RemoteMailboxStatus = {
  path: string
  uidValidity: number | null
  exists: number | null
  unseen: number | null
  error: string | null
}

export async function getRemoteMailboxStatuses(
  account: Account,
  paths: string[]
): Promise<RemoteMailboxStatus[]> {
  return withImap(account, 'read', async (client) => {
    const results: RemoteMailboxStatus[] = []
    for (const path of paths) {
      try {
        const status = await client.status(path, {
          messages: true,
          unseen: true,
          uidValidity: true
        })
        results.push({
          path,
          uidValidity: status.uidValidity !== undefined ? Number(status.uidValidity) : null,
          exists: status.messages ?? null,
          unseen: status.unseen ?? null,
          error: null
        })
      } catch (error) {
        results.push({
          path,
          uidValidity: null,
          exists: null,
          unseen: null,
          error: error instanceof Error ? error.message : String(error)
        })
      }
    }
    return results
  })
}

export async function findRemoteThreadUids(
  account: Account,
  entries: { path: string; folder: string }[],
  keys: string[]
): Promise<{ path: string; folder: string; uid: number; uidValidity: number }[]> {
  const clean = [
    ...new Set(
      keys.map((key) => key.replace(/[<>]/g, '').trim()).filter((key) => key.includes('@'))
    )
  ].slice(0, 40)
  if (clean.length === 0) return []
  return withImap(account, 'read', async (client) => {
    const found = new Map<
      string,
      { path: string; folder: string; uid: number; uidValidity: number }
    >()
    for (const entry of entries) {
      try {
        const opened = await client.mailboxOpen(entry.path, { readOnly: true })
        const uidValidity = Number(opened.uidValidity)
        const orTerms = clean.flatMap((key) => [
          { header: { 'message-id': key } },
          { header: { 'in-reply-to': key } },
          { header: { references: key } }
        ])
        const query = (orTerms.length === 1 ? orTerms[0] : { or: orTerms }) as Record<
          string,
          unknown
        >
        const uids = await client.search(query, { uid: true })
        if (!Array.isArray(uids)) continue
        for (const uid of uids) {
          const key = `${entry.folder}|${uidValidity}|${uid}`
          found.set(key, { path: entry.path, folder: entry.folder, uid, uidValidity })
        }
      } catch {
        // Individual folder search failures are non-fatal for a best-effort thread view.
      }
    }
    return [...found.values()]
  })
}

/**
 * Refresh cached bodies and flags for allowed folders without touching sync
 * window settings, arrival badges, contact rows, category rules, or AI queues.
 * Never prunes rows, so MCP full-history fetches remain readable afterwards.
 */
export async function refreshMcpFolderCache(params: {
  account: Account
  folders: { path: string; folder: string }[]
  sinceMs: number | null
  maxNewPerFolder?: number
  signal?: AbortSignal
  checkAccess?: () => void
  onProgress?: (message: string, done: number, total: number) => void
}): Promise<{
  results: {
    folder: string
    path: string
    added: number
    flagsUpdated: number
    remainingNew: number
    error: string | null
  }[]
}> {
  const { getFolderMessage, listFolderLocalUids, updateFolderFlags, upsertFolderMessages } =
    await import('./folder-store')
  const { getMessage, listLocalUids, updateFlags, upsertMessages } = await import(
    './messages-store'
  )
  const { listNativeMailboxLocalUids, updateNativeMailboxFlags, upsertNativeMailboxMessages } =
    await import('./native-mailbox-store')
  void getFolderMessage
  void getMessage
  const password =
    (await getPassword(params.account.id, 'mail')) ??
    (await getPassword(params.account.id, 'mailUpdate'))
  if (!password) throw new Error('No saved mail credential')
  const signal = params.signal
  signal?.throwIfAborted()
  const client = makeClient(params.account, password)
  const onAbort = (): void => {
    abortImapClient(client)
  }
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    await connectImapClient(client, params.account, 'mailNetwork', signal)
    const results: {
      folder: string
      path: string
      added: number
      flagsUpdated: number
      remainingNew: number
      error: string | null
    }[] = []
    const maxNew = Math.max(1, Math.min(params.maxNewPerFolder ?? 300, 2000))
    for (const [index, entry] of params.folders.entries()) {
      params.checkAccess?.()
      signal?.throwIfAborted()
      params.onProgress?.(`Refreshing ${entry.folder}`, index, params.folders.length)
      try {
        const opened = await client.mailboxOpen(entry.path, { readOnly: true })
        const uidValidity = Number(opened.uidValidity)
        const query = params.sinceMs === null ? {} : { since: new Date(params.sinceMs) }
        const found = await client.search(query, { uid: true })
        if (!Array.isArray(found)) throw new Error('Server search failed')
        const serverUids = [...new Set(found.map(Number))]
        const localUids = new Set(
          entry.folder === 'inbox'
            ? listLocalUids(params.account.id, uidValidity)
            : entry.folder === 'sent' || entry.folder === 'drafts'
              ? listFolderLocalUids(params.account.id, entry.folder, uidValidity)
              : listNativeMailboxLocalUids(params.account.id, entry.path, uidValidity)
        )
        const missing = serverUids.filter((uid) => !localUids.has(uid)).sort((a, b) => b - a)
        const toFetch = missing.slice(0, maxNew)
        let added = 0
        const upsertParsed = async (uids: number[]): Promise<void> => {
          for (let start = 0; start < uids.length; start += 25) {
            params.checkAccess?.()
            signal?.throwIfAborted()
            const chunk = uids.slice(start, start + 25)
            const inboxBatch: Parameters<typeof upsertMessages>[0] = []
            const folderBatch: Parameters<typeof upsertFolderMessages>[0] = []
            const nativeBatch: Parameters<typeof upsertNativeMailboxMessages>[0] = []
            for await (const raw of client.fetch(
              chunk,
              { uid: true, source: true, flags: true, internalDate: true, envelope: true },
              { uid: true }
            )) {
              params.checkAccess?.()
              signal?.throwIfAborted()
              const parsed = await parseFetchedMessage({
                uid: Number(raw.uid),
                source: raw.source ? Buffer.from(raw.source) : undefined,
                flags: raw.flags,
                internalDate: asDate(raw.internalDate),
                envelope: raw.envelope
              })
              if (!parsed) continue
              const { extractVerificationCode } = await import('./verification')
              const code = extractVerificationCode(
                parsed.subject,
                parsed.bodyText || parsed.bodyHtml
              )
              if (entry.folder === 'inbox') {
                inboxBatch.push({
                  accountId: params.account.id,
                  uidValidity,
                  ...parsed,
                  isVerification: code !== null,
                  verificationCode: code
                })
              } else if (entry.folder === 'sent' || entry.folder === 'drafts') {
                folderBatch.push({
                  accountId: params.account.id,
                  folder: entry.folder,
                  uidValidity,
                  ...parsed
                })
              } else {
                nativeBatch.push({
                  accountId: params.account.id,
                  mailboxPath: entry.path,
                  uidValidity,
                  ...parsed
                })
              }
            }
            if (inboxBatch.length) upsertMessages(inboxBatch)
            if (folderBatch.length) upsertFolderMessages(folderBatch)
            if (nativeBatch.length) upsertNativeMailboxMessages(nativeBatch)
            added += inboxBatch.length + folderBatch.length + nativeBatch.length
          }
        }
        await upsertParsed(toFetch)

        const flagUpdates: { uid: number; flags: string[] }[] = []
        const existingServer = serverUids.filter((uid) => localUids.has(uid))
        for (let start = 0; start < existingServer.length; start += 200) {
          params.checkAccess?.()
          signal?.throwIfAborted()
          for await (const raw of client.fetch(
            existingServer.slice(start, start + 200),
            { uid: true, flags: true },
            { uid: true }
          )) {
            flagUpdates.push({ uid: Number(raw.uid), flags: Array.from(raw.flags ?? []) })
          }
        }
        let flagsUpdated = 0
        if (flagUpdates.length) {
          flagsUpdated =
            entry.folder === 'inbox'
              ? updateFlags(params.account.id, uidValidity, flagUpdates)
              : entry.folder === 'sent' || entry.folder === 'drafts'
                ? updateFolderFlags(params.account.id, entry.folder, uidValidity, flagUpdates)
                : updateNativeMailboxFlags(params.account.id, entry.path, uidValidity, flagUpdates)
        }
        results.push({
          folder: entry.folder,
          path: entry.path,
          added,
          flagsUpdated,
          remainingNew: Math.max(0, missing.length - toFetch.length),
          error: null
        })
      } catch (error) {
        params.checkAccess?.()
        signal?.throwIfAborted()
        results.push({
          folder: entry.folder,
          path: entry.path,
          added: 0,
          flagsUpdated: 0,
          remainingNew: 0,
          error: error instanceof Error ? error.message : String(error)
        })
      }
    }
    params.onProgress?.('Done', params.folders.length, params.folders.length)
    return { results }
  } finally {
    signal?.removeEventListener('abort', onAbort)
    if (signal?.aborted) {
      try {
        client.close()
      } catch {
        // Already closed.
      }
    } else {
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
}
