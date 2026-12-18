/**
 * IMAP assigns increasing UIDs to newly delivered messages within one
 * UIDVALIDITY epoch. Anything at or below the previous successful high-water
 * mark is cached mail (for example, a wider fetch window), not a new arrival.
 */
export function isNewMailUid(uid: number, previousMaxUid: number | null): boolean {
  return previousMaxUid !== null && Number.isFinite(uid) && uid > previousMaxUid
}
