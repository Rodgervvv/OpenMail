import { BrowserWindow } from 'electron'
import { i18nError } from '../shared/i18n'
import type {
  Account,
  AiReanalyzeRequest,
  AiReanalyzeResult,
  CategorizationResult,
  MessageWithBody,
  UiSettings
} from '../shared/settings'
import { list as listAccounts } from './accounts-store'
import { categorizeMessage } from './ai-categorize'
import { getConfiguredAiClient, type ResolvedAiClient } from './ai-client'
import { applyCategoryAction, resolveCategoryAction } from './category-actions'
import { requestDeviceSyncSoon, syncDeviceNow } from './device-sync'
import {
  getMessage,
  listRefsForReanalysis,
  listUncategorizedRefs,
  resetCategorization,
  setAiMeta,
  setAiSummary,
  setCategory,
  setVerification
} from './messages-store'
import { getUiSettings, isAiEnabled, recordAiUsage } from './settings-store'
import { resolveVerification } from './verification'
import { updateDockBadge } from './window-style'

const MAX_PER_PASS = 50
/** Larger one-shot pass the user can opt into when adding an account. */
export const INITIAL_ANALYZE_LIMIT = 100
/** Upper bound for one manual "analyze everything in this view" click. */
const MAX_MANUAL_DRAIN = 500
const NOTIFY_EVERY = 3

type MessageRef = { accountId: string; uid: number }
type CategorizeOptions = { accountId?: string; limit?: number }

export type QueuedCategorizeJob =
  | { kind: 'single'; accountId: string; uid: number }
  | { kind: 'refs'; refs: MessageRef[] }
  | { kind: 'background'; accountId?: string; limit: number }

type RunnerSingleJob = Extract<QueuedCategorizeJob, { kind: 'single' }> & {
  resolve: () => void
  reject: (error: unknown) => void
}

type RunnerJob =
  | RunnerSingleJob
  | Extract<QueuedCategorizeJob, { kind: 'refs' }>
  | Extract<QueuedCategorizeJob, { kind: 'background' }>

/**
 * Explicit-message work runs first so a reader click cannot be dropped behind
 * a background batch. Background passes are coalesced, mirroring the previous
 * scheduler behavior without overwriting queued single-message targets.
 */
export class CategorizeJobQueue<T extends QueuedCategorizeJob = QueuedCategorizeJob> {
  private priority: T[] = []
  private manual: T[] = []
  private background: T[] = []

  enqueue(job: T): void {
    if (job.kind === 'single') {
      this.priority.push(job)
      return
    }
    if (job.kind === 'refs') {
      this.manual.push(job)
      return
    }

    const tail = this.background[this.background.length - 1]
    if (tail?.kind === 'background') {
      const previous = tail as Extract<QueuedCategorizeJob, { kind: 'background' }>
      const next = job as Extract<QueuedCategorizeJob, { kind: 'background' }>
      const accountId =
        previous.accountId && next.accountId && previous.accountId === next.accountId
          ? previous.accountId
          : undefined
      this.background[this.background.length - 1] = {
        ...previous,
        accountId,
        limit: Math.max(previous.limit, next.limit)
      } as T
      return
    }
    this.background.push(job)
  }

  next(): T | undefined {
    return this.priority.shift() ?? this.manual.shift() ?? this.background.shift()
  }

  takePriority(): T | undefined {
    return this.priority.shift()
  }

  hasPriority(): boolean {
    return this.priority.length > 0
  }

  hasManual(): boolean {
    return this.manual.length > 0
  }

  hasPending(): boolean {
    return this.priority.length + this.manual.length + this.background.length > 0
  }

  clear(): T[] {
    return [...this.priority.splice(0), ...this.manual.splice(0), ...this.background.splice(0)]
  }
}

const jobs = new CategorizeJobQueue<RunnerJob>()
let activeRun: Promise<void> | null = null

/**
 * Whether a background AI pass can actually call a model. Used by the sync
 * scheduler so an unconfigured endpoint, a listen-only device or the
 * categorize toggle turn into a no-op before any work is queued.
 */
export async function canRunAutoCategorization(): Promise<boolean> {
  const settings = await getUiSettings()
  if (!settings.aiEnabled || !settings.aiFeatures.categorize) return false
  if (settings.deviceSync.enabled && settings.deviceSync.listenOnly) return false
  try {
    await getConfiguredAiClient()
    return true
  } catch {
    return false
  }
}

