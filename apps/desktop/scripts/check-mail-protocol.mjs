#!/usr/bin/env node
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

/**
 * Offline mail protocol regressions. These exercise production helper
 * boundaries; they do not claim that a mail server was contacted.
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)

const result = await build({
  entryPoints: [join(ROOT, 'scripts/check-mail-protocol.ts')],
  bundle: true,
  format: 'cjs',
  platform: 'node',
  write: false,
  logLevel: 'silent',
  plugins: [
    {
      name: 'electron-stub',
      setup(builder) {
        builder.onResolve({ filter: /^electron$/ }, () => ({
          path: 'electron',
          namespace: 'electron-stub'
        }))
        builder.onLoad({ filter: /.*/, namespace: 'electron-stub' }, () => ({
          loader: 'js',
          contents: 'module.exports = {}'
        }))
      }
    }
  ]
})
if (result.errors.length > 0) {
  throw new Error(result.errors.map((error) => error.text).join('\n'))
}

const module = { exports: {} }
new Function('module', 'exports', 'require', '__filename', '__dirname', result.outputFiles[0].text)(
  module,
  module.exports,
  require,
  join(ROOT, 'scripts/check-mail-protocol.cjs'),
  ROOT
)

const production = module.exports
const {
  computeReconnectDelay,
  imapTransport,
  normalizeImapError,
  normalizeServer,
  normalizeSmtpError,
  smtpTransport,
  validateAndAddAccount
} = production

const draft = {
  provider: 'custom',
  email: 'dummy@example.com',
  password: 'app-password',
  username: '',
  imap: { host: 'imap.example.com', port: 143, encryption: 'starttls' },
  smtp: { host: 'smtp.example.com', port: 587, encryption: 'starttls' },
  fetchWindow: '1y',
  analyzeOnAdd: false
}

assertEqual(
  'IMAP normalization trims and validates the server',
  normalizeServer({ host: '  imap.example.com  ', port: '143', encryption: 'starttls' }, 'imap'),
  { host: 'imap.example.com', port: 143, encryption: 'starttls' }
)
assertThrows(
  'empty IMAP host is rejected',
  () => normalizeServer({ host: '', port: 993, encryption: 'ssl' }, 'imap'),
  'errors.mail.hostRequired'
)
assertThrows(
  'out-of-range SMTP port is rejected',
  () => normalizeServer({ host: 'smtp.example.com', port: 70000, encryption: 'ssl' }, 'smtp'),
  'errors.mail.portInvalid'
)
assertEqual('explicit STARTTLS maps to required IMAP upgrade', imapTransport(draft.imap), {
  host: 'imap.example.com',
  port: 143,
  secure: false,
  doSTARTTLS: true
})
assertEqual('explicit SMTP STARTTLS maps to requireTLS', smtpTransport(draft.smtp), {
  host: 'smtp.example.com',
  port: 587,
  secure: false,
  requireTLS: true,
  ignoreTLS: false
})

assertEqual(
  'provider auth failure keeps the provider hint',
  messageKey(normalizeImapError({ authenticationFailed: true }, { ...draft, provider: 'gmail' })),
  'errors.imap.gmailAuth'
)
assertEqual(
  'IMAP DNS failure is localized',
  messageKey(normalizeImapError({ code: 'ENOTFOUND', message: 'host missing' }, draft)),
  'errors.imap.resolveHost'
)
assertEqual(
  'IMAP TLS failure is localized',
  messageKey(normalizeImapError({ tlsFailed: true, message: 'bad chain' }, draft)),
  'errors.imap.tlsFailed'
)
assertEqual(
  'unknown IMAP protocol failure preserves the server message',
  normalizeImapError(new Error('bad greeting'), draft).message,
  'bad greeting'
)
assertEqual(
  'SMTP authentication failure is localized',
  messageKey(normalizeSmtpError({ code: 'EAUTH', message: 'invalid login' })),
  'errors.smtp.authFailed'
)
assertEqual(
  'SMTP DNS failure is localized',
  messageKey(normalizeSmtpError({ code: 'EAI_AGAIN', message: 'temporary DNS' })),
  'errors.imap.resolveHost'
)
assertEqual(
  'SMTP transport failure is localized',
  messageKey(normalizeSmtpError({ code: 'ESOCKET', message: 'socket closed' })),
  'errors.smtp.unreachable'
)
assertEqual('reconnect delay grows exponentially', computeReconnectDelay(3), 20000)

const callOrder = []
const account = await validateAndAddAccount(draft, {
  testImap: async () => {
    callOrder.push('imap')
  },
  testSmtp: async () => {
    callOrder.push('smtp')
  },
  save: async () => {
    callOrder.push('save')
    return { id: 'account-1' }
  }
})
assertEqual('account add saves only after both probes', callOrder, ['imap', 'smtp', 'save'])
assertEqual('account add returns the saved account', account, { id: 'account-1' })

let savedAfterImapFailure = false
try {
  await validateAndAddAccount(draft, {
    testImap: async () => {
      throw new Error('imap rejected')
    },
    testSmtp: async () => {
      throw new Error('must not run')
    },
    save: async () => {
      savedAfterImapFailure = true
      return { id: 'account-1' }
    }
  })
} catch (error) {
  assertEqual('IMAP failure is propagated', error.message, 'imap rejected')
}
assertEqual('failed IMAP probe cannot save an account', savedAfterImapFailure, false)

console.log(
  'mail protocol: server normalization, TLS transport mapping, provider errors, reconnect cap, and IMAP-before-SMTP-before-save ordering passed offline; real mail-service sync and delivery remain unverified'
)

function assertEqual(name, actual, expected) {
  const actualJson = JSON.stringify(actual)
  const expectedJson = JSON.stringify(expected)
  if (actualJson !== expectedJson) {
    throw new Error(`${name}: expected ${expectedJson}, got ${actualJson}`)
  }
}

function assertThrows(name, action, key) {
  try {
    action()
  } catch (error) {
    assertEqual(name, messageKey(error), key)
    return
  }
  throw new Error(`${name}: expected a failure`)
}

function messageKey(error) {
  return String(error?.message ?? error).match(/%i18n:(.*?)%/)?.[1] ?? null
}
