import type { Message, MessagesChange, MessagesQuery } from '@shared/settings'
import { startTransition, useCallback, useEffect, useRef, useState } from 'react'

export function messageKey(
  message: Pick<Message, 'accountId' | 'folder' | 'uidValidity' | 'uid'>
): string {
  return `${message.accountId}:${message.folder}:${message.uidValidity}:${message.uid}`
}

const VIEW_CACHE_LIMIT = 6
const cachedViews = new Map<string, Message[]>()
const NO_ARRIVALS: ReadonlySet<string> = new Set()

type MessageView = {
  key: string
  messages: Message[] | null
  arrivals: ReadonlySet<string>
  error: boolean
}

function remember(key: string, list: Message[]): void {
  cachedViews.delete(key)
  cachedViews.set(key, list)
  if (cachedViews.size > VIEW_CACHE_LIMIT) {
    const oldest = cachedViews.keys().next()
    if (!oldest.done) cachedViews.delete(oldest.value)
  }
}

/** Coalesce cache invalidations and issue at most one list query at a time for this view. */
export function useMailMessages(
  query: MessagesQuery,
  beforeCommit: () => void
): {
  messages: Message[] | null
  error: boolean
  arrivals: ReadonlySet<string>
  acknowledgeArrivals: (rendered: ReadonlySet<string>) => void
  reload: () => void
} {
  const key = JSON.stringify(query)
  const [view, setView] = useState<MessageView | null>(null)
  const scheduleRef = useRef<() => void>(() => {})
  const acknowledgeRef = useRef<(rendered: ReadonlySet<string>) => void>(() => {})
  const reload = useCallback(() => scheduleRef.current(), [])
  const acknowledgeArrivals = useCallback(
    (rendered: ReadonlySet<string>) => acknowledgeRef.current(rendered),
    []
  )

  useEffect(() => {
    let disposed = false
    let reading = false
    let queued = false
    let timer: number | null = null
    let newKeys = new Set<string>()
    const pendingArrivals = new Set<string>()
    const folder = query.folder ?? 'inbox'
    let previous = cachedViews.get(key) ?? null

    const read = async (): Promise<void> => {
      if (reading) {
        queued = true
        return
      }
      reading = true
      const expectedKeys = newKeys
      newKeys = new Set()
      try {
        const list = await window.api.messages.list(query)
        if (disposed) return
        const detected = new Set<string>()
        if (previous && (expectedKeys.size > 0 || newKeys.size > 0)) {
          const oldKeys = new Set(previous.map(messageKey))
          for (const message of list) {
            const id = messageKey(message)
            const arrived = expectedKeys.has(id) || newKeys.delete(id)
            if (arrived && !oldKeys.has(id)) detected.add(id)
          }
        }
        for (const id of detected) pendingArrivals.add(id)
        const arrivals = new Set(pendingArrivals)
        const first = previous === null
        if (!first) beforeCommit()
        previous = list
        remember(key, list)
        const next = { key, messages: list, arrivals, error: false }
        if (first) setView(next)
        else startTransition(() => setView(next))
      } catch {
        if (disposed) return
        for (const id of expectedKeys) newKeys.add(id)
        setView({ key, messages: previous, arrivals: new Set(pendingArrivals), error: true })
      } finally {
        reading = false
        if (!disposed && queued) {
          queued = false
          schedule()
        }
      }
    }

    function schedule(): void {
      if (reading) {
        queued = true
        return
      }
      if (timer !== null) return
      timer = window.setTimeout(() => {
        timer = null
        void read()
      }, 90)
    }

    function onChange(change: MessagesChange): void {
      if (change.accountId && query.accountId && change.accountId !== query.accountId) return
      if (change.folder && change.folder !== folder) return
      if (change.accountId && change.received) {
        for (const message of change.received) {
          newKeys.add(messageKey({ ...message, accountId: change.accountId, folder }))
        }
      }
      schedule()
    }

    scheduleRef.current = schedule
    acknowledgeRef.current = (rendered) => {
      for (const id of rendered) pendingArrivals.delete(id)
    }
    const off = window.api.messages.onChanged(onChange)
    void read()
    return () => {
      disposed = true
      if (timer !== null) window.clearTimeout(timer)
      off()
    }
  }, [beforeCommit, key, query])

  return view?.key === key
    ? {
        messages: view.messages,
        error: view.error,
        arrivals: view.arrivals,
        acknowledgeArrivals,
        reload
      }
    : {
        messages: cachedViews.get(key) ?? null,
        error: false,
        arrivals: NO_ARRIVALS,
        acknowledgeArrivals,
        reload
      }
}
