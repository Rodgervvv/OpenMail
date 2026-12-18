#!/usr/bin/env node
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)

const result = await build({
  entryPoints: [join(ROOT, 'scripts/check-mailbox-labels.ts')],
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

const { mailboxDisplayName, translate } = module.exports

function assertEqual(label, actual, expected) {
  if (actual !== expected) {
    throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
  }
}

function label(mailbox, language) {
  return mailboxDisplayName(mailbox, (key) => translate(language, key))
}

const cases = [
  [{ path: 'INBOX', name: 'INBOX', delimiter: '/', specialUse: '\\Inbox' }, 'Inbox', '收件箱'],
  [
    { path: '[Gmail]/Sent Mail', name: 'Sent Mail', delimiter: '/', specialUse: '\\Sent' },
    'Sent',
    '已发送'
  ],
  [{ path: 'Drafts', name: 'Drafts', delimiter: '/', specialUse: '\\Drafts' }, 'Drafts', '草稿箱'],
  [{ path: 'Trash', name: 'Trash', delimiter: '/', specialUse: '\\Trash' }, 'Trash', '废纸篓'],
  [{ path: 'Junk', name: 'Junk', delimiter: '/', specialUse: '\\Junk' }, 'Junk', '垃圾邮件'],
  [
    { path: 'Archive', name: 'Archive', delimiter: '/', specialUse: '\\Archive' },
    'Archive',
    '归档'
  ],
  [
    { path: '[Gmail]/All Mail', name: 'All Mail', delimiter: '/', specialUse: '\\All' },
    'All Mail',
    '所有邮件'
  ],
  [
    { path: '[Gmail]/Starred', name: 'Starred', delimiter: '/', specialUse: '\\Flagged' },
    'Flagged',
    '红旗邮件'
  ],
  [
    { path: '[Gmail]/Important', name: 'Important', delimiter: '/', specialUse: '\\Important' },
    'Important',
    '重要邮件'
  ],
  [{ path: '已发送', name: '已发送', delimiter: '/', specialUse: null }, 'Sent', '已发送'],
  [{ path: '草稿箱', name: '草稿箱', delimiter: '/', specialUse: null }, 'Drafts', '草稿箱'],
  [{ path: '已删除', name: '已删除', delimiter: '/', specialUse: null }, 'Trash', '废纸篓'],
  [{ path: '垃圾邮件', name: '垃圾邮件', delimiter: '/', specialUse: null }, 'Junk', '垃圾邮件'],
  [{ path: 'Sent Items', name: 'Sent Items', delimiter: '/', specialUse: null }, 'Sent', '已发送'],
  [
    { path: 'Deleted Messages', name: 'Deleted Messages', delimiter: '/', specialUse: null },
    'Trash',
    '废纸篓'
  ],
  [{ path: 'Spam', name: 'Spam', delimiter: '/', specialUse: null }, 'Junk', '垃圾邮件'],
  [{ path: '收件箱', name: '收件箱', delimiter: '/', specialUse: null }, 'Inbox', '收件箱'],
  [{ path: '客户/报价', name: '报价', delimiter: '/', specialUse: null }, '报价', '报价'],
  [{ path: 'Projects/Q3', name: 'Q3', delimiter: '/', specialUse: null }, 'Q3', 'Q3'],
  [{ path: 'Archive/2024', name: '2024', delimiter: '/', specialUse: null }, '2024', '2024'],
  [{ path: 'INBOX' }, 'Inbox', '收件箱'],
  [{ path: '[Gmail]/Sent Mail', delimiter: '/' }, 'Sent', '已发送']
]

for (const [mailbox, en, zh] of cases) {
  assertEqual(`en ${mailbox.path}`, label(mailbox, 'en'), en)
  assertEqual(`zh-CN ${mailbox.path}`, label(mailbox, 'zh-CN'), zh)
}

console.log(
  `mailbox labels: ${cases.length} folders localized in en and zh-CN, custom names preserved`
)
