import {
  SMART_BOARD_IDS,
  type SmartBoardId,
  type SmartBoardRef,
  smartBoardRefKey
} from '../shared/smart-boards'

const arrivals = new Map<string, Set<SmartBoardId>>()

export function noteBoardArrivals(
  accountId: string,
  refs: Omit<SmartBoardRef, 'accountId'>[]
): void {
  for (const { uid, uidValidity } of refs) {
    const key = smartBoardRefKey({ accountId, uid, uidValidity })
    if (!arrivals.has(key)) arrivals.set(key, new Set(SMART_BOARD_IDS))
  }
}

export function isNewForBoard(board: SmartBoardId, ref: SmartBoardRef): boolean {
  return arrivals.get(smartBoardRefKey(ref))?.has(board) ?? false
}

export function acknowledgeBoardArrivals(board: SmartBoardId, refs: SmartBoardRef[]): boolean {
  let changed = false
  for (const ref of refs) {
    const key = smartBoardRefKey(ref)
    const unseen = arrivals.get(key)
    if (!unseen?.delete(board)) continue
    changed = true
    if (unseen.size === 0) arrivals.delete(key)
  }
  return changed
}
