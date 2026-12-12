import type { CategoryAction } from '../../shared/settings'
import { encryptSnapshot } from './crypto'
import type { SyncRecord } from './snapshot'
import { type DeviceSyncTransport, MAX_SNAPSHOT_BYTES, type RemoteDeviceFile } from './types'

const TABLE_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS events (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     type TEXT NOT NULL,
     payload_json TEXT NOT NULL,
     created_at INTEGER NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS categories (
     id TEXT PRIMARY KEY,
     name TEXT NOT NULL,
     instructions TEXT NOT NULL,
     action_json TEXT NOT NULL,
     icon TEXT NOT NULL,
     count_mode TEXT NOT NULL,
     position INTEGER NOT NULL,
     updated_at INTEGER NOT NULL,
     deleted_at INTEGER
   )`,
  `CREATE TABLE IF NOT EXISTS kv (
     key TEXT PRIMARY KEY,
     value_json TEXT NOT NULL,
     updated_at INTEGER NOT NULL
   )`
]

/** Pseudo-device holding the pre-2.1 Turso state, merged like any snapshot. */
const LEGACY_DEVICE_ID = '__legacy_libsql__'
const DEVICE_PREFIX = 'device:'

type LibsqlCredentials = { databaseUrl: string; authToken: string }
type LibsqlStatement = { sql: string; params?: unknown[] }

type LibsqlValue =
  | { type: 'null' }
  | { type: 'integer'; value: string }
  | { type: 'float'; value: number }
  | { type: 'text'; value: string }
  | { type: 'blob'; base64: string }

type ExecuteResult = {
  cols: { name: string }[]
  rows: LibsqlValue[][]
  affected_row_count: number
}

type QueryResult = { rows: Record<string, unknown>[]; affected: number }

function endpoint(creds: LibsqlCredentials): string {
  let base = creds.databaseUrl.trim().replace(/\/$/, '')
  if (base.startsWith('libsql://')) base = `https://${base.slice('libsql://'.length)}`
  else if (!/^https?:\/\//i.test(base)) base = `https://${base}`
  return `${base}/v2/pipeline`
}

function toValue(input: unknown): LibsqlValue {
  if (input === null || input === undefined) return { type: 'null' }
  if (typeof input === 'number') {
    return Number.isInteger(input)
      ? { type: 'integer', value: String(input) }
      : { type: 'float', value: input }
  }
  if (typeof input === 'boolean') return { type: 'integer', value: input ? '1' : '0' }
  return { type: 'text', value: typeof input === 'string' ? input : JSON.stringify(input) }
}

function fromValue(cell: LibsqlValue): unknown {
  switch (cell.type) {
    case 'null':
      return null
    case 'integer':
      return Number(cell.value)
    case 'float':
      return cell.value
    case 'text':
      return cell.value
    case 'blob':
      return Buffer.from(cell.base64, 'base64')
  }
}

async function libsql(
  creds: LibsqlCredentials,
  statements: LibsqlStatement[]
): Promise<QueryResult[]> {
  const requests = statements.map((statement) => ({
    type: 'execute' as const,
    stmt: { sql: statement.sql, args: (statement.params ?? []).map(toValue) }
  }))
  requests.push({ type: 'close' } as unknown as (typeof requests)[number])
  const response = await fetch(endpoint(creds), {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${creds.authToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ requests }),
    signal: AbortSignal.timeout(20_000)
  })
  const text = await response.text()
  if (!response.ok) {
    throw new Error(
      `libSQL request failed (${response.status} ${response.statusText}): ${text.slice(0, 200)}`
    )
  }
  const payload = JSON.parse(text) as {
    results: (
      | { type: 'ok'; response: { type: 'execute'; result: ExecuteResult } | { type: 'close' } }
      | { type: 'error'; error: { message: string } }
    )[]
  }
  const out: QueryResult[] = []
  for (const entry of payload.results.slice(0, statements.length)) {
    if (entry.type === 'error') throw new Error(`libSQL: ${entry.error.message}`)
    if (entry.response.type !== 'execute') continue
    const exec = entry.response.result
    const names = exec.cols.map((column) => column.name)
    out.push({
      rows: exec.rows.map((cells) => {
        const row: Record<string, unknown> = {}
        for (let i = 0; i < names.length; i++) row[names[i]] = fromValue(cells[i])
        return row
      }),
      affected: exec.affected_row_count
    })
  }
  return out
}