/** Drop queued AI work immediately when the master switch is turned off. */
export function cancelPendingAiWork(): void {
  for (const job of jobs.clear()) {
    if (job.kind === 'single') job.reject(i18nError('errors.ai.masterDisabled'))
  }
}

function broadcast(accountId?: string): void {
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send('messages:changed', { accountId })
  }
  updateDockBadge()
}

function persistResult(
  message: MessageWithBody,
  result: CategorizationResult,
  includeSummary: boolean
): void {
  const accountId = message.accountId
  const uid = message.uid
  setCategory(accountId, uid, result.categoryId)
  const verification = resolveVerification(
    message.subject,
    message.bodyText || message.bodyHtml || message.snippet,
    result.isVerification
  )
  setVerification(accountId, uid, verification.isVerification, verification.verificationCode)
  setAiMeta(accountId, uid, {
    priority: verification.isVerification ? null : result.priority,
    needsReply: result.needsReply
  })
  if (includeSummary) setAiSummary(accountId, uid, result.summary)
}

async function analyzeMessage(
  message: MessageWithBody,
  settings: UiSettings,
  ai: ResolvedAiClient,
  accountsById: Map<string, Account>
): Promise<void> {
  const result = await categorizeMessage({
    message,
    categories: settings.categories,
    allowUncategorized: settings.allowUncategorized,
    model: ai.model,
    summaryLanguage: settings.summaryLanguage,
    includeSummary: settings.aiFeatures.summarize,
    includeVerdict: true
  })
  recordAiUsage('categorize', result.usage).catch(() => {})
  persistResult(message, result, settings.aiFeatures.summarize)

  const account = accountsById.get(message.accountId)
  if (account) {
    const action = resolveCategoryAction(result.categoryId, settings)
    await applyCategoryAction(account, message.uid, action)
  }
}

async function reanalyzeSingleMessage(ref: MessageRef): Promise<void> {
  const settings = await getUiSettings()
  const ai = await getConfiguredAiClient()
  const message = getMessage(ref.accountId, ref.uid)
  if (!message) throw new Error(`message not found: accountId=${ref.accountId} uid=${ref.uid}`)

  const accounts = await listAccounts()
  const accountsById = new Map(accounts.map((account) => [account.id, account]))
  await analyzeMessage(message, settings, ai, accountsById)
  broadcast(ref.accountId)
  if (settings.deviceSync.enabled) requestDeviceSyncSoon()
}

async function runCategorizeRefs(
  refs: MessageRef[],
  settings: UiSettings,
  ai: ResolvedAiClient,
  source: 'manual' | 'background'
): Promise<number> {
  if (refs.length === 0) return 0
  const accounts = await listAccounts()
  const accountsById = new Map(accounts.map((account) => [account.id, account]))

  let touched = 0
  for (const ref of refs) {
    if (!(await isAiEnabled())) break
    await runPendingSingles()
    if (!(await isAiEnabled())) break
    if (source === 'background' && jobs.hasManual()) break

    try {
      const message = getMessage(ref.accountId, ref.uid)
      if (!message) continue
      // A priority single-message request may have already handled this row.
      if (message.categorizedAt !== null) continue

      await analyzeMessage(message, settings, ai, accountsById)
      touched++
      if (touched % NOTIFY_EVERY === 0) broadcast(ref.accountId)
    } catch (error) {
      console.error(`[ai] categorize failed accountId=${ref.accountId} uid=${ref.uid}:`, error)
    }
  }

  if (touched > 0) {
    broadcast()
    if (settings.deviceSync.enabled) {
      if (source === 'manual') {
        requestDeviceSyncSoon()
      } else {
        syncDeviceNow().catch((error) =>
          console.error('[device-sync] push after categorize failed:', error)
        )
      }
    }
  }
  return touched
}

/**
 * One pass over every cached message the AI hasn't seen yet — assigns a
 * category, priority and needs-reply verdict, and writes the one-sentence
 * summary. Runs over archived messages too: the user wants AI data persisted
 * regardless of inbox state.
 *
 * Returns how many messages were categorized. Never throws; per-message
 * failures are logged so one bad message doesn't stop the pass.
 */
