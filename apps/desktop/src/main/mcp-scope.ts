import type { McpMailScope } from '../shared/mcp'
import { getDb } from './db'

/**
 * Expands folder aliases for one account from locally discovered mailbox metadata.
 * Canonical ids are `inbox`, `sent`, `drafts`, and `mailbox:<path>`.
 */
export function folderAliasesForAccount(accountId: string, folder: string): Set<string> {
  const aliases = new Set<string>([folder])
  const add = (value: string | null | undefined): void => {
    if (!value) return
    aliases.add(value)
    if (value.startsWith('mailbox:')) aliases.add(value.slice('mailbox:'.length))
    else aliases.add(`mailbox:${value}`)
  }
  if (folder === 'inbox') add('INBOX')
  if (folder === 'INBOX' || folder.toUpperCase() === 'INBOX' || folder === 'mailbox:INBOX') {
    add('inbox')
    add('INBOX')
  }
  let rows: { path: string; special_use: string | null }[] = []
  try {
    rows = getDb()
      .prepare('SELECT path, special_use FROM mailboxes WHERE account_id = ?')
      .all(accountId) as { path: string; special_use: string | null }[]
  } catch {
    rows = []
  }
  for (const row of rows) {
    const canonical = canonicalIdFor(row.path, row.special_use)
    add(row.path)
    add(canonical)
    if (
      folder === canonical ||
      aliases.has(canonical) ||
      aliases.has(`mailbox:${row.path}`) ||
      aliases.has(row.path)
    ) {
      add(row.path)
      add(canonical)
      if (row.path.toUpperCase() === 'INBOX') add('inbox')
      if (row.special_use === '\\Sent') add('sent')
      if (row.special_use === '\\Drafts') add('drafts')
    }
  }
  // Second pass so chains resolve regardless of iteration order.
  for (const row of rows) {
    const canonical = canonicalIdFor(row.path, row.special_use)
    if (aliases.has(canonical) || aliases.has(row.path) || aliases.has(`mailbox:${row.path}`)) {
      add(row.path)
      add(canonical)
    }
  }
  return aliases
}

function canonicalIdFor(path: string, specialUse: string | null): string {
  if (path.toUpperCase() === 'INBOX') return 'inbox'
  if (specialUse === '\\Sent') return 'sent'
  if (specialUse === '\\Drafts') return 'drafts'
  return `mailbox:${path}`
}

export function isFolderInScope(
  scope: McpMailScope,
  accountId: string,
  folder: string,
  alias?: string | null
): boolean {
  if (!scope.accountIds.includes(accountId)) return false
  const access = scope.folders[accountId]
  if (access === '*' || !Array.isArray(access)) return true
  const allowed = new Set<string>()
  for (const entry of access) {
    for (const expanded of folderAliasesForAccount(accountId, entry)) allowed.add(expanded)
  }
  for (const candidate of folderAliasesForAccount(accountId, folder)) {
    if (allowed.has(candidate)) return true
  }
  if (alias) {
    for (const candidate of folderAliasesForAccount(accountId, alias)) {
      if (allowed.has(candidate)) return true
    }
  }
  return false
}
