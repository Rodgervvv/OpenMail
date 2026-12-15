#!/usr/bin/env node
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)

const result = await build({
  entryPoints: [join(ROOT, 'scripts/check-sender-grouping.ts')],
  bundle: true,
  format: 'cjs',
  platform: 'node',
  write: false,
  logLevel: 'silent'
})
if (result.errors.length > 0) {
  throw new Error(result.errors.map((error) => error.text).join('\n'))
}

const module = { exports: {} }
new Function('module', 'exports', 'require', result.outputFiles[0].text)(
  module,
  module.exports,
  require
)

const {
  SENDER_GROUPING_DEFAULT,
  buildSenderGroups,
  buildSenderItemSequence,
  senderAddress,
  senderStackDepth
} = module.exports

function assertEqual(label, actual, expected) {
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  if (a !== e) throw new Error(`${label}: expected ${e}, got ${a}`)
}

let nextUid = 1
function message(overrides) {
  return {
    accountId: 'account-a',
    folder: 'inbox',
    uid: nextUid++,
    uidValidity: 1,
    messageId: null,
    subject: null,
    from: null,
    to: [],
    cc: [],
    date: 1_700_000_000_000,
    flags: [],
    seen: false,
    flagged: false,
    snippet: null,
    isVerification: false,
    verificationCode: null,
    categoryId: null,
    aiSummary: null,
    aiPriority: null,
    aiNeedsReply: null,
    categorizedAt: null,
    archivedAt: null,
    completedAt: null,
    ...overrides
  }
}

assertEqual('default grouping config', SENDER_GROUPING_DEFAULT, {
  enabled: true,
  disabledSenders: []
})
assertEqual(
  'normalizes sender address',
  senderAddress({ from: { name: 'Rodger', address: '  RODGER@EXAMPLE.COM ' } }),
  'rodger@example.com'
)
assertEqual(
  'rejects malformed sender',
  senderAddress({ from: { name: 'Rodger', address: 'not-mail' } }),
  null
)
assertEqual('no address stays ungrouped', senderAddress({ from: null }), null)

const messages = [
  message({
    accountId: 'account-a',
    from: { name: 'Rodger', address: 'Rodger@Example.com' },
    subject: 'Latest'
  }),
  message({
    accountId: 'account-b',
    from: { name: 'Rodger (alt)', address: 'rodger@example.com' },
    subject: 'Older'
  }),
  message({
    accountId: 'account-a',
    from: { name: 'Other', address: 'other@example.com' },
    subject: 'Other'
  }),
  message({ from: null, subject: 'Unknown' })
]

const groups = buildSenderGroups(messages, (entry) => entry.from?.name ?? 'Unknown')
assertEqual(
  'same normalized address groups across accounts',
  groups.map((group) => [group.key, group.messages.length, group.displayName]),
  [
    ['rodger@example.com', 2, 'Rodger'],
    ['other@example.com', 1, 'Other']
  ]
)
assertEqual('stack depth for 1/2/3+ messages', [1, 2, 3, 6].map(senderStackDepth), [0, 1, 2, 2])

const keyFor = (entry) => `${entry.accountId}:${entry.uid}`
assertEqual(
  'grouped sequence emits one card at first visible position and folds later messages',
  buildSenderItemSequence({
    messages,
    groups,
    groupingEnabled: true,
    disabledSenders: new Set(),
    keyFor
  }).map((item) => item.kind),
  ['group', 'group', 'flat']
)

assertEqual(
  'disabled sender keeps original group position then flattens its messages',
  buildSenderItemSequence({
    messages,
    groups,
    groupingEnabled: true,
    disabledSenders: new Set(['rodger@example.com']),
    keyFor
  }).map((item) => item.kind),
  ['disabled-group', 'flat', 'flat', 'group', 'flat']
)

assertEqual(
  'global grouping off flattens every message',
  buildSenderItemSequence({
    messages,
    groups,
    groupingEnabled: false,
    disabledSenders: new Set(),
    keyFor
  }).map((item) => item.kind),
  ['flat', 'flat', 'flat', 'flat']
)

const categoryMessages = messages.filter((entry) => entry.folder === 'inbox')
const categoryGroups = buildSenderGroups(categoryMessages, (entry) => entry.from?.name ?? 'Unknown')
assertEqual(
  'filtered subset never pulls in messages outside the bucket',
  categoryGroups.find((group) => group.key === 'rodger@example.com')?.messages.length,
  2
)

const verificationMessages = [
  message({
    from: { name: 'Service', address: 'noreply@service.test' },
    isVerification: true,
    verificationCode: '482913'
  }),
  message({
    from: { name: 'Service', address: 'noreply@service.test' },
    isVerification: true,
    verificationCode: '915204'
  })
]
assertEqual(
  'verification mail still groups inside the Inbox',
  buildSenderGroups(verificationMessages, (entry) => entry.from?.name ?? 'Unknown').length,
  1
)
const otherMessage = message({
  from: { name: 'Other', address: 'other@example.com' },
  subject: 'Other'
})
const verificationSequenceMessages = [...verificationMessages, otherMessage]
buildSenderGroups(verificationSequenceMessages, (entry) => entry.from?.name ?? 'Unknown')
assertEqual(
  'verification sender is emitted as one group and then folded',
  buildSenderItemSequence({
    messages: verificationSequenceMessages,
    groups: buildSenderGroups(
      verificationSequenceMessages,
      (entry) => entry.from?.name ?? 'Unknown'
    ),
    groupingEnabled: true,
    disabledSenders: new Set(),
    keyFor
  }).map((item) => item.kind),
  ['group', 'group']
)

console.log('check-sender-grouping: ok')
