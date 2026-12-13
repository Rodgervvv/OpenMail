#!/usr/bin/env node
/**
 * Generates the desktop and Apple copies of the shared contracts.
 *
 *   node packages/contracts/tools/generate.mjs           # write files
 *   node packages/contracts/tools/generate.mjs --check   # fail if stale
 *
 * The sources are packages/contracts/i18n/messages.json and
 * packages/contracts/providers.json. Generated files are committed so both
 * apps build without running this script; CI runs --check to catch drift.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../../..', import.meta.url))
const CONTRACTS = join(ROOT, 'packages/contracts')
const LANGUAGES = ['en', 'zh-CN']

function fail(message) {
  throw new Error(message)
}

function readJson(path) {
  let text
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    fail(`cannot read ${path}`)
  }
  try {
    return JSON.parse(text)
  } catch (error) {
    fail(`${path} is not valid JSON: ${error.message}`)
  }
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function placeholders(text) {
  return [...text.matchAll(/\{(\w+)\}/g)]
    .map((match) => match[1])
    .sort()
    .join(',')
}

function validateMessageValue(key, language, value) {
  if (typeof value === 'string') {
    if (value.length === 0) fail(`messages: ${key} has an empty ${language} value`)
    return
  }
  if (!isPlainObject(value) || typeof value.one !== 'string' || typeof value.other !== 'string') {
    fail(`messages: ${key} ${language} must be a string or { one, other }`)
  }
  if (!value.one || !value.other) fail(`messages: ${key} has an empty plural branch`)
}

function validateMessages(messages) {
  if (!isPlainObject(messages) || Object.keys(messages).length === 0) {
    fail('messages.json must contain a non-empty object')
  }
  for (const [key, entry] of Object.entries(messages)) {
    if (!key || key.includes('|')) fail(`messages: invalid key "${key}"`)
    if (!isPlainObject(entry)) fail(`messages: ${key} must be an object with en and zh-CN`)
    for (const language of LANGUAGES) validateMessageValue(key, language, entry[language])
    for (const language of Object.keys(entry)) {
      if (!LANGUAGES.includes(language)) fail(`messages: ${key} has unknown language "${language}"`)
    }
    const en = entry.en
    const zh = entry['zh-CN']
    if (typeof en === 'string' && typeof zh === 'string') {
      if (placeholders(en) !== placeholders(zh)) {
        fail(`messages: ${key} placeholders differ between en and zh-CN`)
      }
    } else if (typeof en === 'string' || typeof zh === 'string') {
      fail(`messages: ${key} is a plural in one language but not the other`)
    } else {
      for (const branch of ['one', 'other']) {
        if (placeholders(en[branch]) !== placeholders(zh[branch])) {
          fail(`messages: ${key}.${branch} placeholders differ between en and zh-CN`)
        }
      }
    }
  }
  return messages
}

function validateProviders(providers, messages) {
  if (!isPlainObject(providers) || providers.version !== 1) {
    fail('providers.json must be an object with version 1')
  }
  if (!Array.isArray(providers.groups) || providers.groups.length === 0) {
    fail('providers.json must list at least one group')
  }
  const groups = new Set()
  for (const group of providers.groups) {
    if (!isPlainObject(group) || typeof group.id !== 'string' || typeof group.labelKey !== 'string') {
      fail('providers.json groups need id and labelKey')
    }
    if (groups.has(group.id)) fail(`providers: duplicate group "${group.id}"`)
    if (!(group.labelKey in messages)) fail(`providers: unknown group labelKey ${group.labelKey}`)
    groups.add(group.id)
  }

  if (!Array.isArray(providers.presets) || providers.presets.length === 0) {
    fail('providers.json must list at least one preset')
  }
  const ids = new Set()
  const domains = new Set()
  for (const [index, preset] of providers.presets.entries()) {
    if (!isPlainObject(preset)) fail('providers: every preset must be an object')
    if (typeof preset.id !== 'string' || !/^[a-z0-9-]+$/.test(preset.id)) {
      fail(`providers: invalid id "${preset.id}"`)
    }
    if (ids.has(preset.id)) fail(`providers: duplicate id "${preset.id}"`)
    ids.add(preset.id)
    if (!(preset.labelKey in messages)) fail(`providers: unknown labelKey ${preset.labelKey}`)
    if (preset.helpKey !== undefined && !(preset.helpKey in messages)) {
      fail(`providers: unknown helpKey ${preset.helpKey}`)
    }
    if (preset.authHintKey !== undefined && !(preset.authHintKey in messages)) {
      fail(`providers: unknown authHintKey ${preset.authHintKey}`)
    }
    if (preset.group !== null && !groups.has(preset.group)) {
      fail(`providers: ${preset.id} has unknown group "${preset.group}"`)
    }
    if (!Array.isArray(preset.domains)) fail(`providers: ${preset.id} domains must be an array`)
    for (const domain of preset.domains) {
      if (typeof domain !== 'string' || domain !== domain.toLowerCase() || !domain || domain.includes('@')) {
        fail(`providers: ${preset.id} has invalid domain "${domain}"`)
      }
      if (domains.has(domain)) fail(`providers: duplicate domain "${domain}"`)
      domains.add(domain)
    }
    if (preset.helpUrl !== undefined && !/^https?:\/\//.test(preset.helpUrl)) {
      fail(`providers: ${preset.id} helpUrl must be http(s)`)
    }
    if (preset.id === 'custom') {
      if (preset.group !== null) fail('providers: custom must not belong to a group')
      if (preset.imap !== null || preset.smtp !== null) {
        fail('providers: custom must not define servers')
      }
      continue
    }
    for (const kind of ['imap', 'smtp']) {
      const endpoint = preset[kind]
      if (!isPlainObject(endpoint)) fail(`providers: ${preset.id} needs ${kind} settings`)
      if (typeof endpoint.host !== 'string' || !endpoint.host) {
        fail(`providers: ${preset.id} ${kind} host is empty`)
      }
      if (!Number.isInteger(endpoint.port) || endpoint.port < 1 || endpoint.port > 65535) {
        fail(`providers: ${preset.id} ${kind} port is invalid`)
      }
      if (!['ssl', 'starttls', 'plain', 'none'].includes(endpoint.encryption)) {
        fail(`providers: ${preset.id} ${kind} has unknown encryption "${endpoint.encryption}"`)
      }
    }
    if (preset.domains.length > 0 && preset.group === null) {
      fail(`providers: ${preset.id} has domains but no group`)
    }
    if (index === providers.presets.length - 1 && preset.id !== 'custom') {
      fail('providers: custom must be the last preset')
    }
  }
  if (!ids.has('custom')) fail('providers: missing the custom preset')
  return providers
}

function tsString(value) {
  return `'${value
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t')}'`
}

function swiftString(value) {
  return `"${value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t')}"`
}

function tsEntry(key, value, indent = '  ', comma = true) {
  const suffix = comma ? ',' : ''
  if (typeof value === 'string') {
    const line = `${indent}${tsString(key)}: ${tsString(value)}${suffix}`
    if (line.length <= 100) return line
    return `${indent}${tsString(key)}:\n${indent}  ${tsString(value)}${suffix}`
  }
  const branch = (name, text, last) => {
    const line = `${indent}  ${name}: ${tsString(text)}${last ? '' : ','}`
    if (line.length <= 100) return line
    return `${indent}  ${name}:\n${indent}    ${tsString(text)}${last ? '' : ','}`
  }
  return [
    `${indent}${tsString(key)}: {`,
    branch('one', value.one, false),
    branch('other', value.other, true),
    `${indent}}${suffix}`
  ].join('\n')
}

function renderDesktopI18n(messages, language) {
  const entries = Object.entries(messages)
  const body = entries
    .map(([key, entry], index) => tsEntry(key, entry[language], '  ', index < entries.length - 1))
    .join('\n')
  const header = `/**
 * Generated from packages/contracts/i18n/messages.json by
 * packages/contracts/tools/generate.mjs. Do not edit by hand — run
 * \`npm run contracts:generate\` after changing the contract.
 */`
  if (language === 'en') {
    return `${header}\nexport const en = {\n${body}\n}\n\nexport type EnDictionary = typeof en\n`
  }
  return `${header}\nimport type { EnDictionary } from './en'\n\nexport const zhCN: EnDictionary = {\n${body}\n}\n`
}

function renderAppleStrings(messages, language) {
  const flattened = []
  for (const [key, entry] of Object.entries(messages)) {
    const value = entry[language]
    if (typeof value === 'string') {
      flattened.push([key, value])
    } else {
      flattened.push([key, value.one])
      flattened.push([`${key}|other`, value.other])
    }
  }
  const body = flattened
    .map(([key, value], index) => {
      const suffix = index < flattened.length - 1 ? ',' : ''
      return `  ${swiftString(key)}: ${swiftString(value)}${suffix}`
    })
    .join('\n')
  const name = language === 'en' ? 'enStrings' : 'zhCNStrings'
  return `// Generated from packages/contracts/i18n/messages.json by
