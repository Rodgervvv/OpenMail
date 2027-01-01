import type { McpMailScope } from '../shared/mcp'
import { getDb } from './db'
import { type DraftSnapshot, restoreDraftSnapshot, setDraftStatus } from './draft-store'
import { restoreAccountMetadata, restoreSafeSettings } from './mcp-app-service'
import { assertServiceUsableForClient } from './mcp-approvals'
import { rollbackBoardChange, undoBoardBatch } from './mcp-boards-service'
import { type LocalMailPatch, restoreLocalMailSnapshots, undoServerMoves } from './mcp-mail-service'
import {
  type AutomationRule,
  deleteAutomationRule,
  getAutomationRule,
  restoreDeletedAutomationRule,
  updateAutomationRule
} from './mcp-rules'
import {
  getClientRow,
  getServiceState,
  getUndoRecord,
  listActivity,
  setUndoStatus,
  toClientView,
  updateActivityUndo
} from './mcp-store'

type UndoEntry =
  | {
      type: 'localMail'
      beforeAfter: {
        before: Record<string, unknown> | null
        after: Record<string, unknown> | null
      }[]
    }
  | { type: 'boardBatch'; boardId: string; mode: 'complete' | 'suppress'; batch: string }
  | { type: 'boardDefinition'; change: Parameters<typeof rollbackBoardChange>[0] }
  | { type: 'boardEnabled'; boardId: string; previousEnabled: boolean; expectedRevision: number }
  | { type: 'draftRestore'; items: { snapshot: DraftSnapshot; expectedCurrentRevision: number }[] }
  | { type: 'draftDiscardCleanup'; draftIds: string[] }
  | { type: 'draftCreatedUndo'; draftId: string; expectedRevision: number }
  | {
      type: 'accountMetadata'
      snapshot: {
        kind: string
        accountId?: string
        previousLabel?: string | null
        previousOrder?: string[]
      }
    }
  | { type: 'settings'; snapshot: Record<string, unknown> }
  | {
      type: 'ruleSnapshot'
      previous?: AutomationRule
      deleted?: AutomationRule
      createdId?: string
      expectedRevision: number
    }
  | {
      type: 'serverMove'
      accountId: string
      moves: {
        originalRef: {
          accountId: string
          folder: string
          uidValidity: number
          uid: number
          expectedMessageId?: string | null
        }
        location?: { folder: string; uid: number | null; uidValidity: number | null; path: string }
      }[]
      localBeforeAfter?: {
        before: Record<string, unknown> | null
        after: Record<string, unknown> | null
      }[]
    }

function entryTouchesAccounts(entry: UndoEntry): string[] {
  switch (entry.type) {
    case 'localMail':
      return [
        ...new Set(
          entry.beforeAfter.map((pair) => String(pair.before?.account_id ?? '')).filter(Boolean)
        )
      ]
    case 'draftCreatedUndo':
      return []
    case 'draftRestore':
      return [...new Set(entry.items.map((item) => item.snapshot.draft.accountId))]
    case 'accountMetadata':
      return entry.snapshot.accountId ? [entry.snapshot.accountId] : []
    case 'serverMove':
      return [entry.accountId]
    case 'ruleSnapshot':
      return entry.previous?.accountIds ?? entry.deleted?.accountIds ?? []
    default:
      return []
  }
}

function assertCanUndoClientScope(clientId: string, entries: UndoEntry[]): void {
  const row = assertServiceUsableForClient(clientId)
  void row
  const client = getClientRow(clientId)
  if (!client) throw new Error('MCP client not found')
  const scope: McpMailScope = toClientView(client).scope
  for (const entry of entries) {
    const touched = entryTouchesAccounts(entry)
    if (entry.type === 'boardDefinition') {
      const change = entry.change
      const ruleAccounts =
        change.kind === 'removed'
          ? (change.board.rule?.accountIds ?? [])
          : (change.previous?.rule?.accountIds ?? [])
      if (!ruleAccounts.every((id) => scope.accountIds.includes(id))) {
        throw new Error('Undo refused: board account scope is no longer in your grant')
      }
      continue
    }
    if (!touched.every((id) => scope.accountIds.includes(id))) {
      throw new Error('Undo refused: target account is outside your current grant')
    }
  }
}