async function runCategorizePass(limit: number, accountId?: string): Promise<number> {
  const settings = await getUiSettings()

  if (!settings.aiEnabled) return 0
  if (settings.deviceSync.enabled && settings.deviceSync.listenOnly) {
    await syncDeviceNow()
    return 0
  }
  if (!settings.aiFeatures.categorize) return 0

  let ai: ResolvedAiClient
  try {
    ai = await getConfiguredAiClient()
  } catch {
    return 0
  }

  if (settings.deviceSync.enabled) {
    await syncDeviceNow()
  }

  const refs = listUncategorizedRefs(limit, accountId)
  if (refs.length === 0) return 0

  const touched = await runCategorizeRefs(refs, settings, ai, 'background')
  console.log(`[ai] categorized ${touched}/${refs.length} messages`)
  return touched
}

async function runManualReanalysis(refs: MessageRef[]): Promise<void> {
  const settings = await getUiSettings()
  const ai = await getConfiguredAiClient()
  const touched = await runCategorizeRefs(refs, settings, ai, 'manual')
  console.log(`[ai] manual re-analysis handled ${touched}/${refs.length} messages`)
}

async function runPendingSingles(): Promise<void> {
  while (jobs.hasPriority()) {
    if (!(await isAiEnabled())) {
      cancelPendingAiWork()
      return
    }
    const job = jobs.takePriority() as RunnerSingleJob | undefined
    if (!job) return
    await executeSingleJob(job)
  }
}

async function executeSingleJob(job: RunnerSingleJob): Promise<void> {
  try {
    await reanalyzeSingleMessage({ accountId: job.accountId, uid: job.uid })
    job.resolve()
  } catch (error) {
    console.error(`[ai] reanalyze failed accountId=${job.accountId} uid=${job.uid}:`, error)
    job.reject(error)
  }
}

async function drainQueue(): Promise<void> {
  while (jobs.hasPending()) {
    if (!(await isAiEnabled())) {
      cancelPendingAiWork()
      return
    }
    const job = jobs.next()
    if (!job) return

    try {
      if (job.kind === 'single') {
        await executeSingleJob(job)
      } else if (job.kind === 'refs') {
        await runManualReanalysis(job.refs)
      } else {
        await runCategorizePass(job.limit, job.accountId)
      }
    } catch (error) {
      console.error('[ai] auto-categorize pass failed:', error)
    }
  }
}

function scheduleRun(): Promise<void> {
  if (activeRun) return activeRun
  activeRun = drainQueue().finally(() => {
    activeRun = null
    if (jobs.hasPending()) void scheduleRun()
  })
  return activeRun
}

function enqueueSingle(ref: MessageRef): Promise<void> {
  let resolveJob!: () => void
  let rejectJob!: (error: unknown) => void
  const promise = new Promise<void>((resolve, reject) => {
    resolveJob = resolve
    rejectJob = reject
  })
  jobs.enqueue({
    kind: 'single',
    accountId: ref.accountId,
    uid: ref.uid,
    resolve: resolveJob,
    reject: rejectJob
  })
  void scheduleRun()
  return promise
}

/**
 * Serialized entry point used by the sync scheduler. If a pass is already
 * running, the request is remembered and replayed as soon as it finishes.
 */
export async function categorizePendingMessages(options: CategorizeOptions = {}): Promise<void> {
  if (!(await isAiEnabled())) return
  jobs.enqueue({
    kind: 'background',
    accountId: options.accountId,
    limit: options.limit ?? MAX_PER_PASS
  })
  await scheduleRun()
}

/**
 * Clear the cached verdict for one message (or a whole visible list bucket)
 * and re-run the AI.
 *
 * - Single message: awaited, so the reader can re-fetch the fresh verdict as
 *   soon as the call resolves.
 * - Whole bucket: fire-and-forget work over exactly the refs in that view;
 *   the list updates itself through `messages:changed` broadcasts.
 */
export async function reanalyze(request: AiReanalyzeRequest): Promise<AiReanalyzeResult> {
  await getConfiguredAiClient()

  if ('query' in request) {
    const refs = listRefsForReanalysis(request.query).slice(0, MAX_MANUAL_DRAIN)
    const changed = resetCategorization(refs)
    if (changed === 0) return { queued: 0 }
    broadcast()
    jobs.enqueue({ kind: 'refs', refs })
    void scheduleRun()
    return { queued: changed }
  }

  if (!getMessage(request.accountId, request.uid)) return { queued: 0 }
  await enqueueSingle({ accountId: request.accountId, uid: request.uid })
  return { queued: 1 }
}
