import { createHash } from 'node:crypto'
import { i18nError } from '../../shared/i18n'
import {
  applyMergedRecords,
  buildLocalSnapshot,
  countRemoteWins,
  mergeSnapshots,
  parseSnapshot,
  type SnapshotRecordMap,
  snapshotFromRecords
} from './snapshot'
import type { DeviceSyncTransport } from './types'

export type LocalDevice = { id: string; name: string; appVersion: string }

export type SyncEngineResult = {
  deviceCount: number
  pulledRecords: number
  pushedRecords: number
  /** Content hash of the uploaded snapshot (null when nothing was uploaded). */
  pushedHash: string | null
  /** Etags of every other device's snapshot as seen this round. */
  remoteEtags: Record<string, string>
}

/** Stable hash of the snapshot content; drives the "skip unchanged upload". */
function hashRecords(records: SnapshotRecordMap): string {
  return createHash('sha256').update(JSON.stringify(records)).digest('hex')
}

/** Peek at the envelope magic + flags without trying to decrypt. */
export function isEncryptedSnapshot(bytes: Buffer): boolean {
  const magic = Buffer.from('OMSYNC1', 'utf8')
  if (bytes.length < magic.length + 1) return false
  if (!bytes.subarray(0, magic.length).equals(magic)) return false
  return (bytes[magic.length] & 1) === 1
}

/**
 * One merge round: download every other device's snapshot, merge with
 * last-write-wins, apply the winners locally, then upload this device's
 * snapshot (which also carries the merged records so late joiners get
 * everything from any single device).
 *
 * The remote file is only rewritten when its content differs from the last
 * upload, so the steady state costs one PROPFIND plus downloads of files that
 * changed.
 */
export async function runSyncRound(params: {
  transport: DeviceSyncTransport
  device: LocalDevice
  passphrase: string | null
  lastPushedHash: string | null
  /**
   * ETag seen per remote device on the previous round. When the remote file
   * hasn't changed since, the download is skipped entirely.
   */
  remoteEtags: Record<string, string>
  decrypt: (data: Buffer, passphrase: string | null) => string
  encrypt: (json: string, passphrase: string | null) => Buffer
}): Promise<SyncEngineResult> {
  const { transport, device, passphrase } = params
  const files = await transport.list()

  const local = await buildLocalSnapshot(device)
  const remote: { origin: string; snapshot: ReturnType<typeof parseSnapshot> }[] = []
  const remoteEtags: Record<string, string> = {}
  let encryptedFailures = 0
  for (const file of files) {
    if (file.deviceId === device.id) continue
    remoteEtags[file.deviceId] = file.etag
    if (params.remoteEtags[file.deviceId] === file.etag) continue
    let bytes: Buffer
    try {
      bytes = await transport.download(file.deviceId)
    } catch (err) {
      console.warn(`[device-sync] could not download ${file.deviceId}:`, err)
      continue
    }
    try {
      const json = params.decrypt(bytes, passphrase)
      remote.push({ origin: file.deviceId, snapshot: parseSnapshot(json) })
    } catch (err) {
      // An encrypted snapshot we can't open almost always means a different
      // passphrase. Refuse to continue: uploading with the wrong key would
      // overwrite this device's good snapshot and lock every other device
      // out. Corrupt/unreadable files that are not encrypted are just
      // skipped so they can't block the rest.
      if (isEncryptedSnapshot(bytes)) {
        encryptedFailures += 1
      } else {
        console.warn(`[device-sync] skipping unreadable snapshot ${file.deviceId}:`, err)
      }
    }
  }
  if (encryptedFailures > 0) {
    throw i18nError('errors.deviceSync.passphraseMismatch')
  }

  const merged = mergeSnapshots([{ origin: device.id, snapshot: local }, ...remote])
  const pulledRecords = countRemoteWins(local.records, remote)
  await applyMergedRecords(merged)

  const hash = hashRecords(merged)
  let pushedRecords = 0
  let pushedHash: string | null = null
  if (hash !== params.lastPushedHash) {
    const outgoing = snapshotFromRecords(device, merged)
    await transport.upload(device.id, params.encrypt(JSON.stringify(outgoing), passphrase))
    pushedRecords = Object.keys(merged).length
    pushedHash = hash
  }

  return {
    deviceCount: files.filter((file) => file.deviceId !== device.id).length + 1,
    pulledRecords,
    pushedRecords,
    pushedHash,
    remoteEtags
  }
}
