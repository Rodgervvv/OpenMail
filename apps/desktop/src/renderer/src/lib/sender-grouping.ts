import type { Message } from '@shared/settings'

export type SenderGroup = {
  key: string
  address: string
  messages: Message[]
  latest: Message
  displayName: string
  unread: boolean
}

export type SenderStackDepth = 0 | 1 | 2

/** Lowercase/trim the sender address; malformed addresses stay ungrouped. */
export function senderAddress(message: Pick<Message, 'from'>): string | null {
  const address = message.from?.address?.trim().toLowerCase()
  return address?.includes('@') ? address : null
}

export function senderInitials(name: string, address: string): string {
  const words = name
    .split(/\s+/)
    .map((word) => word.trim())
    .filter(Boolean)
  if (words.length >= 2) return `${words[0][0]}${words[1][0]}`.toUpperCase()
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase()
  return address.split('@')[0].slice(0, 2).toUpperCase()
}

export function senderAvatarColor(address: string): string {
  let hash = 0
  for (const char of address) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return `hsl(${hash % 360} 22% 39%)`
}

/**
 * Newest visible message wins the main card. The list preserves its incoming
 * order, so grouping never reorders across other visible senders.
 */
export function buildSenderGroups(
  messages: Message[],
  displayNameFor: (message: Message) => string
): SenderGroup[] {
  const groups = new Map<string, SenderGroup>()
  for (const message of messages) {
    const address = senderAddress(message)
    if (!address) continue
    const existing = groups.get(address)
    if (existing) {
      existing.messages.push(message)
      if (!existing.unread && message.folder === 'inbox' && !message.seen) {
        existing.unread = true
      }
    } else {
      groups.set(address, {
        key: address,
        address,
        messages: [message],
        latest: message,
        displayName: displayNameFor(message),
        unread: message.folder === 'inbox' && !message.seen
      })
    }
  }
  return [...groups.values()]
}

/**
 * How many paper layers peek out below the primary group card. One extra
 * message gets one layer; three or more get two. There is never a printed
 * "another N messages" label on the compact card.
 */
export function senderStackDepth(messageCount: number): SenderStackDepth {
  if (messageCount <= 1) return 0
  if (messageCount === 2) return 1
  return 2
}

/**
 * Derive the list sequence from the visible messages. Grouping is a view
 * transform: the first time a sender appears, its card is emitted at that
 * exact position; later messages from the same sender fold into it.
 */
export type SenderListItem<Group extends SenderGroup = SenderGroup> =
  | { kind: 'group'; key: string; group: Group }
  | { kind: 'disabled-group'; key: string; group: Group }
  | { kind: 'flat'; key: string; message: Message }

export function buildSenderItemSequence<Group extends SenderGroup>(options: {
  messages: Message[]
  groups: Group[]
  groupingEnabled: boolean
  disabledSenders: ReadonlySet<string>
  keyFor: (message: Pick<Message, 'accountId' | 'folder' | 'uidValidity' | 'uid'>) => string
}): SenderListItem<Group>[] {
  const { messages, groups, groupingEnabled, disabledSenders, keyFor } = options
  if (!groupingEnabled) {
    return messages.map((message) => ({ kind: 'flat', key: keyFor(message), message }))
  }
  const items: SenderListItem<Group>[] = []
  const emitted = new Set<string>()
  const groupByMessage = new Map<string, Group>()
  for (const group of groups) {
    for (const message of group.messages) groupByMessage.set(keyFor(message), group)
  }
  for (const message of messages) {
    const group = groupByMessage.get(keyFor(message))
    if (!group) {
      items.push({ kind: 'flat', key: keyFor(message), message })
      continue
    }
    if (emitted.has(group.key)) continue
    emitted.add(group.key)
    if (disabledSenders.has(group.key)) {
      items.push({ kind: 'disabled-group', key: `disabled:${group.key}`, group })
      for (const member of group.messages) {
        items.push({ kind: 'flat', key: keyFor(member), message: member })
      }
      continue
    }
    items.push({ kind: 'group', key: `group:${group.key}`, group })
  }
  return items
}