/** Only the shared preference keys travel; per-device settings never did. */
const LEGACY_KV_KEYS = new Set([
  'summaryLanguage',
  'uncategorizedAction',
  'allowUncategorized',
  'uncategorizedCountMode'
])

function asRecordNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function asAction(json: string | undefined): CategoryAction {
  try {
    const parsed = JSON.parse(json ?? '{"kind":"none"}') as CategoryAction
    return parsed && typeof parsed === 'object' && 'kind' in parsed ? parsed : { kind: 'none' }
  } catch {
    return { kind: 'none' }
  }
}

function asPriority(value: unknown): 'high' | 'normal' | 'low' | null {
  return value === 'high' || value === 'normal' || value === 'low' ? value : null
}

/**
 * Legacy Turso tables → snapshot records. Latest event per Message-Id wins;
 * categories honor their soft-delete tombstone.
 */
async function readLegacyRecords(
  creds: LibsqlCredentials
): Promise<Record<string, SyncRecord> | null> {
  const [events, categories, kv] = await libsql(creds, [
    {
      sql: "SELECT payload_json, created_at FROM events WHERE type = 'overlay.set' ORDER BY id ASC"
    },
    {
      sql: 'SELECT id, name, instructions, action_json, icon, count_mode, position, updated_at, deleted_at FROM categories ORDER BY position ASC'
    },
    { sql: 'SELECT key, value_json, updated_at FROM kv WHERE key LIKE ?', params: ['settings.%'] }
  ])
  const hasAnything =
    (events?.rows.length ?? 0) > 0 ||
    (categories?.rows.length ?? 0) > 0 ||
    (kv?.rows.length ?? 0) > 0
  if (!hasAnything) return null

  const records: Record<string, SyncRecord> = {}

  for (const row of kv?.rows ?? []) {
    const key = String(row.key ?? '').slice('settings.'.length)
    if (!LEGACY_KV_KEYS.has(key)) continue
    const updatedAt = asRecordNumber(row.updated_at)
    if (updatedAt <= 0) continue
    try {
      records[`kv:${key}`] = {
        updatedAt,
        deletedAt: null,
        value: JSON.parse(String(row.value_json))
      }
    } catch {
      /* skip corrupt value */
    }
  }

  for (const row of categories?.rows ?? []) {
    const id = typeof row.id === 'string' ? row.id : ''
    if (!id) continue
    const updatedAt = asRecordNumber(row.updated_at)
    const deletedAt = asRecordNumber(row.deleted_at) || null
    records[`cat:${id}`] =
      deletedAt !== null
        ? { updatedAt: Math.max(updatedAt, deletedAt), deletedAt, value: null }
        : {
            updatedAt,
            deletedAt: null,
            value: {
              id,
              name: typeof row.name === 'string' ? row.name : id,
              instructions: typeof row.instructions === 'string' ? row.instructions : '',
              action: asAction(row.action_json as string | undefined),
              icon: typeof row.icon === 'string' ? row.icon : 'Tag',
              countMode: row.count_mode === 'total' ? 'total' : 'unread',
              position: asRecordNumber(row.position)
            }
          }
  }

  // Events accumulate — apply them in insertion order so the newest wins.
  for (const row of events?.rows ?? []) {
    if (typeof row.payload_json !== 'string') continue
    try {
      const payload = JSON.parse(row.payload_json) as {
        messageId?: string
        categoryId?: string | null
        aiSummary?: string | null
        aiPriority?: string | null
        aiNeedsReply?: boolean | null
        categorizedAt?: number
      }
      if (!payload.messageId) continue
      const updatedAt = asRecordNumber(payload.categorizedAt) || asRecordNumber(row.created_at)
      if (updatedAt <= 0) continue
      const previous = records[`ovl:${payload.messageId}`]
      if (previous && previous.updatedAt > updatedAt) continue
      records[`ovl:${payload.messageId}`] = {
        updatedAt,
        deletedAt: null,
        value: {
          categoryId: payload.categoryId ?? null,
          aiSummary: payload.aiSummary ?? null,
          aiPriority: asPriority(payload.aiPriority),
          aiNeedsReply: typeof payload.aiNeedsReply === 'boolean' ? payload.aiNeedsReply : null
        }
      }
    } catch {
      /* skip corrupt payload */
    }
  }
  return records
}

