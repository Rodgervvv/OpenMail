import { BrowserWindow } from 'electron'
import type { AiReanalyzeRequest, AiReanalyzeResult } from '../shared/settings'
import { list as listAccounts } from './accounts-store'
import { categorizeMessage } from './ai-categorize'
import { getConfiguredAiClient, type ResolvedAiClient } from './ai-client'
import { applyCategoryAction, resolveCategoryAction } from './category-actions'
import { pushMessageOverlay, syncCloudNow } from './cloud-sync'
import {
  getMessage,
  listRefsForReanalysis,
  listUncategorizedRefs,
  resetCategorization,
  setAiMeta,
  setAiSummary,
  setCategory
} from './messages-store'
import { getUiSettings, recordAiUsage } from './settings-store'

const MAX_PER_PASS = 100
/** Upper bound for one manual "analyze everything in this view" click. */
const MAX_MANUAL_DRAIN = 500
const NOTIFY_EVERY = 3

let running = false
/** A manual trigger landed while a pass was running — run again when it ends. */
let passRequested = false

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
async function runCategorizePass(limit: number): Promise<number> {
  const settings = await getUiSettings()

  // Listen-only devices still need to pull cloud events (otherwise they'd
  // never catch decisions made by the primary), but they must not call the
  // model themselves. Pull, then bail before the categorization loop.
  if (settings.cloud.enabled && settings.cloud.listenOnly) {
    await syncCloudNow()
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

  // Pull any events from the cloud first so messages already categorized
  // on another device get flagged locally (category_id + categorized_at)
  // and drop out of `listUncategorizedRefs`. No-op when not connected.
  if (settings.cloud.enabled) {
    await syncCloudNow()
  }

  const refs = listUncategorizedRefs(limit)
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
      if (settings.aiFeatures.summarize) {
        setAiSummary(accountId, uid, result.summary)
      }

      const account = accountsById.get(accountId)
      if (account) {
        const action = resolveCategoryAction(result.categoryId, settings)
        await applyCategoryAction(account, uid, action)
      }

      // Broadcast the AI verdict to the cloud so other devices skip it.
      // With summaries off the model never produced one — keep whatever the
      // cloud already has rather than overwriting it with an empty string.
      await pushMessageOverlay(message.messageId, {
        categoryId: result.categoryId,
        aiSummary: settings.aiFeatures.summarize ? result.summary : (message.aiSummary ?? null),
        aiPriority: result.priority,
        aiNeedsReply: result.needsReply,
        categorizedAt: Date.now()
      })

      touched++
      if (touched % NOTIFY_EVERY === 0) broadcast()
    } catch (err) {
      console.error(`[ai] categorize failed accountId=${accountId} uid=${uid}:`, err)
    }
  }
  if (touched > 0) broadcast()
  console.log(`[ai] categorized ${touched}/${refs.length} messages`)
  return touched
}

/**
 * Serialized entry point used by the sync scheduler. If a pass is already
 * running, the request is remembered and replayed as soon as it finishes —
 * so a manual re-analysis that lands mid-pass still sees its rows handled.
 */
export async function categorizePendingMessages(): Promise<void> {
  if (running) {
    passRequested = true
    return
  }
  running = true
  try {
    await runCategorizePass(MAX_PER_PASS)
    // A manual trigger arrived while the pass was running: keep going until
    // nobody asks for another round (bounded by the manual drain's own cap).
    while (passRequested) {
      passRequested = false
      await runCategorizePass(MAX_PER_PASS)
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
