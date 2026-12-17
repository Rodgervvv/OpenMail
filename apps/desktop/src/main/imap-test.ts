import { ImapFlow } from 'imapflow'
import type { AccountDraft } from '../shared/settings'
import { normalizeImapError } from './imap-errors'
import { imapTransport, normalizeServer } from './mail-server'
import { isPermissionDeniedError, withLocalNetworkPermission } from './permission-gate'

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
    await withLocalNetworkPermission('mailConnection', server.host, () => client.connect())
  } catch (err) {
    if (isPermissionDeniedError(err)) throw err
    throw normalizeImapError(err, draft)
  }

  try {
    await client.logout()
  } catch {
    // Logout failures don't invalidate a successful auth.
  }
}

export { normalizeImapError }
