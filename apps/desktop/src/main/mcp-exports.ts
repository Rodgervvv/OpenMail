import { randomBytes } from 'node:crypto'
import { getClientRow, toClientView } from './mcp-store'

export type ExportRow = {
  ref: { accountId: string; folder: string; uidValidity: number; uid: number }
  subject: string | null
  from: { name: string | null; address: string } | null
  to: unknown[]
  cc: unknown[]
  date: number
  messageId: string | null
  bodyText: string | null
}

type ExportRecord = {
  id: string
  clientId: string
  clientRevision: number
  createdAt: number
  expiresAt: number
  scopeSnapshot: string
  rows: ExportRow[]
  jsonText: string
  redactedCount: number
}

const TTL_MS = 10 * 60_000
const MAX_EXPORTS = 20
const MAX_BYTES = 50 * 1024 * 1024
const store = new Map<string, ExportRecord>()

function prune(): void {
  const now = Date.now()
  for (const [id, rec] of store) if (rec.expiresAt <= now) store.delete(id)
  while (store.size > MAX_EXPORTS) {
    const oldest = [...store.values()].sort((a, b) => a.createdAt - b.createdAt)[0]
    if (!oldest) break
    store.delete(oldest.id)
  }
}

export function saveExportSnapshot(params: {
  clientId: string
  scopeAccountIds: string[]
  rows: ExportRow[]
  redactedCount: number
}): {
  exportId: string
  expiresAt: number
  byteLength: number
  itemCount: number
  redactedCount: number
} {
  prune()
  const id = `exp_${randomBytes(16).toString('hex')}`
  const expiresAt = Date.now() + TTL_MS
  const clientRow = getClientRow(params.clientId)
  if (!clientRow) throw new Error('MCP client no longer exists')
  const payload = {
    exportId: id,
    generatedAt: Date.now(),
    expiresAt,
    redactedProtectedCount: params.redactedCount,
    items: params.rows
  }
  const jsonText = JSON.stringify(payload)
  if (Buffer.byteLength(jsonText, 'utf8') > MAX_BYTES) {
    throw new Error(
      'Export exceeds the 50 MiB in-memory safety limit; narrow account/date filters and export in smaller batches'
    )
  }
  store.set(id, {
    id,
    clientId: params.clientId,
    clientRevision: clientRow.revision,
    createdAt: Date.now(),
    expiresAt,
    scopeSnapshot: JSON.stringify([...params.scopeAccountIds].sort()),
    rows: params.rows,
    jsonText,
    redactedCount: params.redactedCount
  })
  return {
    exportId: id,
    expiresAt,
    byteLength: Buffer.byteLength(jsonText, 'utf8'),
    itemCount: params.rows.length,
    redactedCount: params.redactedCount
  }
}

export function readExportChunk(params: {
  exportId: string
  clientId: string
  offset: number
  maxChars: number
  currentScopeAccountIds: string[]
  exportAllowed: boolean
}): {
  exportId: string
  offset: number
  maxChars: number
  totalChars: number
  nextOffset: number | null
  expiresAt: number
  text: string
  metadata: { itemCount: number; redactedProtectedCount: number; createdAt: number }
} {
  prune()
  const rec = store.get(params.exportId)
  if (!rec)
    throw new Error(
      'Export not found or expired (exports stay in memory for 10 minutes after approval)'
    )
  if (rec.clientId !== params.clientId) throw new Error('Export belongs to a different MCP client')
  if (!params.exportAllowed)
    throw new Error('Capability "export.mail" is denied for this client grant')
  const row = getClientRow(params.clientId)
  const client = row ? toClientView(row) : null
  if (!client || client.status !== 'active') throw new Error('MCP client grant is no longer active')
  if (client.revision !== rec.clientRevision) {
    throw new Error(
      'Client authorization changed since this export was approved; request a new export'
    )
  }
  const nowScope = [...params.currentScopeAccountIds].sort()
  const recScope = [...(JSON.parse(rec.scopeSnapshot) as string[])].sort()
  if (recScope.some((id) => !nowScope.includes(id))) {
    throw new Error(
      'Account scope for this export was narrowed since approval; request a new export'
    )
  }
  const totalChars = rec.jsonText.length
  const offset = Math.max(0, Math.min(Math.floor(params.offset), totalChars))
  const maxChars = Math.max(1000, Math.min(Math.floor(params.maxChars), 200_000))
  const end = Math.min(totalChars, offset + maxChars)
  return {
    exportId: rec.id,
    offset,
    maxChars,
    totalChars,
    nextOffset: end < totalChars ? end : null,
    expiresAt: rec.expiresAt,
    text: rec.jsonText.slice(offset, end),
    metadata: {
      itemCount: rec.rows.length,
      redactedProtectedCount: rec.redactedCount,
      createdAt: rec.createdAt
    }
  }
}

export function clearExportSnapshots(): void {
  store.clear()
}

export function clearExportSnapshotsForClient(clientId: string): void {
  for (const [id, rec] of store) {
    if (rec.clientId === clientId) store.delete(id)
  }
}
