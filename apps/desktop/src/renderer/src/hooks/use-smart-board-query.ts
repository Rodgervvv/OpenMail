import { startTransition, useCallback, useEffect, useState } from 'react'

/** Refresh an active board or its sidebar counts after mail or configuration changes. */
export function useSmartBoardQuery<T>(
  query: () => Promise<T>,
  refreshInterval?: number
): { value: T | null; error: boolean; retry: () => void } {
  const [state, setState] = useState<{ query: typeof query; value: T | null; error: boolean }>()
  const [request, setRequest] = useState(0)
  const retry = useCallback(() => setRequest((current) => current + 1), [])
  useEffect(() => {
    void request
    let disposed = false
    let busy = false
    let queued = false
    let timer: number | undefined
    async function read(): Promise<void> {
      busy = true
      queued = false
      try {
        const value = await query()
        if (!disposed) startTransition(() => setState({ query, value, error: false }))
      } catch {
        if (!disposed) {
          setState((previous) => ({
            query,
            value: previous?.query === query ? previous.value : null,
            error: true
          }))
        }
      } finally {
        busy = false
        if (queued && !disposed) schedule()
      }
    }
    function schedule(): void {
      if (busy) {
        queued = true
        return
      }
      if (timer === undefined) {
        timer = window.setTimeout(() => {
          timer = undefined
          void read()
        }, 350)
      }
    }
    const offBoards = window.api.smartBoards.onChanged(schedule)
    const offMessages = window.api.messages.onChanged((change) => {
      if (!change.folder || change.folder === 'inbox') schedule()
    })
    const interval = refreshInterval ? window.setInterval(schedule, refreshInterval) : undefined
    void read()
    return () => {
      disposed = true
      if (timer !== undefined) window.clearTimeout(timer)
      if (interval !== undefined) window.clearInterval(interval)
      offBoards()
      offMessages()
    }
  }, [query, refreshInterval, request])
  return {
    value: state?.query === query ? state.value : null,
    error: state?.query === query ? state.error : false,
    retry
  }
}