export async function undoById(
  undoId: string,
  options: { requesterClientId?: string | null } = {}
): Promise<{ ok: boolean; message: string }> {
  const record = getUndoRecord(undoId)
  if (!record) return { ok: false, message: 'Undo record not found or expired' }
  if (record.status === 'undone') return { ok: false, message: 'This operation was already undone' }
  if (record.status !== 'available') {
    return { ok: false, message: `Undo record is no longer available (${record.status})` }
  }
  const requester = options.requesterClientId ?? undefined
  if (requester && requester !== record.clientId) {
    return { ok: false, message: 'Undo belongs to a different MCP client' }
  }

  // Local-only undo remains possible from OpenMail UI even if the remote client was revoked;
  // network undo (serverMove) still requires MCP service to be enabled and unpaused.
  const entries = record.entries as UndoEntry[]
  if (requester) {
    assertCanUndoClientScope(requester, entries)
  } else {
    const service = getServiceState()
    const needsNetwork = entries.some((entry) => entry.type === 'serverMove')
    if (needsNetwork && (!service.enabled || service.paused)) {
      return { ok: false, message: 'Resume the MCP service before undoing server-side moves' }
    }
  }

  const problems: string[] = []
  let restoredCount = 0

  const checkStep = (): void => {
    if (requester) assertServiceUsableForClient(requester)
  }

  for (const entry of entries) {
    checkStep()
    try {
      switch (entry.type) {
        case 'localMail': {
          const items = entry.beforeAfter.map((pair) =>
            pair.before ? { ...pair.before, afterState: pair.after } : null
          )
          const result = restoreLocalMailSnapshots(items)
          restoredCount += result.restored
          if (result.skipped > 0) {
            problems.push(
              `${result.skipped} message(s) changed again after the operation; left untouched`
            )
          }
          break
        }
        case 'boardBatch': {
          const count = undoBoardBatch(entry.boardId, entry.mode, entry.batch)
          restoredCount += count
          break
        }
        case 'boardDefinition': {
          const ok = rollbackBoardChange(entry.change)
          if (!ok)
            problems.push('Board definition could not be restored (deleted or changed scope)')
          else restoredCount += 1
          break
        }
        case 'boardEnabled': {
          const { setBoardEnabledState } = await import('./mcp-boards-service')
          const defs = getDb()
            .prepare('SELECT revision FROM board_definitions WHERE id = ?')
            .get(entry.boardId) as { revision: number } | undefined
          if (!defs || defs.revision !== entry.expectedRevision) {
            problems.push('Board changed after enabling/disabling; not overwritten')
          } else {
            setBoardEnabledState(entry.boardId, entry.previousEnabled)
            restoredCount += 1
          }
          break
        }
        case 'draftCreatedUndo': {
          const current = getDb()
            .prepare('SELECT revision, status FROM local_drafts WHERE id = ?')
            .get(entry.draftId) as { revision: number; status: string } | undefined
          if (!current) {
            restoredCount += 1
          } else if (current.status !== 'draft' || current.revision !== entry.expectedRevision) {
            problems.push('Created draft was edited or sent afterwards; not discarded by undo')
          } else {
            getDb()
              .prepare('DELETE FROM local_draft_attachments WHERE draft_id = ?')
              .run(entry.draftId)
            getDb().prepare('DELETE FROM local_drafts WHERE id = ?').run(entry.draftId)
            restoredCount += 1
          }
          break
        }
        case 'draftRestore': {
          for (const item of entry.items) {
            if (!item.snapshot.draft.accountId) continue
            const ok = restoreDraftSnapshot(item.snapshot, item.expectedCurrentRevision)
            if (ok) restoredCount += 1
            else
              problems.push(`Draft ${item.snapshot.draft.id} changed or was sent; not overwritten`)
          }
          break
        }
        case 'draftDiscardCleanup': {
          for (const id of entry.draftIds) {
            const current = getDb()
              .prepare('SELECT status FROM local_drafts WHERE id = ?')
              .get(id) as { status: string } | undefined
            if (current?.status === 'discarded') {
              setDraftStatus(id, 'draft', 'Draft kept; discard was undone')
              restoredCount += 1
            }
          }
          break
        }
        case 'accountMetadata': {
          const ok = await restoreAccountMetadata(entry.snapshot)
          if (!ok) problems.push('Account metadata could not be restored')
          else restoredCount += 1
          break
        }
        case 'settings': {
          const ok = await restoreSafeSettings(entry.snapshot)
          if (!ok) problems.push('Settings could not be restored')
          else restoredCount += 1
          break
        }
        case 'ruleSnapshot': {
          if (entry.deleted) {
            if (getAutomationRule(entry.deleted.id)) {
              problems.push('Rule id was recreated after deletion; not overwritten')
            } else {
              restoreDeletedAutomationRule(entry.deleted)
              restoredCount += 1
            }
          } else if (entry.createdId) {
            const current = getAutomationRule(entry.createdId)
            if (!current) {
              restoredCount += 1
            } else if (current.revision !== entry.expectedRevision) {
              problems.push('Newly created rule was modified afterwards; not deleted')
            } else {
              deleteAutomationRule(current.id)
              restoredCount += 1
            }
          } else if (entry.previous) {
            const current = getAutomationRule(entry.previous.id)
            if (!current || current.revision !== entry.expectedRevision) {
              problems.push('Rule changed again after this edit; not overwritten')
            } else {
              const prev: Partial<AutomationRule> = entry.previous
              updateAutomationRule(current.id, current.revision, {
                name: prev.name,
                conditions: prev.conditions,
                actions: prev.actions,
                accountIds: prev.accountIds,
                enabled: prev.enabled
              })
              restoredCount += 1
            }
          }
          break
        }
        case 'serverMove': {
          // Moves are recorded newest-first; undo in reverse order.
          const reverse = [...entry.moves].reverse()
          const { list: listAccounts } = await import('./accounts-store')
          const realAccount = (await listAccounts()).find((a) => a.id === entry.accountId)
          if (!realAccount) {
            problems.push('Account was removed; server moves cannot be undone automatically')
            break
          }
          // Restore local snapshots before touching the server so afterState comparison still matches.
          if (entry.localBeforeAfter?.length) {
            const localResult = restoreLocalMailSnapshots(
              entry.localBeforeAfter.map((pair) =>
                pair.before ? { ...pair.before, afterState: pair.after } : null
              )
            )
            if (localResult.skipped > 0) {
              problems.push(
                `${localResult.skipped} local flag state(s) changed again; left untouched`
              )
            }
          }
          const result = await undoServerMoves({
            account: realAccount,
            scope: { accountIds: [entry.accountId], folders: { [entry.accountId]: '*' } },
            moves: reverse,
            checkAccess: checkStep
          })
          restoredCount += result.ok
          if (result.failed.length) {
            problems.push(
              ...result.failed.slice(0, 5).map((msg) => `Server move undo failed: ${msg}`)
            )
          }
          break
        }
      }
    } catch (error) {
      problems.push(error instanceof Error ? error.message : String(error))
    }
  }

  if (problems.length > 0) {
    setUndoStatus(record.id, 'conflict')
    for (const activity of listActivity()) {
      if (activity.undoId === record.id) updateActivityUndo(activity.id, 'failed')
    }
    return {
      ok: false,
      message: `Undo partially completed (${restoredCount} restored): ${problems.slice(0, 6).join('; ')}`
    }
  }

  setUndoStatus(record.id, 'undone')
  for (const activity of listActivity()) {
    if (activity.undoId === record.id) updateActivityUndo(activity.id, 'undone')
  }
  return { ok: true, message: `Undone (${restoredCount} item(s) restored)` }
}

/** Helper for computing pre/post snapshots when applying a local patch directly. */
export function patchUndoEntry(
  beforeAfter: { before: Record<string, unknown> | null; after: Record<string, unknown> | null }[],
  patch?: LocalMailPatch
): { type: 'localMail'; beforeAfter: typeof beforeAfter; patch?: LocalMailPatch } {
  return { type: 'localMail', beforeAfter, patch }
}