// packages/contracts/tools/generate.mjs. Do not edit by hand.

public let ${name}: [String: String] = [
${body}
]
`
}

function tsEndpoint(endpoint) {
  return `{ host: ${tsString(endpoint.host)}, port: ${endpoint.port}, encryption: ${tsString(
    endpoint.encryption
  )} }`
}

function renderDesktopProviders(providers) {
  const ids = providers.presets.map((preset) => tsString(preset.id)).join(' | ')
  const groups = providers.groups
    .map((group) => `  { value: ${tsString(group.id)}, labelKey: ${tsString(group.labelKey)} }`)
    .join(',\n')
  const presets = providers.presets
    .map((preset) => {
      const fields = [
        `value: ${tsString(preset.id)}`,
        `labelKey: ${tsString(preset.labelKey)}`,
        `group: ${preset.group === null ? 'null' : tsString(preset.group)}`,
        `domains: [${preset.domains.map(tsString).join(', ')}]`,
        `imap: ${preset.imap === null ? 'null' : tsEndpoint(preset.imap)}`,
        `smtp: ${preset.smtp === null ? 'null' : tsEndpoint(preset.smtp)}`
      ]
      if (preset.helpKey) fields.push(`helpKey: ${tsString(preset.helpKey)}`)
      if (preset.helpUrl) fields.push(`helpUrl: ${tsString(preset.helpUrl)}`)
      if (preset.authHintKey) fields.push(`authHintKey: ${tsString(preset.authHintKey)}`)
      const lines = fields.map(
        (field, index) => `    ${field}${index < fields.length - 1 ? ',' : ''}`
      )
      return ['  {', ...lines, '  }'].join('\n')
    })
    .join(',\n')
  return `/**
 * Generated from packages/contracts/providers.json by
 * packages/contracts/tools/generate.mjs. Do not edit by hand — run
 * \`npm run contracts:generate\` after changing the contract.
 */
