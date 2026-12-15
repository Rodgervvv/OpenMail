import { BrowserWindow } from 'electron'
import { ImapFlow } from 'imapflow'
import type { Account, FetchSummary } from '../shared/settings'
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
import { type SyncResult, syncAccount } from './imap-sync'
import { imapTransport } from './mail-server'
import { prunePermanent, updateFlags } from './messages-store'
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

const inFlight = new Map<string, Promise<SyncResult | null>>()
const realtimeWorkers = new Map<string, RealtimeWorker>()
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

export function notifyChanged(accountId?: string): void {
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send('messages:changed', { accountId })
  }
  // Sidebar counts just changed, so refresh the Dock badge too.
  updateDockBadge()
}

/** The floor each account syncs from, keyed by account id (null = all mail). */
async function syncFloors(list: Account[]): Promise<Map<string, number | null>> {
  const globalSyncFromMs = await getSyncFromMs()
  return new Map(list.map((account) => [account.id, accountSyncFloorMs(account, globalSyncFromMs)]))
}

/** Prune every account against its own floor. */
async function pruneAll(list: Account[]): Promise<void> {
  const floors = await syncFloors(list)
  prunePermanent(floors, ARCHIVE_RETENTION_MS, COMPLETED_CACHE_RETENTION_MS)
}

/** Sync one account and return its result (null when the account is gone). */
async function doSync(accountId: string): Promise<SyncResult | null> {
  const list = await accounts.list()
  const account = list.find((a) => a.id === accountId)
  if (!account) return null
  const globalSyncFromMs = await getSyncFromMs()
  const result = await syncAccount(account, accountSyncFloorMs(account, globalSyncFromMs))
  console.log(
    `[sync] ${account.email} added=${result.added} updated=${result.updated} archived=${result.archived} deleted=${result.deleted}`
  )
  notifyChanged(accountId)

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
  return result
}

/** Run `work`, or wait out the run already in flight for that account. */
function coalesce(
  accountId: string,
  work: () => Promise<SyncResult | null>
): Promise<SyncResult | null> {
  const existing = inFlight.get(accountId)
  if (existing) return existing
  const promise = (async () => {
    try {
      return await work()
    } catch (err) {
      console.error(`[sync] account=${accountId} failed:`, err)
      return null
    } finally {
      inFlight.delete(accountId)
    }
  })()
  inFlight.set(accountId, promise)
  return promise
}

async function runOne(accountId: string): Promise<void> {
  await coalesce(accountId, () => doSync(accountId))
}

/** The manual "fetch everything now" action behind the sidebar button. */
export async function fetchAllNow(): Promise<FetchSummary> {
  const list = await accounts.list()
  await pruneAll(list)
  const results = await Promise.all(
    list.map((account) =>
      coalesce(account.id, async () => {
        const globalSyncFromMs = await getSyncFromMs()
        const result = await syncAccount(account, accountSyncFloorMs(account, globalSyncFromMs))
        notifyChanged(account.id)
        return result
      })
    )
  )
  // One categorization pass at the end instead of one per account. Manual
  // "fetch all" is also a no-op when the endpoint is not configured.
  if (await canRunAutoCategorization()) {
    categorizePendingMessages().catch((err) =>
      console.error('[ai] auto-categorize pass failed:', err)
    )
  }
  notifyChanged()
  return {
    added: results.reduce((sum, result) => sum + (result?.added ?? 0), 0),
    failed: results.filter((result) => result === null).length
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
    runOne(worker.account.id).catch((err) =>
      console.error(`[imap:idle] ${worker.account.email} ${reason} sync failed:`, err)
    )
  }, REALTIME_SYNC_DEBOUNCE_MS)
}

async function applyRemoteFlagUpdate(
  worker: RealtimeWorker,
  uid: number,
  flags: Set<string> | string[]
): Promise<boolean> {
  if (worker.uidValidity === null) return false
  updateFlags(worker.account.id, worker.uidValidity, [{ uid, flags: Array.from(flags) }])
  notifyChanged(worker.account.id)
  return true
}

async function runRealtimeWorker(worker: RealtimeWorker): Promise<void> {
  while (!worker.stopped) {
    let client: ImapFlow | null = null
    try {
      const password = await getPassword(worker.account.id)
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

      await client.connect()
      const mailbox = await client.mailboxOpen('INBOX')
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
  runRealtimeWorker(worker).finally(() => {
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
  const list = await accounts.list()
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
  // Defense-in-depth prune, each account against its own sync floor.
  await pruneAll(list)
  await Promise.all(list.map((a) => runOne(a.id)))
  notifyChanged()
}

export async function triggerSync(accountId?: string): Promise<void> {
  if (accountId) {
    await runOne(accountId)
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
    syncAll().catch((err) => console.error('[sync] interval sync failed:', err))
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
  setTimeout(() => {
    syncAll().catch((err) => console.error('[sync] startup sync failed:', err))
  }, STARTUP_DELAY_MS)
  applyInterval().catch((err) => console.error('[sync] failed to apply interval:', err))
  reloadRealtimeSync().catch((err) => console.error('[imap:idle] failed to start watchers:', err))

  // Cross-device pulls run on their own short timer so changes made on
  // another device show up within a minute, independent of IMAP polling.
  if (!deviceSyncTimer) {
    deviceSyncTimer = setInterval(() => {
      pollDeviceSync().catch((err) => console.error('[device-sync] interval failed:', err))
    }, DEVICE_SYNC_POLL_MS)
    // Kick one round shortly after launch so a device that was offline while
    // another device changed things catches up without waiting a minute.
    setTimeout(() => {
      pollDeviceSync().catch((err) => console.error('[device-sync] startup round failed:', err))
    }, STARTUP_DELAY_MS)
  }
}

/** Re-read the configured interval and reschedule if it changed. */
export async function reloadInterval(): Promise<void> {
  await applyInterval()
}

export function stopScheduler(): void {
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
