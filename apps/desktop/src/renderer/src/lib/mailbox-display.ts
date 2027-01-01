import type { MessageKey } from '@shared/i18n'
import type { Mailbox, MailView } from '@shared/settings'

/** The fields needed to pick a display name for a server mailbox. */
export type MailboxLabelSource = Pick<Mailbox, 'path'> &
  Partial<Pick<Mailbox, 'name' | 'delimiter' | 'specialUse'>>

const SPECIAL_USE_LABELS: Record<string, MessageKey> = {
  '\\inbox': 'nav.inbox',
  '\\sent': 'nav.sent',
  '\\drafts': 'nav.drafts',
  '\\flagged': 'nav.flagged',
  '\\trash': 'mailbox.trash',
  '\\junk': 'mailbox.junk',
  '\\archive': 'mailbox.archive',
  '\\all': 'mailbox.all',
  '\\important': 'mailbox.important'
}

/**
 * Common folder names, including the localized names servers use when they
 * do not advertise RFC 6154 SPECIAL-USE. Matching is case-insensitive and
 * only applies to the mailbox's own name (the last path segment).
 */
const FOLDER_NAME_LABELS: Record<string, MessageKey> = {
  inbox: 'nav.inbox',
  收件箱: 'nav.inbox',
  sent: 'nav.sent',
  'sent items': 'nav.sent',
  'sent messages': 'nav.sent',
  'sent mail': 'nav.sent',
  'sent mailbox': 'nav.sent',
  已发送: 'nav.sent',
  已发送邮件: 'nav.sent',
  已发送箱: 'nav.sent',
  发件箱: 'nav.sent',
  drafts: 'nav.drafts',
  draft: 'nav.drafts',
  草稿: 'nav.drafts',
  草稿箱: 'nav.drafts',
  trash: 'mailbox.trash',
  deleted: 'mailbox.trash',
  'deleted items': 'mailbox.trash',
  'deleted messages': 'mailbox.trash',
  bin: 'mailbox.trash',
  已删除: 'mailbox.trash',
  已删除邮件: 'mailbox.trash',
  废纸篓: 'mailbox.trash',
  垃圾箱: 'mailbox.trash',
  junk: 'mailbox.junk',
  'junk e-mail': 'mailbox.junk',
  'junk email': 'mailbox.junk',
  spam: 'mailbox.junk',
  'bulk mail': 'mailbox.junk',
  垃圾邮件: 'mailbox.junk',
  垃圾电子邮件: 'mailbox.junk',
  archive: 'mailbox.archive',
  archives: 'mailbox.archive',
  归档: 'mailbox.archive',
  存档: 'mailbox.archive',
  'all mail': 'mailbox.all',
  all: 'mailbox.all',
  所有邮件: 'mailbox.all',
  全部邮件: 'mailbox.all',
  flagged: 'nav.flagged',
  starred: 'nav.flagged',
  红旗邮件: 'nav.flagged',
  星标邮件: 'nav.flagged',
  已加星标: 'nav.flagged',
  important: 'mailbox.important',
  重要邮件: 'mailbox.important'
}

function lastPathSegment(path: string, delimiter: string): string {
  if (!delimiter) return path
  const index = path.lastIndexOf(delimiter)
  return index >= 0 ? path.slice(index + delimiter.length) : path
}

/**
 * Display name for an IMAP mailbox in the client's UI language. Well-known
 * folders (Inbox, Sent, Drafts, Trash, Junk, Archive, All Mail, Flagged,
 * Important) follow the app language; custom folders keep the server name.
 */
export function mailboxDisplayName(
  mailbox: MailboxLabelSource,
  translate: (key: MessageKey) => string
): string {
  const specialUse = mailbox.specialUse?.trim().toLowerCase()
  if (specialUse) {
    const key = SPECIAL_USE_LABELS[specialUse]
    if (key) return translate(key)
  }
  const name = mailbox.name?.trim() ?? ''
  const segment = lastPathSegment(mailbox.path, mailbox.delimiter ?? '/').trim()
  if (mailbox.path.toUpperCase() === 'INBOX' || segment.toUpperCase() === 'INBOX') {
    return translate('nav.inbox')
  }
  for (const candidate of [name, segment]) {
    if (!candidate) continue
    const key = FOLDER_NAME_LABELS[candidate.toLowerCase()]
    if (key) return translate(key)
  }
  return name || segment || mailbox.path
}

/** Resolve a server mailbox to the matching standard sidebar view, if any. */
export function mailboxViewKind(mailbox: MailboxLabelSource): MailView | null {
  const specialUse = mailbox.specialUse?.trim().toLowerCase()
  if (specialUse) {
    const key = SPECIAL_USE_LABELS[specialUse]
    if (key === 'nav.inbox') return 'inbox'
    if (key === 'nav.sent') return 'sent'
    if (key === 'nav.drafts') return 'drafts'
    if (key === 'nav.flagged') return 'flagged'
  }
  if (mailbox.path.toUpperCase() === 'INBOX') return 'inbox'
  const name = mailbox.name?.trim() ?? ''
  const segment = lastPathSegment(mailbox.path, mailbox.delimiter ?? '/').trim()
  for (const candidate of [name, segment]) {
    if (!candidate) continue
    const key = FOLDER_NAME_LABELS[candidate.toLowerCase()]
    if (key === 'nav.inbox') return 'inbox'
    if (key === 'nav.sent') return 'sent'
    if (key === 'nav.drafts') return 'drafts'
    if (key === 'nav.flagged') return 'flagged'
  }
  return null
}
