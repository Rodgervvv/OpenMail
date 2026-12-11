import { ImapFlow } from 'imapflow'
import { i18nError } from '../shared/i18n'
import { type AccountDraft, providerEntry } from '../shared/settings'
import { imapTransport, normalizeServer } from './mail-server'

function attachImapErrorHandler(client: ImapFlow, accountEmail: string): ImapFlow {
  client.on('error', (err) => {
    const code = (err as { code?: string } | null)?.code
    const method =
      code === 'EPIPE' || code === 'ECONNRESET' || code === 'ETIMEDOUT' ? 'warn' : 'error'
    console[method](`[imap:test] ${accountEmail} connection error${code ? ` (${code})` : ''}:`, err)
  })
  return client
}

/** The login name: an explicit username when given, otherwise the address. */
export function loginName(draft: Pick<AccountDraft, 'email' | 'username'>): string {
  const username = draft.username?.trim()
  return username && username.length > 0 ? username : draft.email.trim()
}

/**
 * Attempts an IMAP login with the draft's server + credentials. Resolves on
 * success; throws a readable, localized error otherwise.
 */
export async function testImapAuth(draft: AccountDraft): Promise<void> {
  const server = normalizeServer(draft.imap, 'imap')
  const transport = imapTransport(server)
  const client = attachImapErrorHandler(
    new ImapFlow({
      ...transport,
      auth: { user: loginName(draft), pass: draft.password },
      logger: false,
      // Keep the test snappy — fail fast on bad creds / unreachable host.
      connectionTimeout: 15_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000
    }),
    draft.email
  )

  try {
    await client.connect()
  } catch (err) {
    throw normalizeImapError(err, draft)
  }

  try {
    await client.logout()
  } catch {
    // Logout failures don't invalidate a successful auth.
  }
}

function normalizeImapError(err: unknown, draft: AccountDraft): Error {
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
  // Anything unexpected (socket closed mid-greeting, protocol mismatch…)
  // keeps the server's own text — an auth label here would mislead.
  return new Error(message)
}
