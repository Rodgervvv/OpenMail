import { BrowserWindow, net } from 'electron'
import { ImapFlow } from 'imapflow'
import { i18nError } from '../shared/i18n'
import { isMailSyncActive } from '../shared/mail-sync-summary'
import type {
  Account,
  FetchSummary,
  MailAccountSyncStatus,
  MailFetchRequest,
  MailFolderSyncStatus,
  MailSyncSnapshot,
  MessageFolder,
  MessagesChange
} from '../shared/settings'
import {
  ARCHIVE_RETENTION_MS,
  accountSyncFloorMs,
  COMPLETED_CACHE_RETENTION_MS
} from '../shared/settings'
import * as accounts from './accounts-store'
import { getPassword } from './accounts-store'
import {
  canRunAutoCategorization,
  categorizePendingMessages,
  INITIAL_ANALYZE_LIMIT
} from './ai-auto'
import { syncDeviceNow } from './device-sync'
import { getFolderSyncState } from './folder-store'
import { classifyMailSyncFailure } from './imap-errors'
import { type ImapSyncProgress, syncAccount } from './imap-sync'
import { imapTransport } from './mail-server'
import { getSyncState, prunePermanent, updateFlags } from './messages-store'
import {
  promoteMailPermissionPrompt,
  runAsBackground,
  withLocalNetworkPermission
} from './permission-gate'
import { getPollIntervalMinutes, getSyncFromMs, getUiSettings } from './settings-store'
import { updateDockBadge } from './window-style'

const STARTUP_DELAY_MS = 2_000
const REALTIME_IDLE_MAX_MS = 29 * 60 * 1000
const REALTIME_RECONNECT_BASE_MS = 5_000
const REALTIME_RECONNECT_MAX_MS = 60_000
const REALTIME_SYNC_DEBOUNCE_MS = 1_500
/**
 * How often cross-device sync runs. A round is one folder listing plus the
 * downloads that changed, so a minute is cheap and makes a second device
 * feel live without hammering anything.
 */
const DEVICE_SYNC_POLL_MS = 60_000

const FOLDERS = ['inbox', 'sent', 'drafts'] as const
const inFlight = new Map<
  string,
  { promise: Promise<FetchSummary>; abort: AbortController; queuedRetry?: Promise<FetchSummary> }
>()
const mailStatus = new Map<string, MailAccountSyncStatus>()
const removedAccounts = new Set<string>()
const realtimePermissionPaused = new Set<string>()
let revision = 0
let round = 0
const realtimeWorkers = new Map<string, RealtimeWorker>()
let dockBadgeTimer: NodeJS.Timeout | null = null
let timer: NodeJS.Timeout | null = null
let currentIntervalMs: number | null = null
let deviceSyncTimer: NodeJS.Timeout | null = null

type RealtimeWorker = {
  account: Account
  stopped: boolean
  reconnectAttempt: number
  client: ImapFlow | null
  uidValidity: number | null
  syncTimer: NodeJS.Timeout | null
}

export function notifyChanged(
  accountId?: string,
  folder?: MessageFolder,
  received?: MessagesChange['received']
): void {
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send('messages:changed', {
      accountId,
      folder,
      received
    } satisfies MessagesChange)
  }
  scheduleDockBadge()
}

function scheduleDockBadge(): void {
  if (dockBadgeTimer) return
  dockBadgeTimer = setTimeout(() => {
    dockBadgeTimer = null
    updateDockBadge()
  }, 120)
}

function folderStatuses(
  create: (folder: MessageFolder) => MailFolderSyncStatus
): MailAccountSyncStatus['folders'] {
  return { inbox: create('inbox'), sent: create('sent'), drafts: create('drafts') }
}

function getAccountStatus(account: Account): MailAccountSyncStatus {
  const previous = mailStatus.get(account.id)
  if (previous && previous.label === account.label) return previous
  const status: MailAccountSyncStatus = {
    accountId: account.id,
    email: account.email,
    label: account.label,
    folders:
      previous?.folders ??
      folderStatuses((folder) => ({
        phase: 'idle',
        round: 0,
        received: 0,
        manual: false,
        retrying: false,
        lastSuccessfulAt:
          (folder === 'inbox'
            ? getSyncState(account.id)
            : getFolderSyncState(account.id, folder as 'sent' | 'drafts')
          ).lastSyncMs || null,
        finishedAt: null,
        failure: null
      }))
  }
  mailStatus.set(account.id, status)
  return status
}

