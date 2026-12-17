import type { MessageKey } from '@shared/i18n'
import type { AccountSetupPhase } from '@shared/settings'
import { useEffect, useRef, useState } from 'react'

const labels: Record<AccountSetupPhase, MessageKey> = {
  incoming: 'accounts.testingIncoming',
  outgoing: 'accounts.testingOutgoing',
  saving: 'accounts.saving'
}

export function useAccountSetup(): {
  pendingLabel: MessageKey | null
  run: <T>(start: (operationId: string) => Promise<T>) => Promise<T>
} {
  const active = useRef<string | null>(null)
  const [phase, setPhase] = useState<AccountSetupPhase | null>(null)
  useEffect(
    () =>
      window.api.accounts.onSetupProgress((operationId, next) => {
        if (operationId === active.current) setPhase(next)
      }),
    []
  )
  async function run<T>(start: (operationId: string) => Promise<T>): Promise<T> {
    const operationId = crypto.randomUUID()
    active.current = operationId
    setPhase('incoming')
    try {
      return await start(operationId)
    } finally {
      if (active.current === operationId) {
        active.current = null
        setPhase(null)
      }
    }
  }
  return { pendingLabel: phase ? labels[phase] : null, run }
}
