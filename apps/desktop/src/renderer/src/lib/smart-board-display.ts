import type { MessageKey } from '@shared/i18n'
import type { BoardIcon, SmartBoardItem } from '@shared/smart-boards'
import {
  AwardIcon,
  BellIcon,
  BriefcaseIcon,
  CalendarDaysIcon,
  FileTextIcon,
  FlameIcon,
  KeyRoundIcon,
  LayoutListIcon,
  ListChecksIcon,
  MailIcon,
  PlaneIcon,
  ReceiptTextIcon,
  TagIcon
} from 'lucide-react'

export const SMART_BOARD_ICONS = {
  Flame: FlameIcon,
  Award: AwardIcon,
  ListChecks: ListChecksIcon,
  KeyRound: KeyRoundIcon,
  ReceiptText: ReceiptTextIcon,
  Plane: PlaneIcon,
  Briefcase: BriefcaseIcon,
  Bell: BellIcon,
  Tag: TagIcon,
  Mail: MailIcon,
  CalendarDays: CalendarDaysIcon,
  FileText: FileTextIcon
} satisfies Record<BoardIcon, typeof AwardIcon>

export function smartBoardIconComponent(icon: string): typeof AwardIcon {
  return SMART_BOARD_ICONS[icon as BoardIcon] ?? LayoutListIcon
}

export function smartBoardTitle(
  board: { title: string; titleKey: MessageKey | null },
  translate: (key: MessageKey) => string
): string {
  return board.titleKey ? translate(board.titleKey) : board.title
}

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