export async function getMailSyncState(): Promise<MailSyncSnapshot> {
  const list = (await accounts.list()).filter(({ id }) => !removedAccounts.has(id))
  return { revision, accounts: list.map(getAccountStatus) }
}

function publishMailSyncState(): void {
  const snapshot: MailSyncSnapshot = { revision: ++revision, accounts: [...mailStatus.values()] }
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send('sync:state', snapshot)
  }
}

export function forgetMailSyncAccount(accountId: string): void {
  // Fence account-file reads that began before the removal was saved.
  removedAccounts.add(accountId)
  realtimePermissionPaused.delete(accountId)
  const worker = realtimeWorkers.get(accountId)
  if (worker) stopRealtimeWorker(worker)
  inFlight.get(accountId)?.abort.abort()
  if (mailStatus.delete(accountId)) publishMailSyncState()
}

export function restoreMailSyncAccount(accountId: string): void {
  removedAccounts.delete(accountId)
}

export function renameMailSyncAccount(account: Account): void {
  if (removedAccounts.has(account.id)) return
  getAccountStatus(account)
  publishMailSyncState()
}

/** Drop connections using the previous credential, then recheck only this mailbox. */
export async function refreshMailCredentials(accountId: string): Promise<void> {
  const worker = realtimeWorkers.get(accountId)
  if (worker) stopRealtimeWorker(worker)
  const current = inFlight.get(accountId)
  current?.abort.abort()
  await current?.promise
  await fetchAllNow({ accountIds: [accountId], retry: true })
  await reloadRealtimeSync()
}

async function categorizeAfterSync(account: Account): Promise<void> {
  // The add-account form records a one-shot choice for the first import.
  // `skip` suppresses this sync's pass entirely; `analyze` starts a larger
  // pass scoped to the new account; older accounts keep the normal global
  // pass. Unconfigured AI is a no-op.
  const choice = account.aiImportChoice
  if (choice) {
    await accounts.setAiImportChoice(account.id, null)
  }
  if (choice !== 'skip' && (await canRunAutoCategorization())) {
    const options =
      choice === 'analyze' ? { accountId: account.id, limit: INITIAL_ANALYZE_LIMIT } : undefined
    categorizePendingMessages(options).catch((err) =>
      console.error('[ai] auto-categorize pass failed:', err)
    )
  }
}

function reportProgress(account: MailAccountSyncStatus, event: ImapSyncProgress): void {
  const folder = account.folders[event.folder]
  if (event.type === 'changed') {
    notifyChanged(account.accountId, event.folder)
    return
  }
  if (!isMailSyncActive(folder)) return
  switch (event.type) {
    case 'receiving':
      folder.phase = 'receiving'
      break
    case 'stored': {
      folder.received += event.newMailUids.length
      const received = event.newMailUids.map((uid) => ({ uid, uidValidity: event.uidValidity }))
      notifyChanged(account.accountId, event.folder, received.length > 0 ? received : undefined)
      break
    }
    case 'succeeded':
      folder.phase = 'succeeded'
      folder.finishedAt = event.at
      folder.lastSuccessfulAt = event.at
      folder.failure = null
      break
    case 'failed':
      folder.phase = 'failed'
      folder.finishedAt = Date.now()
      folder.failure = classifyMailSyncFailure(event.error, net.isOnline())
      break
    case 'unavailable':
      folder.phase = 'unavailable'
      folder.finishedAt = Date.now()
      folder.failure = null
      break
  }
  publishMailSyncState()
}

