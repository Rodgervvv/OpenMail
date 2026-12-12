import type { AiPriority, Category, CategoryAction, SummaryLanguage } from '../../shared/settings'
import {
  applyOverlayIfNewer,
  listOverlayRecords,
  type StoredOverlayRecord
} from '../messages-store'
import {
  applySyncedSettings,
  getSyncMeta,
  getUiSettings,
  SYNC_KV_KEYS,
  type SyncMeta
} from '../settings-store'
/**
 * The unit that travels between devices: one record per category, shared KV
 * setting, or message overlay. `updatedAt` is when the value last changed on
 * the device that authored it — merging keeps the highest timestamp per key.
 */
export type SyncRecord = {
  updatedAt: number
  deletedAt: number | null
  value: unknown
}

export type SnapshotRecordMap = Record<string, SyncRecord>

export type SnapshotDevice = {
  id: string
  name: string
  appVersion: string
}

export type Snapshot = {
  formatVersion: 1
  device: SnapshotDevice
  records: SnapshotRecordMap
}

export type CategoryRecordValue = Category & { position: number }

export type OverlayRecordValue = {
  categoryId: string | null
  aiSummary: string | null
  aiPriority: AiPriority | null
  aiNeedsReply: boolean | null
}

export const CATEGORY_PREFIX = 'cat:'
export const KV_PREFIX = 'kv:'
export const OVERLAY_PREFIX = 'ovl:'

const SHARED_KV_KEYS = new Set<string>(Object.values(SYNC_KV_KEYS))

export function categoryRecordKey(id: string): string {
  return `${CATEGORY_PREFIX}${id}`
}

export function kvRecordKey(key: string): string {
  return `${KV_PREFIX}${key}`
}

export function overlayRecordKey(messageId: string): string {
  return `${OVERLAY_PREFIX}${messageId}`
}

function asCategory(value: unknown): CategoryRecordValue | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Partial<CategoryRecordValue>
  if (typeof raw.id !== 'string' || !raw.id || typeof raw.name !== 'string') return null
  return {
    id: raw.id,
    name: raw.name,
    instructions: typeof raw.instructions === 'string' ? raw.instructions : '',
    action:
      raw.action && typeof raw.action === 'object'
        ? (raw.action as CategoryAction)
        : { kind: 'none' },
    icon: typeof raw.icon === 'string' ? raw.icon : 'Tag',
    countMode: raw.countMode === 'total' ? 'total' : 'unread',
    position:
      typeof raw.position === 'number' && Number.isFinite(raw.position)
        ? Math.max(0, Math.round(raw.position))
        : 0
  }
}

function asOverlay(value: unknown): OverlayRecordValue | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Partial<OverlayRecordValue>
  return {
    categoryId: typeof raw.categoryId === 'string' ? raw.categoryId : null,
    aiSummary: typeof raw.aiSummary === 'string' ? raw.aiSummary : null,
    aiPriority:
      raw.aiPriority === 'high' || raw.aiPriority === 'normal' || raw.aiPriority === 'low'
        ? raw.aiPriority
        : null,
    aiNeedsReply: typeof raw.aiNeedsReply === 'boolean' ? raw.aiNeedsReply : null
  }
}

/** Validate and normalize one record from a remote snapshot. */
export function normalizeRecord(key: string, value: unknown): SyncRecord | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Partial<SyncRecord>
  const updatedAt =
    typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) && raw.updatedAt > 0
      ? Math.round(raw.updatedAt)
      : 0
  const deletedAt =
    typeof raw.deletedAt === 'number' && Number.isFinite(raw.deletedAt) && raw.deletedAt > 0
      ? Math.round(raw.deletedAt)
      : null

  if (key.startsWith(CATEGORY_PREFIX)) {
    if (key.length === CATEGORY_PREFIX.length) return null
    if (deletedAt) return { updatedAt: Math.max(updatedAt, deletedAt), deletedAt, value: null }
    const category = asCategory(raw.value)
    return category ? { updatedAt, deletedAt: null, value: category } : null
  }

  if (key.startsWith(KV_PREFIX)) {
    const kvKey = key.slice(KV_PREFIX.length)
    if (!SHARED_KV_KEYS.has(kvKey)) return null
    if (deletedAt) return { updatedAt: Math.max(updatedAt, deletedAt), deletedAt, value: null }
    return { updatedAt, deletedAt: null, value: raw.value }
  }

  if (key.startsWith(OVERLAY_PREFIX)) {
    if (key.length === OVERLAY_PREFIX.length) return null
    if (deletedAt) return { updatedAt: Math.max(updatedAt, deletedAt), deletedAt, value: null }
    const overlay = asOverlay(raw.value)
    return overlay ? { updatedAt, deletedAt: null, value: overlay } : null
  }

  return null
}

