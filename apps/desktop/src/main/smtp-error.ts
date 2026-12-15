import { i18nError } from '../shared/i18n'

/** Map a nodemailer verification failure onto the account form's message. */
export function normalizeSmtpError(err: unknown): Error {
  const message = err instanceof Error ? err.message : String(err)
  const code = (err as { code?: string } | null)?.code
  if (code === 'EAUTH') {
    return i18nError('errors.smtp.authFailed', { message })
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return i18nError('errors.imap.resolveHost', { message })
  }
  if (code === 'ETIMEDOUT' || code === 'ECONNREFUSED' || code === 'ESOCKET') {
    return i18nError('errors.smtp.unreachable', { message })
  }
  return i18nError('errors.smtp.authFailed', { message })
}