/** Share the account's connection and queue an explicit retry of a failed folder. */
function runAccount(account: Account, manual = false, retry = false): Promise<FetchSummary> {
  if (removedAccounts.has(account.id)) return Promise.resolve({ added: 0, failed: 0 })
  const status = getAccountStatus(account)
  const existing = inFlight.get(account.id)
  if (existing) {
    if (manual) promoteMailPermissionPrompt()
    if (retry && FOLDERS.some((folder) => status.folders[folder].phase === 'failed')) {
      existing.queuedRetry ??= existing.promise.then((result) =>
        existing.abort.signal.aborted ? result : runAccount(account, true, true)
      )
      return existing.queuedRetry
    }
    if (manual && FOLDERS.some((folder) => !status.folders[folder].manual)) {
      for (const folder of FOLDERS) status.folders[folder].manual = true
      publishMailSyncState()
    }
    return existing.promise
  }
  if (
    !manual &&
    (status.folders.inbox.failure === 'credentials' ||
      status.folders.inbox.failure === 'permission')
  ) {
    return Promise.resolve({ added: 0, failed: 1 })
  }
  const newRound = round === 0 || (inFlight.size === 0 && !retry)
  if (newRound) round += 1
  const previous = status.folders
  status.folders = folderStatuses((folder) => ({
    ...previous[folder],
    phase: 'checking',
    round,
    received: previous[folder].round === round ? previous[folder].received : 0,
    manual,
    retrying: retry,
    finishedAt: null
  }))
  const receivedBefore = status.folders.inbox.received
  const abort = new AbortController()
  publishMailSyncState()

  const promise = (async () => {
    try {
      const floor = accountSyncFloorMs(account, await getSyncFromMs())
      abort.signal.throwIfAborted()
      if (
        prunePermanent(
          new Map([[account.id, floor]]),
          ARCHIVE_RETENTION_MS,
          COMPLETED_CACHE_RETENTION_MS
        ) > 0
      ) {
        notifyChanged(account.id)
      }
      const result = await syncAccount(
        account,
        floor,
        (progress) => {
          if (!abort.signal.aborted) reportProgress(status, progress)
        },
        abort.signal
      )
      if (realtimePermissionPaused.delete(account.id)) {
        void reloadRealtimeSync()
      }
      console.log(
        `[sync] account=${account.id} added=${result.added} updated=${result.updated} archived=${result.archived} deleted=${result.deleted}`
      )
    } catch (err) {
      if (!abort.signal.aborted) {
        for (const folder of FOLDERS) reportProgress(status, { folder, type: 'failed', error: err })
        console.error(`[sync] account=${account.id} failed:`, err)
      }
    } finally {
      inFlight.delete(account.id)
    }
    if (!abort.signal.aborted && status.folders.inbox.phase === 'succeeded') {
      void categorizeAfterSync(account).catch((err) =>
        console.error('[ai] after sync failed:', err)
      )
    }
    return {
      added: status.folders.inbox.received - receivedBefore,
      failed: status.folders.inbox.phase === 'failed' ? 1 : 0
    }
  })()
  inFlight.set(account.id, { promise, abort })
  return promise
}

async function runOne(accountId: string): Promise<FetchSummary | null> {
  const account = (await accounts.list()).find((item) => item.id === accountId)
  return account ? runAccount(account) : null
}

export async function fetchAllNow(request: MailFetchRequest = {}): Promise<FetchSummary> {
  const list = await accounts.list()
  const ids = request.accountIds === undefined ? null : new Set(request.accountIds)
  const target = ids ? list.filter((account) => ids.has(account.id)) : list
  const results = await Promise.all(
    target.map((account) => runAccount(account, true, request.retry))
  )
  return {
    added: results.reduce((sum, result) => sum + result.added, 0),
    failed: results.reduce((sum, result) => sum + result.failed, 0)
  }
}

function attachImapErrorHandler(client: ImapFlow, accountEmail: string): ImapFlow {
  client.on('error', (err) => {
    const code = (err as { code?: string } | null)?.code
    const method =
      code === 'EPIPE' || code === 'ECONNRESET' || code === 'ETIMEDOUT' ? 'warn' : 'error'
    console[method](`[imap:idle] ${accountEmail} connection error${code ? ` (${code})` : ''}:`, err)
  })
  return client
}

function makeRealtimeClient(account: Account, password: string): ImapFlow {
  return attachImapErrorHandler(
    new ImapFlow({
      ...imapTransport(account.imap),
      auth: { user: account.username || account.email, pass: password },
      logger: false,
      disableAutoIdle: true,
      maxIdleTime: REALTIME_IDLE_MAX_MS,
      connectionTimeout: 15_000,
      greetingTimeout: 10_000,
      socketTimeout: 60_000
    }),
    account.email
  )
}

/** Exponential reconnect delay, capped so a broken server cannot stall forever. */
export function computeReconnectDelay(attempt: number): number {
  return Math.min(
    REALTIME_RECONNECT_BASE_MS * Math.max(1, 2 ** Math.max(0, attempt - 1)),
    REALTIME_RECONNECT_MAX_MS
  )
}

async function closeRealtimeClient(client: ImapFlow | null): Promise<void> {
  if (!client) return
  try {
    await client.logout()
  } catch {
    // ignore
  }
}

