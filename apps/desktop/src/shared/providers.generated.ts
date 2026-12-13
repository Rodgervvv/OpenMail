/**
 * Generated from packages/contracts/providers.json by
 * packages/contracts/tools/generate.mjs. Do not edit by hand — run
 * `npm run contracts:generate` after changing the contract.
 */
import type { MessageKey } from './i18n'

export type MailEncryption = 'ssl' | 'starttls' | 'none'

export type MailProviderGroup = 'international' | 'china'

export type ImapProvider = 'gmail' | 'icloud' | 'outlook' | 'office365' | 'yahoo' | 'fastmail' | 'zoho' | 'gmx' | 'yandex' | 'proton' | 'qq' | 'exmail' | 'netease163' | 'netease126' | 'yeah' | 'aliyun' | 'aliyun-ent' | 'sina' | 'mail139' | 'mail189' | 'sohu' | 'custom'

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
  { value: 'international', labelKey: 'accounts.groupInternational' },
  { value: 'china', labelKey: 'accounts.groupChina' }
]

export const IMAP_PROVIDERS: MailProviderEntry[] = [
  {
    value: 'gmail',
    labelKey: 'accounts.providerGmail',
    group: 'international',
    domains: ['gmail.com', 'googlemail.com'],
    imap: { host: 'imap.gmail.com', port: 993, encryption: 'ssl' },
    smtp: { host: 'smtp.gmail.com', port: 465, encryption: 'ssl' },
    helpKey: 'accounts.helpGmail',
    helpUrl: 'https://myaccount.google.com/apppasswords',
    authHintKey: 'errors.imap.gmailAuth'
  },
  {
    value: 'icloud',
    labelKey: 'accounts.providerIcloud',
    group: 'international',
    domains: ['icloud.com', 'me.com', 'mac.com'],
    imap: { host: 'imap.mail.me.com', port: 993, encryption: 'ssl' },
    smtp: { host: 'smtp.mail.me.com', port: 465, encryption: 'ssl' },
    helpKey: 'accounts.helpIcloud',
    helpUrl: 'https://support.apple.com/en-us/102342',
    authHintKey: 'errors.imap.icloudAuth'
  },
  {
    value: 'outlook',
    labelKey: 'accounts.providerOutlook',
    group: 'international',
    domains: ['outlook.com', 'hotmail.com', 'live.com', 'msn.com'],
    imap: { host: 'outlook.office365.com', port: 993, encryption: 'ssl' },
    smtp: { host: 'smtp-mail.outlook.com', port: 587, encryption: 'starttls' },
    helpKey: 'accounts.helpOutlook',
    authHintKey: 'errors.imap.outlookAuth'
  },
  {
    value: 'office365',
    labelKey: 'accounts.providerOffice365',
    group: 'international',
    domains: [],
    imap: { host: 'outlook.office365.com', port: 993, encryption: 'ssl' },
    smtp: { host: 'smtp.office365.com', port: 587, encryption: 'starttls' },
    helpKey: 'accounts.helpOffice365',
    authHintKey: 'errors.imap.outlookAuth'
  },
  {
    value: 'yahoo',
    labelKey: 'accounts.providerYahoo',
    group: 'international',
    domains: ['yahoo.com', 'ymail.com', 'rocketmail.com'],
    imap: { host: 'imap.mail.yahoo.com', port: 993, encryption: 'ssl' },
    smtp: { host: 'smtp.mail.yahoo.com', port: 465, encryption: 'ssl' },
    helpKey: 'accounts.helpYahoo',
    helpUrl: 'https://help.yahoo.com/kb/generate-third-party-passwords-sln15241.html',
    authHintKey: 'errors.imap.yahooAuth'
  },
  {
    value: 'fastmail',
    labelKey: 'accounts.providerFastmail',
    group: 'international',
    domains: ['fastmail.com', 'fastmail.fm'],
    imap: { host: 'imap.fastmail.com', port: 993, encryption: 'ssl' },
    smtp: { host: 'smtp.fastmail.com', port: 465, encryption: 'ssl' },
    helpKey: 'accounts.helpFastmail',
    helpUrl: 'https://www.fastmail.help/hc/en-us/articles/1500000278342',
    authHintKey: 'errors.imap.fastmailAuth'
  },
  {
    value: 'zoho',
    labelKey: 'accounts.providerZoho',
    group: 'international',
    domains: ['zoho.com', 'zohomail.com', 'zoho.eu'],
    imap: { host: 'imap.zoho.com', port: 993, encryption: 'ssl' },
    smtp: { host: 'smtp.zoho.com', port: 465, encryption: 'ssl' },
    helpKey: 'accounts.helpZoho',
    helpUrl: 'https://www.zoho.com/mail/help/imap-access.html',
    authHintKey: 'errors.imap.zohoAuth'
  },
  {
    value: 'gmx',
    labelKey: 'accounts.providerGmx',
    group: 'international',
    domains: ['gmx.net', 'gmx.de', 'gmx.at', 'gmx.ch', 'gmx.us'],
    imap: { host: 'imap.gmx.net', port: 993, encryption: 'ssl' },
    smtp: { host: 'smtp.gmx.net', port: 465, encryption: 'ssl' }
  },
  {
    value: 'yandex',
    labelKey: 'accounts.providerYandex',
    group: 'international',
    domains: ['yandex.com', 'yandex.ru', 'ya.ru'],
    imap: { host: 'imap.yandex.com', port: 993, encryption: 'ssl' },
    smtp: { host: 'smtp.yandex.com', port: 465, encryption: 'ssl' },
    helpKey: 'accounts.helpYandex',
    helpUrl: 'https://yandex.com/support/mail/mail-clients.html',
    authHintKey: 'errors.imap.yandexAuth'
  },
  {
    value: 'proton',
    labelKey: 'accounts.providerProton',
    group: 'international',
    domains: ['proton.me', 'protonmail.com', 'pm.me'],
    imap: { host: '127.0.0.1', port: 1143, encryption: 'starttls' },
    smtp: { host: '127.0.0.1', port: 1025, encryption: 'starttls' },
    helpKey: 'accounts.helpProton',
    helpUrl: 'https://proton.me/mail/bridge',
    authHintKey: 'errors.imap.protonAuth'
  },
  {
    value: 'qq',
    labelKey: 'accounts.providerQq',
    group: 'china',
    domains: ['qq.com', 'vip.qq.com', 'foxmail.com'],
    imap: { host: 'imap.qq.com', port: 993, encryption: 'ssl' },
    smtp: { host: 'smtp.qq.com', port: 465, encryption: 'ssl' },
    helpKey: 'accounts.helpQq',
    helpUrl: 'https://service.mail.qq.com/detail/0/75',
    authHintKey: 'errors.imap.qqAuth'
  },
  {
    value: 'exmail',
    labelKey: 'accounts.providerExmail',
    group: 'china',
    domains: [],
    imap: { host: 'imap.exmail.qq.com', port: 993, encryption: 'ssl' },
    smtp: { host: 'smtp.exmail.qq.com', port: 465, encryption: 'ssl' },
    helpKey: 'accounts.helpExmail',
    helpUrl: 'https://service.exmail.qq.com/',
    authHintKey: 'errors.imap.exmailAuth'
  },
  {
    value: 'netease163',
    labelKey: 'accounts.providerNetease163',
    group: 'china',
    domains: ['163.com'],
    imap: { host: 'imap.163.com', port: 993, encryption: 'ssl' },
    smtp: { host: 'smtp.163.com', port: 465, encryption: 'ssl' },
    helpKey: 'accounts.helpNetease',
    helpUrl: 'https://help.mail.163.com/faq.do',
    authHintKey: 'errors.imap.neteaseAuth'
  },
  {
    value: 'netease126',
    labelKey: 'accounts.providerNetease126',
    group: 'china',
    domains: ['126.com'],
    imap: { host: 'imap.126.com', port: 993, encryption: 'ssl' },
    smtp: { host: 'smtp.126.com', port: 465, encryption: 'ssl' },
    helpKey: 'accounts.helpNetease',
    helpUrl: 'https://help.mail.163.com/faq.do',
    authHintKey: 'errors.imap.neteaseAuth'
  },
  {
    value: 'yeah',
    labelKey: 'accounts.providerYeah',
    group: 'china',
    domains: ['yeah.net'],
    imap: { host: 'imap.yeah.net', port: 993, encryption: 'ssl' },
    smtp: { host: 'smtp.yeah.net', port: 465, encryption: 'ssl' },
    helpKey: 'accounts.helpNetease',
    helpUrl: 'https://help.mail.163.com/faq.do',
    authHintKey: 'errors.imap.neteaseAuth'
  },
  {
    value: 'aliyun',
    labelKey: 'accounts.providerAliyun',
    group: 'china',
    domains: ['aliyun.com'],
    imap: { host: 'imap.aliyun.com', port: 993, encryption: 'ssl' },
    smtp: { host: 'smtp.aliyun.com', port: 465, encryption: 'ssl' },
    helpKey: 'accounts.helpAliyun',
    helpUrl: 'https://help.aliyun.com/zh/mail/',
    authHintKey: 'errors.imap.aliyunAuth'
  },
  {
    value: 'aliyun-ent',
    labelKey: 'accounts.providerAliyunEnt',
    group: 'china',
    domains: [],
    imap: { host: 'imap.qiye.aliyun.com', port: 993, encryption: 'ssl' },
    smtp: { host: 'smtp.qiye.aliyun.com', port: 465, encryption: 'ssl' },
    helpKey: 'accounts.helpAliyunEnt',
    helpUrl: 'https://help.aliyun.com/zh/mail/',
    authHintKey: 'errors.imap.aliyunAuth'
  },
  {
    value: 'sina',
    labelKey: 'accounts.providerSina',
    group: 'china',
    domains: ['sina.com', 'sina.cn', 'vip.sina.com'],
    imap: { host: 'imap.sina.com', port: 993, encryption: 'ssl' },
    smtp: { host: 'smtp.sina.com', port: 465, encryption: 'ssl' },
    helpKey: 'accounts.helpSina',
    helpUrl: 'https://mail.sina.com.cn/',
    authHintKey: 'errors.imap.sinaAuth'
  },
  {
    value: 'mail139',
    labelKey: 'accounts.provider139',
    group: 'china',
    domains: ['139.com'],
    imap: { host: 'imap.139.com', port: 993, encryption: 'ssl' },
    smtp: { host: 'smtp.139.com', port: 465, encryption: 'ssl' },
    helpKey: 'accounts.help139',
    helpUrl: 'https://mail.139.com/'
  },
  {
    value: 'mail189',
    labelKey: 'accounts.provider189',
    group: 'china',
    domains: ['189.cn'],
    imap: { host: 'imap.189.cn', port: 993, encryption: 'ssl' },
    smtp: { host: 'smtp.189.cn', port: 465, encryption: 'ssl' },
    helpKey: 'accounts.help189',
    helpUrl: 'https://mail.189.cn/'
  },
  {
    value: 'sohu',
    labelKey: 'accounts.providerSohu',
    group: 'china',
    domains: ['sohu.com'],
    imap: { host: 'imap.sohu.com', port: 993, encryption: 'ssl' },
    smtp: { host: 'smtp.sohu.com', port: 465, encryption: 'ssl' },
    helpKey: 'accounts.helpSohu',
    helpUrl: 'https://mail.sohu.com/'
  },
  {
    value: 'custom',
    labelKey: 'accounts.providerCustom',
    group: null,
    domains: [],
    imap: null,
    smtp: null
  }
]
