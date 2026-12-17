import type { SmartBoardId, SmartBoardItem } from '@shared/smart-boards'
import { FlameIcon, KeyRoundIcon, ListChecksIcon } from 'lucide-react'

export const SMART_BOARD_ICONS = {
  important: FlameIcon,
  pending: ListChecksIcon,
  verification: KeyRoundIcon
} satisfies Record<SmartBoardId, typeof FlameIcon>

export function boardDate(language: string, at: number, dateOnly = false): string {
  return new Date(at).toLocaleString(language, {
    month: 'short',
    day: 'numeric',
    ...(dateOnly ? {} : { hour: 'numeric', minute: '2-digit' })
  })
}

export function boardDeadline(
  language: string,
  deadline: NonNullable<SmartBoardItem['deadline']>
): string {
  return boardDate(language, deadline.at, deadline.dateOnly)
}