function scheduleRealtimeSync(worker: RealtimeWorker, reason: string): void {
  if (worker.stopped || worker.syncTimer) return
  worker.syncTimer = setTimeout(() => {
    worker.syncTimer = null
    runAsBackground(() => runOne(worker.account.id)).catch((err) =>
      console.error(`[imap:idle] ${worker.account.email} ${reason} sync failed:`, err)
    )
  }, REALTIME_SYNC_DEBOUNCE_MS)
}

async function applyRemoteFlagUpdate(
  worker: RealtimeWorker,
  uid: number,
  flags: Set<string> | string[]
): Promise<boolean> {
  if (worker.stopped || worker.uidValidity === null) return false
  if (updateFlags(worker.account.id, worker.uidValidity, [{ uid, flags: Array.from(flags) }]) > 0) {
    notifyChanged(worker.account.id, 'inbox')
  }
  return true
}

async function runRealtimeWorker(worker: RealtimeWorker): Promise<void> {
  while (!worker.stopped) {
    let client: ImapFlow | null = null
    try {
      const password = await getPassword(worker.account.id, 'mail')
      if (worker.stopped) return
      if (!password) {
        console.warn(`[imap:idle] no password for ${worker.account.email}; stopping watcher`)
        worker.stopped = true
        return
      }

      client = makeRealtimeClient(worker.account, password)
      worker.client = client
      const currentClient = client

      client.on('exists', (data) => {
        if (data.path !== 'INBOX') return
        if (data.count === data.prevCount) return
        scheduleRealtimeSync(worker, 'exists')
      })

      client.on('expunge', (data) => {
        if (data.path !== 'INBOX') return
        scheduleRealtimeSync(worker, 'expunge')
      })

      client.on('flags', (data) => {
        if (data.path !== 'INBOX') return
        ;(async () => {
          if (typeof data.uid === 'number') {
            const applied = await applyRemoteFlagUpdate(worker, data.uid, data.flags)
            if (applied) return
          }

          try {
            const fetched = await currentClient.fetchOne(String(data.seq), {
              uid: true,
              flags: true
            })
            const uid = fetched && typeof fetched.uid === 'number' ? fetched.uid : null
            const flags = fetched !== false && fetched.flags ? fetched.flags : data.flags
            if (uid !== null) {
              const applied = await applyRemoteFlagUpdate(worker, uid, flags)
              if (applied) return
            }
          } catch (err) {
            console.warn(
              `[imap:idle] ${worker.account.email} failed to resolve flags event seq=${data.seq}:`,
              err
            )
          }

          scheduleRealtimeSync(worker, 'flags')
        })().catch((err) =>
          console.error(`[imap:idle] ${worker.account.email} flags update failed:`, err)
        )
      })

      client.on('close', () => {
        if (worker.stopped) return
        console.warn(`[imap:idle] ${worker.account.email} connection closed`)
      })

      await withLocalNetworkPermission('mailNetwork', worker.account.imap.host, () =>
        currentClient.connect()
      )
      const mailbox = await currentClient.mailboxOpen('INBOX')
      worker.uidValidity = Number(mailbox.uidValidity)
      worker.reconnectAttempt = 0
      scheduleRealtimeSync(worker, 'connected')
      console.log(`[imap:idle] watching ${worker.account.email}`)

      while (!worker.stopped) {
        const continued = await client.idle()
        if (!continued) break
      }
    } catch (err) {
      if (!worker.stopped) {
        console.error(`[imap:idle] ${worker.account.email} watcher failed:`, err)
        const failure = classifyMailSyncFailure(err, net.isOnline())
        if (failure === 'credentials') {
          worker.stopped = true
        } else if (failure === 'permission') {
          realtimePermissionPaused.add(worker.account.id)
          return
        }
      }
    } finally {
      worker.client = null
      worker.uidValidity = null
      await closeRealtimeClient(client)
    }

    if (worker.stopped) return

    worker.reconnectAttempt += 1
    const delay = computeReconnectDelay(worker.reconnectAttempt)
    console.log(`[imap:idle] reconnecting ${worker.account.email} in ${Math.round(delay / 1000)}s`)
    await new Promise((resolve) => setTimeout(resolve, delay))
  }
}

