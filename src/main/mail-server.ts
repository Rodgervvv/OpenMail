import { i18nError } from '../shared/i18n'
import {
  MAIL_ENCRYPTIONS,
  type MailEncryption,
  type MailServerConfig,
  type MailServerKind
} from '../shared/settings'

const ENCRYPTIONS = new Set<MailEncryption>(MAIL_ENCRYPTIONS.map((e) => e.value))

/**
 * Validate a user-provided server config, trimming the host and clamping the
 * port. Presets are trusted, but the user can hand-edit any field in the
 * add-account form, so everything that reaches IMAP/SMTP goes through here.
 */
export function normalizeServer(
  server: Partial<MailServerConfig> | undefined,
  kind: MailServerKind
): MailServerConfig {
  const host = String(server?.host ?? '').trim()
  if (!host) throw i18nError('errors.mail.hostRequired', { kind: kind.toUpperCase() })
  const port = Number(server?.port)
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw i18nError('errors.mail.portInvalid', { kind: kind.toUpperCase() })
  }
  const encryption = ENCRYPTIONS.has(server?.encryption as MailEncryption)
    ? (server?.encryption as MailEncryption)
    : 'ssl'
  return { host, port, encryption }
}

/**
 * ImapFlow connection flags for a server config.
 *
 * `secure` means implicit TLS from the first byte. `doSTARTTLS` distinguishes
 * "require an upgrade" (`true`) from "never upgrade" (`false`); leaving it
 * undefined would make ImapFlow attempt STARTTLS opportunistically, which is
 * neither of our two explicit modes.
 */
export function imapTransport(server: MailServerConfig): {
  host: string
  port: number
  secure: boolean
  doSTARTTLS: boolean
} {
  return {
    host: server.host,
    port: server.port,
    secure: server.encryption === 'ssl',
    doSTARTTLS: server.encryption === 'starttls'
  }
}

/**
 * Nodemailer transport flags. `secure` is implicit TLS, `requireTLS` forces a
 * STARTTLS upgrade and fails otherwise, `ignoreTLS` stays plaintext.
 */
export function smtpTransport(server: MailServerConfig): {
  host: string
  port: number
  secure: boolean
  requireTLS: boolean
  ignoreTLS: boolean
} {
  return {
    host: server.host,
    port: server.port,
    secure: server.encryption === 'ssl',
    requireTLS: server.encryption === 'starttls',
    ignoreTLS: server.encryption === 'none'
  }
}
