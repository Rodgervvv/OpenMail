import { type SmartBoardRef, smartBoardRefKey } from '../shared/smart-boards'

type Arrival = {
  all: boolean
  acknowledged: Set<string>
}

const arrivals = new Map<string, Arrival>()

export function noteBoardArrivals(
  accountId: string,
  refs: Omit<SmartBoardRef, 'accountId'>[]
): void {
  for (const { uid, uidValidity } of refs) {
    arrivals.set(smartBoardRefKey({ accountId, uid, uidValidity }), {
      all: true,
      acknowledged: new Set()
    })
  }
}

export function isNewForBoard(board: string, ref: SmartBoardRef): boolean {
  const arrival = arrivals.get(smartBoardRefKey(ref))
  return Boolean(arrival?.all && !arrival.acknowledged.has(board))
}

export function acknowledgeBoardArrivals(board: string, refs: SmartBoardRef[]): boolean {
  let changed = false
  for (const ref of refs) {
    const key = smartBoardRefKey(ref)
    const arrival = arrivals.get(key)
    if (!arrival?.all || arrival.acknowledged.has(board)) continue
    arrival.acknowledged.add(board)
    changed = true
  }
  return changed
}