function startRealtimeWorker(account: Account): void {
  if (mailStatus.get(account.id)?.folders.inbox.failure === 'credentials') return
  if (realtimePermissionPaused.has(account.id)) return
  const existing = realtimeWorkers.get(account.id)
  if (existing) {
    existing.account = account
    return
  }
  const worker: RealtimeWorker = {
    account,
    stopped: false,
    reconnectAttempt: 0,
    client: null,
    uidValidity: null,
    syncTimer: null
  }
  realtimeWorkers.set(account.id, worker)
  runAsBackground(() => runRealtimeWorker(worker)).finally(() => {
    if (realtimeWorkers.get(account.id) === worker) {
      realtimeWorkers.delete(account.id)
    }
  })
}

function stopRealtimeWorker(worker: RealtimeWorker): void {
  worker.stopped = true
  if (worker.syncTimer) {
    clearTimeout(worker.syncTimer)
    worker.syncTimer = null
  }
  void closeRealtimeClient(worker.client)
  realtimeWorkers.delete(worker.account.id)
}

export async function reloadRealtimeSync(): Promise<void> {
  const list = (await accounts.list()).filter(({ id }) => !removedAccounts.has(id))
  const wanted = new Map(list.map((account) => [account.id, account]))

  for (const worker of realtimeWorkers.values()) {
    const next = wanted.get(worker.account.id)
    if (!next) {
      stopRealtimeWorker(worker)
      continue
    }
    worker.account = next
  }

  for (const account of list) {
    startRealtimeWorker(account)
  }
}

export async function syncAll(): Promise<void> {
  const list = await accounts.list()
  await Promise.all(list.map((account) => runAccount(account)))
}

export async function triggerSync(accountId?: string): Promise<void> {
  if (accountId) {
    const result = await runOne(accountId)
    if (result?.failed) throw i18nError('mailSync.unknown')
  } else {
    await syncAll()
  }
}

async function applyInterval(): Promise<void> {
  const minutes = await getPollIntervalMinutes()
  const ms = minutes * 60 * 1000
  if (timer && currentIntervalMs === ms) return
  if (timer) clearInterval(timer)
  currentIntervalMs = ms
  timer = setInterval(() => {
    runAsBackground(() => syncAll()).catch((err) =>
      console.error('[sync] interval sync failed:', err)
    )
  }, ms)
  console.log(`[sync] interval set to ${minutes} min`)
}

/**
 * Tick cross-device sync. The engine serializes itself, so an overlapping
 * tick (or a manual "Sync now") just queues one follow-up round.
 */
async function pollDeviceSync(): Promise<void> {
  const settings = await getUiSettings()
  if (!settings.deviceSync.enabled) return
  try {
    await syncDeviceNow()
    notifyChanged()
  } catch (err) {
    console.error('[device-sync] poll failed:', err)
  }
}

export function startScheduler(): void {
  if (timer) return
  scheduleDockBadge()
  setTimeout(() => {
    runAsBackground(() => syncAll()).catch((err) =>
      console.error('[sync] startup sync failed:', err)
    )
  }, STARTUP_DELAY_MS)
  applyInterval().catch((err) => console.error('[sync] failed to apply interval:', err))
  reloadRealtimeSync().catch((err) => console.error('[imap:idle] failed to start watchers:', err))

  // Cross-device pulls run on their own short timer so changes made on
  // another device show up within a minute, independent of IMAP polling.
  if (!deviceSyncTimer) {
    deviceSyncTimer = setInterval(() => {
      runAsBackground(() => pollDeviceSync()).catch((err) =>
        console.error('[device-sync] interval failed:', err)
      )
    }, DEVICE_SYNC_POLL_MS)
    // Kick one round shortly after launch so a device that was offline while
    // another device changed things catches up without waiting a minute.
    setTimeout(() => {
      runAsBackground(() => pollDeviceSync()).catch((err) =>
        console.error('[device-sync] startup round failed:', err)
      )
    }, STARTUP_DELAY_MS)
  }
}

/** Re-read the configured interval and reschedule if it changed. */
export async function reloadInterval(): Promise<void> {
  await applyInterval()
}

export function stopScheduler(): void {
  if (dockBadgeTimer) {
    clearTimeout(dockBadgeTimer)
    dockBadgeTimer = null
  }
  for (const { abort } of inFlight.values()) abort.abort()
  if (timer) {
    clearInterval(timer)
    timer = null
    currentIntervalMs = null
  }
  if (deviceSyncTimer) {
    clearInterval(deviceSyncTimer)
    deviceSyncTimer = null
  }
  for (const worker of [...realtimeWorkers.values()]) {
    stopRealtimeWorker(worker)
  }
}
