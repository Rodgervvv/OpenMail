import type { MessageKey } from '@shared/i18n'
import type { McpCapability, McpPermissionMode, McpPreset } from '@shared/mcp'

export const PERMISSION_GROUPS: { groupKey: MessageKey; caps: McpCapability[] }[] = [
  {
    groupKey: 'mcp.permGroup.read',
    caps: [
      'read.metadata',
      'read.body',
      'read.sensitive',
      'read.attachments',
      'read.history',
      'read.contacts',
      'read.systemContacts',
      'read.analysis'
    ]
  },
  {
    groupKey: 'mcp.permGroup.organize',
    caps: ['write.analysis', 'write.completion', 'write.boardItems', 'manage.boards']
  },
  {
    groupKey: 'mcp.permGroup.communicate',
    caps: ['write.drafts', 'send.email']
  },
  {
    groupKey: 'mcp.permGroup.server',
    caps: ['write.mailFlags', 'move.mail', 'manage.folders']
  },
  {
    groupKey: 'mcp.permGroup.app',
    caps: [
      'manage.accounts',
      'manage.settings',
      'manage.rules',
      'use.ai',
      'propose.panel',
      'export.mail'
    ]
  }
]

export const CAP_LABEL_KEYS: Record<McpCapability, MessageKey> = {
  'read.metadata': 'mcp.cap.read.metadata',
  'read.body': 'mcp.cap.read.body',
  'read.sensitive': 'mcp.cap.read.sensitive',
  'read.attachments': 'mcp.cap.read.attachments',
  'read.history': 'mcp.cap.read.history',
  'read.contacts': 'mcp.cap.read.contacts',
  'read.systemContacts': 'mcp.cap.read.systemContacts',
  'read.analysis': 'mcp.cap.read.analysis',
  'write.analysis': 'mcp.cap.write.analysis',
  'write.completion': 'mcp.cap.write.completion',
  'write.boardItems': 'mcp.cap.write.boardItems',
  'manage.boards': 'mcp.cap.manage.boards',
  'write.drafts': 'mcp.cap.write.drafts',
  'send.email': 'mcp.cap.send.email',
  'write.mailFlags': 'mcp.cap.write.mailFlags',
  'move.mail': 'mcp.cap.move.mail',
  'manage.folders': 'mcp.cap.manage.folders',
  'manage.accounts': 'mcp.cap.manage.accounts',
  'manage.settings': 'mcp.cap.manage.settings',
  'manage.rules': 'mcp.cap.manage.rules',
  'use.ai': 'mcp.cap.use.ai',
  'propose.panel': 'mcp.cap.propose.panel',
  'export.mail': 'mcp.cap.export.mail'
}

export const PRESETS: McpPreset[] = ['readonly', 'organize', 'communicate', 'custom']

export const PRESET_LABEL_KEYS: Record<McpPreset, MessageKey> = {
  readonly: 'mcp.client.preset.readonly',
  organize: 'mcp.client.preset.organize',
  communicate: 'mcp.client.preset.communicate',
  custom: 'mcp.client.preset.custom'
}

export const PRESET_DESC_KEYS: Record<McpPreset, MessageKey> = {
  readonly: 'mcp.client.presetDesc.readonly',
  organize: 'mcp.client.presetDesc.organize',
  communicate: 'mcp.client.presetDesc.communicate',
  custom: 'mcp.client.presetDesc.custom'
}

export const MODE_LABEL_KEYS: Record<McpPermissionMode, MessageKey> = {
  deny: 'mcp.permMode.deny',
  ask: 'mcp.permMode.ask',
  allow: 'mcp.permMode.allow'
}

export function fmtDate(ms: number | null | undefined, locale: string, neverLabel: string): string {
  if (!ms) return neverLabel
  try {
    return new Date(ms).toLocaleString(locale === 'zh-CN' ? 'zh-CN' : 'en-US', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    })
  } catch {
    return new Date(ms).toISOString()
  }
}

export const nativeSelectClass =
  'h-8 max-w-full rounded-md border border-input bg-background px-2.5 text-xs shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[2px] focus-visible:ring-ring/40'