export function parseSnapshot(json: string): Snapshot {
  const parsed = JSON.parse(json) as Partial<Snapshot>
  if (
    !parsed ||
    parsed.formatVersion !== 1 ||
    !parsed.records ||
    typeof parsed.records !== 'object'
  ) {
    throw new Error('Unsupported sync snapshot format.')
  }
  return {
    formatVersion: 1,
    device: {
      id: typeof parsed.device?.id === 'string' ? parsed.device.id : 'unknown',
      name: typeof parsed.device?.name === 'string' ? parsed.device.name : 'OpenMail device',
      appVersion: typeof parsed.device?.appVersion === 'string' ? parsed.device.appVersion : ''
    },
    records: parsed.records
  }
}

/**
 * Merge snapshots with per-record last-write-wins. Ties are broken by the
 * lexicographically larger origin id, and since every device sorts the same
 * way they converge on the same winner.
 */
export function mergeSnapshots(
  snapshots: { origin: string; snapshot: Snapshot }[]
): SnapshotRecordMap {
  const sorted = [...snapshots].sort((a, b) => a.origin.localeCompare(b.origin))
  const merged: SnapshotRecordMap = {}
  const origins = new Map<string, string>()

  for (const { origin, snapshot } of sorted) {
    for (const [key, raw] of Object.entries(snapshot.records)) {
      const candidate = normalizeRecord(key, raw)
      if (!candidate) continue
      const current = merged[key]
      if (
        !current ||
        candidate.updatedAt > current.updatedAt ||
        (candidate.updatedAt === current.updatedAt && (origins.get(key) ?? '') <= origin)
      ) {
        merged[key] = candidate
        origins.set(key, origin)
      }
    }
  }
  return merged
}

/** How many remote records beat (or are new relative to) the local state. */
export function countRemoteWins(
  local: SnapshotRecordMap,
  remote: { origin: string; snapshot: Snapshot }[]
): number {
  const wins = new Set<string>()
  for (const { snapshot } of remote) {
    for (const [key, raw] of Object.entries(snapshot.records)) {
      const candidate = normalizeRecord(key, raw)
      if (!candidate) continue
      const current = local[key]
      if (!current || candidate.updatedAt > current.updatedAt) wins.add(key)
    }
  }
  return wins.size
}

/** Build the record map this device would upload right now. */
export async function buildLocalSnapshot(device: SnapshotDevice): Promise<Snapshot> {
  const settings = await getUiSettings()
  const meta = await getSyncMeta()
  const records: SnapshotRecordMap = {}

  settings.categories.forEach((category, index) => {
    records[categoryRecordKey(category.id)] = {
      updatedAt: meta.categoryUpdatedAt[category.id] ?? 0,
      deletedAt: null,
      value: { ...category, position: index }
    }
  })
  const liveIds = new Set(settings.categories.map((category) => category.id))
  for (const [id, deletedAt] of Object.entries(meta.categoryDeletedAt)) {
    if (liveIds.has(id)) continue
    records[categoryRecordKey(id)] = { updatedAt: deletedAt, deletedAt, value: null }
  }

  const kvValues: Record<string, unknown> = {
    [SYNC_KV_KEYS.summaryLanguage]: settings.summaryLanguage,
    [SYNC_KV_KEYS.uncategorizedAction]: settings.uncategorizedAction,
    [SYNC_KV_KEYS.allowUncategorized]: settings.allowUncategorized,
    [SYNC_KV_KEYS.uncategorizedCountMode]: settings.uncategorizedCountMode
  }
  for (const [key, value] of Object.entries(kvValues)) {
    records[kvRecordKey(key)] = {
      updatedAt: meta.kvUpdatedAt[key] ?? 0,
      deletedAt: null,
      value
    }
  }

  for (const overlay of listOverlayRecords()) {
    records[overlayRecordKey(overlay.messageId)] = {
      updatedAt: overlay.updatedAt,
      deletedAt: null,
      value: {
        categoryId: overlay.categoryId,
        aiSummary: overlay.aiSummary,
        aiPriority: overlay.aiPriority,
        aiNeedsReply: overlay.aiNeedsReply
      }
    }
  }

  return { formatVersion: 1, device, records }
}