/**
 * Keeps existing Turso setups working. From the outside it behaves like the
 * file transports: one encrypted snapshot per device, stored base64 in the
 * `kv` table under `device:<id>`. The old `events` + `categories` + `kv`
 * tables are imported once as a pseudo-device snapshot, so nothing is lost.
 */
export function createLibsqlTransport(
  creds: LibsqlCredentials,
  passphrase: string | null
): DeviceSyncTransport {
  async function bootstrap(): Promise<void> {
    await libsql(
      creds,
      TABLE_STATEMENTS.map((sql) => ({ sql }))
    )
  }

  async function importLegacyOnce(): Promise<void> {
    const [existing] = await libsql(creds, [
      {
        sql: 'SELECT key FROM kv WHERE key = ? LIMIT 1',
        params: [`${DEVICE_PREFIX}${LEGACY_DEVICE_ID}`]
      }
    ])
    if ((existing?.rows.length ?? 0) > 0) return
    const records = await readLegacyRecords(creds)
    if (!records) return
    const body = encryptSnapshot(
      JSON.stringify({
        formatVersion: 1,
        device: { id: LEGACY_DEVICE_ID, name: 'Turso import', appVersion: '' },
        records
      }),
      passphrase
    ).toString('base64')
    await writeDeviceKey(LEGACY_DEVICE_ID, body)
  }

  async function writeDeviceKey(deviceId: string, base64: string): Promise<void> {
    await libsql(creds, [
      {
        sql: `INSERT INTO kv (key, value_json, updated_at) VALUES (?, ?, ?)
              ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
        params: [`${DEVICE_PREFIX}${deviceId}`, base64, Date.now()]
      }
    ])
  }

  const transport: DeviceSyncTransport = {
    kind: 'libsql',
    async test() {
      await bootstrap()
      await libsql(creds, [{ sql: 'SELECT 1 AS one' }])
      await importLegacyOnce()
    },
    async list(): Promise<RemoteDeviceFile[]> {
      await bootstrap()
      await importLegacyOnce()
      const [result] = await libsql(creds, [
        { sql: 'SELECT key, updated_at FROM kv WHERE key LIKE ?', params: [`${DEVICE_PREFIX}%`] }
      ])
      return (result?.rows ?? []).map((row) => {
        const updatedAt = asRecordNumber(row.updated_at)
        return {
          deviceId: String(row.key ?? '').slice(DEVICE_PREFIX.length),
          etag: String(updatedAt),
          modifiedAt: updatedAt
        }
      })
    },
    async download(deviceId) {
      const [result] = await libsql(creds, [
        {
          sql: 'SELECT value_json FROM kv WHERE key = ? LIMIT 1',
          params: [`${DEVICE_PREFIX}${deviceId}`]
        }
      ])
      const value = result?.rows[0]?.value_json
      if (typeof value !== 'string') throw new Error('Turso snapshot not found.')
      const bytes = Buffer.from(value, 'base64')
      if (bytes.length > MAX_SNAPSHOT_BYTES) throw new Error('Sync snapshot is unexpectedly large.')
      return bytes
    },
    async upload(deviceId, data) {
      await writeDeviceKey(deviceId, data.toString('base64'))
    }
  }

  return transport
}
