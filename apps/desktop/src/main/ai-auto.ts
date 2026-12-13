import { BrowserWindow } from 'electron'
import type { AiReanalyzeRequest, AiReanalyzeResult } from '../shared/settings'
import { list as listAccounts } from './accounts-store'
import { categorizeMessage } from './ai-categorize'
import { getConfiguredAiClient, type ResolvedAiClient } from './ai-client'
import { applyCategoryAction, resolveCategoryAction } from './category-actions'
import { syncDeviceNow } from './device-sync'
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
import { getUiSettings, recordAiUsage } from './settings-store'
import {
  extractAnyVerificationCode,
  extractVerificationCode,
  normalizeVerificationCode
} from './verification'

const MAX_PER_PASS = 50
/** Larger one-shot pass the user can opt into when adding an account. */
export const INITIAL_ANALYZE_LIMIT = 100
/** Upper bound for one manual "analyze everything in this view" click. */
const MAX_MANUAL_DRAIN = 500
const NOTIFY_EVERY = 3

let running = false
/** Options for a trigger that landed while a pass was running. */
let queued: { accountId?: string; limit: number } | null = null

type CategorizeOptions = { accountId?: string; limit?: number }

function mergeOptions(
  first: { accountId?: string; limit: number } | null,
  next: { accountId?: string; limit: number }
): { accountId?: string; limit: number } {
  const accountId =
    first?.accountId && next.accountId && first.accountId === next.accountId
      ? first.accountId
      : undefined
  return {
    accountId,
    limit: Math.max(first?.limit ?? 0, next.limit)
  }
}

/**
 * Whether a background AI pass can actually call a model. Used by the sync
 * scheduler so an unconfigured endpoint, a listen-only device or the
 * categorize toggle turn into a no-op before any work is queued.
 */
export async function canRunAutoCategorization(): Promise<boolean> {
  const settings = await getUiSettings()
  if (!settings.aiFeatures.categorize) return false
  if (settings.deviceSync.enabled && settings.deviceSync.listenOnly) return false
  try {
    await getConfiguredAiClient()
    return true
  } catch {
    return false
  }
}

function broadcast(): void {
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send('messages:changed', {})
  }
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

  // Listen-only devices still need to pull snapshots (otherwise they'd never
  // catch decisions made by another device), but they must not call the model
  // themselves. Pull, then bail before the categorization loop.
  if (settings.deviceSync.enabled && settings.deviceSync.listenOnly) {
    await syncDeviceNow()
    return 0
  }

  // Unconfigured (or half-configured) endpoints are a no-op — the user
  // hasn't finished setup yet, not an error worth logging every pass.
  // The per-feature toggle is the same kind of no-op: the user turned
  // categorization off, so there's nothing to do.
  if (!settings.aiFeatures.categorize) return 0
  let ai: ResolvedAiClient
  try {
    ai = await getConfiguredAiClient()
  } catch {
    return 0
  }

  // Pull any snapshots from other devices first so messages already
  // categorized elsewhere get flagged locally and drop out of
  // `listUncategorizedRefs`. No-op when not connected.
  if (settings.deviceSync.enabled) {
    await syncDeviceNow()
  }

  const refs = listUncategorizedRefs(limit, accountId)
  if (refs.length === 0) return 0

  const accounts = await listAccounts()
  const accountsById = new Map(accounts.map((a) => [a.id, a]))

  let touched = 0
  for (const { accountId, uid } of refs) {
    const message = getMessage(accountId, uid)
    if (!message) continue
    try {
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
      setCategory(accountId, uid, result.categoryId)
      setAiMeta(accountId, uid, {
        priority: result.priority,
        needsReply: result.needsReply
      })
      const localCode =
        extractVerificationCode(
          message.subject,
          message.bodyText || message.bodyHtml || message.snippet
        ) ?? extractAnyVerificationCode(message.bodyText || message.bodyHtml || message.snippet)
      setVerification(
        accountId,
        uid,
        result.isVerification,
        normalizeVerificationCode(result.verificationCode) ?? localCode
      )
      if (settings.aiFeatures.summarize) {
        setAiSummary(accountId, uid, result.summary)
      }

      const account = accountsById.get(accountId)
      if (account) {
        const action = resolveCategoryAction(result.categoryId, settings)
        await applyCategoryAction(account, uid, action)
      }

      touched++
      if (touched % NOTIFY_EVERY === 0) broadcast()
    } catch (err) {
      console.error(`[ai] categorize failed accountId=${accountId} uid=${uid}:`, err)
    }
  }
  if (touched > 0) {
    broadcast()
    // Broadcast the new verdicts to other devices right away instead of
    // waiting for the next poll tick.
    if (settings.deviceSync.enabled) {
      syncDeviceNow().catch((err) =>
        console.error('[device-sync] push after categorize failed:', err)
      )
    }
  }
  console.log(`[ai] categorized ${touched}/${refs.length} messages`)
  return touched
}

/**
 * Serialized entry point used by the sync scheduler. If a pass is already
 * running, the request is remembered and replayed as soon as it finishes —
 * so a manual re-analysis that lands mid-pass still sees its rows handled.
 */
export async function categorizePendingMessages(options: CategorizeOptions = {}): Promise<void> {
  const requested = { accountId: options.accountId, limit: options.limit ?? MAX_PER_PASS }
  if (running) {
    queued = mergeOptions(queued, requested)
    return
  }
  running = true
  let current: { accountId?: string; limit: number } = requested
  try {
    for (;;) {
      await runCategorizePass(current.limit, current.accountId)
      if (!queued) break
      current = queued
      queued = null
    }
  } catch (err) {
    console.error('[ai] auto-categorize pass failed:', err)
  } finally {
    running = false
  }
}

/**
 * Clear the cached verdict for one message (or a whole visible list bucket)
 * and re-run the AI.
 *
 * - Single message: awaited, so the reader can re-fetch the fresh verdict as
 *   soon as the call resolves.
 * - Whole bucket: fire-and-forget drain (bounded by `MAX_MANUAL_DRAIN`); the
 *   list updates itself through `messages:changed` broadcasts.
 */
export async function reanalyze(request: AiReanalyzeRequest): Promise<AiReanalyzeResult> {
  // Check the endpoint before clearing cached verdicts: an unconfigured AI
  // must fail loudly instead of wiping results and then doing nothing.
  await getConfiguredAiClient()
  const refs =
    'query' in request
      ? listRefsForReanalysis(request.query)
      : [{ accountId: request.accountId, uid: request.uid }]
  const changed = resetCategorization(refs)
  if (changed === 0) return { queued: 0 }
  broadcast()

  if ('query' in request) {
    void drainInBackground()
  } else {
    await categorizePendingMessages()
  }
  return { queued: changed }
}

/** Work through the manual backlog without blocking the IPC caller. */
async function drainInBackground(): Promise<void> {
  let processed = 0
  while (processed < MAX_MANUAL_DRAIN) {
    const touched = await runCategorizePass(MAX_PER_PASS)
    if (touched === 0) break
    processed += touched
  }
  console.log(`[ai] manual re-analysis handled ${processed} messages`)
}
