import { getDb } from './db'

const CURSOR_VERSION = 1
const MAX_CHANGE_ROWS = 50_000

export type MailChange = {
  seq: number
  at: number
  accountId: string
  folder: string
  uidValidity: number
  uid: number
  messageId: string | null
  kind: 'upserted' | 'updated' | 'deleted'
}

function encodeCursor(seq: number): string {
  return Buffer.from(JSON.stringify({ v: CURSOR_VERSION, seq }), 'utf8').toString('base64url')
}

function decodeCursor(cursor: string): number {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
      v?: number
      seq?: number
    }
    if (
      parsed.v !== CURSOR_VERSION ||
      !Number.isSafeInteger(parsed.seq) ||
      (parsed.seq ?? -1) < 0
    ) {
      throw new Error('invalid cursor')
    }
    return parsed.seq as number
  } catch {
    throw new Error('Invalid change cursor; start a new baseline by omitting cursor')
  }
}

export function getMailChanges(params: { cursor?: string; accountIds: string[]; limit?: number }): {
  cursor: string
  changes: MailChange[]
  hasMore: boolean
  expired: boolean
  initialized: boolean
} {
  const db = getDb()
  const latest = (
    db.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM mcp_change_log').get() as {
      seq: number
    }
  ).seq
  const min = (
    db.prepare('SELECT COALESCE(MIN(seq), 0) AS seq FROM mcp_change_log').get() as {
      seq: number
    }
  ).seq
  const initialized = !params.cursor
  const since = initialized ? latest : decodeCursor(params.cursor as string)
  const expired = !initialized && since > 0 && min > since + 1
  const limit = Math.max(1, Math.min(params.limit ?? 100, 500))
  const allowed = new Set(params.accountIds)
  const rows = db
    .prepare(
      `SELECT seq, at_ms, account_id, folder, uid_validity, uid, message_id, change_kind
       FROM mcp_change_log WHERE seq > ? AND seq <= ? ORDER BY seq ASC`
    )
    .all(since, latest) as {
    seq: number
    at_ms: number
    account_id: string
    folder: string
    uid_validity: number
    uid: number
    message_id: string | null
    change_kind: MailChange['kind']
  }[]
  const filtered = rows.filter((row) => allowed.has(row.account_id))
  const selected: typeof filtered = []
  let lastSeq = since
  let hasMore = false
  const uniqueCount = new Set<string>()
  for (const row of filtered) {
    const key = `${row.account_id}|${row.folder}|${row.uid_validity}|${row.uid}`
    if (!uniqueCount.has(key) && uniqueCount.size >= limit) {
      hasMore = true
      break
    }
    uniqueCount.add(key)
    selected.push(row)
    lastSeq = row.seq
  }
  // Collapse multiple writes to one message into its newest state in this
  // page. The cursor stops at the last row returned, never in the middle of a
  // coalesced message.
  const byRef = new Map<string, MailChange>()
  for (const row of selected) {
    const key = `${row.account_id}|${row.folder}|${row.uid_validity}|${row.uid}`
    byRef.set(key, {
      seq: row.seq,
      at: row.at_ms,
      accountId: row.account_id,
      folder: row.folder,
      uidValidity: row.uid_validity,
      uid: row.uid,
      messageId: row.message_id,
      kind: row.change_kind
    })
  }
  const nextSeq = hasMore ? lastSeq : latest
  pruneChangeLog()
  return {
    cursor: encodeCursor(nextSeq),
    changes: [...byRef.values()],
    hasMore,
    expired,
    initialized
  }
}

function pruneChangeLog(): void {
  const db = getDb()
  const high = db.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM mcp_change_log').get() as {
    seq: number
  }
  if (high.seq <= MAX_CHANGE_ROWS) return
  db.prepare('DELETE FROM mcp_change_log WHERE seq <= ?').run(high.seq - MAX_CHANGE_ROWS)
}
