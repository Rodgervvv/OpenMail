import type { MessageKey } from './i18n'
import type { Message } from './settings'

export const SMART_BOARD_IDS = ['important', 'pending', 'verification'] as const
export type SmartBoardId = (typeof SMART_BOARD_IDS)[number]

export const SMART_BOARDS = {
  important: { path: '/important', title: 'inbox.important', detail: 'boards.importantDetail' },
  pending: { path: '/pending', title: 'boards.pending', detail: 'boards.pendingDetail' },
  verification: {
    path: '/verification',
    title: 'inbox.verification',
    detail: 'boards.verificationDetail'
  }
} as const

export const BOARD_DESCRIPTION_LIMIT = 1200

export const BOARD_FIELDS = [
  'subject',
  'sender',
  'account',
  'category',
  'text',
  'deadline',
  'validity'
] as const

export type SmartBoardClause = {
  field: (typeof BOARD_FIELDS)[number]
  terms: string[]
}

export type SmartBoardRule = {
  scope: 'built-in' | 'matching'
  include: SmartBoardClause[]
  exclude: SmartBoardClause[]
  groups: { label: string; when: SmartBoardClause[] }[]
  grouping: 'built-in' | 'account' | 'platform' | 'none'
  sort: 'built-in' | 'newest' | 'deadline'
}

export type SmartBoardSettings = Record<
  SmartBoardId,
  { enabled: boolean; description: string | null }
>

export type SmartBoardCounts = { total: number; newCount: number }

export type SmartBoardRef = Pick<Message, 'accountId' | 'uidValidity' | 'uid'>

export function smartBoardRefKey(ref: SmartBoardRef): string {
  return JSON.stringify([ref.accountId, ref.uidValidity, ref.uid])
}

export type SmartBoardItem = {
  key: string
  message: Message
  members: Message[]
  deadline: { at: number; dateOnly: boolean } | null
  evidence: string | null
  verification: { platform: string | null; expiresAt: number | null } | null
}

export type SmartBoardGroup = {
  id: string
  label: string | null
  labelKey: MessageKey | null
  items: SmartBoardItem[]
}

export type SmartBoardView = {
  enabled: boolean
  scanned: number
  counts: SmartBoardCounts
  groups: SmartBoardGroup[]
}

export type SmartBoardOverview = Record<SmartBoardId, SmartBoardCounts & { enabled: boolean }>

export type SmartBoardPreview = {
  board: SmartBoardId
  token: string
  view: SmartBoardView
  overview: SmartBoardOverview
}

export type SmartBoardsApi = {
  settings: () => Promise<SmartBoardSettings>
  overview: () => Promise<SmartBoardOverview>
  setEnabled: (board: SmartBoardId, enabled: boolean) => Promise<SmartBoardSettings>
  view: (board: SmartBoardId, acknowledge: boolean) => Promise<SmartBoardView>
  generate: (board: SmartBoardId, description: string) => Promise<SmartBoardPreview>
  apply: (board: SmartBoardId, token: string) => Promise<void>
  complete: (board: SmartBoardId, refs: SmartBoardRef[]) => Promise<string | null>
  undo: (board: SmartBoardId, batch: string) => Promise<void>
  onChanged: (callback: () => void) => () => void
}
