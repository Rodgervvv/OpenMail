import { createTransport, type Transporter } from 'nodemailer'
import { i18nError } from '../shared/i18n'
import type { Account, AccountDraft, EmailAddress, EmailDraft } from '../shared/settings'
import { getPassword } from './accounts-store'
import { recordMessageAddresses } from './contacts-store'
import { smtpTransport } from './mail-server'

function makeTransporter(
  server: Account['smtp'],
  auth: { user: string; pass: string }
): Transporter {
  return createTransport({
    ...smtpTransport(server),
    auth,
    connectionTimeout: 15_000,
    greetingTimeout: 10_000,
    socketTimeout: 30_000
  })
}

/**
 * Connect + authenticate against the outgoing server without sending mail.
 * `verify()` is the cheapest trustworthy check: it runs EHLO/AUTH and fails
 * on a wrong host, encryption mode or password.
 */
export async function testSmtpAuth(draft: AccountDraft): Promise<void> {
  const transporter = makeTransporter(draft.smtp, {
    user: draft.username?.trim() || draft.email.trim(),
    pass: draft.password
  })
  try {
    await transporter.verify()
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    const code = (err as { code?: string } | null)?.code
    if (code === 'EAUTH') {
      throw i18nError('errors.smtp.authFailed', { message })
    }
    if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
      throw i18nError('errors.imap.resolveHost', { message })
    }
    if (code === 'ETIMEDOUT' || code === 'ECONNREFUSED' || code === 'ESOCKET') {
      throw i18nError('errors.smtp.unreachable', { message })
    }
    throw i18nError('errors.smtp.authFailed', { message })
  } finally {
    transporter.close()
  }
}

function formatAddress(addr: EmailAddress): string {
  return addr.name ? `"${addr.name.replace(/"/g, '\\"')}" <${addr.address}>` : addr.address
}

export async function sendDraft(account: Account, draft: EmailDraft): Promise<void> {
  const password = await getPassword(account.id)
  if (!password) throw i18nError('errors.account.noPassword', { email: account.email })

  const transporter = makeTransporter(account.smtp, {
    user: account.username || account.email,
    pass: password
  })

  const headers: Record<string, string> = {}
  if (draft.inReplyToMessageId) {
    const parent = `<${draft.inReplyToMessageId}>`
    headers['In-Reply-To'] = parent
    headers.References = parent
  }

  await transporter.sendMail({
    // A custom login name (aliases, catch-all domains) does not change the
    // From header — the address the mailbox actually owns does.
    from: formatAddress({ name: null, address: account.email }),
    to: draft.to.map(formatAddress),
    cc: draft.cc.length > 0 ? draft.cc.map(formatAddress) : undefined,
    subject: draft.subject,
    text: draft.bodyText,
    html: draft.bodyHtml ?? undefined,
    headers
  })

  transporter.close()

  // Credit every recipient with a "sent" sighting so the autocomplete ranks
  // people you actually email above passive received-only contacts.
  recordMessageAddresses({
    accountId: account.id,
    ownEmail: account.email,
    from: { name: null, address: account.email },
    to: draft.to,
    cc: draft.cc,
    dateMs: Date.now(),
    fromOwner: true
  })
}
