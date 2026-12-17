import { useEffect, useState } from 'react'

export function useDelayedPending(pending: boolean): boolean {
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    if (!pending) {
      setVisible(false)
      return
    }
    const timer = window.setTimeout(() => setVisible(true), 180)
    return () => window.clearTimeout(timer)
  }, [pending])
  return pending && visible
}
