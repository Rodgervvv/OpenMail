import type { MessageKey } from './i18n'
import type { Message } from './settings'

export const BUILT_IN_BOARD_IDS = ['important', 'pending', 'verification'] as const
export type BuiltInBoardId = (typeof BUILT_IN_BOARD_IDS)[number]
export type SmartBoardId = string

export const BOARD_DESCRIPTION_LIMIT = 1200

export const BOARD_ICON_OPTIONS = [
  'Flame',
  'Award',
  'ListChecks',
  'KeyRound',
  'ReceiptText',
  'Plane',
  'Briefcase',
  'Bell',
  'Tag',
  'Mail',
  'CalendarDays',
  'FileText'
] as const

export type BoardIcon = (typeof BOARD_ICON_OPTIONS)[number]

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
  /** Optional account allow-list. Empty or omitted means all visible accounts. */
  accountIds?: string[]
  include: SmartBoardClause[]
  exclude: SmartBoardClause[]
  groups: { label: string; when: SmartBoardClause[] }[]
  grouping: 'built-in' | 'account' | 'platform' | 'none'
  sort: 'built-in' | 'newest' | 'deadline'
}

export type SmartBoardDefinition = {
  id: SmartBoardId
  title: string
  titleKey: MessageKey | null
  icon: BoardIcon
  description: string
  rule: SmartBoardRule | null
  enabled: boolean
  position: number
  builtIn: boolean
  revision: number
}

export type SmartBoardCounts = { total: number; newCount: number }

export type SmartBoardRef = Pick<Message, 'accountId' | 'uidValidity' | 'uid'>

export function smartBoardRefKey(ref: SmartBoardRef): string {
  return JSON.stringify([ref.accountId, ref.uidValidity, ref.uid])
}

export function smartBoardPath(board: SmartBoardId): string {
  return `/boards/${encodeURIComponent(board)}`
}

export function categoryBoardId(categoryId: string): SmartBoardId {
  return `category-${categoryId.replace(/[^a-zA-Z0-9_-]/g, '-')}`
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
  board: SmartBoardId
  title: string
  titleKey: MessageKey | null
  icon: BoardIcon
  builtIn: boolean
  enabled: boolean
  scanned: number
  counts: SmartBoardCounts
  groups: SmartBoardGroup[]
}

export type SmartBoardOverview = (SmartBoardCounts & {
  id: SmartBoardId
  title: string
  titleKey: MessageKey | null
  icon: BoardIcon
  enabled: boolean
  position: number
})[]

export type SmartBoardPreview = {
  token: string
  definition: SmartBoardDefinition
  newBoard: boolean
  view: SmartBoardView
  overview: SmartBoardOverview
}

export type SmartBoardGenerateRequest = {
  boardId?: SmartBoardId
  description: string
}

export type SmartBoardsApi = {
  settings: () => Promise<SmartBoardDefinition[]>
  overview: () => Promise<SmartBoardOverview>
  setEnabled: (board: SmartBoardId, enabled: boolean) => Promise<SmartBoardDefinition[]>
  view: (board: SmartBoardId, acknowledge: boolean) => Promise<SmartBoardView>
  generate: (request: SmartBoardGenerateRequest) => Promise<SmartBoardPreview>
  apply: (token: string) => Promise<SmartBoardDefinition>
  duplicate: (board: SmartBoardId) => Promise<SmartBoardDefinition>
  remove: (board: SmartBoardId) => Promise<SmartBoardDefinition[]>
  reorder: (orderedIds: SmartBoardId[]) => Promise<SmartBoardDefinition[]>
  resetDefault: (board: SmartBoardId) => Promise<SmartBoardDefinition>
  complete: (board: SmartBoardId, refs: SmartBoardRef[]) => Promise<string | null>
  acknowledgeNewArrivals: (board: SmartBoardId) => Promise<boolean>
  undo: (board: SmartBoardId, batch: string) => Promise<void>
  suppress: (board: SmartBoardId, refs: SmartBoardRef[]) => Promise<string | null>
  unsuppress: (board: SmartBoardId, batch: string) => Promise<void>
  onChanged: (callback: () => void) => () => void
}
