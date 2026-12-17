import { i18nError } from '../shared/i18n'
import { type AccountDraft, type MailSyncFailure, providerEntry } from '../shared/settings'

/** Send a stable reason to the UI without exposing the server response or credentials. */
export function classifyMailSyncFailure(error: unknown, online: boolean): MailSyncFailure {
  const details = error as { code?: string; authenticationFailed?: boolean; tlsFailed?: boolean }
  const code = details?.code
  if (code === 'PERMISSION_DENIED') return 'permission'
  if (
    details?.authenticationFailed ||
    code === 'MISSING_CREDENTIALS' ||
    code === 'AUTHENTICATIONFAILED'
  ) {
    return 'credentials'
  }
  if (
    details?.tlsFailed ||
    code === 'ENOTFOUND' ||
    code === 'ERR_TLS_CERT_ALTNAME_INVALID' ||
    code === 'DEPTH_ZERO_SELF_SIGNED_CERT' ||
    code === 'CERT_HAS_EXPIRED' ||
    code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE'
  ) {
    return 'server'
  }
  if (!online) return 'offline'
  if (
    code === 'ETIMEDOUT' ||
    code === 'ETIMEOUT' ||
    code === 'CONNECT_TIMEOUT' ||
    code === 'GREETING_TIMEOUT' ||
    code === 'UPGRADE_TIMEOUT'
  ) {
    return 'timeout'
  }
  if (
    code === 'ECONNREFUSED' ||
    code === 'ECONNRESET' ||
    code === 'ENETUNREACH' ||
    code === 'EHOSTUNREACH' ||
    code === 'EConnectionClosed' ||
    code === 'NoConnection' ||
    code === 'EAI_AGAIN' ||
    code === 'EPIPE'
  ) {
    return 'connection'
  }
  return 'unknown'
}

/** Map an ImapFlow login failure onto the user-facing provider hint. */
export function normalizeImapError(err: unknown, draft: AccountDraft): Error {
  const message = err instanceof Error ? err.message : String(err)
  const code = (err as { code?: string; authenticationFailed?: boolean } | null)?.code
  const tlsFailed = (err as { tlsFailed?: boolean } | null)?.tlsFailed

  if ((err as { authenticationFailed?: boolean } | null)?.authenticationFailed) {
    const hintKey = providerEntry(draft.provider).authHintKey
    if (hintKey) return i18nError(hintKey)
    return i18nError('errors.imap.authFailed', { message })
  }
  if (
    tlsFailed ||
    code === 'ERR_TLS_CERT_ALTNAME_INVALID' ||
    code === 'DEPTH_ZERO_SELF_SIGNED_CERT'
  ) {
    return i18nError('errors.imap.tlsFailed', { message })
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN')
    return i18nError('errors.imap.resolveHost', { message })
  if (code === 'ETIMEDOUT' || code === 'ECONNREFUSED')
    return i18nError('errors.imap.unreachable', { message })
  // Anything unexpected (socket closed mid-greeting, protocol mismatch…) keeps
  // the server's own text — an auth label here would mislead.
  return new Error(message)
}
