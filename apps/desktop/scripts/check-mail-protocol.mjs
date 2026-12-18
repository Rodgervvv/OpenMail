#!/usr/bin/env node
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { assetStubPlugin } from './esbuild-asset-stub.mjs'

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
    assetStubPlugin(),
    {
      name: 'electron-stub',
      setup(builder) {
        builder.onResolve({ filter: /^electron$/ }, () => ({
          path: 'electron',
          namespace: 'electron-stub'
        }))
        builder.onLoad({ filter: /.*/, namespace: 'electron-stub' }, () => ({
          loader: 'js',
          contents: `
module.exports = {
  app: {
    isPackaged: false,
    getPath: () => '/tmp/openmail-mail-protocol',
    getLocale: () => 'en-US',
    quit() {},
    setBadgeCount() {},
    dock: { setIcon() {} }
  },
  BrowserWindow: { getAllWindows: () => [] },
  Menu: { buildFromTemplate: () => ({}) },
  Tray: class {},
  nativeImage: {
    createFromPath: () => ({
      isEmpty: () => true,
      resize() { return this },
      setTemplateImage() {},
      addRepresentation() {}
    })
  },
  nativeTheme: {},
  net: {},
  screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }) },
  shell: { openExternal() {} },
  systemPreferences: { getAccentColor: () => '000000ff' }
}
`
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
  classifyMailSyncFailure,
  computeReconnectDelay,
  imapTransport,
  isNewMailUid,
  normalizeImapError,
  normalizeServer,
  normalizeSmtpError,
  summarizeMailSync,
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
assertEqual('first sync has no new-mail baseline', isNewMailUid(500, null), false)
assertEqual(
  'history imported below the UID high-water mark is not new mail',
  isNewMailUid(99, 100),
  false
)
assertEqual('a known UID is not re-announced', isNewMailUid(100, 100), false)
assertEqual('a UID above the high-water mark is new mail', isNewMailUid(101, 100), true)
assertEqual('first arrival into an empty synced inbox is new mail', isNewMailUid(1, 0), true)
for (const [error, online, expected] of [
  [{ authenticationFailed: true }, false, 'credentials'],
  [{ code: 'MISSING_CREDENTIALS' }, true, 'credentials'],
  [{ code: 'GREETING_TIMEOUT' }, true, 'timeout'],
  [{ code: 'ETIMEOUT' }, true, 'timeout'],
  [{ code: 'ECONNRESET' }, true, 'connection'],
  [{ code: 'EConnectionClosed' }, true, 'connection'],
  [{ code: 'PERMISSION_DENIED' }, true, 'permission'],
  [{ code: 'ECONNRESET' }, false, 'offline'],
  [{ code: 'ENOTFOUND' }, true, 'server'],
  [{ tlsFailed: true }, true, 'server'],
  [new Error('Unexpected IMAP response'), true, 'unknown']
]) {
  assertEqual(
    `sync failure resolves to ${expected}`,
    classifyMailSyncFailure(error, online),
    expected
  )
}

function mailboxStatus(accountId, overrides = {}) {
  const status = {
    phase: 'succeeded',
    round: 2,
    received: 0,
    manual: true,
    retrying: false,
    lastSuccessfulAt: 1000,
    finishedAt: 2000,
    failure: null,
    ...overrides
  }
  return {
    accountId,
    email: `${accountId}@example.com`,
    label: null,
    folders: {
      inbox: status,
      sent: { ...status, phase: 'succeeded', received: 9, failure: null },
      drafts: status
    }
  }
}

const checked = [mailboxStatus('personal'), mailboxStatus('archive')]
const partial = mailboxStatus('work', { phase: 'failed', failure: 'timeout' })
const noNew = summarizeMailSync([...checked, partial], 'inbox')
assertEqual(
  'two empty successes still count as checked with a third mailbox failing',
  {
    checked: noNew.checked,
    received: noNew.received,
    issue: noNew.issue
  },
  { checked: 2, received: 0, issue: 'partial' }
)
const storedBeforeFailure = summarizeMailSync(
  [
    mailboxStatus('personal', { received: 3 }),
    mailboxStatus('work', { phase: 'failed', failure: 'connection', received: 1 })
  ],
  'inbox'
)
assertEqual(
  'mail written before a connection failure counts once in the total',
  {
    received: storedBeforeFailure.received,
    issue: storedBeforeFailure.issue
  },
  { received: 4, issue: 'partial' }
)
assertEqual(
  'an Inbox failure does not fail Sent',
  summarizeMailSync([...checked, partial], 'sent', 'work').issue,
  null
)
const offline = mailboxStatus('personal', { phase: 'failed', failure: 'offline' })
assertEqual(
  'a confirmed common offline cause has a shared status',
  summarizeMailSync(
    [offline, mailboxStatus('work', { phase: 'failed', failure: 'offline' })],
    'inbox'
  ).issue,
  'offline'
)
assertEqual(
  'accounts with different failures are not displayed as offline',
  summarizeMailSync([offline, partial], 'inbox').issue,
  'all'
)
const later = summarizeMailSync(
  [
    mailboxStatus('personal', { round: 1, received: 7 }),
    mailboxStatus('work', { round: 3 }),
    mailboxStatus('backup', { round: 1, phase: 'failed', failure: 'credentials' })
  ],
  'inbox'
)
assertEqual(
  'an older failure stays visible without counting older deliveries',
  {
    received: later.received,
    failed: later.failed.map(({ account }) => account.accountId)
  },
  { received: 0, failed: ['backup'] }
)

const callOrder = []
const setupPhases = []
const account = await validateAndAddAccount(
  draft,
  {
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
  },
  (phase) => setupPhases.push(phase)
)
assertEqual('account add saves only after both probes', callOrder, ['imap', 'smtp', 'save'])
assertEqual('account add returns the saved account', account, { id: 'account-1' })
assertEqual('account setup reports the three real phases', setupPhases, [
  'incoming',
  'outgoing',
  'saving'
])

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