import type { MessageKey } from './i18n'

export type MailEncryption = 'ssl' | 'starttls' | 'none'

export type MailProviderGroup = ${providers.groups.map((g) => tsString(g.id)).join(' | ')}

export type ImapProvider = ${ids}

export type MailServerConfig = {
  host: string
  port: number
  encryption: MailEncryption
}

export type MailProviderEntry = {
  value: ImapProvider
  labelKey: MessageKey
  group: MailProviderGroup | null
  domains: string[]
  imap: MailServerConfig | null
  smtp: MailServerConfig | null
  helpKey?: MessageKey
  helpUrl?: string
  authHintKey?: MessageKey
}

export const MAIL_PROVIDER_GROUPS: { value: MailProviderGroup; labelKey: MessageKey }[] = [
${groups}
]

export const IMAP_PROVIDERS: MailProviderEntry[] = [
${presets}
]
`
}

function appleEncryption(value) {
  return value === 'none' ? 'plain' : value
}

function appleGroup(value) {
  return value === null ? 'nil' : `.${value}`
}

function renderAppleProviders(providers) {
  const supported = providers.presets.filter(
    (preset) =>
      preset.id === 'custom' ||
      (preset.imap !== null &&
        preset.smtp !== null &&
        preset.imap.encryption !== 'starttls' &&
        preset.smtp.encryption !== 'starttls')
  )
  const blocks = supported.map((preset) => {
    const imap =
      preset.imap === null
        ? '.init(host: "", port: 993, encryption: .ssl)'
        : `.init(host: ${swiftString(preset.imap.host)}, port: ${preset.imap.port}, encryption: .${appleEncryption(preset.imap.encryption)})`
    const smtp =
      preset.smtp === null
        ? '.init(host: "", port: 465, encryption: .ssl)'
        : `.init(host: ${swiftString(preset.smtp.host)}, port: ${preset.smtp.port}, encryption: .${appleEncryption(preset.smtp.encryption)})`
    const lines = [
      '        .init(',
      `            id: ${swiftString(preset.id)},`,
      `            nameKey: ${swiftString(preset.labelKey)},`,
      `            group: ${appleGroup(preset.group)},`,
      `            domains: [${preset.domains.map(swiftString).join(', ')}],`,
      `            imap: ${imap},`,
      `            smtp: ${smtp}${preset.helpKey || preset.helpUrl ? ',' : ''}`
    ]
    if (preset.helpKey) {
      lines.push(
        `            helpKey: ${swiftString(preset.helpKey)}${preset.helpUrl ? ',' : ''}`
      )
    }
    if (preset.helpUrl) lines.push(`            helpURL: ${swiftString(preset.helpUrl)}`)
    lines.push('        )')
    return lines.join('\n')
  })
  return `// Generated from packages/contracts/providers.json by
