import type { MailAccountSyncStatus, MailFolderSyncStatus, MessageFolder } from './settings'

export function isMailSyncActive(status: MailFolderSyncStatus): boolean {
  return status.phase === 'checking' || status.phase === 'receiving'
}

type MailSyncEntry = { account: MailAccountSyncStatus; status: MailFolderSyncStatus }

export function summarizeMailSync(
  accounts: readonly MailAccountSyncStatus[],
  folder: MessageFolder,
  accountId?: string
): {
  entries: MailSyncEntry[]
  failed: MailSyncEntry[]
  issue: 'offline' | 'all' | 'partial' | null
  busy: boolean
  checked: number
  received: number
  finishedAt: number
  wasManual: boolean
} {
  const entries = accounts
    .filter((account) => !accountId || account.accountId === accountId)
    .map((account) => ({ account, status: account.folders[folder] }))
  const failed = entries.filter(({ status }) => status.phase === 'failed')
  const allFailed = failed.length > 0 && failed.length === entries.length
  const allOffline = allFailed && failed.every(({ status }) => status.failure === 'offline')
  const round = Math.max(0, ...entries.map(({ status }) => status.round))
  // The current collection of fetches owns the totals; older failures still
  // need attention until their own account is recovered.
  const current = entries.filter(({ status }) => status.round === round)
  return {
    entries,
    failed,
    issue: allOffline ? 'offline' : allFailed ? 'all' : failed.length ? 'partial' : null,
    busy: entries.some(({ status }) => isMailSyncActive(status)),
    checked: current.filter(({ status }) => status.phase === 'succeeded').length,
    received: current.reduce((total, { status }) => total + status.received, 0),
    finishedAt: Math.max(0, ...current.map(({ status }) => status.finishedAt ?? 0)),
    wasManual: current.some(({ status }) => status.manual)
  }
}
