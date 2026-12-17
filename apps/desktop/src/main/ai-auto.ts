import { BrowserWindow } from 'electron'
import { i18nError } from '../shared/i18n'
import type { PermissionPromptMode } from '../shared/permissions'
import {
  type Account,
  type AiAnalysisProgress,
  type AiReanalyzeRequest,
  type AiReanalyzeResult,
  type CategorizationResult,
  isAiUsable,
  type MessageWithBody,
  type UiSettings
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
  setAiMeta,
  setAiSummary,
  setCategory,
  setVerification
} from './messages-store'
import { currentPermissionMode, runWithPermissionMode } from './permission-gate'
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
  | { kind: 'single'; accountId: string; uid: number; mode?: PermissionPromptMode }
  | { kind: 'refs'; refs: MessageRef[]; mode?: PermissionPromptMode }
  | { kind: 'background'; accountId?: string; limit: number; mode?: PermissionPromptMode }

type RunnerSingleJob = Extract<QueuedCategorizeJob, { kind: 'single' }> & {
  resolve: () => void
  reject: (error: unknown) => void
}

type RunnerJob =
  | RunnerSingleJob
  | (Extract<QueuedCategorizeJob, { kind: 'refs' }> & {
      report?: ReportAnalysis
      lastProgress?: AiAnalysisProgress
    })
  | Extract<QueuedCategorizeJob, { kind: 'background' }>
type ReportAnalysis = (progress: AiAnalysisProgress) => void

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
        limit: Math.max(previous.limit, next.limit),
        mode:
          previous.mode === 'interactive' || next.mode === 'interactive'
            ? 'interactive'
            : (previous.mode ?? next.mode)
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
let cancellationEpoch = 0

/**
 * Whether a background AI pass can actually call a model. Used by the sync
 * scheduler so an unconfigured endpoint, a listen-only device or the
 * categorize toggle turn into a no-op before any work is queued.
 */
export async function canRunAutoCategorization(): Promise<boolean> {
  const settings = await getUiSettings()
  if (!isAiUsable(settings) || !settings.aiFeatures.categorize) return false
  if (settings.deviceSync.enabled && settings.deviceSync.listenOnly) return false
  return true
}

/** Drop queued AI work immediately when the master switch is turned off. */
export function cancelPendingAiWork(): void {
  cancellationEpoch += 1
  for (const job of jobs.clear()) {
    if (job.kind === 'single') job.reject(i18nError('errors.ai.masterDisabled'))
    if (job.kind === 'refs') {
      const last = job.lastProgress
      job.report?.({
        status: 'cancelled',
        total: last?.total ?? job.refs.length,
        succeeded: last?.succeeded ?? 0,
        failed: last?.failed ?? 0
      })
    }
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
  source: 'manual' | 'background',
  report?: ReportAnalysis
): Promise<number> {
  if (refs.length === 0) return 0
  const epoch = cancellationEpoch
  const accounts = await listAccounts()
  const accountsById = new Map(accounts.map((account) => [account.id, account]))

  let touched = 0
  let failed = 0
  const progress = (status: AiAnalysisProgress['status']): void => {
    report?.({ status, total: refs.length, succeeded: touched, failed })
  }
  progress('running')
  for (const ref of refs) {
    if (!(await isAiEnabled()) || epoch !== cancellationEpoch) break
    await runPendingSingles()
    if (!(await isAiEnabled()) || epoch !== cancellationEpoch) break
    if (source === 'background' && jobs.hasManual()) break

    try {
      const message = getMessage(ref.accountId, ref.uid)
      if (!message) {
        failed += 1
        continue
      }
      // A priority single-message request may have already handled this row.
      if (source === 'background' && message.categorizedAt !== null) continue

      await analyzeMessage(message, settings, ai, accountsById)
      touched++
      if (touched % NOTIFY_EVERY === 0) broadcast(ref.accountId)
    } catch (error) {
      failed += 1
      console.error(`[ai] categorize failed accountId=${ref.accountId} uid=${ref.uid}:`, error)
    } finally {
      if (report) progress('running')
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
  if (report) progress(touched + failed < refs.length ? 'cancelled' : 'finished')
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

async function runManualReanalysis(job: Extract<RunnerJob, { kind: 'refs' }>): Promise<void> {
  const settings = await getUiSettings()
  const ai = await getConfiguredAiClient()
  const touched = await runCategorizeRefs(job.refs, settings, ai, 'manual', job.report)
  console.log(`[ai] manual re-analysis handled ${touched}/${job.refs.length} messages`)
}

async function runPendingSingles(): Promise<void> {
  while (jobs.hasPriority()) {
    if (!(await isAiEnabled())) {
      cancelPendingAiWork()
      return
    }
    const job = jobs.takePriority() as RunnerSingleJob | undefined
    if (!job) return
    await runWithPermissionMode(job.mode ?? currentPermissionMode(), () => executeSingleJob(job))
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
      await runWithPermissionMode(job.mode ?? currentPermissionMode(), async () => {
        if (job.kind === 'single') {
          await executeSingleJob(job)
        } else if (job.kind === 'refs') {
          await runManualReanalysis(job)
        } else {
          await runCategorizePass(job.limit, job.accountId)
        }
      })
    } catch (error) {
      if (job.kind === 'refs') {
        const last = job.lastProgress
        job.report?.({
          status: 'finished',
          total: last?.total ?? job.refs.length,
          succeeded: last?.succeeded ?? 0,
          failed: Math.max(
            last?.failed ?? 0,
            (last?.total ?? job.refs.length) - (last?.succeeded ?? 0)
          )
        })
      }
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
    mode: currentPermissionMode(),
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
    limit: options.limit ?? MAX_PER_PASS,
    mode: currentPermissionMode()
  })
  await scheduleRun()
}

/**
 * Re-run the AI for a message or a visible list bucket.
 *
 * - Single message: awaited, so the reader can re-fetch the fresh verdict as
 *   soon as the call resolves.
 * - Whole bucket: fire-and-forget work over exactly the refs in that view;
 *   the list updates itself through `messages:changed` broadcasts.
 */
export async function reanalyze(
  request: AiReanalyzeRequest,
  report?: ReportAnalysis
): Promise<AiReanalyzeResult> {
  await getConfiguredAiClient()

  if ('query' in request) {
    const refs = listRefsForReanalysis(request.query).slice(0, MAX_MANUAL_DRAIN)
    if (refs.length === 0) return { queued: 0 }
    report?.({ status: 'queued', total: refs.length, succeeded: 0, failed: 0 })
    const job: Extract<RunnerJob, { kind: 'refs' }> = {
      kind: 'refs',
      refs,
      mode: currentPermissionMode()
    }
    job.report = (progress) => {
      job.lastProgress = progress
      report?.(progress)
    }
    jobs.enqueue(job)
    void scheduleRun()
    return { queued: refs.length }
  }

  if (!getMessage(request.accountId, request.uid)) return { queued: 0 }
  await enqueueSingle({ accountId: request.accountId, uid: request.uid })
  return { queued: 1 }
}