export function snapshotFromRecords(device: SnapshotDevice, records: SnapshotRecordMap): Snapshot {
  return { formatVersion: 1, device, records }
}

function sameStampMap(a: Record<string, number>, b: Record<string, number>): boolean {
  const aKeys = Object.keys(a)
  if (aKeys.length !== Object.keys(b).length) return false
  for (const key of aKeys) {
    if (a[key] !== b[key]) return false
  }
  return true
}

/**
 * Write a merged record map into the local settings and message rows. Values
 * that did not change are not rewritten; the per-record timestamps are
 * persisted verbatim so the next snapshot keeps the same winners.
 */
export async function applyMergedRecords(records: SnapshotRecordMap): Promise<void> {
  const settings = await getUiSettings()
  const meta = await getSyncMeta()

  const categoryEntries: { category: CategoryRecordValue; position: number }[] = []
  const categoryUpdatedAt: Record<string, number> = {}
  const categoryDeletedAt: Record<string, number> = {}
  for (const [key, record] of Object.entries(records)) {
    if (!key.startsWith(CATEGORY_PREFIX)) continue
    const id = key.slice(CATEGORY_PREFIX.length)
    if (!id) continue
    if (record.deletedAt) {
      categoryDeletedAt[id] = record.updatedAt
      continue
    }
    const category = asCategory(record.value)
    if (!category) continue
    categoryEntries.push({ category, position: category.position })
    categoryUpdatedAt[id] = record.updatedAt
  }
  categoryEntries.sort(
    (a, b) => a.position - b.position || a.category.id.localeCompare(b.category.id)
  )
  const categories = categoryEntries.map((entry) => entry.category)

  const kvUpdatedAt: Record<string, number> = { ...meta.kvUpdatedAt }
  let summaryLanguage: SummaryLanguage = settings.summaryLanguage
  let uncategorizedAction: CategoryAction = settings.uncategorizedAction
  let allowUncategorized = settings.allowUncategorized
  let uncategorizedCountMode = settings.uncategorizedCountMode

  const takeKv = (key: string): SyncRecord | null => {
    const record = records[kvRecordKey(key)]
    if (!record || record.deletedAt) return null
    kvUpdatedAt[key] = record.updatedAt
    return record
  }
  const summaryRecord = takeKv(SYNC_KV_KEYS.summaryLanguage)
  if (summaryRecord) summaryLanguage = summaryRecord.value as SummaryLanguage
  const actionRecord = takeKv(SYNC_KV_KEYS.uncategorizedAction)
  if (actionRecord) uncategorizedAction = actionRecord.value as CategoryAction
  const allowRecord = takeKv(SYNC_KV_KEYS.allowUncategorized)
  if (allowRecord) allowUncategorized = Boolean(allowRecord.value)
  const countModeRecord = takeKv(SYNC_KV_KEYS.uncategorizedCountMode)
  if (countModeRecord) {
    uncategorizedCountMode = countModeRecord.value === 'total' ? 'total' : 'unread'
  }

  const categoriesChanged = JSON.stringify(settings.categories) !== JSON.stringify(categories)
  const kvChanged =
    settings.summaryLanguage !== summaryLanguage ||
    JSON.stringify(settings.uncategorizedAction) !== JSON.stringify(uncategorizedAction) ||
    settings.allowUncategorized !== allowUncategorized ||
    settings.uncategorizedCountMode !== uncategorizedCountMode
  const metaChanged =
    !sameStampMap(meta.categoryUpdatedAt, categoryUpdatedAt) ||
    !sameStampMap(meta.categoryDeletedAt, categoryDeletedAt) ||
    !sameStampMap(meta.kvUpdatedAt, kvUpdatedAt)

  if (categoriesChanged || kvChanged || metaChanged) {
    await applySyncedSettings({
      categories,
      categoryUpdatedAt,
      categoryDeletedAt,
      summaryLanguage,
      uncategorizedAction,
      allowUncategorized,
      uncategorizedCountMode,
      kvUpdatedAt
    })
  }

  for (const [key, record] of Object.entries(records)) {
    if (!key.startsWith(OVERLAY_PREFIX) || record.deletedAt) continue
    const messageId = key.slice(OVERLAY_PREFIX.length)
    const overlay = asOverlay(record.value)
    if (!messageId || !overlay) continue
    applyOverlayIfNewer(messageId, overlay, record.updatedAt)
  }
}

export type { StoredOverlayRecord, SyncMeta }