// packages/contracts/tools/generate.mjs. Do not edit by hand.
//
// Presets whose IMAP or SMTP endpoint needs STARTTLS are omitted: this
// client speaks implicit TLS only. Add templates for those providers to the
// desktop line instead, or extend the Apple transport first.

public extension ProviderPreset {
    static let all: [ProviderPreset] = [
${blocks.join(',\n')}
    ]
}
`
}

function build() {
  const messages = validateMessages(readJson(join(CONTRACTS, 'i18n/messages.json')))
  const providers = validateProviders(readJson(join(CONTRACTS, 'providers.json')), messages)
  return [
    ['apps/desktop/src/shared/i18n/en.ts', renderDesktopI18n(messages, 'en')],
    ['apps/desktop/src/shared/i18n/zh-CN.ts', renderDesktopI18n(messages, 'zh-CN')],
    ['apps/desktop/src/shared/providers.generated.ts', renderDesktopProviders(providers)],
    ['apps/apple/Sources/OpenMailApple/I18n/EnStrings.swift', renderAppleStrings(messages, 'en')],
    ['apps/apple/Sources/OpenMailApple/I18n/ZhStrings.swift', renderAppleStrings(messages, 'zh-CN')],
    [
      'apps/apple/Sources/OpenMailApple/Model/ProviderPresets.generated.swift',
      renderAppleProviders(providers)
    ]
  ]
}

const check = process.argv.includes('--check')
const outputs = build()

if (check) {
  const stale = []
  for (const [relative, content] of outputs) {
    const path = join(ROOT, relative)
    if (!existsSync(path) || readFileSync(path, 'utf8') !== content) stale.push(relative)
  }
  if (stale.length > 0) {
    console.error('Generated contract files are stale:')
    for (const path of stale) console.error(`  ${path}`)
    console.error('Run `npm run contracts:generate` and commit the result.')
    process.exit(1)
  }
  console.log(`contracts: ${outputs.length} generated files up to date`)
} else {
  for (const [relative, content] of outputs) {
    const path = join(ROOT, relative)
    const previous = existsSync(path) ? readFileSync(path, 'utf8') : null
    if (previous === content) continue
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, content)
    console.log(`wrote ${relative}`)
  }
  console.log(`contracts: ${outputs.length} generated files`)
}
