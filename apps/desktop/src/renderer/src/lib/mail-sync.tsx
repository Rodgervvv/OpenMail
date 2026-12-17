import type { MailSyncSnapshot } from '@shared/settings'
import { createContext, useContext, useEffect, useState, useSyncExternalStore } from 'react'

function createStore() {
  let snapshot: MailSyncSnapshot | null = null
  const listeners = new Set<() => void>()
  return {
    snapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    accept: (next: MailSyncSnapshot) => {
      if (snapshot && snapshot.revision > next.revision) return
      snapshot = next
      for (const listener of listeners) listener()
    }
  }
}

const MailSyncContext = createContext<ReturnType<typeof createStore> | null>(null)
const emptyStore = createStore()

export function MailSyncProvider({ children }: { children: React.ReactNode }): React.JSX.Element {
  const [store] = useState(createStore)
  useEffect(() => {
    let disposed = false
    const accept = (next: MailSyncSnapshot): void => {
      if (!disposed) store.accept(next)
    }
    const off = window.api.sync.onState(accept)
    window.api.sync.getState().then(accept).catch(console.error)
    return () => {
      disposed = true
      off()
    }
  }, [store])
  return <MailSyncContext.Provider value={store}>{children}</MailSyncContext.Provider>
}

export function useMailSync(): MailSyncSnapshot | null {
  const store = useContext(MailSyncContext) ?? emptyStore
  return useSyncExternalStore(store.subscribe, store.snapshot)
}

export function useMailSyncSelection<T>(select: (snapshot: MailSyncSnapshot | null) => T): T {
  const store = useContext(MailSyncContext) ?? emptyStore
  return useSyncExternalStore(store.subscribe, () => select(store.snapshot()))
}
