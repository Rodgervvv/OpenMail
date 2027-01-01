import type { Mailbox, MailView, MessageCounts } from '@shared/settings'
import { mailboxViewKind } from './mailbox-display'

export function mailViewCount(
  view: MailView,
  accountId: string | null,
  counts: MessageCounts
): number {
  if (view === 'inbox' || view === 'unread') {
    return accountId ? (counts.inboxUnread[accountId] ?? 0) : counts.inboxUnreadTotal
  }
  if (view === 'flagged') {
    return accountId ? (counts.flagged[accountId] ?? 0) : counts.flaggedTotal
  }
  if (view === 'drafts') {
    return accountId ? (counts.drafts[accountId] ?? 0) : counts.draftsTotal
  }
  return accountId ? (counts.sent[accountId] ?? 0) : counts.sentTotal
}

export function nativeMailboxCount(
  mailbox: Mailbox,
  accountId: string,
  counts: MessageCounts
): number {
  const view = mailboxViewKind(mailbox)
  if (view) return mailViewCount(view, accountId, counts)
  return mailbox.unseenCount ?? 0
}
