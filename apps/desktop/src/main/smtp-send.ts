import { createTransport, type Transporter } from 'nodemailer'
import { i18nError } from '../shared/i18n'
import type { Account, AccountDraft, EmailAddress, EmailDraft } from '../shared/settings'
import { getPassword } from './accounts-store'
import { recordMessageAddresses } from './contacts-store'
import { smtpTransport } from './mail-server'
import { withLocalNetworkPermission } from './permission-gate'
import { normalizeSmtpError } from './smtp-error'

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
    await withLocalNetworkPermission('mailConnection', draft.smtp.host, () => transporter.verify())
  } catch (err) {
    throw normalizeSmtpError(err)
  } finally {
    transporter.close()
  }
}

function formatAddress(addr: EmailAddress): string {
  const cleanName = addr.name?.replace(/[\r\n]/g, ' ').replace(/"/g, '\\"')
  const cleanAddress = addr.address.trim().replace(/[\r\n<>]/g, '')
  if (!cleanAddress || /\s/.test(cleanAddress) || !cleanAddress.includes('@')) {
    throw new Error(`Invalid recipient address: ${addr.address}`)
  }
  return cleanName ? `"${cleanName}" <${cleanAddress}>` : cleanAddress
}

export class SmtpDeliveryUnconfirmedError extends Error {
  readonly code = 'MCP_SMTP_UNCONFIRMED'
  constructor(message: string, cause?: unknown) {
    super(message, { cause })
  }
}

export async function sendDraft(
  account: Account,
  draft: EmailDraft,
  options?: { signal?: AbortSignal }
): Promise<void> {
  const password = await getPassword(account.id, 'mailSend')
  if (!password) throw i18nError('errors.account.noPassword', { email: account.email })
  options?.signal?.throwIfAborted()

  const transporter = makeTransporter(account.smtp, {
    user: account.username || account.email,
    pass: password
  })

  const headers: Record<string, string> = {}
  if (draft.inReplyToMessageId) {
    const bare = draft.inReplyToMessageId.replace(/[\r\n<>]/g, '').trim()
    const parent = `<${bare}>`
    headers['In-Reply-To'] = parent
    headers.References = parent
  }

  try {
    await withLocalNetworkPermission('mailSend', account.smtp.host, async () => {
      let removeAbort: (() => void) | undefined
      const aborted = new Promise<never>((_resolve, reject) => {
        if (!options?.signal) return
        const onAbort = (): void => {
          transporter.close()
          reject(new SmtpDeliveryUnconfirmedError('Send aborted before SMTP confirmation'))
        }
        options.signal?.addEventListener('abort', onAbort, { once: true })
        removeAbort = () => options.signal?.removeEventListener('abort', onAbort)
      })
      const cleanMessageId = draft.messageId?.replace(/[\r\n<>]/g, '').trim()
      const messageId = draft.messageId
        ? cleanMessageId?.includes('@')
          ? `<${cleanMessageId}>`
          : `<${cleanMessageId}@openmail.local>`
        : undefined
      try {
        await Promise.race([
          transporter.sendMail({
            from: formatAddress({ name: null, address: account.email }),
            to: draft.to.map(formatAddress),
            cc: draft.cc.length > 0 ? draft.cc.map(formatAddress) : undefined,
            bcc: draft.bcc?.length ? draft.bcc.map(formatAddress) : undefined,
            subject: draft.subject.replace(/[\r\n]+/g, ' ').slice(0, 998),
            text: draft.bodyText,
            html: draft.bodyHtml ?? undefined,
            headers,
            attachments: draft.attachments,
            messageId
          }),
          aborted
        ])
      } finally {
        removeAbort?.()
      }
    })
  } catch (error) {
    if (error instanceof SmtpDeliveryUnconfirmedError) throw error
    const smtp = error as { code?: string; responseCode?: number; command?: string }
    const code = smtp?.code ?? ''
    if (
      !smtp?.responseCode &&
      (['ETIMEDOUT', 'ESOCKET', 'ECONNECTION', 'ECONNRESET', 'EPIPE'].includes(code) ||
        smtp?.command === 'DATA')
    ) {
      if (options?.signal || draft.messageId) {
        throw new SmtpDeliveryUnconfirmedError(
          'SMTP connection ended before delivery was confirmed; OpenMail will not resend automatically.',
          error
        )
      }
      throw i18nError('compose.sendUnconfirmed')
    }
    throw error
  } finally {
    transporter.close()
  }

  // Credit every recipient with a "sent" sighting so the autocomplete ranks
  // people you actually email above passive received-only contacts.
  try {
    recordMessageAddresses({
      accountId: account.id,
      ownEmail: account.email,
      from: { name: null, address: account.email },
      to: draft.to,
      cc: [...draft.cc, ...(draft.bcc ?? [])],
      dateMs: Date.now(),
      fromOwner: true
    })
  } catch (error) {
    console.error('[smtp] message accepted but contact cache update failed:', error)
  }
}
